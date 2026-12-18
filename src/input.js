export class InputController {
  constructor(targetEl, callbacks = {}) {
    this.el = targetEl;
    this.cb = callbacks;
    this.yaw = 0;
    this.pitch = 0;
    this.gyroEnabled = false;
    this.gyroBaseAlpha = null;
    this.gyroBaseBeta = null;
    this.swayX = 0;
    this.swayY = 0;

    this.dragging = false;
    this.lastX = 0;
    this.lastY = 0;
    this.keys = new Set();

    this._bindEvents();
  }

  async requestGyroPermission() {
    if (typeof DeviceOrientationEvent === 'undefined') return false;
    if (typeof DeviceOrientationEvent.requestPermission === 'function') {
      try {
        const res = await DeviceOrientationEvent.requestPermission();
        if (res === 'granted') {
          this.gyroEnabled = true;
          return true;
        }
        return false;
      } catch {
        return false;
      }
    }
    this.gyroEnabled = true;
    return true;
  }

  recenter() {
    this.gyroBaseAlpha = null;
    this.gyroBaseBeta = null;
    this.yaw = 0;
    this.pitch = 0;
  }

  _bindEvents() {
    window.addEventListener('deviceorientation', (e) => {
      if (!this.gyroEnabled || e.alpha == null || e.beta == null) return;
      const alpha = (e.alpha * Math.PI) / 180;
      const isLandscape = window.innerWidth > window.innerHeight;
      const tilt = isLandscape ? ((e.gamma || 0) * Math.PI) / 180 : ((e.beta || 0) * Math.PI) / 180;

      if (this.gyroBaseAlpha === null) {
        this.gyroBaseAlpha = alpha;
        this.gyroBaseBeta = tilt;
        return;
      }

      let dAlpha = alpha - this.gyroBaseAlpha;
      while (dAlpha > Math.PI) dAlpha -= Math.PI * 2;
      while (dAlpha < -Math.PI) dAlpha += Math.PI * 2;

      const dTilt = tilt - this.gyroBaseBeta;
      this.yaw = dAlpha;
      this.pitch = Math.max(-1.1, Math.min(1.1, dTilt * 0.75));
      this.swayX = Math.max(-0.03, Math.min(0.03, Math.sin(dAlpha) * 0.02));
      this.swayY = Math.max(-0.03, Math.min(0.03, Math.sin(dTilt) * 0.02));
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
      this.yaw -= dx * 0.0045;
      this.pitch = Math.max(-1.1, Math.min(1.1, this.pitch - dy * 0.004));
      this.swayX = Math.max(-0.03, Math.min(0.03, -dx * 0.0012));
      this.swayY = Math.max(-0.03, Math.min(0.03, dy * 0.0012));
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
  }

  update(dt) {
    const turnSpeed = 1.8;
    if (this.keys.has('ArrowLeft') || this.keys.has('KeyA')) this.yaw += turnSpeed * dt;
    if (this.keys.has('ArrowRight') || this.keys.has('KeyD')) this.yaw -= turnSpeed * dt;
    if (this.keys.has('ArrowUp') || this.keys.has('KeyW')) this.pitch = Math.min(1.1, this.pitch + turnSpeed * 0.75 * dt);
    if (this.keys.has('ArrowDown') || this.keys.has('KeyS')) this.pitch = Math.max(-1.1, this.pitch - turnSpeed * 0.75 * dt);
    this.swayX *= Math.exp(-dt * 8);
    this.swayY *= Math.exp(-dt * 8);
  }
}
