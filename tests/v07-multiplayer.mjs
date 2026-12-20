// v0.7.0 Phase 4 Improved Multiplayer test suite:
// 1. Host Lobby QR code + copy-link + deep-link ?room=<CODE> auto-join & sessionStorage
// 2. Sequenced state sync (stateSeq ignores stale packets)
// 3. Guest disconnect & automatic reconnect in Lobby (same slot, zero duplicates)
// 4. Guest permanent disconnect after grace window expires (reconnecting -> removed, shirt color freed)
// 5. Mid-round join rejection ("המשחק כבר התחיל", zero ghost entries)
// 6. Guest disconnect & automatic reconnect during active match (HP/shield/kills/slot preserved)
// 7. Host disconnect detection, Hebrew notice, and full cleanup back to menu
// 8. Guest disconnects on the Ready screen and reconnects mid-countdown (countdown restored / direct live)
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const PORT = 8196;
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

const errors = [];
const results = {};
const OPTS = { viewport: { width: 844, height: 390 }, deviceScaleFactor: 1 };

async function newPage(urlSuffix = '?nosw&relay=1') {
  const ctx = await browser.newContext(OPTS);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE + urlSuffix, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(300);
  return { ctx, page };
}

async function hostRoom(host) {
  await host.click('#btn-create-room');
  await host.waitForSelector('#lobby-room:not(.hidden)');
  await host.waitForTimeout(150);
  return (await host.textContent('#lobby-code')).trim();
}

async function joinRoom(guest, code) {
  await guest.fill('#inp-room-code', code);
  await guest.click('#btn-join-room');
  await guest.waitForSelector('#lobby-room:not(.hidden)');
}

