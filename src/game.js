import {
  WEAPONS, WEAPON_ORDER, SHIRT_COLORS, QR_BONUSES,
  MAX_HP, MAX_SHIELD, RESPAWN_SECONDS, BASE_FOV
} from './config.js';
import { sound } from './audio.js';
import { Scene3D } from './scene3d.js';
import { CameraFeed } from './camera.js';
import { PersonDetector } from './aiDetector.js';
import { QRBonusScanner } from './qrScanner.js';
import { InputController, needsMotionPermission } from './input.js';

export const APP_VERSION = 'v0.1.1';
import { NetManager } from './net.js';
import { renderPrintableQRCodes } from './qrModal.js';

const $ = (id) => document.getElementById(id);

export class ARCombatGame {
  constructor() {
    this.scene3d = new Scene3D($('gl-canvas'));
    this.cameraFeed = new CameraFeed($('cam-video'));
    this.detector = new PersonDetector((st, txt) => this._updateAiBadge(st, txt));
    this.qrScanner = new QRBonusScanner();
    this.net = new NetManager();
    this.input = new InputController(document.body, {
      onReload: () => this.reload(),
      onSwitchWeapon: () => this.cycleWeapon(),
      onToggleADS: () => this.toggleADS(),
      onFireStart: () => this.startFire(),
      onFireEnd: () => this.stopFire()
    });

    // Lobby / Match settings
    this.playerName = 'שחקן 1';
    this.mode = 'pvp'; // 'pvp' | 'coop'
    this.roundMinutes = 5;
    this.shirtColor = 'red';
    this.forceDemo = false;
    this.inDemoMode = false;
    this.isMultiplayer = false;
    this.rotateDismissed = false;

    // Runtime state
    this.state = 'menu'; // 'menu' | 'playing' | 'ended'
    this.roundEndAt = 0;
    this.players = new Map(); // id -> { id, name, shirtColor, hp, shield, kills, deaths, streak, alive, respawnAt }
    this.myId = this.net.peerId;

    // Local combat state
    this.hp = MAX_HP;
    this.shield = MAX_SHIELD;
    this.alive = true;
    this.respawnUntil = 0;
    this.damageBoostUntil = 0;
    this.weaponId = 'm4';
    this.ammo = {};
    this._resetAmmo();

    this.firing = false;
    this.lastShotAt = 0;
    this.reloading = false;
    this.reloadTimeout = null;
    this.ads = false;
    this.qrActiveScan = false;
    this.crosshairSpread = 7;

    // Co-op host wave state
    this.coopWave = 1;
    this.coopTeamScore = 0;
    this.coopEnemies = new Map(); // id -> { id, type, x, y, z, angle, dist, hp, maxHp, speed, nextAttackAt, chargeUntil }
    this.coopNextId = 1;
    this.lastCoopSync = 0;

    // Demo aim pad continuous hold
    this.demoPadDir = null;

    this._initUI();
    this._initNetHandlers();
    this._checkOrientation();
    window.addEventListener('resize', () => this._checkOrientation());

    this.lastFrame = performance.now();
    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
  }

  _resetAmmo() {
    for (const id of WEAPON_ORDER) {
      this.ammo[id] = {
        mag: WEAPONS[id].magSize,
        reserve: WEAPONS[id].startReserve
      };
    }
  }

