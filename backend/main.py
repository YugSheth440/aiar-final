import asyncio
import json
import sys
import os
import tempfile
import logging
import logging.handlers
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, UploadFile, File, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from typing import Optional, List, Dict, Any
from dotenv import load_dotenv

load_dotenv()

# ── Logging setup ─────────────────────────────────────────────────────────────
# Logs are written to backend/logs/backend.log (rotates at 5MB, keeps 3 backups)
os.makedirs("logs", exist_ok=True)
_log_formatter = logging.Formatter(
    fmt="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
_file_handler = logging.handlers.RotatingFileHandler(
    "logs/backend.log",
    maxBytes=5 * 1024 * 1024,  # 5 MB
    backupCount=3,
    encoding="utf-8",
)
_file_handler.setFormatter(_log_formatter)
_console_handler = logging.StreamHandler(sys.stdout)
_console_handler.setFormatter(_log_formatter)

logging.basicConfig(level=logging.INFO, handlers=[_file_handler, _console_handler])
logger = logging.getLogger("fixsight")

# Redirect bare print() calls to the logger so existing code is captured
class _PrintToLogger:
    def __init__(self, level): self._level = level
    def write(self, msg):
        msg = msg.rstrip()
        if msg: logger.log(self._level, msg)
    def flush(self): pass
    def isatty(self): return False

sys.stdout = _PrintToLogger(logging.INFO)
sys.stderr = _PrintToLogger(logging.ERROR)
# ── End logging setup ──────────────────────────────────────────────────────────

app = FastAPI(title="FixSight Scene Analysis API")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Lazy-load detector — server starts and reports health even when API key is missing.
_detector = None

def get_detector():
    global _detector
    if _detector is None:
        from detector import HazardDetector
        _detector = HazardDetector()
    return _detector


@app.get("/")
def health():
    try:
        d = get_detector()
        return {"status": "running", "service": "FixSight Scene Analysis", "model": d.vlm_model}
    except EnvironmentError as e:
        return {"status": "degraded", "error": str(e)}


active_websockets = set()

async def broadcast_progress(stage: str, progress: int):
    disconnected = set()
    for ws in active_websockets:
        try:
            await ws.send_json({
                "event": "scan_progress",
                "stage": stage,
                "progress": progress
            })
        except Exception:
            disconnected.add(ws)
    for ws in disconnected:
        active_websockets.discard(ws)


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    await websocket.accept()
    active_websockets.add(websocket)
    try:
        # Validate detector on first connection
        try:
            detector = get_detector()
        except EnvironmentError as e:
            await websocket.send_json({
                "event": "error",
                "message": str(e),
                "code": "MISSING_API_KEY",
            })
            await websocket.close()
            return

        loop = asyncio.get_running_loop()
        def sync_progress_callback(stage: str, progress: int):
            asyncio.run_coroutine_threadsafe(
                broadcast_progress(stage, progress),
                loop
            )

        while True:
            raw = await websocket.receive_text()
            try:
                payload = json.loads(raw)
            except json.JSONDecodeError:
                continue

            event = payload.get("event")

            # ── Normal scene frame (scan-driven) ─────────────────────────────
            if event == "scene_frame_ready":
                print(f"\n[Backend] 📸 Received scene frame (size: {len(payload.get('full_frame_b64', ''))} chars)")
                print("[Backend] 🧠 Sending to VLM for multi-hazard analysis...")

                result = await asyncio.to_thread(
                    detector.analyze_scene,
                    payload["full_frame_b64"],
                    payload.get("hazard_focus_bbox", []),
                    payload.get("session_id", "default"),
                    payload.get("device_context", {}),
                    sync_progress_callback
                )

                hazard_count = len(result.get("hazards", []))
                top_risk = result.get("risk_level", "?")
                print(f"[Backend] ✅ Analysis complete — {hazard_count} hazard(s), top risk: {top_risk}")
                await websocket.send_json(result)

            # ── Chat frame (Ask AI mode — Phase 5) ───────────────────────────
            elif event == "chat_frame_query":
                user_msg = payload.get("user_message", "")
                print(f"\n[Backend] 💬 Chat query received: \"{user_msg[:60]}\"")
                print("[Backend] 🧠 Sending frame + text to VLM...")

                result = await asyncio.to_thread(
                    detector.analyze_with_chat,
                    payload["full_frame_b64"],
                    user_msg,
                    payload.get("session_id", "default"),
                    payload.get("device_context", {}),
                    payload.get("conversation_history", []),
                )

                print(f"[Backend] ✅ Chat analysis complete — reply: \"{str(result.get('chat_reply', ''))[:60]}\"")
                await websocket.send_json(result)

    except WebSocketDisconnect:
        print("\n[Backend] Client disconnected from WebSocket.")
    except Exception as e:
        try:
            await websocket.send_json({"event": "error", "message": str(e)})
        except Exception:
            pass
    finally:
        active_websockets.discard(websocket)


@app.post("/reset")
def reset():
    if _detector:
        _detector.sessions.clear()
    return {"status": "ok"}


@app.post("/transcribe")
async def transcribe_endpoint(file: UploadFile = File(...)):
    try:
        suffix = os.path.splitext(file.filename)[1] if file.filename else ".m4a"
        if not suffix:
            suffix = ".m4a"
        
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
            content = await file.read()
            tmp.write(content)
            tmp_path = tmp.name
        
        try:
            api_keys_str = os.environ.get("GROQ_API_KEY", "")
            api_keys = [k.strip() for k in api_keys_str.split(",") if k.strip()]
            if not api_keys:
                raise HTTPException(status_code=500, detail="GROQ_API_KEY is not configured")
            
            from groq import Groq
            transcription = None
            last_err = None
            for key in api_keys:
                try:
                    client = Groq(api_key=key)
                    with open(tmp_path, "rb") as audio_file:
                        transcription = client.audio.transcriptions.create(
                            file=(os.path.basename(tmp_path), audio_file.read()),
                            model="whisper-large-v3",
                            prompt="The audio is spoken in English.",
                            response_format="verbose_json",
                            language="en",
                        )
                    break
                except Exception as e:
                    err_str = str(e).lower()
                    last_err = e
                    if "429" in err_str or "rate limit" in err_str:
                        print(f"[Backend] Transcription 429 hit. Trying next key...")
                        continue
                    else:
                        break
                        
            if not transcription:
                raise last_err or Exception("Transcription failed.")
            
            text = transcription.text
            language = getattr(transcription, 'language', 'en')
            print(f"[Backend] 🎤 Transcribed text: \"{text}\" (Language: {language})")
            return {"text": text, "language": language}
        finally:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
    except Exception as e:
        print(f"[Backend] ❌ Transcription error: {e}")
        return {"error": str(e)}


class ChatRequest(BaseModel):
    full_frame_b64: Optional[str] = None
    user_message: str
    session_id: str = "default"
    device_context: Dict[str, Any] = {}
    conversation_history: List[Any] = []
    scene_id: Optional[str] = None
    scene_summary: Optional[Dict[str, Any]] = None
    detected_language: str = "en"
    recent_turns: List[Any] = []

@app.post("/chat")
async def chat_endpoint(req: ChatRequest):
    try:
        detector = get_detector()
        result = await asyncio.to_thread(
            detector.analyze_with_chat,
            req.full_frame_b64,
            req.user_message,
            req.session_id,
            req.device_context,
            req.conversation_history,
            req.scene_id,
        )
        return result
    except Exception as e:
        return {"event": "error", "message": str(e)}

from fastapi.responses import StreamingResponse

@app.post("/stream-chat")
async def stream_chat_endpoint(req: ChatRequest):
    detector = get_detector()
    print(f"[Backend] 🎙️ Voice stream-chat: '{req.user_message[:60]}' | scene_id={req.scene_id} | lang={req.detected_language}")
    print(f"[Backend] 📸 Scene summary received: {req.scene_summary}")
    
    async def event_generator():
        try:
            async for chunk in detector.analyze_with_chat_stream(
                req.full_frame_b64,
                req.user_message,
                req.session_id,
                req.device_context,
                req.recent_turns,
                req.scene_id,
                req.scene_summary,
                req.detected_language
            ):
                payload = f"data: {json.dumps(chunk)}\n\n"
                print(f"[Backend] ⚡ Stream chunk: {json.dumps(chunk)[:80]}")
                yield payload
            yield "data: [DONE]\n\n"
        except Exception as e:
            print(f"[Backend] ❌ Stream error: {e}")
            yield f"data: {json.dumps({'type': 'error', 'message': str(e)})}\n\n"
            
    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        }
    )

