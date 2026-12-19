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

  let best = 'black', bestCount = -1, second = 0, total = 0;
  for (const count of Object.values(votes)) total += count;
  for (const [color, count] of Object.entries(votes)) {
    if (count > bestCount) { second = Math.max(0, bestCount); best = color; bestCount = count; }
    else if (count > second) second = count;
  }
  // Confidence = share of torso samples voting for the winning color (0..1),
  // damped when the runner-up color is nearly as common (ambiguous shirt).
  let confidence = total > 0 ? bestCount / total : 0;
  if (total > 0 && second / total > 0.35) confidence *= 0.75;
  classifyShirtColor.lastConfidence = Math.round(confidence * 100) / 100;
  return best;
}

/** Detailed shirt classification: { color, confidence } */
export function classifyShirtColorDetailed(ctx, x, y, w, h) {
  const color = classifyShirtColor(ctx, x, y, w, h);
  return { color, confidence: classifyShirtColor.lastConfidence ?? 0 };
}


/**
 * Compute the source-video crop rectangle that `object-fit: cover` shows inside
 * a viewport of viewW x viewH CSS px. Returns pixel coords in the video frame.
 */
export function computeCoverCrop(videoW, videoH, viewW, viewH) {
  const vw = videoW > 0 ? videoW : 1;
  const vh = videoH > 0 ? videoH : 1;
  const cw = viewW > 0 ? viewW : vw;
  const ch = viewH > 0 ? viewH : vh;
  const scale = Math.max(cw / vw, ch / vh);
  const srcW = Math.min(vw, cw / scale);
  const srcH = Math.min(vh, ch / scale);
  return { srcX: (vw - srcW) / 2, srcY: (vh - srcH) / 2, srcW, srcH, scale };
}

/**
 * Map a point normalized to the FULL video frame (detector space, 0..1)
 * to normalized SCREEN space (0..1 of the displayed viewport), accounting for
 * object-fit: cover cropping and a centered CSS zoom (ADS / scope) scale.
 */
export function videoToScreenNorm(nx, ny, videoW, videoH, viewW, viewH, zoom = 1) {
  const vw = videoW > 0 ? videoW : 1;
  const vh = videoH > 0 ? videoH : 1;
  const crop = computeCoverCrop(vw, vh, viewW, viewH);
  const z = zoom > 0 ? zoom : 1;
  const ux = (nx * vw - crop.srcX) / crop.srcW; // unzoomed cover position
  const uy = (ny * vh - crop.srcY) / crop.srcH;
  return { x: 0.5 + (ux - 0.5) * z, y: 0.5 + (uy - 0.5) * z };
}

/** Inverse: normalized screen point -> normalized full-frame video point. */
export function screenToVideoNorm(sx, sy, videoW, videoH, viewW, viewH, zoom = 1) {
  const vw = videoW > 0 ? videoW : 1;
  const vh = videoH > 0 ? videoH : 1;
  const crop = computeCoverCrop(vw, vh, viewW, viewH);
  const z = zoom > 0 ? zoom : 1;
  const ux = 0.5 + (sx - 0.5) / z;
  const uy = 0.5 + (sy - 0.5) / z;
  return { x: (crop.srcX + ux * crop.srcW) / vw, y: (crop.srcY + uy * crop.srcH) / vh };
}

/** Map a detector-space box {x,y,w,h} to screen space. */
export function mapBoxToScreen(box, videoW, videoH, viewW, viewH, zoom = 1) {
  const a = videoToScreenNorm(box.x, box.y, videoW, videoH, viewW, viewH, zoom);
  const b = videoToScreenNorm(box.x + box.w, box.y + box.h, videoW, videoH, viewW, viewH, zoom);
  return { ...box, x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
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
    this.injectedSpace = 'video'; // 'video' (full frame) | 'screen' (already mapped)
    this.viewMapper = null; // () => ({ videoW, videoH, viewW, viewH, zoom })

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

  setTestDetections(list, space = 'screen') {
    this.injected = list;
    this.injectedSpace = space;
    if (list) this.detections = list;
  }

  setViewMapper(fn) {
    this.viewMapper = fn;
  }

  _view() {
    const v = this.viewMapper ? this.viewMapper() : null;
    return v || { videoW: 0, videoH: 0, viewW: 0, viewH: 0, zoom: 1 };
  }

  /** Detections mapped into normalized screen coordinates (what the player sees). */
  getScreenDetections() {
    if (this.injected && this.injectedSpace === 'screen') return this.detections;
    const v = this._view();
    if (!(v.videoW > 0 && v.videoH > 0 && v.viewW > 0 && v.viewH > 0)) return this.detections;
    return this.detections.map((d) => mapBoxToScreen(d, v.videoW, v.videoH, v.viewW, v.viewH, v.zoom || 1));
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
          const shirt = classifyShirtColorDetailed(this.ctx, bx, by, bw, bh);
          return {
            x: bx / cw,
            y: by / ch,
            w: bw / cw,
            h: bh / ch,
            score: p.score,
            shirtColor: shirt.color,
            shirtConfidence: shirt.confidence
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
    for (const d of this.getScreenDetections()) {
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
