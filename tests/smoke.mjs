import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const PORT = 8189;
const BASE = `http://127.0.0.1:${PORT}/`;
const OUT = new URL('../screenshots/', import.meta.url).pathname;

const srv = spawn(process.execPath, ['server.mjs', String(PORT)], {
  cwd: new URL('..', import.meta.url).pathname,
  stdio: ['ignore', 'pipe', 'pipe']
});
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('server start timeout')), 8000);
  srv.stdout.on('data', (d) => { if (String(d).includes('serving')) { clearTimeout(t); res(); } });
  srv.on('error', rej);
});

const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: true,
  args: [
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--autoplay-policy=no-user-gesture-required'
  ]
});

const errors = [];
try {
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));

  await page.goto(BASE + '?nosw&relay=1', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(800);

  // 1. Menu RTL & layout check
  const dir = await page.evaluate(() => document.documentElement.dir);
  assert.equal(dir, 'rtl', 'Document should be RTL');
  await page.screenshot({ path: OUT + '01-menu.png' });

  // Printable QR modal check
  await page.click('#btn-open-qr');
  await page.waitForTimeout(500);
  const qrCount = await page.locator('#qr-grid canvas.qr-canvas').count();
  assert.equal(qrCount, 4, 'Should render 4 QR canvases');
  await page.screenshot({ path: OUT + '05-qr-codes.png' });
  await page.click('#btn-close-qr');
  await page.waitForTimeout(250);

  // 2. Start Demo Solo PvP -> verify M4 firing, muzzle flash, brass shells, ammo, reload, weapon switch, Sniper ADS
  await page.check('#chk-demo');
  await page.click('#btn-solo');
  await page.waitForTimeout(1000);

  const initAmmo = await page.evaluate(() => ({
    weapon: window.__game.weaponId,
    mag: window.__game.ammo.m4.mag,
    res: window.__game.ammo.m4.reserve,
    demo: window.__game.inDemoMode
  }));
  assert.equal(initAmmo.weapon, 'm4');
  assert.equal(initAmmo.mag, 30);
  assert.equal(initAmmo.demo, true);

  // Fire a short full-auto burst & capture mid-burst with muzzle flash + brass shells
  await page.evaluate(() => {
    const g = window.__game;
    g.startFire();
  });
  await page.waitForTimeout(320);
  // Trigger one fresh shot and hold flash visible for the screenshot frame so star flash + brass shells are crisp
  const fireState = await page.evaluate(() => {
    const g = window.__game;
    g.lastShotAt = 0;
    g._tryShoot();
    g.scene3d.weapons.flashTimer = 0.5; // keep flash visible across headless screenshot capture
    return {
      mag: g.ammo.m4.mag,
      shells: g.scene3d.weapons.getActiveShellCount(),
      flashVisible: g.scene3d.weapons.muzzleFlash.visible,
      recoilZ: g.scene3d.weapons.recoilZ
    };
  });
  await page.waitForTimeout(40);
  await page.screenshot({ path: OUT + '02-m4-firing.png' });
  await page.evaluate(() => window.__game.stopFire());

  assert.ok(fireState.mag < 30, 'Ammo should decrement on firing');
  assert.ok(fireState.shells >= 1, 'Brass shell casings should eject');
  assert.equal(fireState.flashVisible, true, 'Muzzle flash should be visible on shot');
  assert.ok(fireState.recoilZ > 0.01, 'Weapon should recoil');

  // Reload test
  await page.click('#btn-reload');
  await page.waitForTimeout(2100);
  const afterReload = await page.evaluate(() => window.__game.ammo.m4.mag);
  assert.equal(afterReload, 30, 'Reload should restore full 30-round M4 mag');

  // Weapon switch M4 -> Glock 19 -> M24 Sniper
  await page.click('#btn-weapon');
  const w2 = await page.evaluate(() => window.__game.weaponId);
  assert.equal(w2, 'pistol', 'Should switch to Glock 19');
  await page.click('#btn-weapon');
  const w3 = await page.evaluate(() => window.__game.weaponId);
  assert.equal(w3, 'sniper', 'Should switch to M24 Sniper');

  // Sniper ADS scope overlay
  await page.click('#btn-ads');
  await page.waitForTimeout(450);
  const scopeState = await page.evaluate(() => ({
    scopeHidden: document.getElementById('sniper-scope').classList.contains('hidden'),
    fov: window.__game.scene3d.targetFov
  }));
  assert.equal(scopeState.scopeHidden, false, 'Sniper scope overlay should be visible');
  assert.equal(scopeState.fov, 26, 'Sniper ADS should zoom FOV to 26');
  await page.screenshot({ path: OUT + '03-sniper-scope.png' });

  // 3. Co-op mode: spawn virtual drones, screenshot, aim & eliminate one
  await page.click('#btn-exit');
  await page.waitForTimeout(300);
  await page.click('#mode-group [data-mode="coop"]');
  await page.click('#btn-solo');
  await page.waitForTimeout(900);

  // Arrange 3 drones cleanly in front of the player camera for crisp screenshot & shooting test
  const coopSetup = await page.evaluate(() => {
    const g = window.__game;
    const list = Array.from(g.coopEnemies.values());
    if (list[0]) { list[0].angle = 0.0; list[0].dist = 8.5; list[0].y = 0.4; list[0].speed = 0; list[0].charging = true; list[0].chargeUntil = Date.now() + 9000; }
    if (list[1]) { list[1].angle = -0.32; list[1].dist = 10.5; list[1].y = 1.2; list[1].speed = 0; }
    if (list[2]) { list[2].angle = 0.36; list[2].dist = 9.5; list[2].y = 0.9; list[2].speed = 0; }
    g.input.yaw = 0;
    g.input.pitch = 0.04;
    return { count: list.length };
  });
  assert.ok(coopSetup.count >= 3, 'Co-op should spawn virtual drones');
  await page.waitForTimeout(350);
  await page.screenshot({ path: OUT + '04-coop-drones.png' });

  // Shoot the centered drone until eliminated
  const coopKill = await page.evaluate(() => {
    const g = window.__game;
    const target = Array.from(g.coopEnemies.values())[0];
    const startCount = g.coopEnemies.size;
    // Aim directly at target
    const dx = target.x, dy = target.y, dz = target.z;
    g.input.yaw = Math.atan2(-dx, -dz);
    g.input.pitch = Math.atan2(dy, Math.hypot(dx, dz));
    g.scene3d.setCameraOrientation(g.input.yaw, g.input.pitch);
    for (let i = 0; i < 6; i++) {
      g.lastShotAt = 0;
      g._tryShoot();
    }
    const me = g.players.get(g.myId);
    return { startCount, endCount: g.coopEnemies.size, kills: me.kills };
  });
  assert.ok(coopKill.endCount < coopKill.startCount, 'Shooting drone should eliminate it');
  assert.ok(coopKill.kills >= 1, 'Co-op kill count should increment');

  // Filter out expected TF.js CDN/offline warning if network blocked
  const fatalErrors = errors.filter((e) => !e.includes('tfhub') && !e.includes('storage.googleapis.com') && !e.includes('Failed to fetch'));
  assert.equal(fatalErrors.length, 0, 'Unexpected console/page errors: ' + fatalErrors.join('; '));

  console.log('SMOKE TEST PASSED:', JSON.stringify({ fireState, afterReload, scopeState, coopKill }));
} finally {
  await browser.close();
  srv.kill();
}