class ToolFrameRequest(BaseModel):
    tool_call_id: str
    frame_b64: str

@app.post("/submit-tool-frame")
async def submit_tool_frame_endpoint(req: ToolFrameRequest):
    detector = get_detector()
    print(f"[Backend] 🖼️ Received tool frame upload for {req.tool_call_id}")
    detector.lazy_frames[req.tool_call_id] = req.frame_b64
    
    if req.tool_call_id in detector.lazy_events:
        detector.lazy_events[req.tool_call_id].set()
        
    return {"status": "ok"}

class IdentifyDeviceRequest(BaseModel):
    image: Optional[str] = None
    image_b64: Optional[str] = None
    full_frame_b64: Optional[str] = None
    device_context: dict = {}
    session_id: Optional[str] = "default"

    def get_image(self) -> str:
        return self.image or self.image_b64 or self.full_frame_b64 or ""

class ScanSceneRequest(BaseModel):
    image: Optional[str] = None
    image_b64: Optional[str] = None
    full_frame_b64: Optional[str] = None
    device_context: dict = {}
    session_id: Optional[str] = "default"

    def get_image(self) -> str:
        return self.image or self.image_b64 or self.full_frame_b64 or ""

class AnalyzeComponentsRequest(BaseModel):
    image: Optional[str] = None
    image_b64: Optional[str] = None
    full_frame_b64: Optional[str] = None
    device: Optional[str] = "AC Induction Motor"
    device_context: dict = {}
    session_id: Optional[str] = "default"

    def get_image(self) -> str:
        return self.image or self.image_b64 or self.full_frame_b64 or ""

