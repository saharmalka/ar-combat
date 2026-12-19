import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const PORT = 8191;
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

try {
  const opts = { viewport: { width: 844, height: 390 }, deviceScaleFactor: 1 };

  // === PART 1: Floating 3D AR Pickups (Aim-to-Pick-Up) ===
  {
    const ctx = await browser.newContext(opts);
    const page = await ctx.newPage();
    await page.goto(BASE + '?nosw&relay=1', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);
    await page.check('#chk-demo');
    await page.click('#btn-solo');
    await page.evaluate(() => window.__game.scene3d.readyPromise);
    await page.waitForFunction(() => window.__game.combatLive, { timeout: 15000 });
    await page.waitForTimeout(350);

    // Verify 4 floating pickups spawned in world space
    const pkCount = await page.evaluate(() => window.__game.scene3d.pickups.items.size);
    assert.equal(pkCount, 4, 'Should spawn 4 floating 3D pickups');

    // Place SMG weapon pickup dead-ahead and Ammo pickup slightly right so both are cleanly framed!
    await page.evaluate(() => {
      const g = window.__game;
      document.getElementById('hud-toast').classList.add('hidden');
      g.scene3d.pickups.clear();
      g.scene3d.pickups.spawnAt('weapon_smg', 0.0, 4.0, 0.05);
      g.scene3d.pickups.spawnAt('ammo', 0.34, 4.2, -0.05);
      g.input.recenter();
      g.ammo.scar.reserve = 60;
    });

    // Wait until the Aim-to-Pick-Up lock ring is showing (mid-lock) -> capture v3-03-glb-pickups.png!
    await page.waitForFunction(() => !document.getElementById('pickup-ring').classList.contains('hidden'), { timeout: 5000 });
    const midLock = await page.evaluate(() => ({
      ringVisible: !document.getElementById('pickup-ring').classList.contains('hidden'),
      lbl: document.getElementById('pickup-ring-lbl').textContent,
      prog: window.__game.scene3d.pickups.hoverProgress
    }));
    assert.equal(midLock.ringVisible, true, 'Aim-to-Pick-Up ring should appear when aiming at floating weapon');
    assert.equal(midLock.lbl, 'MP5A5');
    await page.screenshot({ path: OUT + 'v3-03-glb-pickups.png' });

    // Hold aim to finish automatic weapon pickup (~300ms more)
    await page.waitForFunction(() => window.__game.weaponId === 'smg', { timeout: 3000 });
    const afterWeaponPk = await page.evaluate(() => ({
      weaponId: window.__game.weaponId,
      mag: window.__game.ammo.smg.mag,
      toast: document.getElementById('hud-toast').textContent
    }));
    assert.equal(afterWeaponPk.weaponId, 'smg', 'Aiming at floating MP7 should auto-swap to MP7');
    assert.equal(afterWeaponPk.mag, 35, 'Picked-up MP7 should have full 35-round mag');

    // Turn camera right (+0.34 rad -> negative yaw) to aim at floating Ammo Magazine pickup
    const resBefore = await page.evaluate(() => window.__game.ammo.smg.reserve);
    await page.evaluate(() => {
      const g = window.__game;
      g.input.recenter();
      g.input.addManual(-0.34, -0.01);
    });
    await page.waitForFunction(
      (prev) => window.__game.ammo.smg.reserve > prev,
      resBefore,
      { timeout: 3000 }
    );
    const afterAmmoPk = await page.evaluate(() => ({
      reserve: window.__game.ammo.smg.reserve,
      toast: document.getElementById('hud-toast').textContent
    }));
    assert.ok(afterAmmoPk.reserve > resBefore, 'Ammo pickup should increase reserve ammo');
    assert.equal(afterAmmoPk.toast, '+1 מחסנית', 'Ammo pickup should show +1 מחסנית toast');
    await ctx.close();
  }

  // === PART 2: 2-Player PvP Multiplayer + Floating Red HP Bar over Opponent ===
  {
    const ctxA = await browser.newContext(opts);
    const ctxB = await browser.newContext(opts);
    const host = await ctxA.newPage();
    const guest = await ctxB.newPage();

    await Promise.all([
      host.goto(BASE + '?nosw&relay=1', { waitUntil: 'domcontentloaded' }),
      guest.goto(BASE + '?nosw&relay=1', { waitUntil: 'domcontentloaded' })
    ]);
    await host.waitForTimeout(500);

    await host.fill('#inp-name', 'סהר');
    await host.check('#chk-demo');
    await guest.fill('#inp-name', 'עומר');
    await guest.click('#shirt-swatches [data-color="blue"]');
    await guest.check('#chk-demo');

    await host.click('#btn-create-room');
    await host.waitForSelector('#lobby-room:not(.hidden)');
    const roomCode = (await host.textContent('#lobby-code')).trim();

    await guest.fill('#inp-room-code', roomCode);
    await guest.click('#btn-join-room');
    await guest.waitForSelector('#lobby-room:not(.hidden)');
    await host.waitForTimeout(450);

    await host.click('#btn-start-match');
    await Promise.all([
      host.waitForSelector('#hud:not(.hidden)'),
      guest.waitForSelector('#hud:not(.hidden)')
    ]);
    await Promise.all([
      host.waitForFunction(() => window.__game.combatLive, { timeout: 15000 }),
      guest.waitForFunction(() => window.__game.combatLive, { timeout: 15000 })
    ]);
    await host.waitForTimeout(300);

    // Inject AI person detection on Host & verify floating red HP bar over opponent's head
    await host.evaluate(() => {
      window.__game.detector.setTestDetections([
        { x: 0.35, y: 0.22, w: 0.30, h: 0.62, score: 0.94, shirtColor: 'blue' }
      ]);
    });
    await host.waitForFunction(() => !document.getElementById('ai-target-box').classList.contains('hidden'), { timeout: 5000 });
    const hpBarBefore = await host.evaluate(() => ({
      boxVisible: !document.getElementById('ai-target-box').classList.contains('hidden'),
      hpWidth: document.getElementById('pvp-hp-fill').style.width,
      lbl: document.getElementById('ai-target-lbl').textContent
    }));
    assert.equal(hpBarBefore.boxVisible, true);
    assert.equal(hpBarBefore.hpWidth, '100%');
    assert.equal(hpBarBefore.lbl, 'עומר');

    // Fire 3 SCAR-L shots (66 dmg -> 50 shield + 16 HP -> Guest at 84 HP)
    await host.evaluate(async () => {
      const g = window.__game;
      for (let i = 0; i < 3; i++) { g.lastShotAt = 0; g._tryShoot(); await new Promise((r) => setTimeout(r, 120)); }
    });
    await guest.waitForFunction(() => window.__game.shield === 0 && window.__game.hp === 84, { timeout: 5000 });
    await host.waitForFunction(() => document.getElementById('pvp-hp-fill').style.width === '84%', { timeout: 5000 }).catch(() => {});
    const hpBarAfter = await host.evaluate(() => document.getElementById('pvp-hp-fill').style.width);
    assert.equal(hpBarAfter, '84%', 'Floating red HP bar over PvP target should reflect remaining 84% HP');

    // Fire 4 more shots -> eliminate Guest & verify 5s respawn
    await host.evaluate(async () => {
      const g = window.__game;
      for (let i = 0; i < 4; i++) { g.lastShotAt = 0; g._tryShoot(); await new Promise((r) => setTimeout(r, 120)); }
    });
    await guest.waitForFunction(() => !window.__game.alive, { timeout: 5000 });
    const hostKills = await host.evaluate(() => window.__game.players.get(window.__game.myId).kills);
    assert.equal(hostKills, 1);

    await guest.waitForFunction(() => window.__game.alive && window.__game.hp === 100, { timeout: 8000 });
    console.log('PICKUPS & PVP v0.2.0 PASSED:', JSON.stringify({ roomCode, hpBarBefore, hpBarAfter, hostKills }));
    await ctxA.close();
    await ctxB.close();
  }
} finally {
  await browser.close();
  srv.kill();
}
