import QRCode from 'qrcode';
import { QR_BONUSES } from './config.js';

export async function renderPrintableQRCodes(containerEl) {
  containerEl.innerHTML = '';
  for (const bonus of Object.values(QR_BONUSES)) {
    const card = document.createElement('div');
    card.className = 'qr-card';
    card.dataset.code = bonus.code;

    const title = document.createElement('div');
    title.className = 'qr-card-title';
    title.textContent = bonus.title;
    title.style.borderColor = bonus.color;

    const canvas = document.createElement('canvas');
    canvas.className = 'qr-canvas';
    await QRCode.toCanvas(canvas, bonus.code, {
      width: 170,
      margin: 2,
      color: { dark: '#000000', light: '#ffffff' }
    });

    const desc = document.createElement('div');
    desc.className = 'qr-card-desc';
    desc.textContent = bonus.desc;

    const tag = document.createElement('div');
    tag.className = 'qr-card-code';
    tag.textContent = bonus.code;

    card.append(title, canvas, desc, tag);
    containerEl.appendChild(card);
  }
}