try {
  // ===== BLOCK 1: QR, Copy-Link, Deep-Link Auto-Join, stateSeq, Lobby Reconnect & Grace Timeout =====
  const h = await newPage();
  assert.equal((await h.page.textContent('#app-version')).trim(), 'v0.7.0');
  await h.page.check('#chk-demo');
  await h.page.click('#mode-group [data-mode="coop"]');

  const code = await hostRoom(h.page);
  assert.match(code, /^\d{4}$/);

  // 1. Verify QR canvas rendered locally (both dark & light pixels) and encodes exact ?room=CODE URL
  const qrInfo = await h.page.evaluate(async () => {
    const wrap = document.getElementById('lobby-qr-wrap');
    const canvas = document.getElementById('lobby-qr-canvas');
    const ctx2d = canvas.getContext('2d');
    const img = ctx2d.getImageData(0, 0, canvas.width, canvas.height).data;
    let dark = 0;
    let light = 0;
    for (let i = 0; i < img.length; i += 4) {
      const lum = img[i] + img[i + 1] + img[i + 2];
      if (lum < 200) dark++;
      else if (lum > 600) light++;
    }
    let copied = null;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (t) => { copied = t; } }
    });
    document.getElementById('btn-copy-link').click();
    await new Promise((r) => setTimeout(r, 50));
    return {
      wrapVisible: !wrap.classList.contains('hidden'),
      width: canvas.width,
      height: canvas.height,
      dark,
      light,
      qrUrl: canvas.dataset.qrUrl,
      copied,
      btnText: document.getElementById('btn-copy-link').textContent.trim()
    };
  });
  assert.equal(qrInfo.wrapVisible, true, 'Host lobby QR box must be visible');
  assert.ok(qrInfo.width >= 90 && qrInfo.height >= 90, 'QR canvas must be non-empty');
  assert.ok(qrInfo.dark > 100 && qrInfo.light > 100, 'QR canvas must render real dark & light modules');
  const expectedUrl = `${BASE}?room=${code}`;
  assert.equal(qrInfo.qrUrl, expectedUrl, 'QR URL must match origin+pathname+?room=CODE');
  assert.equal(qrInfo.copied, expectedUrl, 'Copy link button must copy exact join URL');
  assert.ok(qrInfo.btnText.includes('הועתק'), 'Copy link button must confirm copy in Hebrew');

  // Deep-link ?room=CODE auto-populates and joins cleanly
  const g1 = await newPage(`?room=${code}&nosw`);
  const dlState = await g1.page.evaluate(() => ({
    bannerVisible: !document.getElementById('deeplink-join-banner').classList.contains('hidden'),
    bannerCode: document.getElementById('deeplink-room-code').textContent.trim(),
    inputVal: document.getElementById('inp-room-code').value.trim()
  }));
  assert.equal(dlState.bannerVisible, true, 'Deep-link join banner must appear');
  assert.equal(dlState.bannerCode, code);
  assert.equal(dlState.inputVal, code, 'Room input must be pre-filled from ?room=');

  await g1.page.fill('#inp-name', 'אורח-QR');
  await g1.page.click('#btn-deeplink-join');
  await g1.page.waitForSelector('#lobby-room:not(.hidden)');
  await h.page.waitForFunction(() => window.__game.players.size === 2, null, { timeout: 6000 });
  await g1.page.waitForFunction(() => window.__game.players.size === 2 && window.__game.lastAppliedStateSeq > 0, null, { timeout: 6000 });

  const sess = await g1.page.evaluate(() => JSON.parse(sessionStorage.getItem('ar_combat_session_v1') || 'null'));
  assert.ok(sess && sess.roomCode === code && sess.reconnectToken && sess.playerId, 'sessionStorage must store room resume info');
  results.qrAndDeepLink = { code, darkPx: qrInfo.dark, lightPx: qrInfo.light, joinedViaDeepLink: true };

  // 2. Sequenced state sync: stale stateSeq packets must be ignored
  const staleRes = await g1.page.evaluate(() => {
    const g = window.__game;
    const seqBefore = g.lastAppliedStateSeq;
    const sizeBefore = g.players.size;
    g._handleNetMessage({ t: 'roster', stateSeq: seqBefore, mode: 'pvp', roster: [{ id: 'fake', name: 'stale', shirtColor: 'red' }] }, 'host');
    g._handleNetMessage({ t: 'roster', stateSeq: Math.max(0, seqBefore - 1), mode: 'pvp', roster: [] }, 'host');
    return { seqBefore, seqAfter: g.lastAppliedStateSeq, sizeBefore, sizeAfter: g.players.size, hasFake: g.players.has('fake') };
  });
  assert.equal(staleRes.sizeAfter, staleRes.sizeBefore, 'Stale stateSeq snapshot must be ignored');
  assert.equal(staleRes.hasFake, false, 'Stale roster must not overwrite players');
  results.stateSeq = { seqBefore: staleRes.seqBefore, staleIgnored: true };

  // 3. Lobby disconnect & automatic reconnect (same playerId, shirtColor, zero duplicates)
  await h.page.evaluate(() => window.__game.setReconnectConfig({ graceMs: 10000 }));
  await g1.page.evaluate(() => window.__game.setReconnectConfig({ maxAttempts: 5, baseDelayMs: 150 }));
  const g1Before = await g1.page.evaluate(() => ({ id: window.__game.myId, color: window.__game.shirtColor }));

  await g1.page.evaluate(() => window.__game.net.ws.close());
  await g1.page.waitForSelector('#reconnect-banner:not(.hidden)', { timeout: 4000 });
  await g1.page.waitForSelector('#reconnect-banner', { state: 'hidden', timeout: 8000 });
  await h.page.waitForFunction((id) => {
    const p = window.__game.players.get(id);
    return p && p.status === 'connected' && window.__game.players.size === 2;
  }, g1Before.id, { timeout: 6000 });

  const g1After = await g1.page.evaluate(() => ({
    id: window.__game.myId,
    color: window.__game.shirtColor,
    rosterSize: window.__game.players.size
  }));
  assert.equal(g1After.id, g1Before.id, 'Lobby reconnect must preserve playerId');
  assert.equal(g1After.color, g1Before.color, 'Lobby reconnect must preserve shirtColor');
  assert.equal(g1After.rosterSize, 2, 'Lobby reconnect must not create duplicate players');
  results.lobbyReconnect = { preservedId: true, rosterSize: g1After.rosterSize };

  // 4. Permanent guest disconnect after grace window expires -> removed & shirt color freed
  await h.page.evaluate(() => window.__game.setReconnectConfig({ graceMs: 700 }));
  const takenBefore = await h.page.evaluate((c) => window.__game._takenShirtColors().has(c), g1Before.color);
  assert.equal(takenBefore, true, 'Guest shirt color must be taken before disconnect');

  await g1.ctx.close();
  await h.page.waitForFunction((id) => {
    const p = window.__game.players.get(id);
    return p && p.status === 'reconnecting';
  }, g1Before.id, { timeout: 4000 });
  await h.page.waitForFunction(() => window.__game.players.size === 1, null, { timeout: 5000 });
  const freedAfter = await h.page.evaluate((c) => !window.__game._takenShirtColors().has(c), g1Before.color);
  assert.equal(freedAfter, true, 'Shirt color must be freed after grace timeout');
  results.graceTimeoutAndColorRelease = { removedCleanly: true, colorFreed: g1Before.color };

  // ===== BLOCK 2: Active Match Reconnect, Mid-Round Join Rejection & Host Disconnect =====
  await h.page.evaluate(() => window.__game.setReconnectConfig({ graceMs: 10000 }));
  const g2 = await newPage();
  await g2.page.check('#chk-demo');
  await g2.page.fill('#inp-name', 'אורח-קרב');
  await g2.page.evaluate(() => window.__game.setReconnectConfig({ maxAttempts: 5, baseDelayMs: 150 }));
  await joinRoom(g2.page, code);
  await h.page.waitForFunction(() => window.__game.players.size === 2, null, { timeout: 6000 });
  await g2.page.waitForFunction(() => window.__game.players.size === 2, null, { timeout: 6000 });
  const g2Before = await g2.page.evaluate(() => ({ id: window.__game.myId, color: window.__game.shirtColor }));

  // Start Co-op match in Demo mode
  await h.page.click('#btn-start-match');
  await h.page.waitForFunction(() => window.__game.combatLive, null, { timeout: 30000 });
  await g2.page.waitForFunction(() => window.__game.combatLive, null, { timeout: 30000 });

  // 5. Mid-round join rejection ("המשחק כבר התחיל") with zero ghost entries on host
  const late = await newPage();
  await late.page.fill('#inp-name', 'מאחר');
  await late.page.fill('#inp-room-code', code);
  await late.page.click('#btn-join-room');
  await late.page.waitForFunction(() => {
    const err = document.getElementById('menu-err');
    return err && !err.classList.contains('hidden') && err.textContent.includes('המשחק כבר התחיל');
  }, null, { timeout: 8000 });
  const lateCheck = await late.page.evaluate(() => ({
    inLobbyIdle: !document.getElementById('lobby-idle').classList.contains('hidden'),
    errText: document.getElementById('menu-err').textContent.trim()
  }));
  assert.equal(lateCheck.inLobbyIdle, true, 'Rejected guest must return to lobby-idle');
  assert.equal(await h.page.evaluate(() => window.__game.players.size), 2, 'Zero ghost entries for rejected late joiner');
  results.midRoundReject = lateCheck;
  await late.ctx.close();

  // 6. Active match disconnect & automatic reconnect -> restores HP/shield/kills & stays live
  await h.page.evaluate((gid) => {
    const p = window.__game.players.get(gid);
    p.hp = 65;
    p.shield = 20;
    p.kills = 2;
    window.__game._broadcastRoster();
  }, g2Before.id);
  await g2.page.waitForFunction(() => window.__game.hp === 65 && window.__game.shield === 20, null, { timeout: 4000 });

  await g2.page.evaluate(() => window.__game.net.ws.close());
  await g2.page.waitForSelector('#reconnect-banner:not(.hidden)', { timeout: 4000 });
  await g2.page.waitForSelector('#reconnect-banner', { state: 'hidden', timeout: 8000 });

  const afterMatch = await g2.page.evaluate(() => {
    const me = window.__game.players.get(window.__game.myId);
    return {
      state: window.__game.state,
      live: window.__game.combatLive,
      id: window.__game.myId,
      hp: window.__game.hp,
      shield: window.__game.shield,
      kills: me ? me.kills : -1,
      color: me ? me.shirtColor : null,
      rosterSize: window.__game.players.size
    };
  });
  assert.equal(afterMatch.state, 'playing');
  assert.equal(afterMatch.live, true, 'Guest must remain live after active-match reconnect');
  assert.equal(afterMatch.id, g2Before.id);
  assert.equal(afterMatch.color, g2Before.color);
  assert.equal(afterMatch.hp, 65, 'Authoritative HP must be restored');
  assert.equal(afterMatch.shield, 20, 'Authoritative shield must be restored');
  assert.equal(afterMatch.kills, 2, 'Authoritative kills must be restored');
  assert.equal(afterMatch.rosterSize, 2, 'Zero duplicate players after match reconnect');
  results.activeMatchReconnect = afterMatch;

  // 7. Host disconnect -> guest detects, exhausts retries, shows Hebrew notice & cleans up completely
  await g2.page.evaluate(() => window.__game.setReconnectConfig({ maxAttempts: 2, baseDelayMs: 100 }));
  await h.ctx.close();

  await g2.page.waitForSelector('#host-disconnect-modal:not(.hidden)', { timeout: 8000 });
  const dcState = await g2.page.evaluate(() => ({
    title: document.getElementById('host-dc-title').textContent.trim(),
    state: window.__game.state,
    live: window.__game.combatLive,
    transport: window.__game.net.transport,
    sess: sessionStorage.getItem('ar_combat_session_v1')
  }));
  assert.ok(dcState.title.includes('המארח התנתק'), 'Must display Hebrew host-disconnected notice');
  assert.equal(dcState.state, 'menu');
  assert.equal(dcState.live, false);
  assert.equal(dcState.transport, 'none');
  assert.equal(dcState.sess, null, 'sessionStorage must be cleared on host disconnect');

  await g2.page.click('#btn-host-dc-menu');
  const menuBack = await g2.page.evaluate(() => ({
    modalHidden: document.getElementById('host-disconnect-modal').classList.contains('hidden'),
    idleVisible: !document.getElementById('lobby-idle').classList.contains('hidden')
  }));
  assert.equal(menuBack.modalHidden, true);
  assert.equal(menuBack.idleVisible, true);
  results.hostDisconnect = { title: dcState.title, cleanedUp: true };

  await g2.ctx.close();

  // ===== BLOCK 3: Scenario 8 — guest drops on the Ready screen and reconnects during the countdown =====
  const h8 = await newPage();
  await h8.page.check('#chk-demo');
  await h8.page.click('#mode-group [data-mode="coop"]');
  const code8 = await hostRoom(h8.page);
  const g8 = await newPage();
  await g8.page.check('#chk-demo');
  await g8.page.fill('#inp-name', 'אורח-ספירה');
  await g8.page.evaluate(() => window.__game.setReconnectConfig({ maxAttempts: 6, baseDelayMs: 150 }));
  await joinRoom(g8.page, code8);
  await h8.page.waitForFunction(() => window.__game.players.size === 2, null, { timeout: 6000 });
  await g8.page.waitForFunction(() => window.__game.players.size === 2, null, { timeout: 6000 });
  const g8Id = await g8.page.evaluate(() => window.__game.myId);

  // Hold back the guest's Ready so the host stays on the Ready screen
  await g8.page.evaluate(() => {
    const g = window.__game;
    g.__origMarkReady = g._markLocalReady.bind(g);
    g._markLocalReady = () => {};
  });
  // Record every reconnect_accepted the guest receives
  await g8.page.evaluate(() => {
    const g = window.__game;
    g.__reconnectMsgs = [];
    const orig = g._handleNetMessage.bind(g);
    g._handleNetMessage = (msg, from) => {
      if (msg && msg.t === 'reconnect_accepted') g.__reconnectMsgs.push(JSON.parse(JSON.stringify(msg)));
      return orig(msg, from);
    };
  });
  await h8.page.evaluate(() => window.__game.setReconnectConfig({ graceMs: 15000 }));
  await h8.page.click('#btn-start-match');
  await h8.page.waitForFunction(() => window.__game.state === 'playing' && (window.__game.roundPhase === 'ready' || window.__game.roundPhase === 'loading'), null, { timeout: 15000 });
  await g8.page.waitForFunction(() => window.__game.state === 'playing' && window.__game.roundPhase === 'ready', null, { timeout: 15000 });
  await h8.page.waitForFunction(() => window.__game.roundPhase === 'ready' && window.__game.localReady, null, { timeout: 15000 });
  const readyBefore = await Promise.all([h8.page, g8.page].map((pg) => pg.evaluate(() => ({ phase: window.__game.roundPhase, live: window.__game.combatLive }))));
  assert.equal(readyBefore[0].phase, 'ready', 'Host must be on the Ready screen');
  assert.equal(readyBefore[1].phase, 'ready', 'Guest must be on the Ready screen');

  // Disconnect the guest right before the countdown, then let the guest become ready + host start countdown
  // Keep the guest offline (no auto-reconnect attempts) until the host is mid-countdown
  await g8.page.evaluate(() => { window.__game._reconnecting = true; window.__game.net.ws.close(); });
  await h8.page.waitForFunction((id) => {
    const p = window.__game.players.get(id);
    return p && p.status === 'reconnecting';
  }, g8Id, { timeout: 8000 });
  await g8.page.evaluate((id) => {
    const g = window.__game;
    g._markLocalReady = g.__origMarkReady;
    g.localReady = true;
    g.readyPlayers.add(id);
  }, g8Id);
  await h8.page.evaluate((id) => {
    const g = window.__game;
    g.readyPlayers.add(id);
    g._hostCheckAllReady();
  }, g8Id);
  await h8.page.waitForFunction(() => window.__game.roundPhase === 'countdown', null, { timeout: 3000 });

  // Guest reconnects while the host is mid-countdown
  await h8.page.waitForTimeout(700);
  await g8.page.evaluate(() => { const g = window.__game; g._reconnecting = false; g._startGuestReconnect('test'); });
  await g8.page.waitForFunction(() => (window.__game.__reconnectMsgs || []).length >= 1, null, { timeout: 10000 });
  const mid = await g8.page.evaluate(() => {
    const g = window.__game;
    const m = g.__reconnectMsgs[g.__reconnectMsgs.length - 1];
    return {
      msgPhase: m.roundPhase,
      msgState: m.state,
      elapsed: m.countdownElapsedMs,
      phase: g.roundPhase,
      live: g.combatLive,
      overlayHidden: document.getElementById('ready-overlay').classList.contains('hidden'),
      panelHidden: document.getElementById('ready-panel').classList.contains('hidden'),
      countHidden: document.getElementById('ready-count').classList.contains('hidden'),
      rosterSize: g.players.size,
      myId: g.myId
    };
  });
  const hostMid = await h8.page.evaluate(() => window.__game.roundPhase);
  assert.equal(mid.msgState, 'playing');
  assert.equal(mid.msgPhase, 'countdown', 'Host reconnect_accepted must report countdown');
  assert.equal(hostMid, 'countdown', 'Host must still be mid-countdown when the guest reconnects');
  assert.ok(typeof mid.elapsed === 'number' && mid.elapsed >= 0 && mid.elapsed < 3650, 'reconnect_accepted must carry countdownElapsedMs, got ' + mid.elapsed);
  assert.equal(mid.phase, 'countdown', 'Reconnected guest must restore countdown (not stuck on ready)');
  assert.equal(mid.live, false);
  assert.equal(mid.overlayHidden, false, 'Countdown overlay must be visible');
  assert.equal(mid.panelHidden, true, 'Ready panel must be hidden during restored countdown');
  assert.equal(mid.countHidden, false, 'Countdown number must be visible');
  assert.equal(mid.myId, g8Id, 'Guest keeps its playerId');
  assert.equal(mid.rosterSize, 2, 'No duplicate players after countdown reconnect');

  await h8.page.waitForFunction(() => window.__game.roundPhase === 'live', null, { timeout: 8000 });
  await g8.page.waitForFunction(() => window.__game.roundPhase === 'live' && window.__game.combatLive, null, { timeout: 8000 });
  await g8.page.waitForTimeout(300);
  const liveBoth = await Promise.all([h8.page, g8.page].map((pg) => pg.evaluate(() => ({
    phase: window.__game.roundPhase,
    live: window.__game.combatLive,
    overlayHidden: document.getElementById('ready-overlay').classList.contains('hidden'),
    goClass: document.getElementById('ready-count').classList.contains('go'),
    remSec: (window.__game.roundEndAt - Date.now()) / 1000,
    rosterSize: window.__game.players.size,
    bannerHidden: document.getElementById('reconnect-banner').classList.contains('hidden')
  }))));
  const [hostLive, guestLive] = liveBoth;
  assert.equal(hostLive.phase, 'live');
  assert.equal(guestLive.phase, 'live', 'Guest must transition into the live round');
  assert.equal(guestLive.live, true);
  assert.equal(guestLive.overlayHidden, true, 'Ready overlay must be hidden once live');
  assert.equal(guestLive.goClass, false);
  assert.ok(Math.abs(hostLive.remSec - guestLive.remSec) < 1.5, `Remaining round time must be synced (host ${hostLive.remSec.toFixed(2)} vs guest ${guestLive.remSec.toFixed(2)})`);
  assert.equal(guestLive.rosterSize, 2, 'No duplicate players once live');
  assert.equal(await h8.page.evaluate(() => window.__game.players.size), 2, 'Host roster has no duplicates');

  // 8b. reconnect_accepted with roundPhase 'countdown' whose elapsed time is already past the countdown
  //     -> guest goes straight to 'live' with the host's remaining time
  const direct = await g8.page.evaluate(() => {
    const g = window.__game;
    g.roundPhase = 'ready';
    g.combatLive = false;
    document.getElementById('ready-overlay').classList.remove('hidden');
    g._handleNetMessage({
      t: 'reconnect_accepted', stateSeq: g.lastAppliedStateSeq + 1, playerId: g.myId, mode: g.mode,
      state: 'playing', roundPhase: 'countdown', countdownElapsedMs: 3900, durSec: g.roundDurationSec,
      remainingSec: 200, ready: Array.from(g.readyPlayers), roster: g._serializePlayers()
    }, 'host');
    return {
      phase: g.roundPhase, live: g.combatLive,
      overlayHidden: document.getElementById('ready-overlay').classList.contains('hidden'),
      remSec: (g.roundEndAt - Date.now()) / 1000, rosterSize: g.players.size
    };
  });
  assert.equal(direct.phase, 'live', 'Finished countdown must put the guest straight into live');
  assert.equal(direct.live, true);
  assert.equal(direct.overlayHidden, true);
  assert.ok(direct.remSec > 198 && direct.remSec <= 200.01, 'Guest must adopt host remaining time, got ' + direct.remSec);
  assert.equal(direct.rosterSize, 2);

  // 8c. Guest reconnects while not in the match screen (state !== 'playing') and host is mid-countdown
  await g8.page.evaluate(() => window.__game.exitToMenu());
  await g8.page.evaluate(() => {
    const g = window.__game;
    g._handleNetMessage({
      t: 'reconnect_accepted', stateSeq: g.lastAppliedStateSeq + 1, playerId: g.myId, mode: g.mode,
      state: 'playing', roundPhase: 'countdown', countdownElapsedMs: 1200, durSec: g.roundDurationSec,
      remainingSec: g.roundDurationSec, ready: Array.from(g.readyPlayers), roster: g._serializePlayers()
    }, 'host');
  });
  await g8.page.waitForFunction(() => window.__game.state === 'playing' && window.__game.roundPhase === 'countdown', null, { timeout: 15000 });
  const menuMid = await g8.page.evaluate(() => ({
    phase: window.__game.roundPhase,
    passed: Date.now() - window.__game.countdownStartAt,
    panelHidden: document.getElementById('ready-panel').classList.contains('hidden'),
    rosterSize: window.__game.players.size
  }));
  assert.equal(menuMid.phase, 'countdown', 'Guest returning from menu must restore the countdown');
  assert.ok(menuMid.passed >= 1100, 'Restored countdown must account for host elapsed time, got ' + menuMid.passed);
  assert.equal(menuMid.panelHidden, true);
  await g8.page.waitForFunction(() => window.__game.roundPhase === 'live' && window.__game.combatLive, null, { timeout: 8000 });
  const menuLive = await g8.page.evaluate(() => ({
    overlayHidden: document.getElementById('ready-overlay').classList.contains('hidden'),
    rosterSize: window.__game.players.size
  }));
  assert.equal(menuLive.overlayHidden, true);
  assert.equal(menuLive.rosterSize, 2, 'No duplicate players after menu-state countdown reconnect');
  // give the async match setup time to settle and confirm it does not fall back to 'ready'
  await g8.page.waitForTimeout(1500);
  assert.equal(await g8.page.evaluate(() => window.__game.roundPhase), 'live', 'Async match setup must not reset the restored phase');

  results.countdownReconnect = { midCountdown: mid, hostRemSec: +hostLive.remSec.toFixed(2), guestRemSec: +guestLive.remSec.toFixed(2), directLive: direct, fromMenu: menuMid };
  await g8.ctx.close();
  await h8.ctx.close();

  assert.equal(errors.length, 0, 'Zero pageerrors expected, got: ' + errors.join(' | '));
  console.log('V0.7 MULTIPLAYER PASSED:', JSON.stringify(results));
} finally {
  await browser.close();
  srv.kill();
}
