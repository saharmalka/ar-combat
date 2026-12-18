export class CameraFeed {
  constructor(videoEl) {
    this.video = videoEl;
    this.stream = null;
    this.active = false;
    this.zoom = 1;
  }

  async start(forceDemo = false) {
    this.stop();
    if (forceDemo || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.active = false;
      this.video.style.display = 'none';
      return false;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 }
        },
        audio: false
      });
      this.stream = stream;
      this.video.srcObject = stream;
      this.video.setAttribute('playsinline', 'true');
      this.video.muted = true;
      await this.video.play();
      this.video.style.display = 'block';
      this.active = true;
      return true;
    } catch {
      this.active = false;
      this.video.style.display = 'none';
      return false;
    }
  }

  stop() {
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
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
