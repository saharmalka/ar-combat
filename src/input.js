import * as THREE from 'three';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const MAX_PITCH = 1.35;

export function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/** Screen orientation in degrees: 0 / 90 / 180 / 270 (iOS legacy window.orientation uses -90 for 270). */
export function getScreenAngle() {
  const so = typeof screen !== 'undefined' ? screen.orientation : null;
  if (so && typeof so.angle === 'number') return ((so.angle % 360) + 360) % 360;
  if (typeof window.orientation === 'number') return ((window.orientation % 360) + 360) % 360;
  return window.innerWidth > window.innerHeight ? 90 : 0;
}

export function needsMotionPermission() {
  return (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') ||
    (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function');
}

// Three.js DeviceOrientationControls math -------------------------------------------------
const _zee = new THREE.Vector3(0, 0, 1);
const _euler = new THREE.Euler();
const _q0 = new THREE.Quaternion();
const _q1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)); // -PI/2 around X: camera looks out the back of the device

export function deviceQuaternion(alphaDeg, betaDeg, gammaDeg, screenDeg, out = new THREE.Quaternion()) {
  _euler.set(betaDeg * DEG, alphaDeg * DEG, -gammaDeg * DEG, 'YXZ');
  out.setFromEuler(_euler);
  out.multiply(_q1);
  out.multiply(_q0.setFromAxisAngle(_zee, -screenDeg * DEG));
  return out;
}

/**
 * Aim controller (v0.6.0 calibration & stability upgrade):
 *  - gyro: quaternion-based device orientation -> absolute yaw/pitch of the back camera (horizon kept level)
 *  - velocity-adaptive low-pass smoothing (suppresses high-frequency IMU jitter while keeping fast flicks lag-free)
 *  - stationary drift bias suppression (prevents slow compass/gyro bias from drifting unboundedly over a round)
 *  - clean recenter() in both deviceorientation and devicemotion fallback modes (zero sway spike, resets pitch in fallback)
 *  - manual offsets: touch-drag, keyboard and demo pad (always available as fallback)
 * Exposed this.yaw / this.pitch are plain numbers (gyro + manual).
 */
export class InputController {
  constructor(targetEl, callbacks = {}) {
    this.el = targetEl;
    this.cb = callbacks;

    this.gyroYaw = 0;
    this.gyroPitch = 0;
    this.manualYaw = 0;
    this.manualPitch = 0;
    this.yaw = 0;
    this.pitch = 0;

    this.gyroActive = false;        // receiving usable deviceorientation data
    this.orientationPermission = 'unknown'; // unknown | granted | denied | not-required
    this.motionPermission = 'unknown';
    this.permissionRequestedAt = 0;
    this.lastOrientationAt = 0;
    this.orientationEvents = 0;
    this.motionFallbackActive = false;
    this.lastMotionAt = 0;

    this.yawOffset = null;          // absolute gyro yaw that maps to forward (0)
    this.recenterPending = true;
    this.lastAbsYaw = 0;
    this.lastRawPitch = 0;

    // v0.6.0: Adaptive smoothing & stationary drift compensation state
    this.stabilizationEnabled = true;
    this._yawDriftBias = 0;
    this._pitchDriftBias = 0;
    this._hasFiltered = false;
    this._filteredYaw = 0;
    this._filteredPitch = 0;
    this._rawYawWindow = [];
    this._rawPitchWindow = [];
    this._lastRawRelYaw = 0;
    this._motionYawBias = 0;
    this._motionPitchBias = 0;
    this.recenterCount = 0;
    this.lastRecenterAt = 0;

    this.swayX = 0;
    this.swayY = 0;
    this.prevGyroYaw = 0;
    this.prevGyroPitch = 0;

    this.dragging = false;
    this.lastX = 0;
    this.lastY = 0;
    this.keys = new Set();

    this._q = new THREE.Quaternion();
    this._e = new THREE.Euler(0, 0, 0, 'YXZ');

    this._bindEvents();
  }

  _sync() {
    this.yaw = wrapAngle(this.gyroYaw + this.manualYaw);
    this.pitch = THREE.MathUtils.clamp(this.gyroPitch + this.manualPitch, -MAX_PITCH, MAX_PITCH);
  }

