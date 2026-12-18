import jsQR from 'jsqr';
import { QR_BONUSES, QR_COOLDOWN_MS } from './config.js';

export class QRBonusScanner {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 320;
    this.canvas.height = 180;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.cooldowns = new Map(); // code -> timestamp when unlocked
    this.lastScan = 0;
  }

  resetCooldowns() {
    this.cooldowns.clear();
  }

  decodeImageData(imageData, now = Date.now()) {
    const res = jsQR(imageData.data, imageData.width, imageData.height, {
      inversionAttempts: 'dontInvert'
    });
    if (!res || !res.data) return null;
    const code = res.data.trim().toUpperCase();
    const bonus = QR_BONUSES[code];
    if (!bonus) return null;

    const unlockAt = this.cooldowns.get(code) || 0;
    if (now < unlockAt) {
      return {
        status: 'cooldown',
        code,
        bonus,
        remainingSec: Math.ceil((unlockAt - now) / 1000)
      };
    }

    this.cooldowns.set(code, now + QR_COOLDOWN_MS);
    return { status: 'ok', code, bonus };
  }

  scanVideo(videoEl, activeScan, now = Date.now()) {
    if (!videoEl || videoEl.readyState < 2) return null;
    const interval = activeScan ? 160 : 750;
    if (now - this.lastScan < interval) return null;
    this.lastScan = now;

    const cw = this.canvas.width;
    const ch = this.canvas.height;
    this.ctx.drawImage(videoEl, 0, 0, cw, ch);
    const imgData = this.ctx.getImageData(0, 0, cw, ch);
    return this.decodeImageData(imgData, now);
  }
}
