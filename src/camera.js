import { computeCoverCrop } from './aiDetector.js';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

/**
 * Compute the exact Three.js vertical FOV (degrees) that matches a camera video feed
 * with native vertical FOV `baseVFovDeg` displayed via `object-fit: cover` inside
 * `viewW x viewH` at effective zoom factor `zoom`.
 */
export function computeAlignedFov(baseVFovDeg, zoom = 1, videoW = 1280, videoH = 720, viewW = 1280, viewH = 720) {
  const z = Math.max(1, Number(zoom) || 1);
  const vw = videoW > 0 ? videoW : 1280;
  const vh = videoH > 0 ? videoH : 720;
  const crop = computeCoverCrop(vw, vh, viewW > 0 ? viewW : vw, viewH > 0 ? viewH : vh);
  const visibleHeightFrac = Math.max(0.1, Math.min(1, crop.srcH / vh));
  const halfTan = (Math.tan((baseVFovDeg * DEG) / 2) * visibleHeightFrac) / z;
  const fovDeg = 2 * Math.atan(halfTan) * RAD;
  return Math.max(8, Math.min(110, fovDeg));
}

export class CameraFeed {
  constructor(videoEl) {
    this.video = videoEl;
    this.stream = null;
    this.active = false;
    this.zoom = 1;
    this.hardwareZoom = 1;
    this.digitalZoom = 1;
    this.hardwareZoomRange = null; // { min, max, step } if MediaStreamTrack supports optical/hardware zoom
    this.lastError = null; // null | 'demo' | 'denied' | 'unavailable'
    // v0.5.0 review fix: monotonic request generation. Every start() and every stop()
    // (exit to menu, round end, new round) bumps it, invalidating in-flight getUserMedia calls.
    this._reqId = 0;
  }

  /** Invalidate any in-flight camera request without touching the current stream. */
  cancelPending() {
    this._reqId += 1;
  }

  _stopTracks(stream) {
    if (!stream) return;
    try {
      for (const t of stream.getTracks()) { try { t.stop(); } catch {} }
    } catch {}
  }

  _detectTrackCapabilities(stream) {
    this.hardwareZoomRange = null;
    this.hardwareZoom = 1;
    if (!stream) return;
    try {
      const track = stream.getVideoTracks && stream.getVideoTracks()[0];
      if (!track || typeof track.getCapabilities !== 'function') return;
      const caps = track.getCapabilities();
      if (caps && caps.zoom && typeof caps.zoom.min === 'number' && typeof caps.zoom.max === 'number' && caps.zoom.max > caps.zoom.min) {
        this.hardwareZoomRange = {
          min: caps.zoom.min,
          max: caps.zoom.max,
          step: caps.zoom.step || 0.1,
        };
      }
    } catch {}
  }

  getVideoDimensions() {
    const w = this.video && this.video.videoWidth > 0 ? this.video.videoWidth : 1280;
    const h = this.video && this.video.videoHeight > 0 ? this.video.videoHeight : 720;
    return { videoW: w, videoH: h };
  }

  async start(forceDemo = false) {
    this.stop(); // also bumps _reqId
    const reqId = this._reqId;
    if (forceDemo) {
      this.active = false;
      this.lastError = 'demo';
      this.video.style.display = 'none';
      return false;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.active = false;
      this.lastError = 'unavailable';
      this.video.style.display = 'none';
      return false;
    }
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 }
        },
        audio: false
      });
      if (reqId !== this._reqId) {
        // Superseded / cancelled while waiting: release the late stream immediately.
        this._stopTracks(stream);
        return 'cancelled';
      }
      this.stream = stream;
      this._detectTrackCapabilities(stream);
      this.video.srcObject = stream;
      this.video.setAttribute('playsinline', 'true');
      this.video.muted = true;
      await this.video.play();
      if (reqId !== this._reqId) {
        this._stopTracks(stream);
        if (this.stream === stream) {
          this.stream = null;
          this.video.srcObject = null;
          this.video.style.display = 'none';
          this.active = false;
        }
        return 'cancelled';
      }
      this.video.style.display = 'block';
      this.active = true;
      this.lastError = null;
      return true;
    } catch (err) {
      if (reqId !== this._reqId) {
        // Cancelled request: never report a stale denial.
        this._stopTracks(stream);
        if (this.stream === stream && stream) {
          this.stream = null;
          this.video.srcObject = null;
        }
        return 'cancelled';
      }
      this.active = false;
      const name = err?.name || '';
      const msg = String(err?.message || '').toLowerCase();
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError' || msg.includes('denied') || msg.includes('permission')) {
        this.lastError = 'denied';
      } else {
        this.lastError = 'unavailable';
      }
      this.video.style.display = 'none';
      return false;
    }
  }

  stop() {
    this._reqId += 1; // cancel any pending getUserMedia (initial start or retry)
    if (this.stream) {
      this._stopTracks(this.stream);
      this.stream = null;
    }
    this.hardwareZoomRange = null;
    this.hardwareZoom = 1;
    this.digitalZoom = 1;
    this.video.srcObject = null;
    this.video.style.display = 'none';
    this.active = false;
    this.setZoom(1);
  }

  /**
   * Apply zoom factor (1.0..4.0). Uses hardware MediaStreamTrack zoom when supported,
   * with seamless centered CSS digital zoom for the remainder (or full zoom when unsupported).
   */
  setZoom(scale) {
    const clamped = Math.max(1, Math.min(4, Number(scale) || 1));
    this.zoom = clamped;

    let hw = 1;
    if (this.active && this.stream && this.hardwareZoomRange) {
      const track = this.stream.getVideoTracks && this.stream.getVideoTracks()[0];
      if (track && typeof track.applyConstraints === 'function') {
        const { min, max } = this.hardwareZoomRange;
        hw = Math.max(min, Math.min(max, clamped));
        const reqId = this._reqId;
        track.applyConstraints({ advanced: [{ zoom: hw }] }).catch(() => {
          // If hardware constraint fails mid-stream, fall back to full CSS digital zoom
          if (reqId === this._reqId) {
            this.hardwareZoom = 1;
            this.digitalZoom = this.zoom;
            this.video.style.transformOrigin = 'center center';
            this.video.style.transform = this.zoom > 1.005 ? `scale(${this.zoom.toFixed(3)})` : 'none';
          }
        });
      }
    }
    this.hardwareZoom = hw;
    this.digitalZoom = clamped / hw;
    this.video.style.transformOrigin = 'center center';
    this.video.style.transform = this.digitalZoom > 1.005 ? `scale(${this.digitalZoom.toFixed(3)})` : 'none';
  }
}
