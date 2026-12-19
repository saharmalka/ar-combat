// v0.6.0 Phase 3 AR & Calibration test suite:
// - Emulated iPhone Safari & Android Chrome (landscape + portrait)
// - Gyro drift & jitter stabilization (before/after comparison) + deliberate turn responsiveness
// - Recenter accuracy, zero sway spike, and devicemotion fallback pitch reset
// - Zoom (1x, 1.5x, 2x, 3x + ADS) & object-fit: cover camera-to-3D overlay alignment (steady + frame-0)
// - Hardware track zoom + digital fallback
// - WebXR immersive-ar hit-test surface anchoring + automatic gyroscope AR fallback
// - Regression guard for Demo mode and v0.5 delayed camera cancellation
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const PORT = 8196;
const BASE = `http://127.0.0.1:${PORT}/`;
const cwd = new URL('..', import.meta.url).pathname;

const srv = spawn(process.execPath, ['server.mjs', String(PORT)], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('server start timeout')), 8000);
  srv.stdout.on('data', (d) => { if (String(d).includes('serving')) { clearTimeout(t); res(); } });
  srv.on('error', rej);
});

const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required']
});

const PROFILES = [
  { name: 'iPhone Safari (landscape 844x390)', startVp: { width: 844, height: 390 }, testVp: { width: 844, height: 390 }, orient: 90, ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' },
  { name: 'iPhone Safari (portrait 390x844)', startVp: { width: 844, height: 390 }, testVp: { width: 390, height: 844 }, orient: 0, ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' },
  { name: 'Android Chrome (landscape 915x412)', startVp: { width: 915, height: 412 }, testVp: { width: 915, height: 412 }, orient: 90, ua: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Mobile Safari/537.36' },
  { name: 'Android Chrome (portrait 412x915)', startVp: { width: 915, height: 412 }, testVp: { width: 412, height: 915 }, orient: 0, ua: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Mobile Safari/537.36' },
];

const summary = { profiles: {}, webxrSupported: null, webxrFallback: null, webxrDelayedCancel: null, hwZoom: null, hwZoomDelayed: null, fullscreen: null, cameraLifecycleRegression: null };

try {
  // 1) Calibration, drift, recenter & zoom/overlay alignment across all 4 mobile profiles
  for (const prof of PROFILES) {
    const ctx = await browser.newContext({ viewport: prof.startVp, userAgent: prof.ua, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
    await ctx.addInitScript(() => {
      window.__simOrient = 90;
      try { Object.defineProperty(screen.orientation, 'angle', { get: () => window.__simOrient, configurable: true }); } catch {}
      try { Object.defineProperty(window, 'orientation', { get: () => window.__simOrient, configurable: true }); } catch {}
    });

    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(BASE + '?nosw', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(300);
    await page.check('#chk-demo');
    await page.click('#mode-group [data-mode="coop"]');
    await page.click('#btn-solo');
    await page.evaluate(() => window.__game.scene3d.readyPromise);
    await page.waitForFunction(() => window.__game.combatLive, { timeout: 15000 });

    if (prof.testVp.width !== prof.startVp.width) {
      await page.setViewportSize(prof.testVp);
      await page.evaluate((ang) => {
        window.__simOrient = ang;
        window.dispatchEvent(new Event('orientationchange'));
        window.dispatchEvent(new Event('resize'));
      }, prof.orient);
      await page.waitForTimeout(150);
    }

    const res = await page.evaluate(({ orient, vw, vh }) => {
      const g = window.__game;
      const DEG = Math.PI / 180;
      const RAD = 180 / Math.PI;
      const sendOrient = (alpha, beta, gamma) => {
        const e = new Event('deviceorientation');
        e.alpha = alpha; e.beta = beta; e.gamma = gamma;
        window.dispatchEvent(e);
      };
      const base = orient === 90 ? [90, 0, -90] : [0, 90, 0];

      const runRoundSim = (stabilized) => {
        g.input.stabilizationEnabled = stabilized;
        sendOrient(base[0], base[1], base[2]);
        g.input.recenter();
        const yawSamples = [];
        const pitchSamples = [];
        const N = 1800;
        const dt = 1 / 30;
        for (let i = 1; i <= N; i++) {
          const t = i * dt;
          const noiseA = Math.sin(i * 1.73) * 0.32 + Math.cos(i * 4.19) * 0.22;
          const noiseB = Math.sin(i * 2.31) * 0.28 + Math.cos(i * 3.77) * 0.19;
          const driftDeg = 0.08 * t;
          if (orient === 90) sendOrient(base[0] - driftDeg + noiseA, base[1], base[2] + noiseB);
          else sendOrient(base[0] - driftDeg + noiseA, base[1] + noiseB, base[2]);
          yawSamples.push(g.input.yaw * RAD);
          pitchSamples.push(g.input.pitch * RAD);
        }
        const finalDriftDeg = Math.abs(yawSamples[yawSamples.length - 1]);
        let sqYaw = 0, sqPitch = 0, cnt = 0;
        for (let i = 10; i < N; i++) {
          let my = 0, mp = 0;
          for (let k = i - 10; k < i; k++) { my += yawSamples[k]; mp += pitchSamples[k]; }
          my /= 10; mp /= 10;
          sqYaw += (yawSamples[i] - my) ** 2;
          sqPitch += (pitchSamples[i] - mp) ** 2;
          cnt++;
        }
        return {
          finalDrift60sDeg: Number(finalDriftDeg.toFixed(3)),
          yawJitterRmsDeg: Number(Math.sqrt(sqYaw / cnt).toFixed(3)),
          pitchJitterRmsDeg: Number(Math.sqrt(sqPitch / cnt).toFixed(3)),
        };
      };

      const raw = runRoundSim(false);
      const stabilized = runRoundSim(true);

      // Deliberate 25 deg turn responsiveness (must not lag)
      sendOrient(base[0], base[1], base[2]);
      g.input.recenter();
      sendOrient(base[0] - 25, base[1], base[2]);
      const deliberateTurnDeg = Number((Math.abs(g.input.yaw * RAD)).toFixed(3));

      // Recenter accuracy, repeated stability, and zero sway spike
      g.input.recenter();
      const residualAfterRecenterDeg = Number(Math.abs(g.input.yaw * RAD).toFixed(3));
      sendOrient(base[0] - 25, base[1], base[2]);
      const swaySpikeAfterRecenter = Number(Math.abs(g.input.swayX).toFixed(4));
      g.input.recenter();
      g.input.recenter();
      const repeatedResidualDeg = Number(Math.abs(g.input.yaw * RAD).toFixed(3));

      // devicemotion fallback recenter pitch reset check
      g.input.gyroActive = false;
      g.input.motionFallbackActive = true;
      g.input.gyroYaw = 0.4;
      g.input.gyroPitch = 0.25;
      g.input.recenter();
      const fallbackPitchResidualDeg = Number(Math.abs(g.input.pitch * RAD).toFixed(3));
      const fallbackYawResidualDeg = Number(Math.abs(g.input.yaw * RAD).toFixed(3));
      g.input.motionFallbackActive = false;

      // Zoom & object-fit: cover overlay alignment error (px) for 16:9 1280x720 camera stream
      const videoW = 1280, videoH = 720, nativeVFovDeg = 60;
      g.scene3d.syncOverlayDimensions(videoW, videoH, true);
      const scale = Math.max(vw / videoW, vh / videoH);
      const srcH = Math.min(videoH, vh / scale);
      const visibleBaseHalfTanY = Math.tan((nativeVFovDeg * DEG) / 2) * (srcH / videoH);
      const testAy = 10 * DEG;

      const zoomTests = [
        { label: '1x (Hip)', weapon: 'scar', ads: false, userZoom: 1.0 },
        { label: 'SCAR ADS (1.25x)', weapon: 'scar', ads: true, userZoom: 1.0 },
        { label: 'SMG ADS (1.18x)', weapon: 'smg', ads: true, userZoom: 1.0 },
        { label: 'Sniper ADS (2.5x)', weapon: 'sniper', ads: true, userZoom: 1.0 },
        { label: 'User Zoom 2x', weapon: 'scar', ads: false, userZoom: 2.0 },
        { label: 'User Zoom 3x', weapon: 'scar', ads: false, userZoom: 3.0 },
      ];
      const alignment = [];
      for (const zt of zoomTests) {
        g.setUserZoom(1, true);
        g.selectWeapon(zt.weapon, true);
        g._applyADSState(false);
        g.scene3d.setZoomTarget(1, true);

        // Apply target zoom & ADS -> check frame-0 transition alignment (video zoom vs 3D FOV on exact same frame)
        g.setUserZoom(zt.userZoom, false);
        g._applyADSState(zt.ads);
        const f0VideoZoom = g.cameraFeed.zoom;
        const f0CamPy = (0.5 - 0.5 * ((Math.tan(testAy) / visibleBaseHalfTanY) * f0VideoZoom)) * vh;
        const f0ThreePy = (0.5 - 0.5 * (Math.tan(testAy) / Math.tan((g.scene3d.camera.fov * DEG) / 2))) * vh;

        // Converge to steady state
        g.scene3d.setZoomTarget(g.scene3d.targetZoom, true);
        const steadyVideoZoom = g.cameraFeed.zoom;
        const camPy = (0.5 - 0.5 * ((Math.tan(testAy) / visibleBaseHalfTanY) * steadyVideoZoom)) * vh;
        const threePy = (0.5 - 0.5 * (Math.tan(testAy) / Math.tan((g.scene3d.camera.fov * DEG) / 2))) * vh;

        alignment.push({
          label: zt.label,
          effectiveZoom: Number(steadyVideoZoom.toFixed(2)),
          threeFovDeg: Number(g.scene3d.camera.fov.toFixed(2)),
          steadyErrorPx: Number(Math.abs(camPy - threePy).toFixed(3)),
          frame0TransitionErrorPx: Number(Math.abs(f0CamPy - f0ThreePy).toFixed(3)),
        });
      }

      // Cycle HUD zoom button (only in landscape when rotate-overlay is not shown)
      let zoomCycle = null;
      if (orient === 90) {
        g.setUserZoom(1, true);
        const labels = [];
        for (let i = 0; i < 4; i++) {
          document.getElementById('btn-zoom').click();
          labels.push(document.getElementById('btn-zoom-lbl').textContent);
        }
        zoomCycle = labels;
      }

      return {
        raw,
        stabilized,
        deliberateTurnDeg,
        residualAfterRecenterDeg,
        swaySpikeAfterRecenter,
        repeatedResidualDeg,
        fallbackPitchResidualDeg,
        fallbackYawResidualDeg,
        alignment,
        zoomCycle,
      };
    }, { orient: prof.orient, vw: prof.testVp.width, vh: prof.testVp.height });

    assert.equal(errors.length, 0, `Unexpected page errors on ${prof.name}: ${errors.join('; ')}`);
    assert.ok(res.stabilized.finalDrift60sDeg < 0.6, `Expected 60s drift < 0.6 deg, got ${res.stabilized.finalDrift60sDeg}`);
    assert.ok(res.stabilized.finalDrift60sDeg < res.raw.finalDrift60sDeg * 0.15, 'Expected >85% drift reduction');
    assert.ok(res.stabilized.yawJitterRmsDeg < res.raw.yawJitterRmsDeg * 0.4, 'Expected >60% yaw jitter RMS reduction');
    assert.ok(res.stabilized.pitchJitterRmsDeg < res.raw.pitchJitterRmsDeg * 0.4, 'Expected >60% pitch jitter RMS reduction');
    assert.ok(Math.abs(res.deliberateTurnDeg - 25) < 0.6, `Deliberate 25 deg turn should track cleanly, got ${res.deliberateTurnDeg}`);
    assert.ok(res.residualAfterRecenterDeg < 0.05, 'Recenter yaw residual should be ~0');
    assert.ok(res.swaySpikeAfterRecenter < 0.005, `Sway spike after recenter should be eliminated, got ${res.swaySpikeAfterRecenter}`);
    assert.ok(res.repeatedResidualDeg < 0.05, 'Repeated recenter should stay at 0');
    assert.equal(res.fallbackPitchResidualDeg, 0, 'devicemotion fallback recenter must reset pitch to 0');
    assert.equal(res.fallbackYawResidualDeg, 0, 'devicemotion fallback recenter must reset yaw to 0');
    for (const row of res.alignment) {
      assert.ok(row.steadyErrorPx < 0.5, `[${prof.name} ${row.label}] steady overlay error too high: ${row.steadyErrorPx}px`);
      assert.ok(row.frame0TransitionErrorPx < 0.5, `[${prof.name} ${row.label}] frame-0 transition error too high: ${row.frame0TransitionErrorPx}px`);
    }
    if (res.zoomCycle) {
      assert.deepEqual(res.zoomCycle, ['1.5×', '2×', '3×', '1×']);
    }

    summary.profiles[prof.name] = res;
    await ctx.close();
  }

  // 2) WebXR immersive-ar surface anchoring on emulated Android Chrome (mocked navigator.xr)
  {
    const ctx = await browser.newContext({
      viewport: { width: 915, height: 412 },
      userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Mobile Safari/537.36',
      hasTouch: true, isMobile: true, deviceScaleFactor: 1
    });
    await ctx.addInitScript(() => {
      let rafCb = null;
      const listeners = new Map();
      const mockSession = {
        addEventListener(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, []); listeners.get(ev).push(fn); },
        requestReferenceSpace: async (type) => ({ type }),
        requestHitTestSource: async () => ({ cancel() {} }),
        requestAnimationFrame(cb) { rafCb = cb; return 1; },
        async end() {
          for (const fn of (listeners.get('end') || [])) fn();
        }
      };
      window.__fireXRHitFrame = (pos) => {
        if (!rafCb) return false;
        const hit = {
          getPose: () => ({ transform: { position: pos, orientation: { x: 0, y: 0, z: 0, w: 1 } } }),
          createAnchor: async () => ({ id: 'native-1' })
        };
        const frame = { getHitTestResults: () => [hit] };
        const cb = rafCb;
        rafCb = null;
        cb(performance.now(), frame);
        return true;
      };
      Object.defineProperty(navigator, 'xr', {
        configurable: true,
        value: {
          isSessionSupported: async (mode) => mode === 'immersive-ar',
          requestSession: async (mode) => {
            if (mode !== 'immersive-ar') throw new Error('unsupported');
            return mockSession;
          }
        }
      });
    });

    const page = await ctx.newPage();
    await page.goto(BASE + '?nosw', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(350);
    await page.check('#chk-demo');
    await page.click('#mode-group [data-mode="coop"]');
    await page.click('#btn-solo');
    await page.evaluate(() => window.__game.scene3d.readyPromise);
    await page.waitForFunction(() => window.__game.combatLive, { timeout: 15000 });

    const btnVisible = await page.evaluate(() => !document.getElementById('btn-webxr').classList.contains('hidden'));
    assert.equal(btnVisible, true, 'WebXR button should be visible when immersive-ar is supported');

    await page.click('#btn-webxr');
    await page.waitForTimeout(150);
    const xrActive = await page.evaluate(() => window.__game.webxr.getStatus());
    assert.equal(xrActive.active, true, 'WebXR session should be active');
    assert.equal(xrActive.trackingMode, 'webxr');

    // Feed a hit-test surface pose and anchor a virtual 3D object onto it
    const fired = await page.evaluate(() => window.__fireXRHitFrame({ x: 0.4, y: -0.6, z: -2.2 }));
    assert.equal(fired, true);
    const reticleVisible = await page.evaluate(() => window.__game.scene3d.surfaceReticle.visible);
    assert.equal(reticleVisible, true, 'Surface reticle should appear on hit-test result');

    await page.click('#btn-place-anchor');
    await page.waitForTimeout(100);
    // Rotate camera and verify anchored object remains fixed at world-space surface pose
    const anchorCheck = await page.evaluate(() => {
      const g = window.__game;
      g.input.addManual(0.8, 0.25);
      g.scene3d.setCameraOrientation(g.input.yaw, g.input.pitch);
      const objs = g.scene3d.getAnchoredObjects();
      return { count: objs.length, pos: objs[0] ? objs[0].position : null, statusText: document.getElementById('gyro-status-text').textContent };
    });
    assert.equal(anchorCheck.count, 1);
    assert.ok(Math.abs(anchorCheck.pos.x - 0.4) < 0.001 && Math.abs(anchorCheck.pos.y + 0.6) < 0.001 && Math.abs(anchorCheck.pos.z + 2.2) < 0.001, 'Anchored object must stay rigidly fixed to surface world pose');

    // Stop WebXR -> verify graceful fallback to gyroscope mode
    await page.click('#btn-webxr');
    await page.waitForTimeout(150);
    const afterStop = await page.evaluate(() => window.__game.webxr.getStatus());
    assert.equal(afterStop.active, false);
    assert.equal(afterStop.trackingMode, 'gyro');
    summary.webxrSupported = { anchorPos: anchorCheck.pos, trackingAfterStop: afterStop.trackingMode };
    await ctx.close();
  }

  // 3) Unsupported WebXR (emulated iPhone Safari) -> automatic gyro AR fallback
  {
    const ctx = await browser.newContext({
      viewport: { width: 844, height: 390 },
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      hasTouch: true, isMobile: true, deviceScaleFactor: 1
    });
    await ctx.addInitScript(() => {
      try { Object.defineProperty(navigator, 'xr', { configurable: true, value: undefined }); } catch {}
    });
    const page = await ctx.newPage();
    await page.goto(BASE + '?nosw', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(300);
    await page.check('#chk-demo');
    await page.click('#mode-group [data-mode="coop"]');
    await page.click('#btn-solo');
    await page.evaluate(() => window.__game.scene3d.readyPromise);
    await page.waitForFunction(() => window.__game.combatLive, { timeout: 15000 });

    const fb = await page.evaluate(async () => {
      const g = window.__game;
      const btnHidden = document.getElementById('btn-webxr').classList.contains('hidden');
      const ok = await g.toggleWebXR();
      return { btnHidden, toggleReturned: ok, status: g.webxr.getStatus() };
    });
    assert.equal(fb.btnHidden, true, 'WebXR button must remain hidden on unsupported devices');
    assert.equal(fb.toggleReturned, false);
    assert.equal(fb.status.trackingMode, 'gyro');
    summary.webxrFallback = fb;
    await ctx.close();
  }

  // 4) Hardware track zoom capability + v0.5 delayed getUserMedia cancellation regression guard
  {
    const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
    await ctx.addInitScript(() => {
      window.__hwZoomApplied = [];
      window.__lateTrackStopped = false;
      window.__delayNextGum = false;
      window.__resolveLateGum = null;
      const makeStream = (late = false) => {
        const track = {
          kind: 'video',
          getCapabilities: () => ({ zoom: { min: 1, max: 2, step: 0.1 } }),
          applyConstraints: async (c) => {
            const z = c && c.advanced && c.advanced[0] && c.advanced[0].zoom;
            if (typeof z === 'number') window.__hwZoomApplied.push(z);
          },
          stop: () => { if (late) window.__lateTrackStopped = true; }
        };
        return { getTracks: () => [track], getVideoTracks: () => [track] };
      };
      if (!navigator.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', { value: {}, configurable: true });
      navigator.mediaDevices.getUserMedia = () => {
        if (window.__delayNextGum) {
          return new Promise((res) => { window.__resolveLateGum = () => res(makeStream(true)); });
        }
        return Promise.resolve(makeStream(false));
      };
      try { Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { set(v) { this.__src = v; }, get() { return this.__src || null; }, configurable: true }); } catch {}
      HTMLVideoElement.prototype.play = function () { return Promise.resolve(); };
    });

    const page = await ctx.newPage();
    await page.goto(BASE + '?nosw', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(300);

    const hwRes = await page.evaluate(async () => {
      const g = window.__game;
      const ok = await g.cameraFeed.start(false);
      // 3x requested with hardware max 2x -> hardware 2x + digital 1.5x
      g.cameraFeed.setZoom(3);
      await new Promise((r) => setTimeout(r, 40));
      const snap = {
        started: ok,
        hwZoom: g.cameraFeed.hardwareZoom,
        digitalZoom: g.cameraFeed.digitalZoom,
        totalZoom: g.cameraFeed.zoom,
        applied: window.__hwZoomApplied,
      };
      // Now test v0.5 delayed getUserMedia cancellation on exitToMenu()
      window.__delayNextGum = true;
      const pending = g.cameraFeed.start(false);
      g.exitToMenu();
      window.__resolveLateGum();
      const lateResult = await pending;
      return { snap, lateResult, lateTrackStopped: window.__lateTrackStopped, camActive: g.cameraFeed.active };
    });

    assert.equal(hwRes.snap.started, true);
    assert.equal(hwRes.snap.hwZoom, 2);
    assert.equal(hwRes.snap.digitalZoom, 1.5);
    assert.equal(hwRes.snap.totalZoom, 3);
    assert.ok(hwRes.snap.applied.includes(2), 'Hardware zoom constraint should be applied');
    assert.equal(hwRes.lateResult, 'cancelled', 'Delayed camera request must be cancelled on exitToMenu');
    assert.equal(hwRes.lateTrackStopped, true, 'Late stream tracks must be stopped immediately');
    assert.equal(hwRes.camActive, false);
    summary.hwZoom = hwRes.snap;
    summary.cameraLifecycleRegression = { lateResult: hwRes.lateResult, lateTrackStopped: hwRes.lateTrackStopped };
    await ctx.close();
  }

  // 5) [P1] Delayed WebXR requestSession() cancelled on exitToMenu() AND on round end
  {
    const ctx = await browser.newContext({
      viewport: { width: 915, height: 412 },
      userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Mobile Safari/537.36',
      hasTouch: true, isMobile: true, deviceScaleFactor: 1
    });
    await ctx.addInitScript(() => {
      window.__xrEndCount = 0;
      window.__pendingResolvers = [];
      Object.defineProperty(navigator, 'xr', {
        configurable: true,
        value: {
          isSessionSupported: async (mode) => mode === 'immersive-ar',
          requestSession: () => new Promise((resolve) => {
            const sess = {
              addEventListener() {},
              requestReferenceSpace: async (type) => ({ type }),
              requestHitTestSource: async () => ({ cancel() {} }),
              requestAnimationFrame() { return 1; },
              async end() { window.__xrEndCount += 1; }
            };
            window.__pendingResolvers.push(() => resolve(sess));
          })
        }
      });
    });

    const page = await ctx.newPage();
    await page.goto(BASE + '?nosw', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(300);
    await page.check('#chk-demo');
    await page.click('#mode-group [data-mode="coop"]');
    await page.click('#btn-solo');
    await page.evaluate(() => window.__game.scene3d.readyPromise);
    await page.waitForFunction(() => window.__game.combatLive, { timeout: 15000 });

    // Scenario A: exitToMenu() while requestSession() is still pending
    const menuCancel = await page.evaluate(async () => {
      const g = window.__game;
      const p = g.toggleWebXR();
      await new Promise((r) => setTimeout(r, 20));
      g.exitToMenu();
      const resolveLate = window.__pendingResolvers.shift();
      resolveLate();
      const res = await p;
      return {
        res,
        endedCount: window.__xrEndCount,
        status: g.webxr.getStatus(),
        menuVisible: !document.getElementById('menu-screen').classList.contains('hidden'),
      };
    });
    assert.equal(menuCancel.res, 'cancelled', 'Late WebXR session after exitToMenu must be cancelled');
    assert.equal(menuCancel.endedCount, 1, 'Late WebXR session must have session.end() called');
    assert.equal(menuCancel.status.active, false);
    assert.equal(menuCancel.status.trackingMode, 'gyro');
    assert.equal(menuCancel.menuVisible, true, 'UI must remain on menu screen');

    // Scenario B: round end (_showRoundEnd) while requestSession() is still pending
    await page.click('#btn-solo');
    await page.waitForFunction(() => window.__game.combatLive, { timeout: 15000 });
    const roundEndCancel = await page.evaluate(async () => {
      const g = window.__game;
      const p = g.toggleWebXR();
      await new Promise((r) => setTimeout(r, 20));
      g._showRoundEnd();
      const resolveLate = window.__pendingResolvers.shift();
      resolveLate();
      const res = await p;
      return {
        res,
        endedCount: window.__xrEndCount,
        status: g.webxr.getStatus(),
        resultsVisible: !document.getElementById('round-end-overlay').classList.contains('hidden'),
      };
    });
    assert.equal(roundEndCancel.res, 'cancelled', 'Late WebXR session after round end must be cancelled');
    assert.equal(roundEndCancel.endedCount, 2, 'Second late WebXR session must have session.end() called');
    assert.equal(roundEndCancel.status.active, false);
    assert.equal(roundEndCancel.status.trackingMode, 'gyro');
    assert.equal(roundEndCancel.resultsVisible, true, 'Results overlay must remain visible');
    summary.webxrDelayedCancel = { menuCancel, roundEndCancel };
    await ctx.close();
  }

  // 6) [P2] Delayed & serialized hardware zoom applyConstraints() + confirmed-hardware CSS compensation
  {
    const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
    await ctx.addInitScript(() => {
      window.__inFlight = 0;
      window.__maxConcurrent = 0;
      window.__appliedTargets = [];
      window.__hwResolvers = [];
      window.__currentSettingZoom = 1;
      try { Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { set(v) { this.__src = v; }, get() { return this.__src || null; }, configurable: true }); } catch {}
      HTMLVideoElement.prototype.play = function () { return Promise.resolve(); };
      const track = {
        kind: 'video',
        getCapabilities: () => ({ zoom: { min: 1, max: 2, step: 0.1 } }),
        getSettings: () => ({ zoom: window.__currentSettingZoom }),
        applyConstraints: (c) => {
          const z = c && c.advanced && c.advanced[0] && c.advanced[0].zoom;
          window.__inFlight += 1;
          if (window.__inFlight > window.__maxConcurrent) window.__maxConcurrent = window.__inFlight;
          window.__appliedTargets.push(z);
          return new Promise((resolve) => {
            window.__hwResolvers.push(() => {
              window.__currentSettingZoom = z;
              window.__inFlight -= 1;
              resolve();
            });
          });
        },
        stop() {}
      };
      if (!navigator.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', { value: {}, configurable: true });
      navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [track], getVideoTracks: () => [track] });
    });

    const page = await ctx.newPage();
    await page.goto(BASE + '?nosw', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(300);

    const zRes = await page.evaluate(async () => {
      const g = window.__game;
      await g.cameraFeed.start(false);

      // Step 1: request 3x (hw max 2x) while applyConstraints is still pending
      g.cameraFeed.setZoom(3);
      const pendingSnap = {
        desired: g.cameraFeed.desiredZoom,
        confirmedHw: g.cameraFeed.confirmedHwZoom,
        digital: g.cameraFeed.digitalZoom,
        effective: Number((g.cameraFeed.confirmedHwZoom * g.cameraFeed.digitalZoom).toFixed(4)),
        inFlight: window.__inFlight,
      };

      // Step 2: fire rapid updates (1.4x then 1.8x) while first call is still pending -> must serialize & coalesce to 1.8x
      g.cameraFeed.setZoom(1.4);
      g.cameraFeed.setZoom(1.8);
      const rapidSnap = {
        inFlight: window.__inFlight,
        maxConcurrent: window.__maxConcurrent,
        targetsSoFar: [...window.__appliedTargets],
        confirmedHw: g.cameraFeed.confirmedHwZoom,
        digital: g.cameraFeed.digitalZoom,
        effective: Number((g.cameraFeed.confirmedHwZoom * g.cameraFeed.digitalZoom).toFixed(4)),
      };

      // Step 3: resolve first call (2x) -> confirmedHw becomes 2, next coalesced call (1.8x) starts
      window.__hwResolvers.shift()();
      await new Promise((r) => setTimeout(r, 20));
      const midSnap = {
        targetsSoFar: [...window.__appliedTargets],
        inFlight: window.__inFlight,
        maxConcurrent: window.__maxConcurrent,
      };

      // Step 4: resolve coalesced call (1.8x) -> confirmedHw becomes 1.8, digital becomes 1, effective = 1.8
      window.__hwResolvers.shift()();
      await new Promise((r) => setTimeout(r, 20));
      const finalSnap = {
        desired: g.cameraFeed.desiredZoom,
        confirmedHw: g.cameraFeed.confirmedHwZoom,
        digital: g.cameraFeed.digitalZoom,
        effective: Number((g.cameraFeed.confirmedHwZoom * g.cameraFeed.digitalZoom).toFixed(4)),
        targets: [...window.__appliedTargets],
        maxConcurrent: window.__maxConcurrent,
      };

      return { pendingSnap, rapidSnap, midSnap, finalSnap };
    });

    assert.equal(zRes.pendingSnap.confirmedHw, 1, 'Before applyConstraints resolves, confirmedHwZoom must stay 1');
    assert.equal(zRes.pendingSnap.digital, 3, 'CSS digital zoom must compensate for full 3x while hw zoom is pending');
    assert.equal(zRes.pendingSnap.effective, 3, 'Effective zoom must equal 3x with zero transition mismatch');
    assert.equal(zRes.rapidSnap.maxConcurrent, 1, 'Hardware applyConstraints calls must be strictly serialized');
    assert.equal(zRes.rapidSnap.effective, 1.8, 'Effective zoom must immediately match latest desired zoom');
    assert.deepEqual(zRes.finalSnap.targets, [2, 1.8], 'Rapid intermediate zoom (1.4) must coalesce to latest target (1.8)');
    assert.equal(zRes.finalSnap.maxConcurrent, 1, 'Never more than 1 applyConstraints in flight');
    assert.equal(zRes.finalSnap.confirmedHw, 1.8);
    assert.equal(zRes.finalSnap.digital, 1);
    assert.equal(zRes.finalSnap.effective, 1.8);
    summary.hwZoomDelayed = zRes;
    await ctx.close();
  }

  // 7) Fullscreen toggle button (supported browser tab vs unsupported iPhone Safari)
  {
    // Supported browser tab (mocked Fullscreen API)
    const ctx = await browser.newContext({ viewport: { width: 915, height: 412 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
    await ctx.addInitScript(() => {
      window.__fsEl = null;
      Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, get: () => true });
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => window.__fsEl });
      Element.prototype.requestFullscreen = async function () {
        window.__fsEl = this;
        document.dispatchEvent(new Event('fullscreenchange'));
      };
      Document.prototype.exitFullscreen = async function () {
        window.__fsEl = null;
        document.dispatchEvent(new Event('fullscreenchange'));
      };
    });
    const page = await ctx.newPage();
    await page.goto(BASE + '?nosw', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(300);

    const menuFsVisible = await page.evaluate(() => !document.getElementById('btn-menu-fullscreen').classList.contains('hidden'));
    assert.equal(menuFsVisible, true, 'Menu fullscreen button should be visible when Fullscreen API is supported');
    await page.check('#chk-demo');
    await page.click('#mode-group [data-mode="coop"]');
    await page.click('#btn-solo');
    await page.evaluate(() => window.__game.scene3d.readyPromise);
    await page.waitForFunction(() => window.__game.combatLive, { timeout: 15000 });

    const hudFsVisible = await page.evaluate(() => !document.getElementById('btn-fullscreen').classList.contains('hidden'));
    assert.equal(hudFsVisible, true, 'HUD fullscreen button should be visible when supported');

    await page.click('#btn-fullscreen');
    await page.waitForTimeout(80);
    const entered = await page.evaluate(() => ({
      active: Boolean(document.fullscreenElement),
      hasActiveClass: document.getElementById('btn-fullscreen').classList.contains('active'),
      aria: document.getElementById('btn-fullscreen').getAttribute('aria-label'),
    }));
    assert.equal(entered.active, true);
    assert.equal(entered.hasActiveClass, true);
    assert.equal(entered.aria, 'צא ממסך מלא');

    await page.click('#btn-fullscreen');
    await page.waitForTimeout(80);
    const exited = await page.evaluate(() => ({
      active: Boolean(document.fullscreenElement),
      hasActiveClass: document.getElementById('btn-fullscreen').classList.contains('active'),
      aria: document.getElementById('btn-fullscreen').getAttribute('aria-label'),
    }));
    assert.equal(exited.active, false);
    assert.equal(exited.hasActiveClass, false);
    assert.equal(exited.aria, 'מסך מלא');
    await ctx.close();

    // Unsupported browser (iPhone Safari without Fullscreen API) -> buttons must hide cleanly
    const ctx2 = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
    await ctx2.addInitScript(() => {
      Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, get: () => false });
      Object.defineProperty(document, 'webkitFullscreenEnabled', { configurable: true, get: () => false });
    });
    const page2 = await ctx2.newPage();
    await page2.goto(BASE + '?nosw', { waitUntil: 'domcontentloaded' });
    await page2.waitForTimeout(300);
    const unsupported = await page2.evaluate(async () => ({
      hudHidden: document.getElementById('btn-fullscreen').classList.contains('hidden'),
      menuHidden: document.getElementById('btn-menu-fullscreen').classList.contains('hidden'),
      toggleRet: await window.__game.toggleFullscreen(),
    }));
    assert.equal(unsupported.hudHidden, true, 'HUD fullscreen button must hide when Fullscreen API is unsupported');
    assert.equal(unsupported.menuHidden, true, 'Menu fullscreen button must hide when Fullscreen API is unsupported');
    assert.equal(unsupported.toggleRet, false);
    await ctx2.close();

    summary.fullscreen = { entered, exited, unsupported };
  }

  console.log('V06_AR_SUMMARY:', JSON.stringify(summary, null, 2));
  console.log('V06_AR_PASS');
} finally {
  await browser.close();
  srv.kill();
}