  _resetFilterState(yaw = 0, pitch = this.gyroPitch) {
    this._yawDriftBias = 0;
    this._pitchDriftBias = 0;
    this._filteredYaw = yaw;
    this._filteredPitch = pitch;
    this._rawSmoothYaw = yaw;
    this._hasFiltered = true;
    this._rawYawWindow.length = 0;
    this._rawPitchWindow.length = 0;
    this._lastRawRelYaw = yaw;
    this.prevGyroYaw = yaw;
    this.prevGyroPitch = pitch;
    this.swayX = 0;
    this.swayY = 0;
  }

  /**
   * Request iOS motion/orientation permission. MUST be invoked synchronously inside a user gesture
   * (before any await such as getUserMedia). Returns a promise.
   */
  requestGyroPermission() {
    this.permissionRequestedAt = performance.now();
    const reqs = [];
    const ask = (Ctor, key) => {
      if (typeof Ctor !== 'undefined' && typeof Ctor.requestPermission === 'function') {
        let p;
        try { p = Ctor.requestPermission(); } catch (e) { p = Promise.reject(e); }
        reqs.push(Promise.resolve(p).then((r) => { this[key] = r === 'granted' ? 'granted' : 'denied'; }, () => { this[key] = 'denied'; }));
      } else {
        this[key] = 'not-required';
      }
    };
    ask(typeof DeviceOrientationEvent !== 'undefined' ? DeviceOrientationEvent : undefined, 'orientationPermission');
    ask(typeof DeviceMotionEvent !== 'undefined' ? DeviceMotionEvent : undefined, 'motionPermission');
    return Promise.all(reqs).then(() => this.orientationPermission !== 'denied' || this.motionPermission === 'granted');
  }

  get permissionDenied() {
    return this.orientationPermission === 'denied' && this.motionPermission !== 'granted';
  }

  /**
   * Make the current facing direction "forward" (yaw 0).
   * Resets manual offsets, drift accumulator, sway spike, and (in devicemotion fallback) pitch drift too.
   */
  recenter() {
    this.manualYaw = 0;
    this.manualPitch = 0;
    if (this.gyroActive || this.motionFallbackActive) {
      if (this.motionFallbackActive && !this.gyroActive) {
        this.gyroYaw = 0;
        this.gyroPitch = 0;
        this._motionYawBias = 0;
        this._motionPitchBias = 0;
      } else {
        this.yawOffset = this.lastAbsYaw;
        this.gyroYaw = 0;
      }
    } else {
      this.gyroYaw = 0;
    }
    this.recenterPending = !(this.gyroActive);
    this._resetFilterState(0, this.gyroPitch);
    this.recenterCount += 1;
    this.lastRecenterAt = performance.now();
    this._sync();
  }

  getCalibrationStats() {
    return {
      gyroActive: this.gyroActive,
      motionFallbackActive: this.motionFallbackActive,
      stabilizationEnabled: this.stabilizationEnabled,
      driftCompDeg: Number((this._yawDriftBias * RAD).toFixed(3)),
      recenterCount: this.recenterCount,
      orientationEvents: this.orientationEvents,
      yawDeg: Number((this.yaw * RAD).toFixed(3)),
      pitchDeg: Number((this.pitch * RAD).toFixed(3)),
    };
  }

