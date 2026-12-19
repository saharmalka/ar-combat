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
    this.desiredZoom = 1;
    this.confirmedHwZoom = 1;
    this.hardwareZoom = 1; // alias kept synced with confirmedHwZoom
    this.digitalZoom = 1;
    this.hardwareZoomRange = null; // { min, max, step } if MediaStreamTrack supports optical/hardware zoom
    this._hwZoomInFlight = false;
    this._pendingHwZoom = null;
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
    this.confirmedHwZoom = 1;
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
        if (typeof track.getSettings === 'function') {
          const s = track.getSettings();
          if (s && typeof s.zoom === 'number' && s.zoom >= caps.zoom.min && s.zoom > 0) {
            this.confirmedHwZoom = s.zoom;
            this.hardwareZoom = s.zoom;
          }
        }
      }
    } catch {}
  }

  _applyDigitalCompensation() {
    const hw = this.confirmedHwZoom > 0 ? this.confirmedHwZoom : 1;
    this.hardwareZoom = hw;
    this.digitalZoom = Math.max(1, this.desiredZoom / hw);
    this.video.style.transformOrigin = 'center center';
    this.video.style.transform = this.digitalZoom > 1.005 ? `scale(${this.digitalZoom.toFixed(3)})` : 'none';
  }

  async _drainHwZoomQueue(reqId) {
    if (this._hwZoomInFlight) return;
    this._hwZoomInFlight = true;
    try {
      while (this._pendingHwZoom !== null) {
        if (reqId !== this._reqId || !this.active || !this.stream || !this.hardwareZoomRange) {
          this._pendingHwZoom = null;
          break;
        }
        const track = this.stream.getVideoTracks && this.stream.getVideoTracks()[0];
        if (!track || typeof track.applyConstraints !== 'function') {
          this._pendingHwZoom = null;
          break;
        }
        const targetHw = this._pendingHwZoom;
        this._pendingHwZoom = null;
        try {
          await track.applyConstraints({ advanced: [{ zoom: targetHw }] });
          if (reqId !== this._reqId || !this.active || !this.stream) break;
          let confirmed = targetHw;
          if (typeof track.getSettings === 'function') {
            try {
              const s = track.getSettings();
              if (s && typeof s.zoom === 'number' && s.zoom > 0) confirmed = s.zoom;
            } catch {}
          }
          this.confirmedHwZoom = confirmed;
          this._applyDigitalCompensation();
        } catch {
          if (reqId !== this._reqId || !this.active) break;
          // Hardware zoom failed: keep confirmedHwZoom unchanged and ensure CSS compensates fully.
          this._applyDigitalCompensation();
        }
      }
    } finally {
      this._hwZoomInFlight = false;
    }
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
    this._reqId += 1; // cancel any pending getUserMedia and invalidate in-flight applyConstraints
    if (this.stream) {
      this._stopTracks(this.stream);
      this.stream = null;
    }
    this.hardwareZoomRange = null;
    this.desiredZoom = 1;
    this.confirmedHwZoom = 1;
    this.hardwareZoom = 1;
    this.digitalZoom = 1;
    this._pendingHwZoom = null;
    this._hwZoomInFlight = false;
    this.video.srcObject = null;
    this.video.style.display = 'none';
    this.active = false;
    this.setZoom(1);
  }

  /**
   * Apply zoom factor (1.0..4.0).
   * - Immediately compensates via CSS digital zoom against currently CONFIRMED hardware zoom
   *   so confirmedHwZoom * digitalZoom === desiredZoom at every instant (zero transition mismatch).
   * - Serializes async hardware applyConstraints() calls and coalesces rapid updates.
   */
  setZoom(scale) {
    const clamped = Math.max(1, Math.min(4, Number(scale) || 1));
    this.desiredZoom = clamped;
    this.zoom = clamped;

    // Immediately match desired total zoom using currently confirmed hardware zoom
    this._applyDigitalCompensation();

    if (this.active && this.stream && this.hardwareZoomRange) {
      const { min, max } = this.hardwareZoomRange;
      const targetHw = Math.max(min, Math.min(max, clamped));
      if (Math.abs(targetHw - this.confirmedHwZoom) > 0.005 || this._hwZoomInFlight) {
        this._pendingHwZoom = targetHw;
        this._drainHwZoomQueue(this._reqId);
      }
    }
  }
}
