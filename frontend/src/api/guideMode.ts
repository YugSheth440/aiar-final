import { BACKEND_URL } from '../config';
import type { GuideModeResult } from '../types';

const GUIDE_DETECT_TIMEOUT_MS = 90_000; // VLM (Mistral/Groq) + GrabCut can take 30-60s

/**
 * Sends a base64-encoded image to the backend Guide Mode pipeline.
 * Returns equipment name, transparent PNG, and all visible parts with bboxes.
 */
export async function detectEquipment(imageB64: string): Promise<GuideModeResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GUIDE_DETECT_TIMEOUT_MS);

  try {
    const response = await fetch(`${BACKEND_URL}/mode/guide-detect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image_b64: imageB64 }),
      signal: controller.signal,
    });

    clearTimeout(timer);

    if (!response.ok) {
      throw new Error(`Server error ${response.status}: ${response.statusText}`);
    }

    const data = await response.json();

    if (data.event === 'error') {
      throw new Error(data.message || 'Guide Mode detection failed on server.');
    }

    if (!data.parts || data.parts.length === 0) {
      throw new Error('No components detected in the image.');
    }

    return data as GuideModeResult;
  } catch (err: any) {
    clearTimeout(timer);
    if (err.name === 'AbortError') {
      throw new Error('Detection timed out. Please try again.');
    }
    throw err;
  }
}
