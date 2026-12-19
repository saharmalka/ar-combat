/**
 * WebXR AR Surface Anchoring Controller (v0.6.0)
 * - Detects navigator.xr immersive-ar support (Android Chrome / ARCore, etc.)
 * - Manages hit-test surface detection and persistent virtual object anchoring
 * - Gracefully falls back to existing gyroscope AR mode on unsupported devices (e.g. iPhone Safari, desktop)
 */
export class WebXRController {
  constructor() {
    this.supported = false;
    this.checked = false;
    this.active = false;
    this.session = null;
    this.refSpace = null;
    this.viewerSpace = null;
    this.hitTestSource = null;
    this.surfaceDetected = false;
    this.lastHitPose = null; // { position: {x,y,z}, orientation: {x,y,z,w} }
    this._lastHitResult = null;
    this.anchors = [];
    this.lastError = null;
    this._onSurfacePose = null;
    this._onEnd = null;
    this._rafId = 0;
    this._nextAnchorId = 1;
  }

  async checkSupport() {
    this.checked = true;
    try {
      if (typeof navigator === 'undefined' || !navigator.xr || typeof navigator.xr.isSessionSupported !== 'function') {
        this.supported = false;
        return false;
      }
      this.supported = !!(await navigator.xr.isSessionSupported('immersive-ar'));
      return this.supported;
    } catch {
      this.supported = false;
      return false;
    }
  }

  async startSession({ renderer = null, domOverlayRoot = null, onSurfacePose = null, onEnd = null } = {}) {
    this.lastError = null;
    if (!this.checked) await this.checkSupport();
    if (!this.supported || !navigator.xr || typeof navigator.xr.requestSession !== 'function') {
      this.lastError = 'unsupported';
      return false;
    }
    if (this.active && this.session) return true;

    this._onSurfacePose = onSurfacePose;
    this._onEnd = onEnd;

    const opts = {
      requiredFeatures: ['local'],
      optionalFeatures: ['hit-test', 'anchors'],
    };
    if (domOverlayRoot) {
      opts.optionalFeatures.push('dom-overlay');
      opts.domOverlay = { root: domOverlayRoot };
    }

    try {
      const session = await navigator.xr.requestSession('immersive-ar', opts);
      this.session = session;
      this.active = true;
      this.surfaceDetected = false;
      this.lastHitPose = null;
      this._lastHitResult = null;

      session.addEventListener('end', () => this._handleSessionEnd());

      if (renderer && renderer.xr && typeof renderer.xr.setSession === 'function') {
        try {
          renderer.xr.enabled = true;
          await renderer.xr.setSession(session);
        } catch {
          // Non-fatal in headless / mock XR environments without WebGL XR binding
        }
      }

      this.refSpace = await session.requestReferenceSpace('local').catch(() => session.requestReferenceSpace('viewer'));
      this.viewerSpace = await session.requestReferenceSpace('viewer').catch(() => this.refSpace);
      if (typeof session.requestHitTestSource === 'function' && this.viewerSpace) {
        this.hitTestSource = await session.requestHitTestSource({ space: this.viewerSpace }).catch(() => null);
      }

      if (typeof session.requestAnimationFrame === 'function') {
        const onFrame = (time, frame) => {
          if (!this.active || this.session !== session) return;
          this.processXRFrame(frame);
          this._rafId = session.requestAnimationFrame(onFrame);
        };
        this._rafId = session.requestAnimationFrame(onFrame);
      }

      return true;
    } catch (err) {
      this.lastError = err?.name || err?.message || 'session-failed';
      this._handleSessionEnd();
      return false;
    }
  }

  processXRFrame(frame) {
    if (!this.active || !frame || !this.hitTestSource || !this.refSpace) return null;
    try {
      const results = frame.getHitTestResults(this.hitTestSource);
      if (results && results.length > 0) {
        const hit = results[0];
        const pose = hit.getPose(this.refSpace);
        if (pose && pose.transform) {
          const p = pose.transform.position;
          const o = pose.transform.orientation;
          this.lastHitPose = {
            position: { x: p.x, y: p.y, z: p.z },
            orientation: { x: o.x, y: o.y, z: o.z, w: o.w },
          };
          this._lastHitResult = hit;
          this.surfaceDetected = true;
          if (this._onSurfacePose) this._onSurfacePose(this.lastHitPose);
          return this.lastHitPose;
        }
      }
      this.surfaceDetected = false;
      return null;
    } catch {
      return null;
    }
  }

  async placeAnchor() {
    if (!this.active || !this.lastHitPose) return null;
    let nativeAnchor = null;
    if (this._lastHitResult && typeof this._lastHitResult.createAnchor === 'function') {
      try {
        nativeAnchor = await this._lastHitResult.createAnchor();
      } catch {
        nativeAnchor = null;
      }
    }
    const anchor = {
      id: 'xr_anchor_' + (this._nextAnchorId++),
      position: { ...this.lastHitPose.position },
      orientation: { ...this.lastHitPose.orientation },
      native: !!nativeAnchor,
      createdAt: Date.now(),
    };
    this.anchors.push(anchor);
    return anchor;
  }

  clearAnchors() {
    this.anchors = [];
  }

  async stopSession() {
    const sess = this.session;
    if (sess) {
      try { await sess.end(); } catch {}
    }
    this._handleSessionEnd();
  }

  _handleSessionEnd() {
    const wasActive = this.active;
    if (this.hitTestSource && typeof this.hitTestSource.cancel === 'function') {
      try { this.hitTestSource.cancel(); } catch {}
    }
    this.hitTestSource = null;
    this.refSpace = null;
    this.viewerSpace = null;
    this.session = null;
    this.active = false;
    this.surfaceDetected = false;
    this.lastHitPose = null;
    this._lastHitResult = null;
    if (wasActive && this._onEnd) {
      try { this._onEnd(); } catch {}
    }
  }

  getStatus() {
    return {
      supported: this.supported,
      checked: this.checked,
      active: this.active,
      surfaceDetected: this.surfaceDetected,
      anchorCount: this.anchors.length,
      trackingMode: this.active ? 'webxr' : 'gyro',
      lastError: this.lastError,
    };
  }
}
