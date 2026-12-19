import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const PORT = 8194;
const BASE = `http://127.0.0.1:${PORT}/`;
const ROOT = new URL('..', import.meta.url).pathname;
const SHOT_DIR = path.join(ROOT, 'screenshots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const srv = spawn(process.execPath, ['server.mjs', String(PORT)], {
  cwd: ROOT,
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

async function newPage(opts = OPTS, initScript = null) {
  const ctx = await browser.newContext(opts);
  if (initScript) await ctx.addInitScript(initScript);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE + '?nosw&relay=1', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(450);
  return { ctx, page };
}

const live = (page, timeout = 30000) => page.waitForFunction(() => window.__game.combatLive, { timeout });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  // ===== 1. Main Menu Brand Identity, RTL, 3 Paths & Screenshot =====
  {
    const { ctx, page } = await newPage();
    const menuCheck = await page.evaluate(() => ({
      dir: document.documentElement.dir,
      ver: document.getElementById('app-version')?.textContent?.trim(),
      hasLogo: Boolean(document.querySelector('.brand-logo svg')),
      soloText: document.getElementById('btn-solo')?.textContent?.trim(),
      hostText: document.getElementById('btn-create-room')?.textContent?.trim(),
      joinVisible: !document.getElementById('btn-join-room')?.classList.contains('hidden'),
      hasAnimatedBg: Boolean(document.querySelector('.menu-bg .bg-radar'))
    }));
    assert.equal(menuCheck.dir, 'rtl');
    assert.equal(menuCheck.ver, 'v0.5.0');
    assert.equal(menuCheck.hasLogo, true);
    assert.ok(menuCheck.soloText.includes('אימון סולו'));
    assert.ok(menuCheck.hostText.includes('יצירת חדר'));
    assert.equal(menuCheck.joinVisible, true);
    assert.equal(menuCheck.hasAnimatedBg, true);

    await page.screenshot({ path: path.join(SHOT_DIR, 'v5-01-menu.png') });
    results.menu = menuCheck;
    await ctx.close();
  }

  // ===== 2. Multiplayer Lobby (Copy Code, Host Badge, Connected & Ready), Ready Screen, HUD, PvP Results & Rematch =====
  {
    const h = await newPage();
    const g = await newPage();
    await h.page.fill('#inp-name', 'סהר');
    await g.page.fill('#inp-name', 'דני');
    await h.page.check('#chk-demo');
    await g.page.check('#chk-demo');

    await h.page.click('#btn-create-room');
    await h.page.waitForSelector('#lobby-room:not(.hidden)');
    const code = (await h.page.textContent('#lobby-code')).trim();
    assert.match(code, /^\d{4}$/);

    // Copy room code button
    await h.page.click('#btn-copy-code');
    await sleep(120);
    const copyTxt = (await h.page.textContent('#btn-copy-code')).trim();
    assert.ok(copyTxt.includes('הועתק') || copyTxt.includes(code), 'copy button should confirm copy, got: ' + copyTxt);

    await g.page.fill('#inp-room-code', code);
    await g.page.click('#btn-join-room');
    await g.page.waitForSelector('#lobby-room:not(.hidden)');
    await h.page.waitForFunction(() => document.querySelectorAll('#lobby-players .lobby-player-item').length === 2, { timeout: 6000 });
    await g.page.waitForFunction(() => document.querySelectorAll('#lobby-players .lobby-player-item').length === 2, { timeout: 6000 });

    const lobbyCheck = await h.page.evaluate(() => {
      const txt = document.getElementById('lobby-players').textContent;
      return {
        hasHostBadge: txt.includes('מארח'),
        hasGuestBadge: txt.includes('אורח'),
        hasConnected: txt.includes('מחובר'),
        hasReady: txt.includes('מוכן'),
        startVisible: !document.getElementById('btn-start-match').classList.contains('hidden')
      };
    });
    const guestLobbyWait = await g.page.evaluate(() => ({
      startHidden: document.getElementById('btn-start-match').classList.contains('hidden'),
      waitVisible: !document.getElementById('lobby-wait-msg').classList.contains('hidden'),
      seesHostBadge: document.getElementById('lobby-players').textContent.includes('מארח')
    }));
    assert.equal(lobbyCheck.hasHostBadge, true);
    assert.equal(lobbyCheck.hasGuestBadge, true);
    assert.equal(lobbyCheck.hasConnected, true);
    assert.equal(lobbyCheck.hasReady, true);
    assert.equal(lobbyCheck.startVisible, true);
    assert.equal(guestLobbyWait.startHidden, true);
    assert.equal(guestLobbyWait.waitVisible, true);
    assert.equal(guestLobbyWait.seesHostBadge, true);

    // Screenshot 2: Lobby with Host + Guest
    await h.page.screenshot({ path: path.join(SHOT_DIR, 'v5-02-lobby.png') });

    // Start match and capture Ready Screen while showing checklist & waiting players
    await h.page.click('#btn-start-match');
    await h.page.waitForSelector('#ready-overlay:not(.hidden)', { timeout: 8000 });
    const readyCheck = await h.page.evaluate(() => ({
      hasSteps: document.querySelectorAll('#ready-steps .ready-step').length >= 1,
      statusText: document.getElementById('ready-status')?.textContent || '',
      playerCount: document.querySelectorAll('#ready-players .ready-player').length
    }));
    assert.equal(readyCheck.hasSteps, true);
    assert.ok(readyCheck.statusText.length > 0);
    assert.equal(readyCheck.playerCount, 2);

    // Snapshot ready screen right before countdown hides the panel
    if (await h.page.evaluate(() => !document.getElementById('ready-panel').classList.contains('hidden'))) {
      await h.page.screenshot({ path: path.join(SHOT_DIR, 'v5-03-ready.png') });
    } else {
      // If countdown already started, show panel briefly for clean screenshot verification
      await h.page.evaluate(() => {
        document.getElementById('ready-overlay').classList.remove('hidden');
        document.getElementById('ready-panel').classList.remove('hidden');
        document.getElementById('ready-count').classList.add('hidden');
      });
      await h.page.screenshot({ path: path.join(SHOT_DIR, 'v5-03-ready.png') });
      await h.page.evaluate(() => {
        if (window.__game.roundPhase === 'countdown') {
          document.getElementById('ready-panel').classList.add('hidden');
          document.getElementById('ready-count').classList.remove('hidden');
        } else if (window.__game.combatLive) {
          document.getElementById('ready-overlay').classList.add('hidden');
        }
      });
    }

    await Promise.all([live(h.page), live(g.page)]);

    // Check HUD center unobstructed & safe-area layout
    const hudCheck = await h.page.evaluate(() => {
      const topRects = Array.from(document.querySelectorAll('.hud-top .hud-cluster')).map((el) => el.getBoundingClientRect());
      const maxTopBottom = Math.max(...topRects.map((r) => r.bottom));
      const brRect = document.querySelector('.hud-br').getBoundingClientRect();
      const blRect = document.querySelector('.hud-bl').getBoundingClientRect();
      const centerX = window.innerWidth / 2;
      const centerY = window.innerHeight / 2;
      const centerBlockedByTop = maxTopBottom > centerY - 60;
      const centerBlockedByControls = (brRect.left < centerX + 50 && brRect.top < centerY + 40) || (blRect.right > centerX - 50 && blRect.top < centerY + 40);
      return {
        maxTopBottom,
        centerBlockedByTop,
        centerBlockedByControls,
        hasHpIcon: document.querySelector('.hp-ico')?.textContent?.includes('♥'),
        hasShIcon: document.querySelector('.sh-ico')?.textContent?.includes('🛡')
      };
    });
    assert.equal(hudCheck.centerBlockedByTop, false, 'HUD top bar must leave center clear');
    assert.equal(hudCheck.centerBlockedByControls, false, 'Touch controls must leave center clear');
    assert.equal(hudCheck.hasHpIcon, true);
    assert.equal(hudCheck.hasShIcon, true);

    // Screenshot 4: Live In-Game HUD (landscape 844x390)
    await h.page.screenshot({ path: path.join(SHOT_DIR, 'v5-04-hud.png') });

    // Test Accessibility Settings Modal from HUD: Handedness, Button Size, Reduced Motion + Persistence
    await h.page.click('#btn-hud-settings');
    await h.page.waitForSelector('#settings-modal:not(.hidden)');

    const fireDefault = await h.page.evaluate(() => {
      const r = document.getElementById('btn-fire').getBoundingClientRect();
      return { left: r.left, width: r.width };
    });

    // Switch to Left-Handed + Large Buttons + Reduced Motion
    await h.page.click('#hand-group [data-hand="left"]');
    await h.page.click('#btnsize-group [data-btnsize="lg"]');
    await h.page.check('#chk-reduced-motion');
    await sleep(100);

    const afterA11y = await h.page.evaluate(() => {
      const r = document.getElementById('btn-fire').getBoundingClientRect();
      window.__game._triggerLocalDamageFeedback(false);
      const calmFlash = document.getElementById('damage-flash').classList.contains('calm');
      return {
        hand: document.documentElement.dataset.handedness,
        btnSize: document.documentElement.dataset.btnSize,
        rm: document.documentElement.dataset.reducedMotion,
        fireLeft: r.left,
        fireWidth: r.width,
        calmFlash,
        storedHand: localStorage.getItem('ar_combat_handedness'),
        storedSize: localStorage.getItem('ar_combat_btn_size'),
        storedRm: localStorage.getItem('ar_combat_reduced_motion')
      };
    });
    assert.equal(afterA11y.hand, 'left');
    assert.equal(afterA11y.btnSize, 'lg');
    assert.equal(afterA11y.rm, 'true');
    assert.ok(afterA11y.fireLeft < 300, 'left-handed mode moves fire button to left side, got x=' + afterA11y.fireLeft);
    assert.ok(afterA11y.fireWidth > fireDefault.width + 5, 'lg button size enlarges fire button');
    assert.equal(afterA11y.calmFlash, true, 'reduced motion uses calm static damage border');
    assert.equal(afterA11y.storedHand, 'left');
    assert.equal(afterA11y.storedSize, 'lg');
    assert.equal(afterA11y.storedRm, 'true');

    await h.page.click('#btn-close-settings');

    // Populate realistic PvP scores and trigger Round End
    await h.page.evaluate(() => {
      const ps = Array.from(window.__game.players.values());
      if (ps[0]) { ps[0].kills = 7; ps[0].deaths = 2; ps[0].streak = 4; }
      if (ps[1]) { ps[1].kills = 4; ps[1].deaths = 5; ps[1].streak = 2; }
      window.__game.net.send({ t: 'roster', mode: window.__game.mode, roster: window.__game._serializePlayers() });
      window.__game.net.send({ t: 'round_end' });
      window.__game._showRoundEnd();
    });
    await g.page.waitForSelector('#round-end-overlay:not(.hidden)', { timeout: 6000 });

    const pvpEnd = await h.page.evaluate(() => ({
      badge: document.getElementById('end-mode-badge')?.textContent?.trim(),
      cardsCount: document.querySelectorAll('#end-summary-cards .stat-card').length,
      hostBtn: document.getElementById('btn-rematch')?.textContent?.trim(),
      ranks: Array.from(document.querySelectorAll('#end-sb-body tr td:first-child')).map((td) => td.textContent.trim())
    }));
    const guestEndBtn = (await g.page.textContent('#btn-rematch')).trim();
    assert.ok(pvpEnd.badge.includes('PvP'));
    assert.ok(pvpEnd.cardsCount >= 3);
    assert.equal(pvpEnd.hostBtn, 'התחל סיבוב חדש');
    assert.equal(guestEndBtn, 'בקש סיבוב חוזר');
    assert.deepEqual(pvpEnd.ranks, ['#1', '#2']);

    // Screenshot 5: Mode-Aware PvP Results Screen
    await h.page.screenshot({ path: path.join(SHOT_DIR, 'v5-05-results.png') });

    // Guest requests rematch -> Host starts rematch -> both restart cleanly
    await g.page.click('#btn-rematch');
    await sleep(250);
    assert.equal((await g.page.textContent('#btn-rematch')).trim(), 'ממתין למארח...');
    await h.page.click('#btn-rematch');
    await g.page.waitForFunction(() => window.__game.state === 'playing', { timeout: 8000 });

    results.multiplayer = { lobbyCheck, guestLobbyWait, readyCheck, hudCheck, afterA11y, pvpEnd, guestEndBtn };
    await h.ctx.close();
    await g.ctx.close();
  }

  // ===== 3. Denied Camera Permission Flow =====
  {
    const { ctx, page } = await newPage(OPTS, () => {
      const deny = () => Promise.reject(Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }));
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: deny }
      });
    });
    // Do NOT check demo mode — let camera permission fail naturally
    await page.click('#btn-solo');
    await page.waitForSelector('#ready-overlay:not(.hidden)', { timeout: 6000 });
    await sleep(300);

    const deniedCheck = await page.evaluate(() => ({
      lastError: window.__game.cameraFeed.lastError,
      inDemoMode: window.__game.inDemoMode,
      bannerVisible: !document.getElementById('cam-denied-banner').classList.contains('hidden'),
      bannerText: document.getElementById('cam-denied-banner').textContent,
      stepCamText: document.getElementById('step-cam').textContent,
      retryBtnVisible: !document.getElementById('btn-retry-cam').classList.contains('hidden')
    }));
    assert.equal(deniedCheck.lastError, 'denied');
    assert.equal(deniedCheck.inDemoMode, true);
    assert.equal(deniedCheck.bannerVisible, true);
    assert.ok(deniedCheck.bannerText.includes('הרשאת המצלמה נדחתה'));
    assert.equal(deniedCheck.retryBtnVisible, true);

    await live(page);
    const hudNoticeVisible = await page.evaluate(() => !document.getElementById('hud-cam-notice').classList.contains('hidden'));
    assert.equal(hudNoticeVisible, true, 'HUD shows compact camera-blocked notice in fallback');

    results.cameraDenied = { ...deniedCheck, hudNoticeVisible };
    await ctx.close();
  }

  // ===== 4. Co-op Results Screen + OS prefers-reduced-motion: reduce =====
  {
    const { ctx, page } = await newPage({ ...OPTS, reducedMotion: 'reduce' });
    const osRm = await page.evaluate(() => ({
      rmAttr: document.documentElement.dataset.reducedMotion,
      bgGridAnim: getComputedStyle(document.querySelector('.bg-grid')).animationName,
      bgRadarAnim: getComputedStyle(document.querySelector('.bg-radar')).animationName
    }));
    assert.equal(osRm.rmAttr, 'true');
    assert.equal(osRm.bgGridAnim, 'none');
    assert.equal(osRm.bgRadarAnim, 'none');

    await page.check('#chk-demo');
    await page.click('#mode-group [data-mode="coop"]');
    await page.click('#btn-solo');
    await live(page);

    const coopResults = await page.evaluate(() => {
      window.__game.coopTeamScore = 450;
      window.__game.coopWave = 4;
      window.__game._showRoundEnd();
      return {
        badge: document.getElementById('end-mode-badge')?.textContent?.trim(),
        winnerText: document.getElementById('winner-text')?.textContent?.trim(),
        cardsText: document.getElementById('end-summary-cards')?.textContent?.trim()
      };
    });
    assert.ok(coopResults.badge.includes('Co-op'));
    assert.ok(coopResults.cardsText.includes('450'));
    assert.ok(coopResults.cardsText.includes('גל 4'));

    results.reducedMotionAndCoop = { osRm, coopResults };
    await ctx.close();
  }

  assert.equal(errors.length, 0, 'page errors: ' + errors.join('; '));
  console.log('V05_UI_OK', JSON.stringify(results));
} finally {
  await browser.close();
  srv.kill();
}