class TroubleshootRequest(BaseModel):
    image: Optional[str] = None
    image_b64: Optional[str] = None
    full_frame_b64: Optional[str] = None
    device: Optional[str] = "AC Induction Motor"
    question: Optional[str] = None
    issue: Optional[str] = None
    component_id: Optional[str] = None
    device_context: dict = {}
    session_id: Optional[str] = "default"
    scene_id: Optional[str] = None

    def get_image(self) -> str:
        return self.image or self.image_b64 or self.full_frame_b64 or ""

    def get_issue(self) -> str:
        return self.question or self.issue or "General issue"

class ExplainRequest(BaseModel):
    image: Optional[str] = None
    image_b64: Optional[str] = None
    full_frame_b64: Optional[str] = None
    device: Optional[str] = "AC Induction Motor"
    component: Optional[str] = None
    component_id: Optional[str] = None
    device_context: dict = {}
    session_id: Optional[str] = "default"
    scene_id: Optional[str] = None

    def get_image(self) -> str:
        return self.image or self.image_b64 or self.full_frame_b64 or ""

    def get_component(self) -> str:
        return self.component or self.component_id or ""

class GuideRequest(BaseModel):
    image: Optional[str] = None
    image_b64: Optional[str] = None
    full_frame_b64: Optional[str] = None
    device: Optional[str] = "AC Induction Motor"
    component_id: Optional[str] = None
    device_context: dict = {}
    session_id: Optional[str] = "default"
    scene_id: Optional[str] = None

    def get_image(self) -> str:
        return self.image or self.image_b64 or self.full_frame_b64 or ""


@app.post("/scan-scene")
async def scan_scene_endpoint(req: ScanSceneRequest):
    import uuid as _uuid
    try:
        detector = get_detector()
        loop = asyncio.get_running_loop()
        def sync_progress_callback(stage: str, progress: int):
            asyncio.run_coroutine_threadsafe(
                broadcast_progress(stage, progress),
                loop
            )

        async def run_scan():
            return await asyncio.to_thread(
                detector.scan_scene,
                req.get_image(),
                req.device_context,
                sync_progress_callback
            )

        async def run_guide():
            try:
                detection = await asyncio.to_thread(
                    detector.detect_equipment_guide,
                    req.get_image(),
                )
                img_w = detection["vlm_image_w"]
                img_h = detection["vlm_image_h"]

                adjusted_parts = []
                for part in detection["parts"]:
                    px1_n, py1_n, px2_n, py2_n = part["bbox"]
                    px1 = max(0, min(int(px1_n * img_w), img_w - 1))
                    py1 = max(0, min(int(py1_n * img_h), img_h - 1))
                    px2 = max(px1 + 1, min(int(px2_n * img_w), img_w))
                    py2 = max(py1 + 1, min(int(py2_n * img_h), img_h))

                    scaled_poly = []
                    poly = part.get("polygon")
                    if isinstance(poly, list):
                        for pt in poly:
                            if isinstance(pt, list) and len(pt) == 2:
                                px = max(0, min(int(pt[0] * img_w), img_w - 1))
                                py = max(0, min(int(pt[1] * img_h), img_h - 1))
                                scaled_poly.append([px, py])

                    adjusted_parts.append({
                        "name": part["name"],
                        "bbox": [px1, py1, px2, py2],
                        "polygon": scaled_poly,
                        "description": part.get("description", "No description available.")
                    })

                return {
                    "equipment":           detection["equipment"],
                    "equipment_bbox":      [0, 0, img_w, img_h],
                    "transparent_png_b64": detection["vlm_jpeg_b64"],
                    "parts":               adjusted_parts,
                    "vlm_used":            detection["vlm_used"],
                    "image_width":         img_w,
                    "image_height":        img_h,
                    "scene_id":            str(_uuid.uuid4()),
                }
            except Exception as e:
                logger.error(f"[ScanScene Guide Parallel] Failed: {e}")
                return None

        scan_result, guide_result = await asyncio.gather(
            run_scan(),
            run_guide()
        )

        if scan_result and isinstance(scan_result, dict):
            scan_result["guide_result"] = guide_result

        return scan_result
    except Exception as e:
        return {"event": "error", "message": str(e)}

