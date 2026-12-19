export class CameraFeed {
  constructor(videoEl) {
    this.video = videoEl;
    this.stream = null;
    this.active = false;
    this.zoom = 1;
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
    this.video.srcObject = null;
    this.video.style.display = 'none';
    this.active = false;
    this.setZoom(1);
  }

  setZoom(scale) {
    this.zoom = scale;
    this.video.style.transform = scale > 1.01 ? `scale(${scale.toFixed(2)})` : 'none';
  }
}
