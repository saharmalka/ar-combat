/**
 * WebXR AR Surface Anchoring Controller (v0.6.0)
 * - Detects navigator.xr immersive-ar support (Android Chrome / ARCore, etc.)
 * - Manages hit-test surface detection and persistent virtual object anchoring
 * - Monotonic _sessionReqId cancels in-flight requestSession() calls on exit/round-end/new-round
 *   and immediately ends late-resolving sessions so they never open over Menu or Results.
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
    // Monotonic request generation: every startSession() and every stopSession() bumps it.
    this._sessionReqId = 0;
  }

  cancelPending() {
    this._sessionReqId += 1;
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

  async _closeLateSession(session, hitTestSource = null) {
    if (hitTestSource && typeof hitTestSource.cancel === 'function') {
      try { hitTestSource.cancel(); } catch {}
    }
    if (session && typeof session.end === 'function') {
      try { await session.end(); } catch {}
    }
  }

  async startSession({ renderer = null, domOverlayRoot = null, onSurfacePose = null, onEnd = null } = {}) {
    this.lastError = null;
    if (this.active && this.session) return true;

    this._sessionReqId += 1;
    const reqId = this._sessionReqId;

    if (!this.checked) await this.checkSupport();
    if (reqId !== this._sessionReqId) return 'cancelled';

    if (!this.supported || !navigator.xr || typeof navigator.xr.requestSession !== 'function') {
      this.lastError = 'unsupported';
      return false;
    }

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

    let session = null;
    let hitTestSource = null;
    try {
      session = await navigator.xr.requestSession('immersive-ar', opts);
      if (reqId !== this._sessionReqId) {
        // Cancelled / superseded while requestSession() was pending: close late session immediately.
        await this._closeLateSession(session);
        return 'cancelled';
      }

      if (renderer && renderer.xr && typeof renderer.xr.setSession === 'function') {
        try {
          renderer.xr.enabled = true;
          await renderer.xr.setSession(session);
        } catch {
          // Non-fatal in headless / mock XR environments without WebGL XR binding
        }
        if (reqId !== this._sessionReqId) {
          await this._closeLateSession(session);
          return 'cancelled';
        }
      }

      const refSpace = await session.requestReferenceSpace('local').catch(() => session.requestReferenceSpace('viewer'));
      if (reqId !== this._sessionReqId) {
        await this._closeLateSession(session);
        return 'cancelled';
      }

      const viewerSpace = await session.requestReferenceSpace('viewer').catch(() => refSpace);
      if (reqId !== this._sessionReqId) {
        await this._closeLateSession(session);
        return 'cancelled';
      }

      if (typeof session.requestHitTestSource === 'function' && viewerSpace) {
        hitTestSource = await session.requestHitTestSource({ space: viewerSpace }).catch(() => null);
        if (reqId !== this._sessionReqId) {
          await this._closeLateSession(session, hitTestSource);
          return 'cancelled';
        }
      }

      this.session = session;
      this.refSpace = refSpace;
      this.viewerSpace = viewerSpace;
      this.hitTestSource = hitTestSource;
      this.active = true;
      this.surfaceDetected = false;
      this.lastHitPose = null;
      this._lastHitResult = null;

      session.addEventListener('end', () => {
        if (this.session === session) this._handleSessionEnd();
      });

      if (typeof session.requestAnimationFrame === 'function') {
        const onFrame = (time, frame) => {
          if (!this.active || this.session !== session || reqId !== this._sessionReqId) return;
          this.processXRFrame(frame);
          this._rafId = session.requestAnimationFrame(onFrame);
        };
        this._rafId = session.requestAnimationFrame(onFrame);
      }

      return true;
    } catch (err) {
      if (reqId !== this._sessionReqId) {
        await this._closeLateSession(session, hitTestSource);
        return 'cancelled';
      }
      await this._closeLateSession(session, hitTestSource);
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
    // Always bump _sessionReqId even when not yet active so any pending requestSession() is cancelled.
    this._sessionReqId += 1;
    const sess = this.session;
    this.session = null;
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