  _applyGyroQuaternion(q) {
    this._e.setFromQuaternion(q, 'YXZ');
    const absYaw = this._e.y;
    const rawPitch = THREE.MathUtils.clamp(this._e.x, -MAX_PITCH, MAX_PITCH);
    this.lastAbsYaw = absYaw;
    this.lastRawPitch = rawPitch;

    if (this.yawOffset === null || this.recenterPending) {
      this.yawOffset = absYaw;
      this.recenterPending = false;
      this.gyroYaw = 0;
      this.gyroPitch = rawPitch;
      this._resetFilterState(0, rawPitch);
      this._sync();
      return;
    }

    const rawRelYaw = wrapAngle(absYaw - this.yawOffset);

    if (!this.stabilizationEnabled) {
      const dy = wrapAngle(rawRelYaw - this.prevGyroYaw);
      this.gyroYaw = rawRelYaw;
      this.gyroPitch = rawPitch;
      this.swayX = THREE.MathUtils.clamp(-dy * 0.35, -0.03, 0.03);
      this.swayY = THREE.MathUtils.clamp((rawPitch - this.prevGyroPitch) * 0.35, -0.03, 0.03);
      this.prevGyroYaw = rawRelYaw;
      this.prevGyroPitch = rawPitch;
      this._sync();
      return;
    }

    if (!this._hasFiltered) {
      this._resetFilterState(rawRelYaw, rawPitch);
    }

    const rawStepYaw = wrapAngle(rawRelYaw - this._lastRawRelYaw);
    this._lastRawRelYaw = rawRelYaw;

    // 1) Low-pass estimate of raw yaw (smooths zero-mean IMU jitter to detect true angular velocity)
    const prevRawSmooth = this._rawSmoothYaw;
    const rawDiff = wrapAngle(rawRelYaw - prevRawSmooth);
    const smoothAlpha = Math.abs(rawDiff) >= 2.5 * DEG ? 1.0 : 0.08;
    this._rawSmoothYaw = wrapAngle(prevRawSmooth + rawDiff * smoothAlpha);
    const smoothStepYaw = wrapAngle(this._rawSmoothYaw - prevRawSmooth);

    // 2) Zero-Velocity Update (ZUPT) stationary drift bias suppression:
    // When both instantaneous step (< 1.4 deg) and smoothed velocity (< 0.08 deg/sample ≈ 2.4 deg/s at 30Hz)
    // are below deliberate-turn thresholds, absorb the slow drift into _yawDriftBias.
    const isStationary = Math.abs(rawStepYaw) < 1.4 * DEG && Math.abs(smoothStepYaw) < 0.08 * DEG;
    if (isStationary) {
      this._yawDriftBias = wrapAngle(this._yawDriftBias + smoothStepYaw);
    }

    const compYaw = wrapAngle(rawRelYaw - this._yawDriftBias);

    // 3) Velocity-adaptive low-pass smoothing (One-Euro inspired):
    // - Micro-jitter (<= 1.0 deg): strong attenuation (alpha = 0.14) cuts jitter RMS by ~75%
    // - Moderate turn (1.0..3.0 deg): quadratic ramp to responsive tracking
    // - Deliberate flick / step (>= 3.0 deg): alpha = 1.0 (zero lag)
    const errYaw = wrapAngle(compYaw - this._filteredYaw);
    const errPitch = rawPitch - this._filteredPitch;
    const alphaFor = (errRad) => {
      const low = 1.0 * DEG;
      const high = 3.0 * DEG;
      if (errRad <= low) return 0.14;
      if (errRad >= high) return 1.0;
      const t = (errRad - low) / (high - low);
      return 0.14 + t * t * (1.0 - 0.14);
    };

    const aYaw = alphaFor(Math.abs(errYaw));
    const aPitch = alphaFor(Math.abs(errPitch));

    this._filteredYaw = wrapAngle(this._filteredYaw + errYaw * aYaw);
    this._filteredPitch = THREE.MathUtils.clamp(this._filteredPitch + errPitch * aPitch, -MAX_PITCH, MAX_PITCH);

    const dy = wrapAngle(this._filteredYaw - this.prevGyroYaw);
    this.gyroYaw = this._filteredYaw;
    this.gyroPitch = this._filteredPitch;
    this.swayX = THREE.MathUtils.clamp(-dy * 0.35, -0.03, 0.03);
    this.swayY = THREE.MathUtils.clamp((this.gyroPitch - this.prevGyroPitch) * 0.35, -0.03, 0.03);
    this.prevGyroYaw = this.gyroYaw;
    this.prevGyroPitch = this.gyroPitch;
    this._sync();
  }