@app.post("/identify-device")
async def identify_device_endpoint(req: IdentifyDeviceRequest):
    try:
        detector = get_detector()
        result = await asyncio.to_thread(
            detector.identify_device,
            req.get_image(),
            req.device_context,
        )
        return result
    except Exception as e:
        return {"event": "error", "message": str(e)}

@app.post("/analyze-components")
async def analyze_components_endpoint(req: AnalyzeComponentsRequest):
    try:
        detector = get_detector()
        result = await asyncio.to_thread(
            detector.analyze_components,
            req.get_image(),
            req.device,
            req.device_context,
        )
        return result
    except Exception as e:
        return {"event": "error", "message": str(e)}

@app.post("/mode/troubleshoot")
async def troubleshoot_endpoint(req: TroubleshootRequest):
    try:
        detector = get_detector()
        result = await asyncio.to_thread(
            detector.troubleshoot_device,
            req.get_image(),
            req.device,
            req.component_id,
            req.get_issue(),
            req.device_context,
            req.scene_id,
        )
        return result
    except Exception as e:
        return {"event": "error", "message": str(e)}

@app.post("/mode/explain")
async def explain_endpoint(req: ExplainRequest):
    try:
        detector = get_detector()
        result = await asyncio.to_thread(
            detector.explain_component,
            req.get_image(),
            req.device,
            req.get_component(),
            req.device_context,
            req.scene_id,
        )
        return result
    except Exception as e:
        return {"event": "error", "message": str(e)}

@app.post("/mode/guide")
async def guide_endpoint(req: GuideRequest):
    try:
        detector = get_detector()
        result = await asyncio.to_thread(
            detector.guide_procedure,
            req.get_image(),
            req.device,
            req.component_id,
            req.device_context,
            req.scene_id,
        )
        return result
    except Exception as e:
        return {"event": "error", "message": str(e)}


# ── Guide Mode: Equipment Detection + Segmentation ────────────────────────────
class GuideDetectRequest(BaseModel):
    image_b64: str
    session_id: str = "default"


