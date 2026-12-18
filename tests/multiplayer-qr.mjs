import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const PORT = 8190;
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
    '--autoplay-policy=no-user-gesture-required'
  ]
});

try {
  const opts = { viewport: { width: 844, height: 390 }, deviceScaleFactor: 1 };
  const ctxA = await browser.newContext(opts);
  const ctxB = await browser.newContext(opts);
  const host = await ctxA.newPage();
  const guest = await ctxB.newPage();

  await Promise.all([
    host.goto(BASE + '?nosw&relay=1', { waitUntil: 'domcontentloaded' }),
    guest.goto(BASE + '?nosw&relay=1', { waitUntil: 'domcontentloaded' })
  ]);
  await host.waitForTimeout(500);

  // Setup names, shirt colors & demo mode
  await host.fill('#inp-name', 'סהר');
  await host.check('#chk-demo');
  await guest.fill('#inp-name', 'עומר');
  await guest.click('#shirt-swatches [data-color="blue"]');
  await guest.check('#chk-demo');

  // Host creates room
  await host.click('#btn-create-room');
  await host.waitForSelector('#lobby-room:not(.hidden)');
  const roomCode = (await host.textContent('#lobby-code')).trim();
  assert.match(roomCode, /^\d{4}$/, 'Room code should be 4 digits');

  // Guest joins room
  await guest.fill('#inp-room-code', roomCode);
  await guest.click('#btn-join-room');
  await guest.waitForSelector('#lobby-room:not(.hidden)');
  await host.waitForTimeout(500);

  const playerCount = await host.evaluate(() => window.__game.players.size);
  assert.equal(playerCount, 2, 'Room should have 2 connected players');

  // Host starts PvP match
  await host.click('#btn-start-match');
  await Promise.all([
    host.waitForSelector('#hud:not(.hidden)'),
    guest.waitForSelector('#hud:not(.hidden)')
  ]);
  await host.waitForTimeout(500);

  // 4. Simulated AI person hit on Host -> syncs shield -> HP -> elimination -> respawn -> scoreboard
  await host.evaluate(() => {
    window.__game.detector.setTestDetections([
      { x: 0.35, y: 0.18, w: 0.30, h: 0.65, score: 0.94, shirtColor: 'blue' }
    ]);
  });

  // Fire 3 shots (3 * 22 = 66 dmg -> absorbs 50 shield + 16 HP -> Guest should have 0 shield, 84 HP)
  await host.evaluate(() => {
    const g = window.__game;
    for (let i = 0; i < 3; i++) { g.lastShotAt = 0; g._tryShoot(); }
  });
  await guest.waitForFunction(() => window.__game.shield === 0 && window.__game.hp === 84, { timeout: 5000 });
  const midGuest = await guest.evaluate(() => ({ hp: window.__game.hp, shield: window.__game.shield, alive: window.__game.alive }));
  assert.equal(midGuest.shield, 0, 'Guest shield should be depleted to 0');
  assert.equal(midGuest.hp, 84, 'Guest HP should be 84 after 66 total dmg');
  assert.equal(midGuest.alive, true, 'Guest should still be alive');

  // Fire 4 more shots (4 * 22 = 88 dmg -> eliminates Guest!)
  await host.evaluate(() => {
    const g = window.__game;
    for (let i = 0; i < 4; i++) { g.lastShotAt = 0; g._tryShoot(); }
  });
  await guest.waitForFunction(() => !window.__game.alive, { timeout: 5000 });

  const elimGuest = await guest.evaluate(() => ({
    hp: window.__game.hp,
    alive: window.__game.alive,
    respawnVisible: !document.getElementById('respawn-overlay').classList.contains('hidden'),
    deaths: window.__game.players.get(window.__game.myId).deaths
  }));
  const elimHost = await host.evaluate(() => ({
    kills: window.__game.players.get(window.__game.myId).kills
  }));
  assert.equal(elimGuest.alive, false, 'Guest should be eliminated');
  assert.equal(elimGuest.respawnVisible, true, 'Respawn overlay should be visible on Guest');
  assert.equal(elimGuest.deaths, 1, 'Guest deaths should be 1');
  assert.equal(elimHost.kills, 1, 'Host kills should be 1');

  // Wait for 5-second respawn countdown to finish
  await guest.waitForFunction(() => window.__game.alive && window.__game.hp === 100, { timeout: 8000 });
  const respawnedGuest = await guest.evaluate(() => ({
    alive: window.__game.alive,
    hp: window.__game.hp,
    shield: window.__game.shield,
    respawnVisible: !document.getElementById('respawn-overlay').classList.contains('hidden')
  }));
  assert.equal(respawnedGuest.alive, true, 'Guest should respawn after 5s');
  assert.equal(respawnedGuest.hp, 100);
  assert.equal(respawnedGuest.shield, 50);
  assert.equal(respawnedGuest.respawnVisible, false);

  // 5. QR Bonus Scanner end-to-end test: generate real ARCOMBAT:SHIELD QR canvas and decode it with jsQR
  const qrRes = await guest.evaluate(async () => {
    const g = window.__game;
    g.shield = 10;
    // Open QR modal briefly or render directly via qrcode inside the page using existing rendered QR card
    const modal = document.getElementById('qr-modal');
    // Render printable QR codes into an offscreen container using the real QR button logic
    document.getElementById('btn-open-qr').click();
    await new Promise((r) => setTimeout(r, 300));
    const shieldCanvas = document.querySelector('#qr-grid [data-code="ARCOMBAT:SHIELD"] canvas');
    const ctx = shieldCanvas.getContext('2d');
    const imgData = ctx.getImageData(0, 0, shieldCanvas.width, shieldCanvas.height);
    modal.classList.add('hidden');

    const firstScan = g.applyQRImageData(imgData);
    const shieldAfter = g.shield;
    const secondScan = g.applyQRImageData(imgData); // should hit 30s cooldown
    return { firstStatus: firstScan?.status, code: firstScan?.code, shieldAfter, secondStatus: secondScan?.status };
  });

  assert.equal(qrRes.firstStatus, 'ok', 'QR scanner should decode ARCOMBAT:SHIELD');
  assert.equal(qrRes.code, 'ARCOMBAT:SHIELD');
  assert.equal(qrRes.shieldAfter, 50, 'Shield bonus should restore shield to max 50');
  assert.equal(qrRes.secondStatus, 'cooldown', 'Immediate re-scan should trigger 30s cooldown');

  console.log('MULTIPLAYER & QR TEST PASSED:', JSON.stringify({ roomCode, midGuest, elimGuest, elimHost, respawnedGuest, qrRes }));
} finally {
  await browser.close();
  srv.kill();
}