  _initUI() {
    // Shirt color swatches
    const swWrap = $('shirt-swatches');
    swWrap.innerHTML = '';
    for (const c of SHIRT_COLORS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'shirt-btn' + (c.id === this.shirtColor ? ' active' : '');
      b.style.background = c.hex;
      b.title = c.label;
      b.dataset.color = c.id;
      b.onclick = () => {
        this.shirtColor = c.id;
        swWrap.querySelectorAll('.shirt-btn').forEach((x) => x.classList.toggle('active', x.dataset.color === c.id));
      };
      swWrap.appendChild(b);
    }

    // Mode buttons
    $('mode-group').querySelectorAll('.seg').forEach((btn) => {
      btn.onclick = () => {
        this.mode = btn.dataset.mode;
        $('mode-group').querySelectorAll('.seg').forEach((x) => x.classList.toggle('active', x === btn));
        $('shirt-row').classList.toggle('hidden', this.mode !== 'pvp');
      };
    });

    // Duration buttons
    $('dur-group').querySelectorAll('.seg').forEach((btn) => {
      btn.onclick = () => {
        this.roundMinutes = Number(btn.dataset.dur);
        $('dur-group').querySelectorAll('.seg').forEach((x) => x.classList.toggle('active', x === btn));
      };
    });

    $('chk-demo').onchange = (e) => { this.forceDemo = e.target.checked; };
    $('inp-name').oninput = (e) => { this.playerName = e.target.value.trim() || 'שחקן'; };

    // Menu Actions
    $('btn-solo').onclick = () => {
      this._requestMotionFromGesture();
      sound.unlock();
      this.isMultiplayer = false;
      this.net.disconnect();
      this._startMatch();
    };

    $('btn-create-room').onclick = async () => {
      this._requestMotionFromGesture();
      sound.unlock();
      this._setMenuError('');
      try {
        const code = await this.net.hostRoom();
        this.isMultiplayer = true;
        this.myId = this.net.peerId;
        this.players.clear();
        this._registerPlayer(this.myId, this.playerName, this.shirtColor);
        this._showLobbyRoom(code, true);
      } catch (err) {
        this._setMenuError(err.message || 'שגיאה ביצירת חדר');
      }
    };

    $('btn-join-room').onclick = async () => {
      this._requestMotionFromGesture();
      sound.unlock();
      this._setMenuError('');
      const code = $('inp-room-code').value.trim();
      try {
        await this.net.joinRoom(code);
        this.isMultiplayer = true;
        this.myId = this.net.peerId;
        this.net.send({
          t: 'join',
          id: this.myId,
          name: this.playerName,
          shirtColor: this.shirtColor
        });
        this._showLobbyRoom(code, false);
      } catch (err) {
        this._setMenuError(err.message || 'שגיאה בהצטרפות לחדר');
      }
    };

    $('btn-leave-room').onclick = () => {
      this.net.disconnect();
      this.isMultiplayer = false;
      this.players.clear();
      $('lobby-room').classList.add('hidden');
      $('lobby-idle').classList.remove('hidden');
    };

    $('btn-start-match').onclick = () => {
      this._requestMotionFromGesture();
      sound.unlock();
      if (this.net.role === 'host') {
        const durSec = this.roundMinutes * 60;
        this.net.send({ t: 'start', mode: this.mode, durSec, roster: this._serializePlayers() });
        this._startMatch(durSec);
      }
    };

    // Printable QR Codes Modal
    $('btn-open-qr').onclick = async () => {
      $('qr-modal').classList.remove('hidden');
      await renderPrintableQRCodes($('qr-grid'));
    };
    $('btn-close-qr').onclick = () => $('qr-modal').classList.add('hidden');
    $('btn-print-qr').onclick = () => window.print();

    // Rotate overlay dismiss
    $('btn-dismiss-rotate').onclick = () => {
      this.rotateDismissed = true;
      $('rotate-overlay').classList.add('hidden');
    };

    // HUD Combat Buttons
    const fireBtn = $('btn-fire');
    fireBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); sound.unlock(); fireBtn.classList.add('active'); this.startFire(); });
    const endFire = () => { fireBtn.classList.remove('active'); this.stopFire(); };
    fireBtn.addEventListener('pointerup', endFire);
    fireBtn.addEventListener('pointercancel', endFire);
    fireBtn.addEventListener('pointerleave', endFire);

    $('btn-reload').onclick = () => { sound.unlock(); this.reload(); };
    $('btn-weapon').onclick = () => { sound.unlock(); this.cycleWeapon(); };
    $('btn-ads').onclick = () => { sound.unlock(); this.toggleADS(); };
    $('btn-recenter').onclick = () => { this.input.recenter(); this._toast('הכיוון אופס למרכז'); };
    $('btn-enable-gyro').onclick = () => {
      // Must be synchronous inside the tap for iOS Safari
      this._requestMotionFromGesture();
      sound.unlock();
      this.input.recenter();
      this._gyroBannerDismissed = false;
      setTimeout(() => this._updateGyroUi(true), 600);
    };

    $('btn-qr-scan').onclick = () => {
      this.qrActiveScan = !this.qrActiveScan;
      $('btn-qr-scan').classList.toggle('active', this.qrActiveScan);
      $('qr-scan-reticle').classList.toggle('hidden', !this.qrActiveScan);
    };

    $('btn-scoreboard').onclick = () => {
      this._renderScoreboard($('sb-body'));
      $('scoreboard-modal').classList.remove('hidden');
    };
    $('btn-close-sb').onclick = () => $('scoreboard-modal').classList.add('hidden');
    $('btn-exit').onclick = () => this.exitToMenu();

    $('btn-rematch').onclick = () => {
      this._requestMotionFromGesture();
      $('round-end-overlay').classList.add('hidden');
      if (this.isMultiplayer && this.net.role === 'host') {
        const durSec = this.roundMinutes * 60;
        for (const p of this.players.values()) {
          p.kills = 0; p.deaths = 0; p.streak = 0; p.hp = MAX_HP; p.shield = MAX_SHIELD; p.alive = true;
        }
        this.net.send({ t: 'start', mode: this.mode, durSec, roster: this._serializePlayers() });
        this._startMatch(durSec);
      } else if (!this.isMultiplayer) {
        this._startMatch();
      }
    };
    $('btn-back-menu').onclick = () => this.exitToMenu();

    // Demo Aim Pad buttons
    $('demo-aim-pad').querySelectorAll('button').forEach((b) => {
      b.addEventListener('pointerdown', (e) => { e.preventDefault(); this.demoPadDir = b.dataset.aim; });
      const stop = () => { this.demoPadDir = null; };
      b.addEventListener('pointerup', stop);
      b.addEventListener('pointercancel', stop);
      b.addEventListener('pointerleave', stop);
    });
  }

  _initNetHandlers() {
    this.net.setHandlers({
      onPeerJoin: () => {
        if (this.net.role === 'host') {
          this.net.send({ t: 'roster', mode: this.mode, roster: this._serializePlayers() });
        }
      },
      onPeerLeave: (pid) => {
        if (this.net.role === 'host') {
          this.players.delete(pid);
          this._renderLobbyPlayers();
          this.net.send({ t: 'roster', mode: this.mode, roster: this._serializePlayers() });
        } else if (pid === 'host') {
          this._toast('המארח התנתק מהחדר');
          this.exitToMenu();
        }
      },
      onMessage: (msg, fromPid) => this._handleNetMessage(msg, fromPid)
    });
  }

  _registerPlayer(id, name, shirtColor) {
    this.players.set(id, {
      id,
      name: name || 'שחקן',
      shirtColor: shirtColor || 'red',
      hp: MAX_HP,
      shield: MAX_SHIELD,
      kills: 0,
      deaths: 0,
      streak: 0,
      alive: true,
      respawnAt: 0
    });
  }

  _serializePlayers() {
    return Array.from(this.players.values());
  }

  _applyRoster(list) {
    this.players.clear();
    for (const p of list) this.players.set(p.id, { ...p });
    const me = this.players.get(this.myId);
    if (me) {
      this.hp = me.hp;
      this.shield = me.shield;
      this.alive = me.alive;
    }
    this._renderLobbyPlayers();
    this._updateHud();
  }

  _showLobbyRoom(code, isHost) {
    $('lobby-idle').classList.add('hidden');
    $('lobby-room').classList.remove('hidden');
    $('lobby-code').textContent = code;
    $('btn-start-match').classList.toggle('hidden', !isHost);
    $('lobby-wait-msg').classList.toggle('hidden', isHost);
    this._renderLobbyPlayers();
  }

  _renderLobbyPlayers() {
    const el = $('lobby-players');
    el.innerHTML = '';
    for (const p of this.players.values()) {
      const sw = SHIRT_COLORS.find((c) => c.id === p.shirtColor) || SHIRT_COLORS[0];
      const row = document.createElement('div');
      row.className = 'lobby-player-item';
      row.innerHTML = `<span>${this._esc(p.name)}${p.id === this.myId ? ' (אתה)' : ''}</span><span><i class="swatch-dot" style="background:${sw.hex}"></i> ${sw.label}</span>`;
      el.appendChild(row);
    }
  }

  _setMenuError(msg) {
    const el = $('menu-err');
    if (!msg) { el.classList.add('hidden'); return; }
    el.textContent = msg;
    el.classList.remove('hidden');
  }

  _checkOrientation() {
    const isPortrait = window.innerHeight > window.innerWidth + 40;
    $('rotate-overlay').classList.toggle('hidden', !isPortrait || this.rotateDismissed);
  }

  async _startMatch(overrideDurSec = null) {
    this.state = 'playing';
    $('menu-screen').classList.add('hidden');
    $('hud').classList.remove('hidden');
    $('round-end-overlay').classList.add('hidden');
    $('respawn-overlay').classList.add('hidden');
    $('scoreboard-modal').classList.add('hidden');

    // Initialize players in solo mode
    if (!this.isMultiplayer) {
      this.players.clear();
      this._registerPlayer(this.myId, this.playerName, this.shirtColor);
    } else {
      for (const p of this.players.values()) {
        p.hp = MAX_HP; p.shield = MAX_SHIELD; p.alive = true; p.respawnAt = 0;
      }
    }

    this.hp = MAX_HP;
    this.shield = MAX_SHIELD;
    this.alive = true;
    this.respawnUntil = 0;
    this.damageBoostUntil = 0;
    this._applyADSState(false);
    this.reloading = false;
    this.firing = false;
    this.qrActiveScan = false;
    this.qrScanner.resetCooldowns();
    this._resetAmmo();
    this.selectWeapon('m4');
    this.input.recenter();

    const durSec = overrideDurSec || this.roundMinutes * 60;
    this.roundEndAt = Date.now() + durSec * 1000;

    // Motion permission is requested synchronously in the button handlers (iOS user-gesture rule).
    // Fallback for starts without a gesture (e.g. guest started by host): try here; the HUD banner lets the user tap to enable.
    if (!needsMotionPermission()) this.input.requestGyroPermission().catch(() => {});
    this._matchStartedAt = performance.now();
    this._gyroBannerDismissed = false;
    const camOk = await this.cameraFeed.start(this.forceDemo);
    this.inDemoMode = !camOk;
    this.scene3d.setDemoMode(this.inDemoMode);
    $('demo-aim-pad').classList.toggle('hidden', !this.inDemoMode);

    // Room & mode pills
    $('hud-room').classList.toggle('hidden', !this.isMultiplayer);
    if (this.isMultiplayer) $('room-val').textContent = this.net.roomCode;
    $('hud-wave').classList.toggle('hidden', this.mode !== 'coop');
    $('hud-ai-badge').classList.toggle('hidden', this.mode !== 'pvp');

    // Start AI person detector in PvP (lazy non-blocking)
    if (this.mode === 'pvp') {
      this.detector.init();
    }

    // Start Co-op waves
    this.scene3d.clearEnemies();
    this.coopEnemies.clear();
    this.coopWave = 1;
    this.coopTeamScore = 0;
    if (this.mode === 'coop' && (!this.isMultiplayer || this.net.role === 'host')) {
      this._spawnCoopWave(1);
    }

    this._updateHud();
    if (this.inDemoMode) {
      this._toast('מצב הדגמה פעיל (ללא מצלמה)');
    }
  }

  _requestMotionFromGesture() {
    try { this.input.requestGyroPermission().catch(() => {}); } catch {}
  }

  _updateGyroUi(force) {
    const now = performance.now();
    if (!force && this._lastGyroUi && now - this._lastGyroUi < 300) return;
    this._lastGyroUi = now;
    const inp = this.input;
    const banner = $('btn-enable-gyro');
    const status = $('gyro-status');
    const isTouch = (navigator.maxTouchPoints || 0) > 0 || 'ontouchstart' in window;
    const recent = inp.gyroActive && now - inp.lastOrientationAt < 1500;
    const fallback = inp.motionFallbackActive;
    const elapsed = now - (this._matchStartedAt || now);
    let showBanner = false;
    let sub = 'כדי שהרחפנים יישארו במקום בחדר כשמסובבים את הטלפון';
    if (this.state === 'playing' && !recent && !fallback) {
      if (inp.permissionDenied) {
        showBanner = true;
        sub = 'הגישה לחיישנים נדחתה — אפשר גם לכוון בגרירת האצבע על המסך';
      } else if (needsMotionPermission() && elapsed > 400) {
        showBanner = true;
      } else if (isTouch && elapsed > 1500) {
        showBanner = true;
      }
    }
    banner.classList.toggle('hidden', !showBanner);
    if (showBanner) $('gyro-banner-sub').textContent = sub;

    if (this.state === 'playing' && this.mode === 'coop') {
      status.classList.remove('hidden');
      if (recent) { status.classList.remove('warn'); $('gyro-status-text').textContent = 'ג׳ירוסקופ פעיל'; }
      else if (fallback) { status.classList.remove('warn'); $('gyro-status-text').textContent = 'חיישני תנועה (גיבוי)'; }
      else { status.classList.add('warn'); $('gyro-status-text').textContent = 'ג׳ירוסקופ כבוי • גרור לכיוון'; }
    } else {
      status.classList.add('hidden');
    }
  }

  exitToMenu() {
    this.state = 'menu';
    this.firing = false;
    this._applyADSState(false);
    this.cameraFeed.stop();
    this.scene3d.setDemoMode(false);
    this.scene3d.clearEnemies();
    $('sniper-scope').classList.add('hidden');
    $('hud').classList.add('hidden');
    $('btn-enable-gyro').classList.add('hidden');
    $('gyro-status').classList.add('hidden');
    $('menu-screen').classList.remove('hidden');
    $('round-end-overlay').classList.add('hidden');
    $('respawn-overlay').classList.add('hidden');
    $('scoreboard-modal').classList.add('hidden');
  }

  // --- Weapons & Firing ---
  selectWeapon(id) {
    if (!WEAPONS[id]) return;
    if (this.reloading) {
      clearTimeout(this.reloadTimeout);
      this.reloading = false;
      this.scene3d.weapons.cancelReload();
    }
    this.weaponId = id;
    this.scene3d.weapons.setWeapon(id);
    if (this.ads) this._applyADSState(false);
    $('btn-weapon-lbl').textContent = id === 'm4' ? 'M4' : id === 'pistol' ? 'G19' : 'M24';
    this._updateHud();
  }

  cycleWeapon() {
    const idx = WEAPON_ORDER.indexOf(this.weaponId);
    const next = WEAPON_ORDER[(idx + 1) % WEAPON_ORDER.length];
    this.selectWeapon(next);
  }

  toggleADS(forceState = null) {
    const next = forceState === null ? !this.ads : !!forceState;
    this._applyADSState(next);
  }

  _applyADSState(active) {
    this.ads = active;
    const cfg = WEAPONS[this.weaponId];
    $('btn-ads').classList.toggle('active', active);
    const useScope = active && cfg.scopeOverlay;
    $('sniper-scope').classList.toggle('hidden', !useScope);
    $('crosshair').classList.toggle('hidden', useScope);
    this.scene3d.weapons.setADS(active, useScope);
    this.scene3d.setTargetFov(active ? cfg.adsFov : BASE_FOV);
    this.cameraFeed.setZoom(active ? cfg.videoZoom : 1);
  }

  startFire() {
    if (this.state !== 'playing' || !this.alive) return;
    this.firing = true;
    this._tryShoot();
  }

  stopFire() {
    this.firing = false;
  }

  _tryShoot() {
    if (this.state !== 'playing' || !this.alive || this.reloading) return;
    const cfg = WEAPONS[this.weaponId];
    const now = performance.now();
    const minInterval = 60000 / cfg.rpm;
    if (now - this.lastShotAt < minInterval) return;

    const a = this.ammo[this.weaponId];
    if (a.mag <= 0) {
      sound.playEmpty();
      this.firing = false;
      if (a.reserve > 0) this.reload();
      return;
    }

    this.lastShotAt = now;
    a.mag -= 1;
    sound.playShot(this.weaponId);
    this.scene3d.weapons.triggerShot(cfg);
    this.crosshairSpread = Math.min(34, this.crosshairSpread + cfg.crosshairKick);

    // Compute damage (with optional QR Sniper boost)
    const boostMult = Date.now() < this.damageBoostUntil ? 1.5 : 1.0;
    const dmg = Math.round(cfg.dmg * boostMult);

    if (this.mode === 'coop') {
      const hitEnemy = this.scene3d.raycastEnemy();
      if (hitEnemy) {
        this._handleCoopShotHit(hitEnemy.id, dmg);
      }
    } else if (this.mode === 'pvp') {
      const person = this.detector.getCrosshairTarget();
      if (person) {
        this._handlePvpShotHit(person, dmg);
      }
    }

    this._updateHud();
    if (!cfg.auto) this.firing = false;
  }

  reload() {
    if (this.state !== 'playing' || !this.alive || this.reloading) return;
    const cfg = WEAPONS[this.weaponId];
    const a = this.ammo[this.weaponId];
    if (a.mag >= cfg.magSize || a.reserve <= 0) return;

    this.reloading = true;
    if (this.ads) this._applyADSState(false);
    this.scene3d.weapons.startReload(cfg.reloadTime);
    sound.playReload('start');
    setTimeout(() => { if (this.reloading) sound.playReload('in'); }, cfg.reloadTime * 550);
    setTimeout(() => { if (this.reloading) sound.playReload('bolt'); }, cfg.reloadTime * 820);

    this.reloadTimeout = setTimeout(() => {
      const need = cfg.magSize - a.mag;
      const take = Math.min(need, a.reserve);
      a.mag += take;
      a.reserve -= take;
      this.reloading = false;
      this._updateHud();
    }, cfg.reloadTime * 1000);
  }

  // --- PvP Hit Attribution & Damage ---
  _resolvePvpTarget(detectedPerson) {
    const opponents = Array.from(this.players.values()).filter((p) => p.id !== this.myId && p.alive);
    if (opponents.length === 0) return null;
    if (opponents.length === 1) return opponents[0]; // 1v1: automatic attribution

    // 3+ players: match torso HSV shirt color
    const exact = opponents.find((p) => p.shirtColor === detectedPerson.shirtColor);
    return exact || opponents[0];
  }

  _handlePvpShotHit(detectedPerson, dmg) {
    this._flashHitmarker(false);
    sound.playHit(false);

    if (!this.isMultiplayer) {
      // Solo practice feedback on AI person detection
      const me = this.players.get(this.myId);
      if (me) me.kills += 1;
      this._updateHud();
      return;
    }

    const target = this._resolvePvpTarget(detectedPerson);
    if (!target) return;

    if (this.net.role === 'host') {
      this._hostApplyPvpHit(this.myId, target.id, dmg, this.weaponId);
    } else {
      this.net.send({ t: 'hit', targetId: target.id, dmg, weaponId: this.weaponId });
    }
  }

  _hostApplyPvpHit(shooterId, targetId, dmg, weaponId) {
    const shooter = this.players.get(shooterId);
    const target = this.players.get(targetId);
    if (!shooter || !target || !target.alive) return;

    const prevShield = target.shield;
    let rem = dmg;
    if (target.shield > 0) {
      const absorb = Math.min(target.shield, rem);
      target.shield -= absorb;
      rem -= absorb;
    }
    if (rem > 0) {
      target.hp = Math.max(0, target.hp - rem);
    }
    const shieldBroken = prevShield > 0 && target.shield === 0;

    let eliminated = false;
    if (target.hp <= 0) {
      eliminated = true;
      target.alive = false;
      target.deaths += 1;
      target.streak = 0;
      target.respawnAt = Date.now() + RESPAWN_SECONDS * 1000;
      shooter.kills += 1;
      shooter.streak += 1;

      setTimeout(() => {
        if (this.state !== 'playing') return;
        const p = this.players.get(targetId);
        if (!p) return;
        p.alive = true;
        p.hp = MAX_HP;
        p.shield = MAX_SHIELD;
        p.respawnAt = 0;
        if (targetId === this.myId) this._onLocalRespawn();
        this.net.send({ t: 'respawn', playerId: targetId, roster: this._serializePlayers() });
        this._updateHud();
      }, RESPAWN_SECONDS * 1000);
    }

    const evt = {
      t: 'damage',
      shooterId,
      shooterName: shooter.name,
      targetId,
      targetName: target.name,
      dmg,
      weaponId,
      shieldBroken,
      eliminated,
      roster: this._serializePlayers()
    };
    this.net.send(evt);
    this._onDamageEvent(evt);
  }

  _onDamageEvent(evt) {
    this._applyRoster(evt.roster);
    if (evt.shooterId === this.myId && evt.eliminated) {
      this._flashHitmarker(true);
      sound.playHit(true);
      this._toast(`חיסלת את ${evt.targetName}!`);
    }
    if (evt.targetId === this.myId) {
      this._triggerLocalDamageFeedback(evt.shieldBroken);
      if (evt.eliminated) {
        this._enterRespawn(evt.shooterName);
      }
    }
  }

  _triggerLocalDamageFeedback(shieldBroken = false) {
    sound.playDamage(shieldBroken);
    if (navigator.vibrate) navigator.vibrate(shieldBroken ? [80, 40, 120] : 55);
    const fl = $('damage-flash');
    fl.classList.add('show');
    setTimeout(() => fl.classList.remove('show'), 190);
    this._updateHud();
  }

  _enterRespawn(killerName) {
    this.alive = false;
    this.firing = false;
    if (this.ads) this._applyADSState(false);
    this.respawnUntil = Date.now() + RESPAWN_SECONDS * 1000;
    $('respawn-killer').textContent = killerName ? `חוסלת ע״י ${killerName} • חוזר לקרב בעוד` : 'חוזר לקרב בעוד';
    $('respawn-count').textContent = String(RESPAWN_SECONDS);
    $('respawn-overlay').classList.remove('hidden');
  }

  _onLocalRespawn() {
    this.alive = true;
    this.hp = MAX_HP;
    this.shield = MAX_SHIELD;
    this.respawnUntil = 0;
    $('respawn-overlay').classList.add('hidden');
    this._updateHud();
    this._toast('חזרת לקרב!');
  }

  // --- Co-op Virtual Enemies ---
  _spawnCoopWave(wave) {
    this.coopWave = wave;
    const count = Math.min(8, 3 + wave);
    for (let i = 0; i < count; i++) {
      const id = 'e' + (this.coopNextId++);
      const isBot = wave >= 2 && i % 3 === 0;
      const angle = (i === 0 ? 0 : ((i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.4));
      const dist = 8 + Math.random() * 6;
      const y = isBot ? -0.1 : 0.6 + Math.random() * 1.4;
      const hp = (isBot ? 95 : 55) + (wave - 1) * 15;
      const e = {
        id,
        type: isBot ? 'bot' : 'drone',
        angle,
        dist,
        x: Math.sin(angle) * dist,
        y,
        z: -Math.cos(angle) * dist,
        hp,
        maxHp: hp,
        speed: (0.28 + Math.random() * 0.25) * (Math.random() < 0.5 ? 1 : -1),
        nextAttackAt: Date.now() + 3500 + Math.random() * 4000,
        chargeUntil: 0,
        charging: false
      };
      this.coopEnemies.set(id, e);
      this.scene3d.upsertEnemy(e);
    }
    this._toast(`גל ${wave} — ${count} אויבים בחדר!`);
    this._updateHud();
  }

  _handleCoopShotHit(enemyId, dmg) {
    this.scene3d.flashEnemyHit(enemyId);
    if (this.isMultiplayer && this.net.role === 'guest') {
      this._flashHitmarker(false);
      sound.playHit(false);
      this.net.send({ t: 'coop_hit', enemyId, dmg });
      return;
    }
    this._hostApplyCoopHit(this.myId, enemyId, dmg);
  }

  _hostApplyCoopHit(shooterId, enemyId, dmg) {
    const e = this.coopEnemies.get(enemyId);
    if (!e) return;
    e.hp -= dmg;
    const killed = e.hp <= 0;
    if (shooterId === this.myId) {
      this._flashHitmarker(killed);
      sound.playHit(killed);
    }
    if (killed) {
      this.coopEnemies.delete(enemyId);
      this.scene3d.removeEnemy(enemyId, true);
      this.coopTeamScore += e.type === 'bot' ? 150 : 100;
      const p = this.players.get(shooterId);
      if (p) { p.kills += 1; p.streak += 1; }
      if (this.coopEnemies.size === 0) {
        setTimeout(() => {
          if (this.state === 'playing' && this.mode === 'coop') {
            this._spawnCoopWave(this.coopWave + 1);
          }
        }, 1600);
      }
      if (this.isMultiplayer) {
        this.net.send({ t: 'roster', mode: this.mode, roster: this._serializePlayers() });
      }
    } else {
      this.scene3d.upsertEnemy(e);
    }
    this._updateHud();
  }

  _updateCoopHost(dt, now) {
    for (const e of this.coopEnemies.values()) {
      e.angle += e.speed * dt;
      e.x = Math.sin(e.angle) * e.dist;
      e.z = -Math.cos(e.angle) * e.dist;

      if (!e.charging && now >= e.nextAttackAt) {
        e.charging = true;
        e.chargeUntil = now + 1300;
        sound.playEnemyWarn();
      } else if (e.charging && now >= e.chargeUntil) {
        e.charging = false;
        e.nextAttackAt = now + 4500 + Math.random() * 3500;
        // Deal damage to local player (or broadcast in co-op)
        this._applyCoopEnemyDamage(14);
      }
      this.scene3d.upsertEnemy(e);
    }

    if (this.isMultiplayer && now - this.lastCoopSync > 100) {
      this.lastCoopSync = now;
      this.net.send({
        t: 'coop_state',
        wave: this.coopWave,
        score: this.coopTeamScore,
        enemies: Array.from(this.coopEnemies.values()).map((e) => ({
          id: e.id, type: e.type, x: e.x, y: e.y, z: e.z, hp: e.hp, maxHp: e.maxHp, charging: e.charging
        }))
      });
    }
  }

  _applyCoopEnemyDamage(dmg) {
    if (!this.alive) return;
    const prevSh = this.shield;
    let rem = dmg;
    if (this.shield > 0) {
      const ab = Math.min(this.shield, rem);
      this.shield -= ab;
      rem -= ab;
    }
    if (rem > 0) this.hp = Math.max(0, this.hp - rem);
    this._triggerLocalDamageFeedback(prevSh > 0 && this.shield === 0);
    if (this.hp <= 0) {
      const me = this.players.get(this.myId);
      if (me) { me.deaths += 1; me.streak = 0; }
      this._enterRespawn('רחפן אויב');
      setTimeout(() => {
        if (this.state === 'playing') this._onLocalRespawn();
      }, RESPAWN_SECONDS * 1000);
    }
  }

  // --- QR Bonus Handling ---
  applyQRImageData(imageData) {
    const res = this.qrScanner.decodeImageData(imageData);
    if (res) this._handleQRResult(res);
    return res;
  }

  _handleQRResult(res) {
    if (res.status === 'cooldown') {
      this._toast(`הקוד בטעינה — נותרו ${res.remainingSec} שנ׳`);
      return;
    }
    sound.playBonus();
    if (this.qrActiveScan) {
      this.qrActiveScan = false;
      $('btn-qr-scan').classList.remove('active');
      $('qr-scan-reticle').classList.add('hidden');
    }

    const code = res.code;
    if (code === 'ARCOMBAT:AMMO') {
      for (const id of WEAPON_ORDER) {
        this.ammo[id].reserve = Math.min(WEAPONS[id].maxReserve, this.ammo[id].reserve + 60);
      }
    } else if (code === 'ARCOMBAT:HEALTH') {
      this.hp = Math.min(MAX_HP, this.hp + 50);
    } else if (code === 'ARCOMBAT:SHIELD') {
      this.shield = Math.min(MAX_SHIELD, this.shield + 50);
    } else if (code === 'ARCOMBAT:SNIPER') {
      this.ammo.sniper.mag = WEAPONS.sniper.magSize;
      this.ammo.sniper.reserve = Math.min(WEAPONS.sniper.maxReserve, this.ammo.sniper.reserve + 10);
      this.damageBoostUntil = Date.now() + 15000;
    }

    const me = this.players.get(this.myId);
    if (me) { me.hp = this.hp; me.shield = this.shield; }
    this._toast(res.bonus.toast);
    this._updateHud();
  }

  // --- Network Message Handling ---
  _handleNetMessage(msg, fromPid) {
    if (!msg || !msg.t) return;
    if (msg.t === 'join' && this.net.role === 'host') {
      this._registerPlayer(msg.id || fromPid, msg.name, msg.shirtColor);
      this._renderLobbyPlayers();
      this.net.send({ t: 'roster', mode: this.mode, roster: this._serializePlayers() });
      return;
    }
    if (msg.t === 'roster') {
      this.mode = msg.mode || this.mode;
      this._applyRoster(msg.roster || []);
      return;
    }
    if (msg.t === 'start') {
      this.mode = msg.mode || this.mode;
      if (msg.roster) this._applyRoster(msg.roster);
      this._startMatch(msg.durSec);
      return;
    }
    if (msg.t === 'hit' && this.net.role === 'host') {
      this._hostApplyPvpHit(fromPid, msg.targetId, msg.dmg, msg.weaponId);
      return;
    }
    if (msg.t === 'damage') {
      this._onDamageEvent(msg);
      return;
    }
    if (msg.t === 'respawn') {
      if (msg.roster) this._applyRoster(msg.roster);
      if (msg.playerId === this.myId) this._onLocalRespawn();
      return;
    }
    if (msg.t === 'coop_hit' && this.net.role === 'host') {
      this._hostApplyCoopHit(fromPid, msg.enemyId, msg.dmg);
      return;
    }
    if (msg.t === 'coop_state' && this.net.role === 'guest') {
      this.coopWave = msg.wave;
      this.coopTeamScore = msg.score;
      const seen = new Set();
      for (const e of msg.enemies || []) {
        seen.add(e.id);
        this.scene3d.upsertEnemy(e);
      }
      for (const existingId of Array.from(this.scene3d.enemies.keys())) {
        if (!seen.has(existingId)) this.scene3d.removeEnemy(existingId, true);
      }
      this._updateHud();
      return;
    }
    if (msg.t === 'round_end') {
      if (msg.roster) this._applyRoster(msg.roster);
      this._showRoundEnd();
    }
  }

  // --- HUD & Visual Helpers ---
  _flashHitmarker(isKill) {
    const hm = $('hitmarker');
    hm.classList.add('show');
    clearTimeout(this._hmTimer);
    this._hmTimer = setTimeout(() => hm.classList.remove('show'), isKill ? 240 : 130);
  }

  _toast(text) {
    const el = $('hud-toast');
    el.textContent = text;
    el.classList.remove('hidden');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
  }

  _updateAiBadge(status, label) {
    const el = $('hud-ai-badge');
    if (!el) return;
    el.classList.remove('ready', 'err');
    if (status === 'ready') el.classList.add('ready');
    else if (status === 'unavailable') el.classList.add('err');
    $('ai-text').textContent = label;
  }

  _updateHud() {
    $('hp-fill').style.width = `${Math.max(0, (this.hp / MAX_HP) * 100)}%`;
    $('hp-fill').classList.toggle('low', this.hp <= 30);
    $('hp-val').textContent = String(Math.ceil(this.hp));

    $('sh-fill').style.width = `${Math.max(0, (this.shield / MAX_SHIELD) * 100)}%`;
    $('sh-val').textContent = String(Math.ceil(this.shield));

    const cfg = WEAPONS[this.weaponId];
    const a = this.ammo[this.weaponId];
    $('weapon-name').textContent = cfg.name;
    $('ammo-mag').textContent = String(a.mag);
    $('ammo-res').textContent = String(a.reserve);

    const me = this.players.get(this.myId);
    $('kills-val').textContent = String(me ? me.kills : 0);
    $('wave-val').textContent = String(this.coopWave);
  }

  _renderScoreboard(tbody) {
    const sorted = Array.from(this.players.values()).sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
    tbody.innerHTML = sorted.map((p) => {
      const sw = SHIRT_COLORS.find((c) => c.id === p.shirtColor) || SHIRT_COLORS[0];
      return `<tr>
        <td>${this._esc(p.name)}${p.id === this.myId ? ' (אתה)' : ''}</td>
        <td><i class="swatch-dot" style="background:${sw.hex}"></i> ${sw.label}</td>
        <td><b>${p.kills}</b></td>
        <td>${p.deaths}</td>
        <td>${p.streak}</td>
      </tr>`;
    }).join('');
  }

  _showRoundEnd() {
    if (this.state === 'ended') return;
    this.state = 'ended';
    this.firing = false;
    if (this.ads) this._applyADSState(false);
    const sorted = Array.from(this.players.values()).sort((a, b) => b.kills - a.kills);
    const top = sorted[0];
    $('winner-text').textContent = this.mode === 'coop'
      ? `ניקוד קבוצתי: ${this.coopTeamScore} • הגעתם לגל ${this.coopWave}`
      : (top ? `המנצח: ${top.name} עם ${top.kills} הריגות!` : 'הסיבוב הסתיים');
    this._renderScoreboard($('end-sb-body'));
    $('round-end-overlay').classList.remove('hidden');
  }

  _esc(s) {
    return String(s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  // --- Main Loop ---
  _loop(now) {
    const dt = Math.min(0.05, (now - this.lastFrame) / 1000);
    this.lastFrame = now;

    if (this.state === 'playing') {
      // Demo pad look
      if (this.demoPadDir === 'left') this.input.addManual(1.6 * dt, 0);
      else if (this.demoPadDir === 'right') this.input.addManual(-1.6 * dt, 0);
      else if (this.demoPadDir === 'up') this.input.addManual(0, 1.2 * dt);
      else if (this.demoPadDir === 'down') this.input.addManual(0, -1.2 * dt);

      this.input.update(dt);
      this.scene3d.setCameraOrientation(this.input.yaw, this.input.pitch);
      this._updateGyroUi(false);
      this.scene3d.weapons.setSway(this.input.swayX, this.input.swayY);

      // Full-auto continuous firing
      if (this.firing && WEAPONS[this.weaponId].auto) {
        this._tryShoot();
      }

      // Crosshair spread recovery
      this.crosshairSpread += (7 - this.crosshairSpread) * Math.min(1, dt * 12);
      $('crosshair').style.setProperty('--spread', `${this.crosshairSpread.toFixed(1)}px`);

      // Round timer
      const remMs = Math.max(0, this.roundEndAt - Date.now());
      const remSec = Math.ceil(remMs / 1000);
      const mm = String(Math.floor(remSec / 60)).padStart(2, '0');
      const ss = String(remSec % 60).padStart(2, '0');
      $('hud-timer').textContent = `${mm}:${ss}`;
      if (remMs <= 0) {
        if (this.isMultiplayer && this.net.role === 'host') {
          this.net.send({ t: 'round_end', roster: this._serializePlayers() });
        }
        this._showRoundEnd();
      }

      // Respawn countdown display
      if (!this.alive && this.respawnUntil > 0) {
        const left = Math.max(0, Math.ceil((this.respawnUntil - Date.now()) / 1000));
        $('respawn-count').textContent = String(left);
      }

      // Sniper damage boost badge
      const boostLeft = Math.ceil((this.damageBoostUntil - Date.now()) / 1000);
      $('boost-badge').classList.toggle('hidden', boostLeft <= 0);
      if (boostLeft > 0) $('boost-sec').textContent = String(boostLeft);

      // Co-op enemy simulation (host or solo)
      if (this.mode === 'coop' && (!this.isMultiplayer || this.net.role === 'host')) {
        this._updateCoopHost(dt, Date.now());
      }

      // PvP AI person detection & target bracket
      if (this.mode === 'pvp') {
        if (this.cameraFeed.active) {
          this.detector.tick($('cam-video'), now);
        }
        const target = this.detector.getCrosshairTarget();
        const box = $('ai-target-box');
        if (target) {
          box.classList.remove('hidden');
          box.classList.add('locked');
          box.style.left = `${(target.x * 100).toFixed(1)}%`;
          box.style.top = `${(target.y * 100).toFixed(1)}%`;
          box.style.width = `${(target.w * 100).toFixed(1)}%`;
          box.style.height = `${(target.h * 100).toFixed(1)}%`;
          const sw = SHIRT_COLORS.find((c) => c.id === target.shirtColor);
          $('ai-target-lbl').textContent = sw ? `מטרה (${sw.label})` : 'מטרה';
        } else {
          box.classList.add('hidden');
        }
      } else {
        $('ai-target-box').classList.add('hidden');
      }

      // QR bonus scanner (active when button toggled, passive every ~750ms when not firing)
      if (this.cameraFeed.active && (this.qrActiveScan || !this.firing)) {
        const qrRes = this.qrScanner.scanVideo($('cam-video'), this.qrActiveScan, Date.now());
        if (qrRes) this._handleQRResult(qrRes);
      }
    }

    this.scene3d.update(dt, now);
    requestAnimationFrame(this._loop);
  }
}