@app.post("/mode/guide-detect")
async def guide_detect_endpoint(req: GuideDetectRequest):
    """
    Guide Mode pipeline:
    1. VLM detects equipment name + bounding boxes (Mistral → Groq fallback)
    2. OpenCV GrabCut segments the equipment → transparent PNG
    Returns combined JSON with equipment info, parts, and transparent PNG.
    """
    import uuid as _uuid
    try:
        detector = get_detector()

        # Step 1 — VLM Equipment + Parts Detection (must finish before segmentation)
        logger.info("[GuideDetect] Step 1: VLM equipment detection starting...")
        detection = await asyncio.to_thread(
            detector.detect_equipment_guide,
            req.image_b64,
        )
        logger.info(
            f"[GuideDetect] VLM done — '{detection['equipment']}' "
            f"({len(detection['parts'])} parts) via {detection['vlm_used']} "
            f"VLM image: {detection['vlm_image_w']}x{detection['vlm_image_h']}"
        )

        # Step 2 — Scale normalized coordinates to VLM image pixels
        img_w = detection["vlm_image_w"]
        img_h = detection["vlm_image_h"]

        # Step 3 — Map parts coordinates directly to the original VLM image size (no crop offset)
        adjusted_parts = []
        for part in detection["parts"]:
            px1_n, py1_n, px2_n, py2_n = part["bbox"]
            px1 = int(px1_n * img_w)
            py1 = int(py1_n * img_h)
            px2 = int(px2_n * img_w)
            py2 = int(py2_n * img_h)

            px1 = max(0, min(px1, img_w - 1))
            py1 = max(0, min(py1, img_h - 1))
            px2 = max(px1 + 1, min(px2, img_w))
            py2 = max(py1 + 1, min(py2, img_h))

            # Scale polygon coordinates to pixel space
            scaled_poly = []
            poly = part.get("polygon")
            if isinstance(poly, list):
                for pt in poly:
                    if isinstance(pt, list) and len(pt) == 2:
                        px = int(pt[0] * img_w)
                        py = int(pt[1] * img_h)
                        px = max(0, min(px, img_w - 1))
                        py = max(0, min(py, img_h - 1))
                        scaled_poly.append([px, py])

            adjusted_parts.append({
                "name": part["name"],
                "bbox": [px1, py1, px2, py2],
                "polygon": scaled_poly,
                "description": part.get("description", "No description available.")
            })

        logger.info(f"[GuideDetect] Mapping complete. Image size: {img_w}x{img_h}")

        return {
            "equipment":           detection["equipment"],
            "equipment_bbox":      [0, 0, img_w, img_h],
            "transparent_png_b64": detection["vlm_jpeg_b64"], # return original downscaled image
            "parts":               adjusted_parts,
            "vlm_used":            detection["vlm_used"],
            "image_width":         img_w,                     # original VLM image dimensions
            "image_height":        img_h,
            "scene_id":            str(_uuid.uuid4()),
        }


    except Exception as e:
        logger.error(f"[GuideDetect] Failed: {e}")
        return {"event": "error", "message": str(e)}


class VerifySceneRequest(BaseModel):
    image_b64: Optional[str] = None
    full_frame_b64: Optional[str] = None
    scene_id: Optional[str] = None
    previous_scene_summary: Optional[str] = None
    current_step_context: Optional[str] = None
    device_context: dict = {}

    def get_image(self) -> str:
        return self.image_b64 or self.full_frame_b64 or ""


class RefreshSceneRequest(BaseModel):
    image_b64: Optional[str] = None
    full_frame_b64: Optional[str] = None
    scene_id: Optional[str] = None          # existing scene_id to UPDATE (not create new)
    device_context: dict = {}
    device_name: Optional[str] = None

    def get_image(self) -> str:
        return self.image_b64 or self.full_frame_b64 or ""


class PlanInteractiveTaskRequest(BaseModel):
    user_request: str
    device_context: dict = {}

class EvaluateInteractiveStepRequest(BaseModel):
    image_b64: Optional[str] = None
    full_frame_b64: Optional[str] = None
    task_state: dict
    device_context: dict = {}

    def get_image(self) -> str:
        return self.image_b64 or self.full_frame_b64 or ""


@app.post("/plan-interactive-task")
async def plan_interactive_task_endpoint(req: PlanInteractiveTaskRequest):
    try:
        detector = get_detector()
        result = await asyncio.to_thread(
            detector.plan_interactive_task,
            req.user_request,
            req.device_context,
        )
        return result
    except Exception as e:
        return {"event": "error", "message": str(e)}

@app.post("/evaluate-interactive-step")
async def evaluate_interactive_step_endpoint(req: EvaluateInteractiveStepRequest):
    try:
        detector = get_detector()
        result = await asyncio.to_thread(
            detector.evaluate_interactive_step,
            req.get_image(),
            req.task_state,
        )
        return result
    except Exception as e:
        return {"event": "error", "message": str(e)}


@app.post("/verify-scene")
async def verify_scene_endpoint(req: VerifySceneRequest):
    """Quick scene verification — asks VLM if the current task was completed.
    Much cheaper than a full scan. Use after the user says 'done', 'next', 'removed it', etc."""
    try:
        detector = get_detector()
        result = await asyncio.to_thread(
            detector.verify_scene_state,
            req.get_image(),
            req.scene_id,
            req.previous_scene_summary,
            req.current_step_context,
            req.device_context,
        )
        return result
    except Exception as e:
        return {"event": "error", "message": str(e)}


@app.post("/refresh-scene")
async def refresh_scene_endpoint(req: RefreshSceneRequest):
    """Full scene re-analysis — use when camera changed significantly (new object, camera moved far).
    Updates scene_memory in place and returns an updated scene_id."""
    try:
        detector = get_detector()
        result = await asyncio.to_thread(
            detector.refresh_scene,
            req.get_image(),
            req.scene_id,
            req.device_name,
            req.device_context,
        )
        return result
    except Exception as e:
        return {"event": "error", "message": str(e)}


