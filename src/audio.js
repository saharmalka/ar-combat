// Procedural Web Audio API tactical SFX synthesizer (zero external audio files)
class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.noiseBuf = null;
  }

  unlock() {
    if (this.muted) return;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.noiseBuf = this._makeNoiseBuffer(0.6);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  _makeNoiseBuffer(seconds) {
    const sr = this.ctx.sampleRate;
    const buf = this.ctx.createBuffer(1, Math.floor(sr * seconds), sr);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return buf;
  }

  playShot(weaponId) {
    if (this.muted) return;
    this.unlock();
    if (!this.ctx) return;
    const t = this.ctx.currentTime;

    if (weaponId === 'scar') {
      this._noiseBurst(t, 0.095, 1050, 0.8, 0.45);
      this._noiseBurst(t, 0.042, 3200, 1.3, 0.26);
      this._tone(t, 155, 44, 0.08, 'triangle', 0.4);
      setTimeout(() => this.playShellClink(), 310 + Math.random() * 90);
    } else if (weaponId === 'smg') {
      this._noiseBurst(t, 0.055, 1900, 1.2, 0.34);
      this._tone(t, 230, 82, 0.045, 'triangle', 0.28);
      setTimeout(() => this.playShellClink(), 250 + Math.random() * 80);
    } else if (weaponId === 'pistol') {
      this._noiseBurst(t, 0.065, 1600, 1.1, 0.36);
      this._tone(t, 240, 75, 0.055, 'triangle', 0.31);
      setTimeout(() => this.playShellClink(), 280 + Math.random() * 80);
    } else if (weaponId === 'sniper') {
      this._noiseBurst(t, 0.24, 650, 0.6, 0.56);
      this._noiseBurst(t, 0.12, 2400, 0.9, 0.32);
      this._tone(t, 130, 32, 0.18, 'sawtooth', 0.44);
      setTimeout(() => this.playShellClink(), 520);
    }
  }

  playShellClink() {
    if (this.muted || !this.ctx) return;
    const t = this.ctx.currentTime;
    const f = 4200 + Math.random() * 900;
    this._tone(t, f, f * 0.94, 0.032, 'sine', 0.055);
    this._tone(t + 0.045, f * 1.12, f * 1.05, 0.025, 'sine', 0.038);
  }

  playReload(phase = 'start') {
    if (this.muted) return;
    this.unlock();
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (phase === 'start') {
      this._tone(t, 920, 420, 0.04, 'square', 0.12);
      this._noiseBurst(t + 0.05, 0.07, 1800, 2.2, 0.08);
    } else if (phase === 'in') {
      this._tone(t, 260, 110, 0.055, 'triangle', 0.22);
      this._tone(t + 0.04, 1150, 760, 0.03, 'square', 0.11);
    } else if (phase === 'bolt') {
      this._noiseBurst(t, 0.055, 2600, 1.8, 0.14);
      this._tone(t + 0.05, 1400, 900, 0.04, 'sawtooth', 0.12);
    }
  }

  playEmpty() {
    if (this.muted) return;
    this.unlock();
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this._tone(t, 1700, 900, 0.025, 'square', 0.1);
  }

  playHit(isKill = false) {
    if (this.muted) return;
    this.unlock();
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this._tone(t, 1850, 1350, 0.045, 'triangle', 0.24);
    if (isKill) {
      this._tone(t + 0.055, 2400, 1950, 0.08, 'sine', 0.28);
    }
  }

  playDamage(shieldBroken = false) {
    if (this.muted) return;
    this.unlock();
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this._tone(t, 120, 42, 0.16, 'sawtooth', 0.3);
    if (shieldBroken) {
      this._noiseBurst(t, 0.22, 3200, 1.4, 0.26);
      this._tone(t, 980, 220, 0.2, 'sine', 0.22);
    }
  }

  playPickup(isWeapon = false) {
    if (this.muted) return;
    this.unlock();
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (isWeapon) {
      this._tone(t, 440, 660, 0.07, 'triangle', 0.2);
      this._noiseBurst(t + 0.06, 0.06, 2200, 1.8, 0.14);
      this._tone(t + 0.1, 880, 1180, 0.11, 'sine', 0.2);
    } else {
      this._tone(t, 660, 660, 0.06, 'sine', 0.18);
      this._tone(t + 0.065, 990, 990, 0.07, 'sine', 0.18);
      this._tone(t + 0.13, 1320, 1320, 0.12, 'sine', 0.2);
    }
  }

  playEnemyWarn() {
    if (this.muted || !this.ctx) return;
    const t = this.ctx.currentTime;
    this._tone(t, 1180, 1180, 0.055, 'sine', 0.09);
  }

  _tone(t, f0, f1, dur, type, gainVal) {
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(gainVal, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.01);
  }

  _noiseBurst(t, dur, freq, q, gainVal) {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const flt = this.ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.setValueAtTime(freq, t);
    flt.Q.setValueAtTime(q, t);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gainVal, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(flt);
    flt.connect(g);
    g.connect(this.ctx.destination);
    src.start(t);
    src.stop(t + dur + 0.02);
  }
}

export const sound = new SoundEngine();
