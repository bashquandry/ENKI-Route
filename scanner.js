// Hands-free voice loader (VoiceStopLoader) and feedback tones — in use.
// Photo OCR scanner (Tesseract.js, or Gemini with the driver's key) — Scan tab is turned off (see TODO.md).

import { extractAddressesFromOCRText, parseVoiceOrRawLine } from './address-utils.js';
import { fetchWithTimeout } from './common.js';

let tesseractWorkerPromise = null;

/**
 * Dynamically load Tesseract.js from CDN only when needed so the app loads instantaneously.
 */
async function getTesseract(onStatus) {
  if (!window.Tesseract) {
    onStatus?.('Loading free offline OCR engine (first run)...');
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
      script.onload = resolve;
      script.onerror = () => reject(new Error('Could not load OCR engine. Check internet connection.'));
      document.head.appendChild(script);
    });
  }
  if (!tesseractWorkerPromise) {
    tesseractWorkerPromise = window.Tesseract.createWorker('eng', 1, {
      logger: (m) => {
        if (m.status === 'recognizing text' && typeof m.progress === 'number') {
          onStatus?.(`Reading text... ${Math.round(m.progress * 100)}%`);
        }
      }
    });
  }
  return tesseractWorkerPromise;
}

/**
 * Resize and contrast-enhance a photo on canvas for fast, accurate mobile OCR & Vision API.
 */
export async function preprocessImageFile(file, { maxDim = 1800, highContrast = true } = {}) {
  const bitmap = await createImageBitmap(file);
  let { width, height } = bitmap;
  if (width > maxDim || height > maxDim) {
    const scale = maxDim / Math.max(width, height);
    width = Math.round(width * scale);
    height = Math.round(height * scale);
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: highContrast });
  ctx.drawImage(bitmap, 0, 0, width, height);

  if (highContrast) {
    // Boost grayscale contrast to sharpen UPS LCD screens & thermal shipping labels
    const imgData = ctx.getImageData(0, 0, width, height);
    const d = imgData.data;
    const contrast = 1.38;
    const intercept = 128 * (1 - contrast);
    for (let i = 0; i < d.length; i += 4) {
      const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      const val = Math.max(0, Math.min(255, lum * contrast + intercept));
      d[i] = d[i + 1] = d[i + 2] = val;
    }
    ctx.putImageData(imgData, 0, 0);
  }

  const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
  return {
    dataUrl,
    base64: dataUrl.split(',')[1],
    mimeType: 'image/jpeg'
  };
}

/**
 * Scan one or more photos using optional Free Gemini Vision API (if key saved) or Built-in Free OCR.
 */
export async function scanPhotosForAddresses(files, { geminiApiKey = '', onStatus } = {}) {
  const fileList = Array.from(files || []);
  if (fileList.length === 0) return { items: [], rawText: '' };

  if (geminiApiKey && geminiApiKey.trim().length > 15) {
    return scanWithGeminiVision(fileList, geminiApiKey.trim(), onStatus);
  }

  return scanWithTesseract(fileList, onStatus);
}

async function scanWithTesseract(fileList, onStatus) {
  const worker = await getTesseract(onStatus);
  const allItems = [];
  const rawChunks = [];
  const seen = new Set();

  for (let idx = 0; idx < fileList.length; idx++) {
    onStatus?.(`Preparing photo ${idx + 1} of ${fileList.length}...`);
    const processed = await preprocessImageFile(fileList[idx], { maxDim: 1850, highContrast: true });
    onStatus?.(`Scanning photo ${idx + 1} of ${fileList.length}...`);
    const { data } = await worker.recognize(processed.dataUrl);
    const text = data?.text || '';
    rawChunks.push(text);

    const parsed = extractAddressesFromOCRText(text);
    for (const item of parsed) {
      const key = item.rawAddress.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!seen.has(key)) {
        seen.add(key);
        allItems.push(item);
      }
    }
  }

  return {
    items: allItems,
    rawText: rawChunks.join('\n---\n')
  };
}

async function scanWithGeminiVision(fileList, apiKey, onStatus) {
  onStatus?.(`Analyzing ${fileList.length} photo(s) with AI Vision...`);
  const parts = [
    {
      text: `Extract ONLY delivery destination street addresses from these UPS device screen, manifest, or package shipping label photo(s).
Ignore return/sender ("SHIP FROM") addresses, 1Z tracking numbers, weights, phone numbers, and UI icons.
Return ONLY a valid JSON array of objects in exact visual order:
[{"rawAddress": "4821 W Oak Ridge Dr, Apt 4B, Boise, ID 83702", "note": ""}]
Include apartment/suite/unit in rawAddress if visible, and city/state/zip ONLY if visible on the image. If PAL/HIN 4-digit shelf sticker is clearly tied to the stop, put it in "note".`
    }
  ];

  for (let i = 0; i < fileList.length; i++) {
    onStatus?.(`Compressing photo ${i + 1} of ${fileList.length}...`);
    const img = await preprocessImageFile(fileList[i], { maxDim: 1600, highContrast: false });
    parts.push({
      inline_data: {
        mime_type: img.mimeType,
        data: img.base64
      }
    });
  }

  const models = ['gemini-2.5-flash', 'gemini-2.0-flash'];
  let lastErr = null;

  for (const model of models) {
    try {
      onStatus?.(`Extracting stops with ${model}...`);
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: {
              temperature: 0.1,
              responseMimeType: 'application/json'
            }
          })
        }
      );

      if (!res.ok) {
        const errBody = await res.text();
        throw new Error(`Gemini API (${res.status}): ${errBody.slice(0, 140)}`);
      }

      const json = await res.json();
      const rawOut = json?.candidates?.[0]?.content?.parts?.[0]?.text || '[]';
      const cleanedJson = rawOut.replace(/^```json\s*|\s*```$/g, '').trim();
      const arr = JSON.parse(cleanedJson);
      const items = (Array.isArray(arr) ? arr : [])
        .map((entry) => ({
          rawAddress: String(entry.rawAddress || entry.address || '').trim(),
          zone: '',
          note: String(entry.note || '').trim()
        }))
        .filter((x) => x.rawAddress.length >= 3);

      return { items, rawText: rawOut };
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr || new Error('AI Vision scan failed.');
}