# ─────────────────────────────────────────────────────────────────────────────
# Guide Mode Voice Assistant — contextual LLM query (text-only, no VLM)
# ─────────────────────────────────────────────────────────────────────────────

class GuideAskRequest(BaseModel):
    user_query: str
    equipment: str
    parts: List[Any] = []           # list of {name, description} from the VLM scan
    recent_turns: List[Any] = []    # last 3 Q&A turns (sliding window)


@app.post("/mode/guide-ask")
async def guide_ask_endpoint(req: GuideAskRequest):
    """
    Text-only LLM call to answer a user voice query in the context of the scanned device.
    Uses Groq (Llama-3.1 70B) — very fast and free.
    Returns either:
      { "response_type": "steps",   "query": "...", "steps": [{"stepNumber":1,"title":"...","description":"..."}] }
      { "response_type": "message", "query": "...", "text": "..." }
    """
    try:
        api_keys_str = os.environ.get("GROQ_API_KEY", "")
        api_keys = [k.strip() for k in api_keys_str.split(",") if k.strip()]
        if not api_keys:
            raise HTTPException(status_code=500, detail="GROQ_API_KEY not configured")

        from groq import Groq

        # Build a concise parts summary for the system prompt
        parts_text = "\n".join(
            f"  - {p.get('name', '')}: {p.get('description', '')}"
            for p in req.parts[:10]           # max 10 parts to limit prompt size
        ) if req.parts else "  (no parts data)"

        # Build sliding window conversation history (last 3 turns)
        history_msgs = []
        for turn in req.recent_turns[-6:]:    # 3 Q&A pairs = 6 messages max
            role = turn.get("role", "user")
            content = turn.get("content", "")
            if role in ("user", "assistant") and content:
                history_msgs.append({"role": role, "content": content})

        system_prompt = f"""You are a precise technical assistant helping a user work with a: {req.equipment}

Detected components:
{parts_text}

RESPONSE FORMAT:
- If the answer involves a sequence of actions (steps), respond with ONLY valid JSON:
  {{"response_type": "steps", "steps": [{{"stepNumber": 1, "title": "Short title", "description": "Full instruction", "target_component": "<exact name of matching component from list above, or null if none>"}}, ...]}}
- If the answer is a short single fact or direct reply, respond with ONLY valid JSON:
  {{"response_type": "message", "text": "Your direct answer here"}}

Rules:
- Never write prose outside the JSON.
- Steps must be actionable and concrete. Max 6 steps.
- Keep descriptions under 25 words each.
- For each step, if a specific detected component is involved or needs action (e.g. unplugging a Power Cord, typing on a Keyboard, checking a Fan), write its exact name in "target_component" matching one from the list above. If no component is involved, set it to null.
- Tailor the answer specifically to the {req.equipment} and its detected components above."""

        messages = [{"role": "system", "content": system_prompt}]
        messages.extend(history_msgs)
        messages.append({"role": "user", "content": req.user_query})

        last_err = None
        for api_key in api_keys:
            try:
                client = Groq(api_key=api_key)
                completion = client.chat.completions.create(
                    model="llama-3.1-8b-instant",   # fast, free tier friendly
                    messages=messages,
                    temperature=0.3,
                    max_tokens=600,
                )
                raw = completion.choices[0].message.content.strip()
                logger.info(f"[GuideAsk] Raw LLM response: {raw[:200]}")

                # Strip markdown fences if present
                if raw.startswith("```"):
                    raw = "\n".join(raw.split("\n")[1:])
                    raw = raw.rstrip("`").strip()

                data = json.loads(raw)
                data["query"] = req.user_query
                return data

            except json.JSONDecodeError:
                logger.warning(f"[GuideAsk] JSON parse failed, raw: {raw[:200]}")
                return {
                    "response_type": "message",
                    "query": req.user_query,
                    "text": raw  # return raw text as fallback
                }
            except Exception as e:
                last_err = e
                logger.warning(f"[GuideAsk] Key failed: {e}")
                continue

        raise last_err or Exception("All API keys failed")

    except Exception as e:
        logger.error(f"[GuideAsk] Fatal error: {e}")
        return {
            "response_type": "message",
            "query": req.user_query,
            "text": f"I encountered an error answering that. Please try again."
        }