"""
Guide Mode – Equipment Segmentation with Cropping
Uses OpenCV GrabCut to extract the equipment from the image background,
crops the image exactly to the equipment's bounding box, and returns a
transparent PNG (RGBA with alpha channel).

No GPU required — runs entirely on CPU via OpenCV.
"""

import base64
import io
import traceback


def segment_equipment(image_b64: str, equipment_bbox: list) -> str:
    """
    Segment the equipment out of the image and crop to the equipment's bbox.

    Args:
        image_b64:       Base64-encoded JPEG/PNG image string.
        equipment_bbox:  [x1, y1, x2, y2] pixel bounding box of the equipment.

    Returns:
        Base64-encoded transparent PNG string (RGBA) cropped to the equipment.
    """
    try:
        import cv2
        import numpy as np
        from PIL import Image

        # ── 1. Decode image ───────────────────────────────────────────────────
        raw_bytes = base64.b64decode(image_b64)
        pil_img = Image.open(io.BytesIO(raw_bytes)).convert("RGB")
        img_np = np.array(pil_img)
        h, w = img_np.shape[:2]

        # ── 2. Clamp bbox to image dimensions ─────────────────────────────────
        x1, y1, x2, y2 = [int(v) for v in equipment_bbox]
        x1 = max(0, min(x1, w - 1))
        y1 = max(0, min(y1, h - 1))
        x2 = max(x1 + 1, min(x2, w))
        y2 = max(y1 + 1, min(y2, h))

        # ── 3. Crop to the equipment bbox ────────────────────────────────────
        cropped_img = img_np[y1:y2, x1:x2]
        crop_h, crop_w = cropped_img.shape[:2]

        if crop_w < 10 or crop_h < 10:
            raise ValueError(f"Cropped region too small: {crop_w}x{crop_h}")

        # ── 4. Run GrabCut on the cropped image ───────────────────────────────
        # GrabCut needs BGR
        img_bgr = cv2.cvtColor(cropped_img, cv2.COLOR_RGB2BGR)
        mask = np.zeros(img_bgr.shape[:2], np.uint8)
        bgd_model = np.zeros((1, 65), np.float64)
        fgd_model = np.zeros((1, 65), np.float64)

        # Initialize GrabCut with a rectangle inset by 2 pixels from the edges
        rect = (2, 2, crop_w - 4, crop_h - 4)

        cv2.grabCut(img_bgr, mask, rect, bgd_model, fgd_model, 5, cv2.GC_INIT_WITH_RECT)

        # Pixels marked as probable/definite foreground → 1, rest → 0
        fg_mask = np.where((mask == cv2.GC_FGD) | (mask == cv2.GC_PR_FGD), 255, 0).astype(np.uint8)

        # ── 5. Build RGBA image ───────────────────────────────────────────────
        rgba = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGBA)
        rgba[:, :, 3] = fg_mask          # alpha: 255 = equipment, 0 = transparent

        # ── 6. Soft-edge the alpha (slight feather to avoid hard jagged edges) ─
        alpha_blurred = cv2.GaussianBlur(fg_mask, (5, 5), 0)
        rgba[:, :, 3] = alpha_blurred

        # ── 7. Encode to PNG base64 ───────────────────────────────────────────
        pil_rgba = Image.fromarray(rgba, "RGBA")
        out_io = io.BytesIO()
        pil_rgba.save(out_io, format="PNG", optimize=True)
        result_b64 = base64.b64encode(out_io.getvalue()).decode("utf-8")

        print(f"[Segmentation] Cropped GrabCut success: {crop_w}x{crop_h} PNG")
        return result_b64

    except Exception as e:
        print(f"[Segmentation] Cropped GrabCut failed ({e}). Using vignette fallback.")
        traceback.print_exc()
        return _vignette_fallback(image_b64, equipment_bbox)


def _vignette_fallback(image_b64: str, equipment_bbox: list) -> str:
    """
    Fallback: returns the cropped image with a radial vignette overlay
    so it fits nicely on a dark UI background.
    """
    try:
        import numpy as np
        from PIL import Image

        raw_bytes = base64.b64decode(image_b64)
        pil_img = Image.open(io.BytesIO(raw_bytes)).convert("RGBA")
        img_np = np.array(pil_img)
        h, w = img_np.shape[:2]

        x1, y1, x2, y2 = [int(v) for v in equipment_bbox]
        x1 = max(0, min(x1, w - 1))
        y1 = max(0, min(y1, h - 1))
        x2 = max(x1 + 1, min(x2, w))
        y2 = max(y1 + 1, min(y2, h))

        cropped = img_np[y1:y2, x1:x2].astype(np.float32)
        crop_h, crop_w = cropped.shape[:2]

        # Build radial vignette mask
        y_idx, x_idx = np.ogrid[:crop_h, :crop_w]
        cx, cy = crop_w / 2, crop_h / 2
        dist = np.sqrt(((x_idx - cx) / cx) ** 2 + ((y_idx - cy) / cy) ** 2)
        vignette = np.clip(1.0 - dist * 0.6, 0.3, 1.0)

        # Apply to RGB
        for c in range(3):
            cropped[:, :, c] = cropped[:, :, c] * vignette

        out = Image.fromarray(cropped.astype(np.uint8), "RGBA")
        out_io = io.BytesIO()
        out.save(out_io, format="PNG")
        return base64.b64encode(out_io.getvalue()).decode("utf-8")

    except Exception as e2:
        print(f"[Segmentation] Vignette fallback failed: {e2}")
        return image_b64
