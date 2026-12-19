// Gyro aiming test: simulated iOS-style deviceorientation in landscape (90deg and 270deg / -90deg).
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const PORT = 8193;
const BASE = `http://127.0.0.1:${PORT}/`;
const OUT = new URL('../screenshots/', import.meta.url).pathname;

const srv = spawn(process.execPath, ['server.mjs', String(PORT)], { cwd: new URL('..', import.meta.url).pathname, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('server start timeout')), 8000);
  srv.stdout.on('data', (d) => { if (String(d).includes('serving')) { clearTimeout(t); res(); } });
  srv.on('error', rej);
});

const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required']
});

// Sensor angles computed from the W3C device-orientation rotation model for a phone held upright in landscape.
// key: "<orient>|<headingRightDeg>|<pitchUpDeg>"
const S = {
  '90|0|0': [90, 0, -90], '90|25|0': [65, 0, -90], '90|0|15': [90, 0, -105], '90|0|-15': [90, 0, -75],
  '-90|0|0': [270, 0, 90], '-90|25|0': [245, 0, 90], '-90|0|15': [270, 0, 105], '-90|0|-15': [270, 0, 75]
};

const results = {};
try {
  // ---------- Permission ordering (iOS simulation) ----------
  {
    const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
    await ctx.addInitScript(() => {
      window.__permLog = [];
      window.__grantMotion = false;
      const mk = (name) => function requestPermission() {
        window.__permLog.push({ name, t: performance.now(), gesture: !!(navigator.userActivation && navigator.userActivation.isActive) });
        return Promise.resolve(window.__grantMotion ? 'granted' : 'denied');
      };
      try { Object.defineProperty(DeviceOrientationEvent, 'requestPermission', { value: mk('orientation'), configurable: true }); } catch {}
      try { Object.defineProperty(DeviceMotionEvent, 'requestPermission', { value: mk('motion'), configurable: true }); } catch {}
      const gum = navigator.mediaDevices && navigator.mediaDevices.getUserMedia ? navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices) : null;
      if (navigator.mediaDevices) {
        navigator.mediaDevices.getUserMedia = function (...a) {
          window.__permLog.push({ name: 'getUserMedia', t: performance.now() });
          return gum ? gum(...a) : Promise.reject(new Error('no camera'));
        };
      }
    });
    const page = await ctx.newPage();
    await page.goto(BASE + '?nosw', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(600);
    await page.click('#mode-group [data-mode="coop"]');
    await page.click('#btn-solo');
    await page.waitForTimeout(2200);
    const log = await page.evaluate(() => window.__permLog);
    results.permLog = log.map((x) => x.name + (x.gesture !== undefined ? (x.gesture ? '(gesture)' : '(NO gesture)') : ''));
    const iO = log.findIndex((x) => x.name === 'orientation');
    const iM = log.findIndex((x) => x.name === 'motion');
    const iG = log.findIndex((x) => x.name === 'getUserMedia');
    assert.ok(iO >= 0, 'DeviceOrientationEvent.requestPermission should be called');
    assert.ok(iM >= 0, 'DeviceMotionEvent.requestPermission should be called');
    assert.ok(iG < 0 || iO < iG, 'orientation permission must be requested BEFORE getUserMedia');
    assert.equal(log[iO].gesture, true, 'permission request must happen while the user gesture is active');
    // Permission denied -> banner should be visible and tappable
    const bannerVisible = await page.evaluate(() => !document.getElementById('btn-enable-gyro').classList.contains('hidden'));
    assert.equal(bannerVisible, true, 'gyro banner should appear when permission denied / no sensor data');
    const before = log.length;
    await page.evaluate(() => { window.__grantMotion = true; });
    await page.click('#btn-enable-gyro');
    await page.waitForTimeout(650);
    const log2 = await page.evaluate(() => window.__permLog);
    assert.ok(log2.length > before && log2.slice(before).some((x) => x.name === 'orientation' && x.gesture), 'banner tap should request permission from a gesture');
    // Now sensor data flows -> banner hides
    await page.evaluate((a) => {
      const e = new Event('deviceorientation'); e.alpha = a[0]; e.beta = a[1]; e.gamma = a[2]; window.dispatchEvent(e);
    }, S['90|0|0']);
    await page.waitForTimeout(500);
    const bannerAfter = await page.evaluate(() => !document.getElementById('btn-enable-gyro').classList.contains('hidden'));
    assert.equal(bannerAfter, false, 'banner should hide once gyro data arrives');
    await ctx.close();
  }

  // ---------- Aiming with gyro in both landscape orientations ----------
  for (const orient of [90, -90]) {
    const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
    await ctx.addInitScript((ang) => {
      try { Object.defineProperty(screen.orientation, 'angle', { get: () => ang, configurable: true }); } catch {}
      try { Object.defineProperty(window, 'orientation', { get: () => (ang === 270 ? -90 : ang), configurable: true }); } catch {}
    }, orient === -90 ? 270 : 90);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(BASE + '?nosw', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);
    await page.check('#chk-demo');
    await page.click('#mode-group [data-mode="coop"]');
    await page.click('#btn-solo');
    await page.evaluate(() => window.__game.scene3d.readyPromise);
    await page.waitForFunction(() => window.__game.combatLive, { timeout: 15000 });
    await page.waitForTimeout(500);

    const key = String(orient);
    const send = async (k) => {
      await page.evaluate((a) => { const e = new Event('deviceorientation'); e.alpha = a[0]; e.beta = a[1]; e.gamma = a[2]; window.dispatchEvent(e); }, S[key + '|' + k]);
      await page.waitForTimeout(250);
    };
    const placeDrone = async (angleDeg, elevDeg) => page.evaluate(([a, el]) => {
      const g = window.__game;
      for (const e of g.coopEnemies.values()) { e.speed = 0; e.nextAttackAt = Date.now() + 1e9; }
      const list = Array.from(g.coopEnemies.values());
      const d = list[0];
      const dist = 10;
      const ar = a * Math.PI / 180;
      d.angle = ar; d.dist = dist;
      d.x = Math.sin(ar) * dist; d.z = -Math.cos(ar) * dist;
      d.y = Math.tan(el * Math.PI / 180) * dist;
      d.speed = 0;
      // move the others far behind
      for (let i = 1; i < list.length; i++) { list[i].angle = Math.PI; list[i].x = 0; list[i].z = list[i].dist; }
      g.scene3d.upsertEnemy(d);
      const e3 = g.scene3d.enemies.get(d.id);
      e3.pos.copy(e3.targetPos);
      e3.mesh.group.position.copy(e3.pos);
      return d.id;
    }, [angleDeg, elevDeg]);

    const project = async (id) => page.evaluate((id) => {
      const g = window.__game;
      const cam = g.scene3d.camera;
      cam.updateMatrixWorld(true);
      const e = g.scene3d.enemies.get(id);
      const wp = e.mesh.group.getWorldPosition(new cam.position.constructor());
      const p = wp.clone().project(cam);
      return { sx: (p.x + 1) / 2, sy: (1 - p.y) / 2, world: wp.toArray(), camYaw: g.input.yaw, camPitch: g.input.pitch, parentIsScene: e.mesh.group.parent === g.scene3d.enemyRoot && g.scene3d.enemyRoot.parent === g.scene3d.scene };
    }, id);

    await send('0|0');

    // 1) Drone 25deg to the right
    let id = await placeDrone(25, 0);
    await page.waitForTimeout(200);
    const before = await project(id);
    assert.equal(before.parentIsScene, true, 'drones must live in world space (scene), not under the camera');
    assert.ok(before.sx > 0.6, `drone at +25deg right should appear on the right side before turning (sx=${before.sx.toFixed(3)})`);
    await send('25|0');
    await page.waitForTimeout(650);
    const after = await project(id);
    assert.ok(after.camYaw < 0, `turning right must give negative camera yaw (got ${after.camYaw.toFixed(3)})`);
    assert.ok(Math.abs(after.sx - 0.5) < 0.04 && Math.abs(after.sy - 0.5) < 0.06, `after turning right 25deg the drone should be on the crosshair, got (${after.sx.toFixed(3)}, ${after.sy.toFixed(3)})`);
    const wd = Math.hypot(...after.world.map((v, i) => v - before.world[i]));
    assert.ok(wd < 0.35, 'drone world position should stay anchored in the room');
    if (orient === 90) await page.screenshot({ path: OUT + '07-gyro-aim-right.png' });

    // Fire -> should hit & kill that drone
    const kill = await page.evaluate((id) => {
      const g = window.__game;
      const hit = g.scene3d.raycastEnemy();
      const n0 = g.coopEnemies.size;
      for (let i = 0; i < 8 && g.coopEnemies.has(id); i++) { g.lastShotAt = 0; g._tryShoot(); }
      return { hitId: hit && hit.id, killed: !g.coopEnemies.has(id), n0 };
    }, id);
    assert.equal(kill.hitId, id, 'crosshair ray should hit the drone after aiming with gyro');
    assert.equal(kill.killed, true, 'firing should kill the aimed drone');

    // 2) Pitch up: drone 15deg above, straight ahead
    await send('0|0');
    id = await placeDrone(0, 15);
    await page.waitForTimeout(200);
    const hi0 = await project(id);
    assert.ok(hi0.sy < 0.45, `high drone should appear above center (sy=${hi0.sy.toFixed(3)})`);
    await send('0|15');
    await page.waitForTimeout(650);
    const hi1 = await project(id);
    assert.ok(hi1.camPitch > 0, 'looking up must give positive camera pitch');
    assert.ok(Math.abs(hi1.sy - 0.5) < 0.06 && Math.abs(hi1.sx - 0.5) < 0.04, `after pitching up the high drone should be centered, got (${hi1.sx.toFixed(3)}, ${hi1.sy.toFixed(3)})`);

    // 3) Pitch down
    await send('0|0');
    id = await placeDrone(0, -15);
    await page.waitForTimeout(200);
    const lo0 = await project(id);
    assert.ok(lo0.sy > 0.55, `low drone should appear below center (sy=${lo0.sy.toFixed(3)})`);
    await send('0|-15');
    await page.waitForTimeout(650);
    const lo1 = await project(id);
    assert.ok(lo1.camPitch < 0, 'looking down must give negative camera pitch');
    assert.ok(Math.abs(lo1.sy - 0.5) < 0.06, `after pitching down the low drone should be centered, got sy=${lo1.sy.toFixed(3)}`);

    // 4) Recenter: face a new direction, tap recenter -> that becomes forward
    await send('25|0');
    await page.click('#btn-recenter');
    await send('25|0');
    const rc = await page.evaluate(() => window.__game.input.yaw);
    assert.ok(Math.abs(rc) < 0.02, 'recenter should make current facing yaw 0');

    assert.equal(errors.length, 0, 'page errors: ' + errors.join('; '));
    results['orient' + orient] = { before, after, kill, hi0, hi1, lo0, lo1, rc };
    await ctx.close();
  }

  console.log('GYRO AIM TEST PASSED:', JSON.stringify(results, (k, v) => (typeof v === 'number' ? +v.toFixed(3) : v)));
} finally {
  await browser.close();
  srv.kill();
}
