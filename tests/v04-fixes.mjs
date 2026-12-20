import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const PORT = 8193;
const BASE = `http://127.0.0.1:${PORT}/`;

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
    '--autoplay-policy=no-user-gesture-required',
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream'
  ]
});

const results = {};
const errors = [];
const OPTS = { viewport: { width: 844, height: 390 }, deviceScaleFactor: 1 };
async function newPage(opts = OPTS) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE + '?nosw&relay=1', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(400);
  return { ctx, page };
}
const live = (page, timeout = 30000) => page.waitForFunction(() => window.__game.combatLive, { timeout });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function hostRoom(host) {
  await host.click('#btn-create-room');
  await host.waitForSelector('#lobby-room:not(.hidden)');
  return (await host.textContent('#lobby-code')).trim();
}
async function joinRoom(guest, code) {
  await guest.fill('#inp-room-code', code);
  await guest.click('#btn-join-room');
  await guest.waitForSelector('#lobby-room:not(.hidden)');
}

try {
  // ===== 1. Version + alpha transparency + ready phase & countdown before timer =====
  {
    const { ctx, page } = await newPage();
    assert.match(await page.textContent('#app-version'), /^v0\.(4|5|6|7)\.\d+$/);
    await page.check('#chk-demo');
    await page.click('#btn-solo');
    await page.waitForSelector('#hud:not(.hidden)');
    // During loading/ready/countdown: overlay visible, timer frozen at full duration, shooting disabled
    const early = await page.evaluate(() => ({
      overlay: !document.getElementById('ready-overlay').classList.contains('hidden'),
      phase: window.__game.roundPhase,
      live: window.__game.combatLive,
      timer: document.getElementById('hud-timer').textContent
    }));
    assert.equal(early.overlay, true, 'ready overlay should be visible before the round goes live');
    assert.equal(early.live, false);
    assert.equal(early.timer, '05:00');
    const shotDuringCountdown = await page.evaluate(() => {
      const g = window.__game;
      g._tryShoot();
      return g.ammo.scar.mag;
    });
    assert.equal(shotDuringCountdown, 30, 'shooting must be disabled before countdown ends');

    const seen = new Set();
    const t0 = Date.now();
    while (Date.now() - t0 < 30000) {
      const st = await page.evaluate(() => ({
        live: window.__game.combatLive,
        phase: window.__game.roundPhase,
        count: document.getElementById('ready-count').classList.contains('hidden') ? null : document.getElementById('ready-count').textContent,
        timer: document.getElementById('hud-timer').textContent
      }));
      if (st.count) seen.add(st.count);
      if (!st.live) assert.equal(st.timer, '05:00', 'round timer must not tick before countdown ends');
      if (st.live) break;
      await sleep(60);
    }
    assert.ok(seen.has('3') && seen.has('2') && seen.has('1'), 'countdown should show 3, 2, 1 — saw ' + [...seen].join(','));
    await page.waitForFunction(() => document.getElementById('hud-timer').textContent !== '05:00', { timeout: 8000 });
    const after = await page.evaluate(() => ({
      overlayHidden: document.getElementById('ready-overlay').classList.contains('hidden'),
      timer: document.getElementById('hud-timer').textContent,
      mag: (window.__game._tryShoot(), window.__game.ammo.scar.mag)
    }));
    assert.equal(after.overlayHidden, true);
    assert.ok(after.mag < 30, 'shooting enabled after GO');

    // alpha transparency over camera feed
    const alpha = await page.evaluate(() => {
      const s = window.__game.scene3d;
      s.setDemoMode(false);
      s.renderer.render(s.scene, s.camera);
      const gl = s.renderer.getContext();
      const px = new Uint8Array(4);
      gl.readPixels(20, gl.drawingBufferHeight - 20, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      s.setDemoMode(true);
      return px[3];
    });
    assert.equal(alpha, 0, 'camera feed alpha must stay 0');
    results.ready = { early, seen: [...seen], after, alpha };
    await ctx.close();
  }

  // ===== 2. Solo training kills only when target HP reaches 0 =====
  {
    const { ctx, page } = await newPage();
    await page.check('#chk-demo');
    await page.click('#btn-solo');
    await live(page);
    const r = await page.evaluate(async () => {
      const g = window.__game;
      g.detector.setTestDetections([{ x: 0.35, y: 0.2, w: 0.3, h: 0.64, score: 0.95, shirtColor: 'red', shirtConfidence: 0.9 }]);
      const kills = () => g.players.get(g.myId).kills;
      const out = [];
      for (let i = 0; i < 4; i++) {
        g.lastShotAt = 0;
        g._tryShoot(); // SCAR-L 22 dmg
        out.push(kills());
      }
      const popups = document.querySelectorAll('#dmg-popups .dmg-num').length;
      const hitmarker = document.getElementById('hitmarker').classList.contains('show');
      g.lastShotAt = 0; g._tryShoot(); // 5th hit: 110 >= 100 -> kill
      return { out, afterFifth: kills(), popups, hitmarker };
    });
    assert.deepEqual(r.out, [0, 0, 0, 0], 'solo hits must not each count as kills');
    assert.equal(r.afterFifth, 1, 'kill counted when solo target HP reaches 0');
    assert.ok(r.popups >= 1, 'damage numbers still shown on hit');
    results.solo = r;
    await ctx.close();
  }

  // ===== 3. Coordinate mapping helper =====
  {
    const { ctx, page } = await newPage();
    const r = await page.evaluate(() => {
      const T = window.__arTest;
      const out = {};
      // Portrait viewport 390x844, video 1280x720 -> cover crops left/right heavily
      out.portraitCrop = T.computeCoverCrop(1280, 720, 390, 844);
      // Center always maps to center
      out.portraitCenter = T.videoToScreenNorm(0.5, 0.5, 1280, 720, 390, 844, 1);
      // A point at video x=0.5 should be screen center; video edge x=0 is off-screen left
      out.portraitLeftEdge = T.videoToScreenNorm(0, 0.5, 1280, 720, 390, 844, 1);
      // Ultrawide 1600x500 viewport, video 1280x720 -> crops top/bottom
      out.wideCrop = T.computeCoverCrop(1280, 720, 1600, 500);
      out.wideTop = T.videoToScreenNorm(0.5, 0, 1280, 720, 1600, 500, 1);
      // Landscape matching aspect: identity
      out.same = T.videoToScreenNorm(0.25, 0.75, 1280, 720, 1280, 720, 1);
      // Zoom 2x around center doubles offset from center
      out.zoom = T.videoToScreenNorm(0.6, 0.5, 1280, 720, 1280, 720, 2);
      // Inverse round trip with crop + zoom
      const s = T.videoToScreenNorm(0.42, 0.61, 1280, 720, 390, 844, 1.25);
      out.roundTrip = T.screenToVideoNorm(s.x, s.y, 1280, 720, 390, 844, 1.25);
      return out;
    });
    const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;
    // portrait: visible width = 720 * 390/844
    assert.ok(near(r.portraitCrop.srcW, 720 * 390 / 844, 1e-6), 'portrait crop width');
    assert.ok(near(r.portraitCrop.srcH, 720));
    assert.ok(near(r.portraitCrop.srcX, (1280 - 720 * 390 / 844) / 2));
    assert.ok(near(r.portraitCenter.x, 0.5) && near(r.portraitCenter.y, 0.5));
    assert.ok(r.portraitLeftEdge.x < 0, 'video left edge is cropped off-screen in portrait');
    // ultrawide: visible height = 1280 * 500/1600 = 400
    assert.ok(near(r.wideCrop.srcH, 400) && near(r.wideCrop.srcW, 1280));
    assert.ok(near(r.wideCrop.srcY, 160));
    assert.ok(r.wideTop.y < 0, 'video top edge cropped off-screen on ultrawide');
    assert.ok(near(r.same.x, 0.25) && near(r.same.y, 0.75));
    assert.ok(near(r.zoom.x, 0.7), 'zoom scales offset from center');
    assert.ok(near(r.roundTrip.x, 0.42, 1e-9) && near(r.roundTrip.y, 0.61, 1e-9), 'round trip');
    results.mapping = r;
    await ctx.close();
  }

  // ===== 4. Target resolution logic (3+ players uncertain color) =====
  {
    const { ctx, page } = await newPage();
    const r = await page.evaluate(() => {
      const R = window.__arTest.resolvePvpTargetByColor;
      const opps = [{ id: 'a', shirtColor: 'blue' }, { id: 'b', shirtColor: 'green' }];
      return {
        uncertain: R(opps, { shirtColor: 'blue', shirtConfidence: 0.3, score: 0.95 }),
        noMatch: R(opps, { shirtColor: 'yellow', shirtConfidence: 0.9, score: 0.95 }),
        confident: R(opps, { shirtColor: 'green', shirtConfidence: 0.85, score: 0.95 }),
        dup: R([{ id: 'a', shirtColor: 'blue' }, { id: 'b', shirtColor: 'blue' }], { shirtColor: 'blue', shirtConfidence: 0.9 }),
        oneOnOne: R([{ id: 'a', shirtColor: 'blue' }], { shirtColor: 'yellow', shirtConfidence: 0.2, score: 0.9 }),
        oneOnOneWeak: R([{ id: 'a', shirtColor: 'blue' }], { shirtColor: 'yellow', shirtConfidence: 0.2, score: 0.3 }),
        free: window.__arTest.pickFreeShirtColor('red', ['red', 'blue'])
      };
    });
    assert.equal(r.uncertain.target, null, 'uncertain color with 2 opponents must not hit first opponent');
    assert.equal(r.noMatch.target, null);
    assert.equal(r.confident.target.id, 'b');
    assert.equal(r.dup.target, null);
    assert.equal(r.oneOnOne.target.id, 'a', '1v1 high-confidence person detection hits the single opponent');
    assert.equal(r.oneOnOneWeak.target, null);
    assert.equal(r.free, 'green');
    results.resolve = r;
    await ctx.close();
  }

  // ===== 5. Multiplayer: duplicate colors, 3+ uncertain, pickup sync, validation, guest rematch, camera stop =====
  {
    const A = await newPage();
    const B = await newPage();
    const C = await newPage();
    const host = A.page, g1 = B.page, g2 = C.page;
    for (const p of [host, g1, g2]) await p.check('#chk-demo');
    await host.fill('#inp-name', 'מארח');
    await g1.fill('#inp-name', 'אורח1'); // leaves default red -> duplicate of host red
    await g2.fill('#inp-name', 'אורח2');
    await g2.click('#shirt-swatches [data-color="blue"]');
    const code = await hostRoom(host);
    await joinRoom(g1, code);
    await joinRoom(g2, code);
    await host.waitForFunction(() => window.__game.players.size === 3, { timeout: 8000 });
    await g1.waitForTimeout(400);
    const colors = await host.evaluate(() => [...window.__game.players.values()].map((p) => p.shirtColor));
    assert.equal(new Set(colors).size, 3, 'host must enforce unique shirt colors: ' + colors.join(','));
    const g1Color = await g1.evaluate(() => window.__game.shirtColor);
    assert.notEqual(g1Color, 'red', 'guest with taken color should be reassigned');
    // host tries to pick a taken color -> rejected
    const hostPick = await host.evaluate((c) => {
      const before = window.__game.shirtColor;
      const ok = window.__game._chooseShirtColor(c);
      return { ok, before, after: window.__game.shirtColor };
    }, g1Color);
    assert.equal(hostPick.ok, false);
    assert.equal(hostPick.after, hostPick.before);
    const disabledTaken = await host.evaluate((c) => document.querySelector(`#shirt-swatches [data-color="${c}"]`).disabled, g1Color);
    assert.equal(disabledTaken, true, 'taken color swatch disabled in lobby');
    results.colors = { colors, g1Color, hostPick };

    await host.click('#btn-start-match');
    await Promise.all([live(host), live(g1), live(g2)]);

    // 3+ players: uncertain color detection must NOT damage first opponent
    const ids = await host.evaluate(() => [...window.__game.players.values()].map((p) => ({ id: p.id, name: p.name })));
    const before = await host.evaluate(() => [...window.__game.players.values()].map((p) => p.hp + p.shield));
    const uncertain = await host.evaluate(async () => {
      const g = window.__game;
      g.detector.setTestDetections([{ x: 0.35, y: 0.2, w: 0.3, h: 0.64, score: 0.95, shirtColor: 'blue', shirtConfidence: 0.25 }]);
      g.lastShotAt = 0;
      g._tryShoot();
      await new Promise((r) => setTimeout(r, 300));
      return {
        totals: [...g.players.values()].map((p) => p.hp + p.shield),
        toast: document.getElementById('hud-toast').textContent,
        res: g.lastPvpResolution
      };
    });
    assert.deepEqual(uncertain.totals, before, 'uncertain 3+ player shot must not damage anyone');
    assert.ok(uncertain.toast.includes('זיהוי לא ודאי'), 'Hebrew uncertain feedback, got: ' + uncertain.toast);
    results.uncertain = uncertain;

    // Confident color hit damages the matching opponent only
    const g2Info = await g2.evaluate(() => ({ id: window.__game.myId, color: window.__game.shirtColor }));
    await host.evaluate(async (color) => {
      const g = window.__game;
      g.detector.setTestDetections([{ x: 0.35, y: 0.2, w: 0.3, h: 0.64, score: 0.95, shirtColor: color, shirtConfidence: 0.9 }]);
      g.lastShotAt = 0;
      g._tryShoot();
    }, g2Info.color);
    await g2.waitForFunction(() => window.__game.shield < 50, { timeout: 5000 });
    const g1Shield = await g1.evaluate(() => window.__game.shield);
    assert.equal(g1Shield, 50, 'other guest untouched');

    // Host-side damage validation: tampered dmg, invalid weapon, dead attacker
    const g1Id = await g1.evaluate(() => window.__game.myId);
    const hostId = await host.evaluate(() => window.__game.myId);
    const val = {};
    const snap = () => host.evaluate((id) => { const p = window.__game.players.get(id); return p.hp + p.shield; }, hostId);
    const h0 = await snap();
    await g1.evaluate((tid) => window.__game.net.send({ t: 'hit', targetId: tid, dmg: 9999, weaponId: 'pistol' }), hostId);
    await host.waitForFunction(() => window.__game.lastHitValidation, { timeout: 5000 });
    await sleep(400);
    const h1 = await snap();
    val.tamperedDrop = h0 - h1; // pistol = 28
    assert.equal(val.tamperedDrop, 28, 'tampered dmg must be replaced by weapon definition damage');

    await g1.evaluate((tid) => window.__game.net.send({ t: 'hit', targetId: tid, dmg: 50, weaponId: 'laser_of_doom' }), hostId);
    await sleep(400);
    val.afterInvalidWeapon = h0 - (await snap());
    assert.equal(val.afterInvalidWeapon, 28, 'invalid weapon rejected');
    val.invalidReason = await host.evaluate(() => window.__game.lastHitValidation.reason);
    assert.equal(val.invalidReason, 'invalid_weapon');

    // dead attacker
    await host.evaluate((id) => { window.__game.players.get(id).alive = false; }, g1Id);
    await g1.evaluate((tid) => window.__game.net.send({ t: 'hit', targetId: tid, dmg: 20, weaponId: 'sniper' }), hostId);
    await sleep(400);
    val.afterDeadAttacker = h0 - (await snap());
    assert.equal(val.afterDeadAttacker, 28, 'dead attacker cannot deal damage');
    assert.equal(await host.evaluate(() => window.__game.lastHitValidation.reason), 'dead_shooter');
    await host.evaluate((id) => { window.__game.players.get(id).alive = true; }, g1Id);
    results.validation = val;

    // Pickup sync: guest picks medkit + shield, then host broadcasts state -> values survive
    await g1.evaluate(() => { const g = window.__game; g.hp = 40; g.shield = 0; const me = g.players.get(g.myId); me.hp = 40; me.shield = 0; });
    // propagate guest's lowered vitals? host is authoritative; set host record directly for test determinism
    await host.evaluate((id) => { const p = window.__game.players.get(id); p.hp = 40; p.shield = 0; }, g1Id);
    await g1.evaluate(() => {
      const g = window.__game;
      g._onPickupCollected({ id: 'test-med-1', cfg: { kind: 'medkit', toast: '+50 חיים' } });
    });
    await host.waitForFunction((id) => window.__game.players.get(id).hp === 90, g1Id, { timeout: 5000 });
    await sleep(150);
    await g1.evaluate(() => {
      window.__game._onPickupCollected({ id: 'test-sh-1', cfg: { kind: 'shield', toast: '+50 מגן' } });
    });
    await host.waitForFunction((id) => window.__game.players.get(id).shield === 50, g1Id, { timeout: 5000 });
    // duplicate pickup id ignored
    await host.evaluate((id) => { window.__game.players.get(id).hp = 60; }, g1Id);
    await g1.evaluate(() => window.__game.net.send({ t: 'pickup', pickupId: 'test-med-1', kind: 'medkit' }));
    await sleep(400);
    assert.equal(await host.evaluate((id) => window.__game.players.get(id).hp, g1Id), 60, 'duplicate pickup id ignored');
    await host.evaluate((id) => { window.__game.players.get(id).hp = 90; }, g1Id);
    // Subsequent host state broadcast
    await host.evaluate(() => window.__game.net.send({ t: 'roster', mode: window.__game.mode, roster: window.__game._serializePlayers() }));
    await sleep(500);
    const pk = await g1.evaluate(() => ({ hp: window.__game.hp, shield: window.__game.shield }));
    assert.equal(pk.hp, 90, 'picked HP survives later host broadcast');
    assert.equal(pk.shield, 50, 'picked shield survives later host broadcast');
    results.pickup = pk;

    // Round end -> camera tracks stopped (simulate active stream tracks)
    await host.evaluate(() => {
      const g = window.__game;
      g._fakeTrack = { stopped: false, stop() { this.stopped = true; } };
      g.cameraFeed.stream = { getTracks: () => [g._fakeTrack] };
      g.cameraFeed.active = true;
      g.roundEndAt = Date.now() - 1;
    });
    await host.waitForFunction(() => window.__game.state === 'ended', { timeout: 8000 });
    await g1.waitForFunction(() => window.__game.state === 'ended', { timeout: 8000 });
    const camStopped = await host.evaluate(() => window.__game._fakeTrack.stopped && window.__game.cameraFeed.stream === null);
    assert.equal(camStopped, true, 'camera tracks stopped on round end');

    // Guest rematch button
    await g1.click('#btn-rematch');
    await sleep(300);
    const rematch = await g1.evaluate(() => ({
      text: document.getElementById('btn-rematch').textContent,
      endVisible: !document.getElementById('round-end-overlay').classList.contains('hidden'),
      state: window.__game.state
    }));
    assert.equal(rematch.text, 'ממתין למארח...');
    assert.equal(rematch.endVisible, true, 'guest rematch keeps end screen visible');
    assert.equal(rematch.state, 'ended');
    await host.waitForFunction(() => window.__game.rematchRequests.size === 1, { timeout: 5000 });

    // Host starts rematch -> everyone transitions together, camera re-init path runs
    await host.click('#btn-rematch');
    await Promise.all([
      host.waitForFunction(() => window.__game.state === 'playing', { timeout: 8000 }),
      g1.waitForFunction(() => window.__game.state === 'playing', { timeout: 8000 }),
      g2.waitForFunction(() => window.__game.state === 'playing', { timeout: 8000 })
    ]);
    await Promise.all([live(host), live(g1), live(g2)]);
    const rematchAfter = await g1.evaluate(() => ({
      endHidden: document.getElementById('round-end-overlay').classList.contains('hidden'),
      hp: window.__game.hp
    }));
    assert.equal(rematchAfter.endHidden, true);
    assert.equal(rematchAfter.hp, 100);
    results.endAndRematch = { camStopped, rematch, rematchAfter };

    await A.ctx.close(); await B.ctx.close(); await C.ctx.close();
  }

  // ===== 6. Co-op drone damage reaches non-host client =====
  {
    const A = await newPage();
    const B = await newPage();
    const host = A.page, guest = B.page;
    for (const p of [host, guest]) await p.check('#chk-demo');
    await host.click('#mode-group [data-mode="coop"]');
    const code = await hostRoom(host);
    await joinRoom(guest, code);
    await host.waitForFunction(() => window.__game.players.size === 2, { timeout: 8000 });
    await host.click('#btn-start-match');
    // Isolate this step: as soon as wave 1 spawns (during the countdown, before combat is live),
    // postpone live co-op enemy attacks on the host so only the forced attacks below can damage
    // players. Previously a live drone could hit the guest before or during the forced-damage
    // check (shield 36 before it, or 22 instead of 36 after it).
    await host.waitForFunction(() => window.__game.coopEnemies.size > 0, { timeout: 8000 });
    await host.evaluate(() => {
      const far = Date.now() + 10 * 60 * 1000;
      for (const e of window.__game.coopEnemies.values()) { e.charging = false; e.nextAttackAt = far; }
    });
    await Promise.all([live(host), live(guest)]);
    await guest.waitForFunction(() => window.__game.mode === 'coop', { timeout: 5000 });
    const guestId = await guest.evaluate(() => window.__game.myId);
    const before = await Promise.all([
      guest.evaluate(() => window.__game.shield),
      host.evaluate((id) => window.__game.players.get(id).shield, guestId)
    ]);
    assert.deepEqual(before, [50, 50], 'guest shield intact before forced drone damage');

    // Force deterministic drone attacks: repeatedly trigger distribution until the host's
    // authoritative record shows the guest was hit (checked on the host, synchronously, so a
    // slow relay can never cause an extra forced attack on the guest).
    let guestHit = false;
    for (let i = 0; i < 6 && !guestHit; i++) {
      await host.evaluate(() => window.__game._distributeCoopEnemyAttack({ type: 'drone' }, 14));
      guestHit = await host.evaluate((id) => window.__game.players.get(id).shield < 50, guestId);
    }
    assert.equal(guestHit, true, 'co-op drone damage must reach non-host client');
    await guest.waitForFunction(() => window.__game.shield < 50 || window.__game.hp < 100, { timeout: 5000 });
    const gState = await guest.evaluate(() => ({
      shield: window.__game.shield,
      alert: document.getElementById('dmg-direction').textContent,
      flash: true
    }));
    assert.equal(gState.shield, 36, 'guest shield reduced by drone damage 14');
    assert.ok(gState.alert.includes('נפגעת'), 'guest sees damage alert');
    const hostAuth = await host.evaluate((id) => window.__game.players.get(id).shield, guestId);
    assert.equal(hostAuth, 36, 'host authoritative record updated for guest');
    results.coop = gState;
    await A.ctx.close(); await B.ctx.close();
  }

  const fatal = errors.filter((e) => !e.includes('tfhub') && !e.includes('Failed to fetch'));
  assert.equal(fatal.length, 0, 'page errors: ' + fatal.join('; '));
  console.log('V04 FIXES PASSED:', JSON.stringify(results));
} finally {
  await browser.close();
  srv.kill();
}
