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
  await page.waitForTimeout(700);

  // 1. Menu RTL, v0.2.0 & NO QR buttons
  const menuCheck = await page.evaluate(() => ({
    dir: document.documentElement.dir,
    ver: document.getElementById('app-version')?.textContent,
    hasQrOpen: !!document.getElementById('btn-open-qr'),
    hasQrScan: !!document.getElementById('btn-qr-scan'),
    hasQrModal: !!document.getElementById('qr-modal')
  }));
  assert.equal(menuCheck.dir, 'rtl');
  assert.equal(menuCheck.ver, 'v0.2.0');
  assert.equal(menuCheck.hasQrOpen, false, 'QR print button must be removed');
  assert.equal(menuCheck.hasQrScan, false, 'QR scan button must be removed');
  assert.equal(menuCheck.hasQrModal, false, 'QR modal must be removed');

  // 2. Start Demo Solo PvP -> SCAR-L PBR firing with tracer, muzzle flash & brass shells
  await page.check('#chk-demo');
  await page.click('#btn-solo');
  await page.waitForTimeout(900);

  const initAmmo = await page.evaluate(() => ({
    weapon: window.__game.weaponId,
    mag: window.__game.ammo.scar.mag,
    demo: window.__game.inDemoMode
  }));
  assert.equal(initAmmo.weapon, 'scar');
  assert.equal(initAmmo.mag, 30);
  assert.equal(initAmmo.demo, true);

  // Hide startup toast cleanly for crisp screenshot
  await page.evaluate(() => document.getElementById('hud-toast').classList.add('hidden'));

  // Fire burst & capture v2-01-rifle-pbr.png with tracer, star flash & brass shells
  await page.evaluate(() => window.__game.startFire());
  await page.waitForTimeout(260);
  const fireState = await page.evaluate(() => {
    const g = window.__game;
    g.lastShotAt = 0;
    g._tryShoot();
    g.scene3d.weapons.flashTimer = 0.5;
    if (g.scene3d.tracers.length > 0) g.scene3d.tracers[g.scene3d.tracers.length - 1].life = 0.5;
    return {
      mag: g.ammo.scar.mag,
      shells: g.scene3d.weapons.getActiveShellCount(),
      tracers: g.scene3d.tracers.length,
      flashVisible: g.scene3d.weapons.muzzleFlash.visible,
      recoilZ: g.scene3d.weapons.recoilZ
    };
  });
  await page.waitForTimeout(35);
  await page.screenshot({ path: OUT + 'v2-01-rifle-pbr.png' });
  await page.evaluate(() => window.__game.stopFire());

  assert.ok(fireState.mag < 30, 'Ammo should decrement');
  assert.ok(fireState.shells >= 1, 'Brass shells should eject');
  assert.ok(fireState.tracers >= 1, 'Glowing tracer streak should spawn');
  assert.equal(fireState.flashVisible, true, 'Muzzle flash should be visible');

  // Reload test
  await page.click('#btn-reload');
  await page.waitForTimeout(2050);
  const afterReload = await page.evaluate(() => window.__game.ammo.scar.mag);
  assert.equal(afterReload, 30, 'Reload should restore 30-round SCAR-L mag');

  // 3. Real 3D Holographic ADS on SCAR-L -> capture v2-02-ads-holo.png
  await page.click('#btn-ads');
  await page.waitForTimeout(550);
  const adsState = await page.evaluate(() => ({
    ads: window.__game.ads,
    adsAmount: window.__game.scene3d.weapons.adsAmount,
    crosshairHidden: document.getElementById('crosshair').classList.contains('hidden'),
    fov: window.__game.scene3d.targetFov
  }));
  assert.equal(adsState.ads, true);
  assert.ok(adsState.adsAmount > 0.85, 'Weapon should lerp to center ADS');
  assert.equal(adsState.crosshairHidden, true, 'Default crosshair should hide in 3D holo ADS');
  assert.equal(adsState.fov, 45, 'SCAR-L ADS FOV should zoom to 45');
  await page.screenshot({ path: OUT + 'v2-02-ads-holo.png' });
  await page.click('#btn-ads');

  // 4. Cycle all 4 weapons: scar -> smg -> pistol -> sniper
  await page.click('#btn-weapon');
  assert.equal(await page.evaluate(() => window.__game.weaponId), 'smg');
  await page.click('#btn-weapon');
  assert.equal(await page.evaluate(() => window.__game.weaponId), 'pistol');
  await page.click('#btn-weapon');
  assert.equal(await page.evaluate(() => window.__game.weaponId), 'sniper');
  await page.waitForTimeout(450);

  // Sniper 2.5x scope check
  await page.click('#btn-ads');
  await page.waitForTimeout(350);
  const scopeState = await page.evaluate(() => ({
    scopeVisible: !document.getElementById('sniper-scope').classList.contains('hidden'),
    fov: window.__game.scene3d.targetFov
  }));
  assert.equal(scopeState.scopeVisible, true);
  assert.equal(scopeState.fov, 26);

  // 5. Co-op combat with floating damage number, red X hitmarker & red HP bar -> capture v2-04-combat-damage.png
  await page.click('#btn-exit');
  await page.waitForTimeout(250);
  await page.click('#mode-group [data-mode="coop"]');
  await page.click('#btn-solo');
  await page.waitForTimeout(900);

  const combatRes = await page.evaluate(() => {
    const g = window.__game;
    document.getElementById('hud-toast').classList.add('hidden');
    const list = Array.from(g.coopEnemies.values());
    if (list[0]) { list[0].angle = 0.0; list[0].dist = 8.0; list[0].x = 0; list[0].z = -8.0; list[0].y = 0.35; list[0].speed = 0; list[0].hp = 55; list[0].maxHp = 55; }
    if (list[1]) { list[1].angle = -0.34; list[1].dist = 10.0; list[1].y = 1.0; list[1].speed = 0; }
    if (list[2]) { list[2].angle = 0.36; list[2].dist = 9.5; list[2].y = 0.9; list[2].speed = 0; }
    g.scene3d.pickups.clear(); // keep drones uncluttered in combat shot
    g.input.recenter();
    const t0 = list[0];
    const dx = t0.x, dy = t0.y, dz = t0.z;
    g.input.addManual(Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz)));
    g.scene3d.setCameraOrientation(g.input.yaw, g.input.pitch);
    // Sync enemy mesh positions before shooting
    for (const e of list) {
      g.scene3d.upsertEnemy(e);
      const e3 = g.scene3d.enemies.get(e.id);
      e3.pos.set(e.x, e.y, e.z);
      e3.mesh.group.position.set(e.x, e.y, e.z);
    }
    g.lastShotAt = 0;
    g._tryShoot(); // deals -22 -> leaves drone at 33/55 HP with red X hitmarker + "-22" popup!
    g.scene3d.weapons.flashTimer = 0.4;
    return {
      dmgPopups: document.querySelectorAll('#dmg-popups .dmg-num').length,
      dmgText: document.querySelector('#dmg-popups .dmg-num')?.textContent,
      hitmarkerVisible: document.getElementById('hitmarker').classList.contains('show'),
      droneHp: t0.hp
    };
  });
  await page.waitForTimeout(40);
  await page.screenshot({ path: OUT + 'v2-04-combat-damage.png' });

  assert.ok(combatRes.dmgPopups >= 1, 'Floating damage number should pop up');
  assert.equal(combatRes.dmgText, '-22');
  assert.equal(combatRes.hitmarkerVisible, true, 'Red X hitmarker should flash');
  assert.equal(combatRes.droneHp, 33);

  // Finish killing the drone
  const killCount = await page.evaluate(() => {
    const g = window.__game;
    for (let i = 0; i < 4; i++) { g.lastShotAt = 0; g._tryShoot(); }
    return g.players.get(g.myId).kills;
  });
  assert.ok(killCount >= 1, 'Drone elimination should register kill');

  const fatalErrors = errors.filter((e) => !e.includes('tfhub') && !e.includes('storage.googleapis.com') && !e.includes('Failed to fetch'));
  assert.equal(fatalErrors.length, 0, 'Unexpected errors: ' + fatalErrors.join('; '));

  console.log('SMOKE v0.2.0 PASSED:', JSON.stringify({ fireState, adsState, scopeState, combatRes, killCount }));
} finally {
  await browser.close();
  srv.kill();
}