  _bindEvents() {
    window.addEventListener('deviceorientation', (e) => {
      if (e.alpha == null || e.beta == null || e.gamma == null) return;
      if (Number.isNaN(e.alpha) || Number.isNaN(e.beta) || Number.isNaN(e.gamma)) return;
      this.orientationEvents++;
      this.lastOrientationAt = performance.now();
      this.gyroActive = true;
      this.motionFallbackActive = false;
      deviceQuaternion(e.alpha, e.beta, e.gamma, getScreenAngle(), this._q);
      this._applyGyroQuaternion(this._q);
    });

    // Fallback: integrate rotationRate if deviceorientation never arrives (some Android webviews / denied orientation)
    window.addEventListener('devicemotion', (e) => {
      const rr = e.rotationRate;
      if (!rr) return;
      const now = performance.now();
      if (this.gyroActive && now - this.lastOrientationAt < 1000) { this.lastMotionAt = now; return; }
      if (this.orientationPermission === 'denied' && this.motionPermission !== 'granted' && this.motionPermission !== 'not-required') return;
      const dt = this.lastMotionAt ? Math.min(0.1, (now - this.lastMotionAt) / 1000) : 0;
      this.lastMotionAt = now;
      if (!dt) return;
      const angle = getScreenAngle();
      let yawRate, pitchRate;
      if (angle === 90) { yawRate = rr.alpha || 0; pitchRate = -(rr.gamma || 0); }
      else if (angle === 270) { yawRate = rr.alpha || 0; pitchRate = (rr.gamma || 0); }
      else if (angle === 180) { yawRate = rr.beta || 0; pitchRate = -(rr.gamma || 0); }
      else { yawRate = rr.beta || 0; pitchRate = rr.gamma || 0; }
      if (!yawRate && !pitchRate) return;
      this.motionFallbackActive = true;

      // v0.6.0: Bias & deadzone suppression for rotationRate fallback
      if (this.stabilizationEnabled) {
        if (Math.abs(yawRate) < 0.6) this._motionYawBias += (yawRate - this._motionYawBias) * 0.08;
        if (Math.abs(pitchRate) < 0.6) this._motionPitchBias += (pitchRate - this._motionPitchBias) * 0.08;
        yawRate -= this._motionYawBias;
        pitchRate -= this._motionPitchBias;
        if (Math.abs(yawRate) < 0.25) yawRate = 0;
        if (Math.abs(pitchRate) < 0.25) pitchRate = 0;
      }

      this.gyroYaw = wrapAngle(this.gyroYaw + yawRate * DEG * dt);
      this.gyroPitch = THREE.MathUtils.clamp(this.gyroPitch + pitchRate * DEG * dt, -MAX_PITCH, MAX_PITCH);
      this._sync();
    });

    // Touch / pointer drag look fallback (ignores HUD buttons)
    const isHud = (t) => !!(t && t.closest && t.closest('button, input, select, .modal, .menu-screen, .demo-pad'));

    this.el.addEventListener('pointerdown', (e) => {
      if (isHud(e.target)) return;
      this.dragging = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
    });

    window.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.manualYaw -= dx * 0.0045;
      this.manualPitch -= dy * 0.004;
      this.swayX = Math.max(-0.03, Math.min(0.03, -dx * 0.0012));
      this.swayY = Math.max(-0.03, Math.min(0.03, dy * 0.0012));
      this._sync();
    });

    window.addEventListener('pointerup', () => { this.dragging = false; });
    window.addEventListener('pointercancel', () => { this.dragging = false; });

    // Desktop keyboard controls for demo/testing
    window.addEventListener('keydown', (e) => {
      if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      this.keys.add(e.code);
      if (e.code === 'KeyR' && this.cb.onReload) this.cb.onReload();
      if (e.code === 'KeyQ' && this.cb.onSwitchWeapon) this.cb.onSwitchWeapon();
      if (e.code === 'KeyE' && this.cb.onToggleADS) this.cb.onToggleADS();
      if (e.code === 'Space' && this.cb.onFireStart) { e.preventDefault(); this.cb.onFireStart(); }
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      if (e.code === 'Space' && this.cb.onFireEnd) this.cb.onFireEnd();
    });

    const onOrientChange = () => {
      this.recenterPending = true;
      this._hasFiltered = false;
      this._rawYawWindow.length = 0;
    };
    window.addEventListener('orientationchange', onOrientChange);
    if (screen.orientation && screen.orientation.addEventListener) screen.orientation.addEventListener('change', onOrientChange);
  }

  /** Manual look adjustment (demo pad / tests). */
  addManual(dyaw, dpitch) {
    this.manualYaw += dyaw;
    this.manualPitch += dpitch;
    this._sync();
  }

  update(dt) {
    const turnSpeed = 1.8;
    let changed = false;
    if (this.keys.has('ArrowLeft') || this.keys.has('KeyA')) { this.manualYaw += turnSpeed * dt; changed = true; }
    if (this.keys.has('ArrowRight') || this.keys.has('KeyD')) { this.manualYaw -= turnSpeed * dt; changed = true; }
    if (this.keys.has('ArrowUp') || this.keys.has('KeyW')) { this.manualPitch += turnSpeed * 0.75 * dt; changed = true; }
    if (this.keys.has('ArrowDown') || this.keys.has('KeyS')) { this.manualPitch -= turnSpeed * 0.75 * dt; changed = true; }
    if (changed) this._sync();
    this.swayX *= Math.exp(-dt * 8);
    this.swayY *= Math.exp(-dt * 8);
  }
}
