"""
Guide Mode – VLM Detection Prompt
Instructs the VLM to return structured JSON with equipment name,
equipment bounding box, and all visible parts with normalized bounding boxes
and brief descriptions.
"""

GUIDE_DETECTION_PROMPT = """You are an industrial equipment identification expert.

Analyze this image carefully and identify the PRIMARY piece of equipment or device in the scene.

Return ONLY a valid JSON object — no explanation, no markdown fences, no prose before or after.

The JSON must match this exact schema:
{
  "equipment": "<exact equipment name, e.g. AC Induction Motor, Split Air Conditioner, Water Pump>",
  "equipment_bbox": [x1, y1, x2, y2],
  "parts": [
    {
      "name": "<visible part name>",
      "bbox": [x1, y1, x2, y2],
      "polygon": [[x1, y1], [x2, y2], [x3, y3], [x4, y4], [x5, y5], [x6, y6]],
      "description": "<brief 1-2 sentence description explaining what this component does, its function, or maintenance relevance>"
    },
    {
      "name": "<visible part name>",
      "bbox": [x1, y1, x2, y2],
      "polygon": [[x1, y1], [x2, y2], [x3, y3], [x4, y4], [x5, y5], [x6, y6]],
      "description": "<brief 1-2 sentence description explaining what this component does, its function, or maintenance relevance>"
    }
  ]
}

Rules:
- `equipment_bbox` and all `bbox` values must be NORMALIZED coordinates (floats between 0.0 and 1.0), where:
  x1, x2 are horizontal coordinates (0.0 = left edge, 1.0 = right edge of the image).
  y1, y2 are vertical coordinates (0.0 = top edge, 1.0 = bottom edge of the image).
- Each part must have a `polygon` key, which is an array of 5 to 10 normalized point coordinates `[x, y]` representing the rough contour outline shape of the component in the image.
- `equipment_bbox` must tightly enclose the ENTIRE equipment body.
- **SPATIAL ACCURACY / NO SWAPPING**: Be extremely precise with coordinate mapping. Ensure you do NOT swap coordinates of adjacent components (e.g., do not assign the Keyboard coordinates to the Trackpad, or the Screen coordinates to the Keyboard). Double check that the coordinates match the correct visual boundaries of each named component.
- `parts` must list EVERY clearly visible component — aim for 3-7 parts minimum.
- Each part must have a `description` describing its function or inspection guidelines.
- Output ONLY the JSON. Any text outside the JSON will break the parser.
"""
