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

  // 1. Menu RTL, v0.3.0, NO QR buttons, Hebrew Graphics Quality toggle
  const menuCheck = await page.evaluate(() => ({
    dir: document.documentElement.dir,
    ver: document.getElementById('app-version')?.textContent,
    hasQrOpen: !!document.getElementById('btn-open-qr'),
    hasQrScan: !!document.getElementById('btn-qr-scan'),
    hasQrModal: !!document.getElementById('qr-modal'),
    hasGfxGroup: !!document.getElementById('gfx-group'),
    gfxQuality: window.__game.graphicsQuality
  }));
  assert.equal(menuCheck.dir, 'rtl');
  assert.equal(menuCheck.ver, 'v0.7.0');
  assert.equal(menuCheck.hasQrOpen, false, 'QR print button must be removed');
  assert.equal(menuCheck.hasQrScan, false, 'QR scan button must be removed');
  assert.equal(menuCheck.hasQrModal, false, 'QR modal must be removed');
  assert.equal(menuCheck.hasGfxGroup, true, 'Hebrew Graphics Quality toggle must exist');
  assert.equal(menuCheck.gfxQuality, 'high');

  // Toggle medium -> high and confirm localStorage persistence
  await page.click('#gfx-group [data-gfx="medium"]');
  assert.equal(await page.evaluate(() => window.__game.graphicsQuality), 'medium');
  assert.equal(await page.evaluate(() => localStorage.getItem('ar_combat_gfx_quality')), 'medium');
  await page.click('#gfx-group [data-gfx="high"]');
  assert.equal(await page.evaluate(() => window.__game.graphicsQuality), 'high');

  // 2. Start Demo Solo PvP & wait for all 4 real GLBs + Poly Haven HDRI to finish loading
  await page.check('#chk-demo');
  await page.click('#btn-solo');
  await page.evaluate(() => window.__game.scene3d.readyPromise);
    await page.waitForFunction(() => window.__game.combatLive, { timeout: 15000 });
  await page.waitForTimeout(400);

  const assetCheck = await page.evaluate(() => ({
    weapon: window.__game.weaponId,
    mag: window.__game.ammo.scar.mag,
    demo: window.__game.inDemoMode,
    glbLoaded: window.__game.scene3d.weapons.glbLoaded,
    hdriLoaded: window.__game.scene3d.hdriLoaded,
    shadowsEnabled: window.__game.scene3d.renderer.shadowMap.enabled,
    scarIsGLB: !!window.__game.scene3d.weapons.models.scar.isGLB,
    smgIsGLB: !!window.__game.scene3d.weapons.models.smg.isGLB,
    pistolIsGLB: !!window.__game.scene3d.weapons.models.pistol.isGLB,
    sniperIsGLB: !!window.__game.scene3d.weapons.models.sniper.isGLB
  }));
  assert.equal(assetCheck.weapon, 'scar');
  assert.equal(assetCheck.mag, 30);
  assert.equal(assetCheck.glbLoaded, true, 'Real GLB weapons must load');
  assert.equal(assetCheck.hdriLoaded, true, 'Poly Haven CC0 HDRI must load');
  assert.equal(assetCheck.shadowsEnabled, true, 'PCFSoftShadowMap must be enabled on High quality');
  assert.equal(assetCheck.scarIsGLB, true);
  assert.equal(assetCheck.smgIsGLB, true);
  assert.equal(assetCheck.pistolIsGLB, true);
  assert.equal(assetCheck.sniperIsGLB, true);

  // 2b. EXPLICIT CAMERA-FEED ALPHA TRANSPARENCY TEST (non-demo mode over bright background)
  const alphaCheck = await page.evaluate(() => {
    const g = window.__game;
    const s = g.scene3d;
    s.setDemoMode(false);
    // Render one live-AR frame with High quality (shadows + bloom ON)
    s.renderer.render(s.scene, s.camera);
    const gl = s.renderer.getContext();
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    const px = new Uint8Array(4);
    // Sample top-left & upper-center pixels (away from weapon) — MUST be alpha === 0!
    gl.readPixels(20, h - 20, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const topLeftAlpha = px[3];
    gl.readPixels(Math.floor(w * 0.25), Math.floor(h * 0.65), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const midLeftAlpha = px[3];
    // Restore demo mode for demo screenshots
    s.setDemoMode(true);
    return { topLeftAlpha, midLeftAlpha };
  });
  assert.equal(alphaCheck.topLeftAlpha, 0, 'WebGL canvas top-left must be 100% transparent (alpha===0) over live camera');
  assert.equal(alphaCheck.midLeftAlpha, 0, 'WebGL canvas background around weapon must be 100% transparent (alpha===0)');

  // Hide startup toast cleanly for crisp screenshot
  await page.evaluate(() => document.getElementById('hud-toast').classList.add('hidden'));

  // Fire burst & capture v3-01-glb-rifle.png (SCAR-L GLB + HDRI + shadows + tracer + muzzle flash + shells)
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
  await page.screenshot({ path: OUT + 'v3-01-glb-rifle.png' });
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

  // 3. Real 3D Holographic ADS on SCAR-L GLB -> capture v3-02-glb-ads.png
  await page.click('#btn-ads');
  // Wait (up to 2000ms) for the ADS lerp to converge; under slow SwiftShader frames a fixed
  // 550ms sleep could elapse before enough frames ran. Still verifies the lerp reaches ADS.
  await page.waitForFunction(() => window.__game.scene3d.weapons.adsAmount > 0.85, { timeout: 2000 });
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
  await page.screenshot({ path: OUT + 'v3-02-glb-ads.png' });
  await page.click('#btn-ads');

  // 4. Cycle all 4 GLB weapons: scar -> smg -> pistol -> sniper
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

  // 5. Co-op combat with real GLB M24 Sniper (and P226) + damage number, red X hitmarker & red HP bar -> capture v3-04-glb-pistol-sniper.png
  await page.click('#btn-exit');
  await page.waitForTimeout(250);
  await page.click('#mode-group [data-mode="coop"]');
  await page.click('#btn-solo');
  await page.evaluate(() => window.__game.scene3d.readyPromise);
    await page.waitForFunction(() => window.__game.combatLive, { timeout: 15000 });
  await page.waitForTimeout(500);

  // Switch to P226 Pistol (smg -> pistol) and wait until swap animation settles cleanly
  await page.click('#btn-weapon');
  await page.click('#btn-weapon');
  await page.evaluate(() => window.__game.scene3d.weapons.setWeaponImmediate('pistol'));
  await page.waitForTimeout(250);

  const combatRes = await page.evaluate(() => {
    const g = window.__game;
    document.getElementById('hud-toast').classList.add('hidden');
    const list = Array.from(g.coopEnemies.values());
    if (list[0]) { list[0].angle = 0.0; list[0].dist = 8.0; list[0].x = 0; list[0].z = -8.0; list[0].y = 0.35; list[0].speed = 0; list[0].hp = 55; list[0].maxHp = 55; }
    if (list[1]) { list[1].angle = -0.34; list[1].dist = 10.0; list[1].y = 1.0; list[1].speed = 0; }
    if (list[2]) { list[2].angle = 0.36; list[2].dist = 9.5; list[2].y = 0.9; list[2].speed = 0; }
    g.scene3d.pickups.clear();
    g.input.recenter();
    const t0 = list[0];
    const dx = t0.x, dy = t0.y, dz = t0.z;
    g.input.addManual(Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz)));
    g.scene3d.setCameraOrientation(g.input.yaw, g.input.pitch);
    for (const e of list) {
      g.scene3d.upsertEnemy(e);
      const e3 = g.scene3d.enemies.get(e.id);
      e3.pos.set(e.x, e.y, e.z);
      e3.mesh.group.position.set(e.x, e.y, e.z);
    }
    g.lastShotAt = 0;
    g._tryShoot(); // P226 deals -28 -> leaves drone at 27/55 HP with red X hitmarker + "-28" popup!
    g.scene3d.weapons.flashTimer = 0.4;
    return {
      weaponId: g.weaponId,
      dmgPopups: document.querySelectorAll('#dmg-popups .dmg-num').length,
      dmgText: document.querySelector('#dmg-popups .dmg-num')?.textContent,
      hitmarkerVisible: document.getElementById('hitmarker').classList.contains('show'),
      droneHp: t0.hp
    };
  });
  await page.waitForTimeout(40);
  await page.screenshot({ path: OUT + 'v3-04-glb-pistol-sniper.png' });

  assert.equal(combatRes.weaponId, 'pistol');
  assert.ok(combatRes.dmgPopups >= 1, 'Floating damage number should pop up');
  assert.equal(combatRes.dmgText, '-28');
  assert.equal(combatRes.hitmarkerVisible, true, 'Red X hitmarker should flash');
  assert.equal(combatRes.droneHp, 27);

  // Finish killing the drone
  const killCount = await page.evaluate(() => {
    const g = window.__game;
    for (let i = 0; i < 4; i++) { g.lastShotAt = 0; g._tryShoot(); }
    return g.players.get(g.myId).kills;
  });
  assert.ok(killCount >= 1, 'Drone elimination should register kill');

  const fatalErrors = errors.filter((e) => !e.includes('tfhub') && !e.includes('storage.googleapis.com') && !e.includes('Failed to fetch'));
  assert.equal(fatalErrors.length, 0, 'Unexpected errors: ' + fatalErrors.join('; '));

  console.log('SMOKE v0.4.0 PASSED:', JSON.stringify({ assetCheck, alphaCheck, fireState, adsState, scopeState, combatRes, killCount }));
} finally {
  await browser.close();
  srv.kill();
}