/**
 * Check a Gemini key with a free request (the list of models). Resolves when the key works;
 * throws with Google's message when it is refused (err.refused = true) or the network fails.
 */
export async function testGeminiKey(apiKey) {
  const res = await fetchWithTimeout(
    `https://generativelanguage.googleapis.com/v1beta/models?pageSize=1&key=${encodeURIComponent(apiKey)}`,
    {},
    6000
  );
  if (res.ok) return true;
  let message = `HTTP ${res.status}`;
  try {
    message = (await res.json())?.error?.message || message;
  } catch {
    // keep the status code
  }
  const err = new Error(message);
  err.refused = true;
  throw err;
}

/**
 * Play a short crisp confirmation tone so the driver gets audio feedback during hands-free voice loading.
 */
// One shared audio context: browsers limit how many can exist, so a new one per beep can stop
// the beeps (and log warnings) partway through a long voice-loading session.
let toneCtx = null;

export function playFeedbackTone(type = 'add') {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!toneCtx || toneCtx.state === 'closed') toneCtx = new AudioCtx();
    const ctx = toneCtx;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    if (type === 'add') {
      osc.frequency.setValueAtTime(660, ctx.currentTime);
      osc.frequency.setValueAtTime(880, ctx.currentTime + 0.06);
      gain.gain.setValueAtTime(0.12, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.16);
      osc.start();
      osc.stop(ctx.currentTime + 0.16);
    } else if (type === 'done') {
      osc.frequency.setValueAtTime(587, ctx.currentTime);
      osc.frequency.setValueAtTime(880, ctx.currentTime + 0.07);
      gain.gain.setValueAtTime(0.14, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.2);
      osc.start();
      osc.stop(ctx.currentTime + 0.2);
    } else if (type === 'undo') {
      osc.frequency.setValueAtTime(440, ctx.currentTime);
      osc.frequency.setValueAtTime(310, ctx.currentTime + 0.08);
      gain.gain.setValueAtTime(0.12, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
      osc.start();
      osc.stop(ctx.currentTime + 0.18);
    }
  } catch {
    // Ignore audio context blocks
  }
}

/**
 * Continuous Hands-Free Voice Address Controller.
 * Speak addresses naturally; say "next" between addresses or pause briefly.
 * Say "undo" or "delete last" to remove the last spoken stop.
 */
export class VoiceStopLoader {
  constructor({ onStopAdded, onUndoLast, onInterim, onStateChange, onError }) {
    this.onStopAdded = onStopAdded;
    this.onUndoLast = onUndoLast;
    this.onInterim = onInterim;
    this.onStateChange = onStateChange;
    this.onError = onError;

    this.active = false;
    this.recognition = null;
    this.restartTimer = null;
  }

  static isSupported() {
    return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  start() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      this.onError?.('Voice input is not supported in this browser. Use Chrome on Android.');
      return false;
    }

    if (this.active) return true;
    this.active = true;
    this._initRecognition(SpeechRec);
    this.onStateChange?.(true);
    return true;
  }

  stop() {
    this.active = false;
    clearTimeout(this.restartTimer);
    if (this.recognition) {
      try {
        this.recognition.onend = null;
        this.recognition.stop();
      } catch {
        // ignore
      }
      this.recognition = null;
    }
    this.onInterim?.('');
    this.onStateChange?.(false);
  }

  _initRecognition(SpeechRec) {
    const rec = new SpeechRec();
    rec.lang = 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const transcript = res[0]?.transcript || '';
        if (res.isFinal) {
          this._handleFinalUtterance(transcript);
        } else {
          interim += transcript;
        }
      }
      this.onInterim?.(interim.trim());
    };

    rec.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        this.active = false;
        this.onStateChange?.(false);
        this.onError?.('Microphone permission denied. Allow mic access in Chrome site settings.');
        return;
      }
      // 'no-speech' is normal when pausing between boxes while loading car — auto-restart cleanly!
    };

    rec.onend = () => {
      if (this.active) {
        clearTimeout(this.restartTimer);
        this.restartTimer = setTimeout(() => {
          if (this.active) this._initRecognition(SpeechRec);
        }, 180);
      }
    };

    this.recognition = rec;
    try {
      rec.start();
    } catch {
      // ignore rapid start race
    }
  }

  _handleFinalUtterance(transcript) {
    const clean = String(transcript || '').trim();
    if (!clean) return;

    // Check voice control commands
    if (/^(?:undo|delete\s+last|remove\s+last|cancel\s+last)$/i.test(clean)) {
      playFeedbackTone('undo');
      navigator.vibrate?.([35, 45, 35]);
      this.onUndoLast?.();
      return;
    }
    if (/^(?:stop\s+listening|done\s+listening)$/i.test(clean)) {
      this.stop();
      return;
    }

    // Split on spoken "next" or "next stop" so user can chain multiple stops in one breath
    const segments = clean
      .split(/\bnext(?:\s+stop)?\b/i)
      .map((s) => s.trim())
      .filter((s) => s.length >= 3);

    for (const seg of segments) {
      const parsed = parseVoiceOrRawLine(seg);
      if (parsed) {
        playFeedbackTone('add');
        navigator.vibrate?.(45);
        this.onStopAdded?.(parsed);
      }
    }
  }
}
