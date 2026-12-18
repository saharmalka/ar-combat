// On-device AI person detection using TF.js + COCO-SSD (lite_mobilenet_v2)
// Runs on a throttled offscreen canvas (~5-6 FPS) so 3D rendering stays at 60fps.

function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0.0001) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  return [h, s, max];
}

export function classifyShirtColor(ctx, x, y, w, h) {
  // Sample torso region (center 40% width, 25%..65% height of person bbox)
  const sx = Math.max(0, Math.floor(x + w * 0.3));
  const sy = Math.max(0, Math.floor(y + h * 0.25));
  const sw = Math.max(4, Math.floor(w * 0.4));
  const sh = Math.max(4, Math.floor(h * 0.4));
  const cw = ctx.canvas.width, ch = ctx.canvas.height;
  const rx = Math.min(cw - 1, sx);
  const ry = Math.min(ch - 1, sy);
  const rw = Math.max(1, Math.min(cw - rx, sw));
  const rh = Math.max(1, Math.min(ch - ry, sh));

  let data;
  try {
    data = ctx.getImageData(rx, ry, rw, rh).data;
  } catch {
    return 'black';
  }

  const votes = { red: 0, blue: 0, green: 0, yellow: 0, black: 0, white: 0 };
  for (let i = 0; i < data.length; i += 16) {
    const [hue, sat, val] = rgbToHsv(data[i], data[i + 1], data[i + 2]);
    if (val < 0.24) { votes.black++; continue; }
    if (sat < 0.22 && val > 0.68) { votes.white++; continue; }
    if (sat < 0.2) { votes[val < 0.48 ? 'black' : 'white']++; continue; }
    if (hue < 24 || hue >= 332) votes.red++;
    else if (hue >= 24 && hue < 72) votes.yellow++;
    else if (hue >= 72 && hue < 168) votes.green++;
    else if (hue >= 168 && hue < 268) votes.blue++;
    else votes.red++;
  }

  let best = 'black', bestCount = -1;
  for (const [color, count] of Object.entries(votes)) {
    if (count > bestCount) { best = color; bestCount = count; }
  }
  return best;
}

export class PersonDetector {
  constructor(onStatus) {
    this.onStatus = onStatus || (() => {});
    this.model = null;
    this.status = 'idle'; // idle | loading | ready | unavailable
    this.busy = false;
    this.lastRun = 0;
    this.intervalMs = 175; // ~5.7 FPS
    this.detections = []; // [{ x, y, w, h, score, shirtColor }] normalized 0..1
    this.injected = null; // optional test override

    this.canvas = document.createElement('canvas');
    this.canvas.width = 288;
    this.canvas.height = 162;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
  }

  async init() {
    if (this.status === 'loading' || this.status === 'ready') return;
    this.status = 'loading';
    this.onStatus('loading', 'טוען זיהוי AI...');
    try {
      const [tf, cocoSsd] = await Promise.all([
        import('@tensorflow/tfjs'),
        import('@tensorflow-models/coco-ssd')
      ]);
      await tf.ready();
      this.model = await cocoSsd.load({ base: 'lite_mobilenet_v2' });
      this.status = 'ready';
      this.onStatus('ready', 'זיהוי AI פעיל');
    } catch {
      this.status = 'unavailable';
      this.onStatus('unavailable', 'זיהוי AI לא זמין');
    }
  }

  setTestDetections(list) {
    this.injected = list;
    if (list) this.detections = list;
  }

  async tick(videoEl, now) {
    if (this.injected) {
      this.detections = this.injected;
      return this.detections;
    }
    if (!this.model || this.busy || !videoEl || videoEl.readyState < 2) return this.detections;
    if (now - this.lastRun < this.intervalMs) return this.detections;

    this.busy = true;
    this.lastRun = now;
    try {
      const cw = this.canvas.width;
      const ch = this.canvas.height;
      this.ctx.drawImage(videoEl, 0, 0, cw, ch);
      const preds = await this.model.detect(this.canvas, 6, 0.42);
      this.detections = preds
        .filter((p) => p.class === 'person')
        .map((p) => {
          const [bx, by, bw, bh] = p.bbox;
          const shirtColor = classifyShirtColor(this.ctx, bx, by, bw, bh);
          return {
            x: bx / cw,
            y: by / ch,
            w: bw / cw,
            h: bh / ch,
            score: p.score,
            shirtColor
          };
        });
    } catch {
      // keep previous detections on transient frame error
    } finally {
      this.busy = false;
    }
    return this.detections;
  }

  // Returns the detected person overlapping the center crosshair (0.5, 0.5) with generous tolerance
  getCrosshairTarget() {
    const tol = 0.065;
    let best = null;
    let bestDist = Infinity;
    for (const d of this.detections) {
      const insideX = 0.5 >= d.x - tol && 0.5 <= d.x + d.w + tol;
      const insideY = 0.5 >= d.y - tol && 0.5 <= d.y + d.h + tol;
      if (!insideX || !insideY) continue;
      const cx = d.x + d.w * 0.5;
      const cy = d.y + d.h * 0.5;
      const dist = Math.hypot(cx - 0.5, cy - 0.5);
      if (dist < bestDist) {
        best = d;
        bestDist = dist;
      }
    }
    return best;
  }
}
