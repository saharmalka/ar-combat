import * as THREE from 'three';
import {
  WEAPONS, WEAPON_ORDER, SHIRT_COLORS,
  MAX_HP, MAX_SHIELD, RESPAWN_SECONDS, BASE_FOV
} from './config.js';
import { sound } from './audio.js';
import { Scene3D } from './scene3d.js';
import { CameraFeed } from './camera.js';
import { PersonDetector, classifyShirtColorDetailed } from './aiDetector.js';
import { InputController, needsMotionPermission } from './input.js';
import { WebXRController } from './webxr.js';
import QRCode from 'qrcode';
import { NetManager } from './net.js';

export const APP_VERSION = 'v0.7.0';
export const MAX_ROOM_PLAYERS = 6;
const SESSION_STORAGE_KEY = 'ar_combat_session_v1';

/** Monotonic stateSeq guard: ignore out-of-order / stale host state snapshots. */
export function shouldApplyStateSeq(incomingSeq, lastAppliedSeq) {
  if (typeof incomingSeq !== 'number' || !Number.isFinite(incomingSeq)) return true;
  return incomingSeq > (lastAppliedSeq || 0);
}

// ---------------------------------------------------------------------------
// v0.4.0 stabilization helpers (exported for automated tests)
// ---------------------------------------------------------------------------
export const SHIRT_CONFIDENCE_MIN = 0.5;
export const PERSON_SCORE_MIN_1V1 = 0.55;
export const SOLO_TARGET_HP = 100;
export const COUNTDOWN_MS = 3000;

/**
 * Resolve which opponent a detected person corresponds to, using shirt color + confidence.
 * opponents: alive opponents [{ id, shirtColor, ... }]
 * Returns { target, confidence, reason }.
 *  - 1 opponent (1v1): accept when the person detection itself is confident.
 *  - 2+ opponents: require the detected shirt color to match exactly one opponent AND
 *    shirt-color confidence >= SHIRT_CONFIDENCE_MIN. Otherwise target = null (never guess).
 */
export function resolvePvpTargetByColor(opponents, detectedPerson, opts = {}) {
  const minConf = opts.minConfidence ?? SHIRT_CONFIDENCE_MIN;
  const list = (opponents || []).filter(Boolean);
  const person = detectedPerson || {};
  const shirtConf = typeof person.shirtConfidence === 'number' ? person.shirtConfidence : null;
  if (list.length === 0) return { target: null, confidence: 0, reason: 'no_opponents' };

  if (list.length === 1) {
    const opp = list[0];
    const detScore = typeof person.score === 'number' ? person.score : 1;
    const colorAgrees = person.shirtColor && opp.shirtColor === person.shirtColor;
    if (colorAgrees && (shirtConf === null || shirtConf >= minConf)) {
      return { target: opp, confidence: shirtConf === null ? detScore : Math.max(shirtConf, detScore * 0.9), reason: 'color' };
    }
    if (detScore >= PERSON_SCORE_MIN_1V1) {
      return { target: opp, confidence: detScore, reason: 'single_opponent' };
    }
    return { target: null, confidence: detScore, reason: 'low_person_score' };
  }

  const matches = list.filter((p) => p.shirtColor === person.shirtColor);
  const conf = shirtConf === null ? 0.6 : shirtConf; // legacy injected detections without confidence
  if (matches.length === 1 && conf >= minConf) {
    return { target: matches[0], confidence: conf, reason: 'color' };
  }
  if (matches.length > 1) return { target: null, confidence: conf, reason: 'duplicate_colors' };
  return { target: null, confidence: conf, reason: matches.length === 0 ? 'no_color_match' : 'low_confidence' };
}

/** Pick a free shirt color for a player, keeping desired if available. */
export function pickFreeShirtColor(desired, takenColors) {
  const taken = new Set(takenColors || []);
  if (desired && SHIRT_COLORS.some((c) => c.id === desired) && !taken.has(desired)) return desired;
  const free = SHIRT_COLORS.find((c) => !taken.has(c.id));
  return free ? free.id : (desired || SHIRT_COLORS[0].id);
}

/**
 * Host-side validation of an incoming damage report.
 * Returns { ok, dmg, reason }.
 */
export function validateHitReport({ shooter, target, weaponId, matchActive, now, lastHitAt, minIntervalFactor = 0.6 }) {
  const cfg = WEAPONS[weaponId];
  if (!cfg) return { ok: false, reason: 'invalid_weapon' };
  if (!matchActive) return { ok: false, reason: 'match_not_active' };
  if (!shooter) return { ok: false, reason: 'unknown_shooter' };
  if (!shooter.alive) return { ok: false, reason: 'dead_shooter' };
  if (!target) return { ok: false, reason: 'unknown_target' };
  if (!target.alive) return { ok: false, reason: 'dead_target' };
  if (shooter.id === target.id) return { ok: false, reason: 'self_hit' };
  const minInterval = (60000 / cfg.rpm) * minIntervalFactor;
  if (typeof lastHitAt === 'number' && now - lastHitAt < minInterval) return { ok: false, reason: 'fire_rate' };
  return { ok: true, dmg: cfg.dmg, reason: 'ok' };
}


const $ = (id) => document.getElementById(id);
const RING_CIRCUMFERENCE = 2 * Math.PI * 26;

export class ARCombatGame {
  constructor() {
    this.scene3d = new Scene3D($('gl-canvas'));
    this.cameraFeed = new CameraFeed($('cam-video'));
    this.webxr = new WebXRController();
    this.userZoom = 1;
    this.ZOOM_STEPS = [1, 1.5, 2, 3];
    // v0.6.0: Lock video zoom and 3D camera FOV to the exact same frame
    this.scene3d.onZoomFrame = (z) => this.cameraFeed.setZoom(z);
    const camEl = $('cam-video');
    if (camEl) {
      camEl.addEventListener('loadedmetadata', () => {
        if (camEl.videoWidth > 0 && camEl.videoHeight > 0) {
          this.scene3d.syncOverlayDimensions(camEl.videoWidth, camEl.videoHeight, true);
        }
      });
    }
    this.detector = new PersonDetector((st, txt) => this._updateAiBadge(st, txt));
    // v0.4.0: map detector (full video frame) boxes onto the visible object-fit:cover + zoomed view
    this.detector.setViewMapper(() => {
      const v = $('cam-video');
      return {
        videoW: v ? v.videoWidth : 0,
        videoH: v ? v.videoHeight : 0,
        viewW: v && v.clientWidth ? v.clientWidth : window.innerWidth,
        viewH: v && v.clientHeight ? v.clientHeight : window.innerHeight,
        zoom: this.cameraFeed.zoom || 1
      };
    });
    this.net = new NetManager();
    this.input = new InputController(document.body, {
      onReload: () => this.reload(),
      onSwitchWeapon: () => this.cycleWeapon(),
      onToggleADS: () => this.toggleADS(),
      onFireStart: () => this.startFire(),
      onFireEnd: () => this.stopFire()
    });

    this.playerName = 'שחקן 1';
    this.mode = 'pvp';
    this.roundMinutes = 5;
    this.shirtColor = 'red';
    this.forceDemo = false;
    this.inDemoMode = false;
    this.isMultiplayer = false;
    this.rotateDismissed = false;
    this.handedness = 'right';
    this.btnSize = 'md';
    this.reducedMotion = false;
    this.hostId = null;

    this.state = 'menu';
    this.roundEndAt = 0;
    this.players = new Map();
    this.myId = this.net.peerId;

    this.hp = MAX_HP;
    this.shield = MAX_SHIELD;
    this.alive = true;
    this.respawnUntil = 0;
    this.weaponId = 'scar';
    this.ammo = {};
    this._resetAmmo();

    this.firing = false;
    this.lastShotAt = 0;
    this.reloading = false;
    this.reloadTimeout = null;
    this.ads = false;
    this.crosshairSpread = 7;

    this.coopWave = 1;
    this.coopTeamScore = 0;
    this.coopEnemies = new Map();
    this.coopNextId = 1;
    this.lastCoopSync = 0;

    this.demoPadDir = null;

    // v0.4.0: readiness / countdown, shirt calibration, validation bookkeeping
    this.roundPhase = 'idle'; // idle | loading | ready | countdown | live
    this.combatLive = false;
    this.roundDurationSec = 300;
    this.readyPlayers = new Set();
    this.localReady = false;
    this.cameraReady = false;
    this.rematchRequested = false;
    this.rematchRequests = new Set();
    this.calibratedShirt = null;
    this._lastHitAt = new Map();
    this._pickupSeen = new Map();
    this._lastPickupAt = new Map();
    this._soloTargets = [];
    this._coopAttackIdx = 0;
    this._uncertainToastAt = 0;
    this.lastPvpResolution = null;

    // v0.7.0: sequenced state sync, reconnect grace window, deep-link join
    this.stateSeq = 0;
    this.lastAppliedStateSeq = 0;
    this.reconnectToken = null;
    this._activeRoomCode = null;
    this.reconnectGraceMs = 20000;
    this.reconnectMaxAttempts = 5;
    this.reconnectBaseDelayMs = 800;
    this._graceTimers = new Map();
    this._connToPlayer = new Map();
    this._playerToConn = new Map();
    this._reconnecting = false;
    this._reconnectAttempt = 0;
    this._reconnectTimer = null;
    this._rejectedByHost = false;
    this._deepLinkRoom = null;

    this._initUI();
    this._initDeepLinkJoin();
    this._initNetHandlers();
    this._checkOrientation();
    window.addEventListener('resize', () => this._checkOrientation());

    // WebXR render loop state (v0.6 review fix): while an immersive-ar session is active,
    // frames are driven by renderer.setAnimationLoop instead of window.requestAnimationFrame.
    this._rafId = 0;
    this._xrLoopActive = false;
    this.xrFrameCount = 0;

    this.lastFrame = performance.now();
    this._loop = this._loop.bind(this);
    this._scheduleNextFrame();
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
    const swWrap = $('shirt-swatches');
    swWrap.innerHTML = '';
    for (const c of SHIRT_COLORS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'shirt-btn' + (c.id === this.shirtColor ? ' active' : '');
      b.style.background = c.hex;
      b.title = c.label;
      b.setAttribute('aria-label', 'צבע חולצה ' + c.label);
      b.dataset.color = c.id;
      b.onclick = () => this._chooseShirtColor(c.id);
      swWrap.appendChild(b);
    }
    this._syncShirtSelectedLabel();

    $('mode-group').querySelectorAll('.seg').forEach((btn) => {
      btn.onclick = () => {
        this.mode = btn.dataset.mode;
        $('mode-group').querySelectorAll('.seg').forEach((x) => x.classList.toggle('active', x === btn));
        $('shirt-row').classList.toggle('hidden', this.mode !== 'pvp');
        this._updateLobbyMeta();
      };
    });

    $('dur-group').querySelectorAll('.seg').forEach((btn) => {
      btn.onclick = () => {
        this.roundMinutes = Number(btn.dataset.dur);
        $('dur-group').querySelectorAll('.seg').forEach((x) => x.classList.toggle('active', x === btn));
        this._updateLobbyMeta();
      };
    });

    // Hebrew Graphics Quality setting (בינונית / גבוהה), persisted in localStorage
    const savedGfx = (() => {
      try { return localStorage.getItem('ar_combat_gfx_quality') || 'high'; } catch { return 'high'; }
    })();
    this.graphicsQuality = savedGfx === 'medium' ? 'medium' : 'high';
    this.scene3d.setGraphicsQuality(this.graphicsQuality);
    const gfxGroup = $('gfx-group');
    if (gfxGroup) {
      gfxGroup.querySelectorAll('.seg').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.gfx === this.graphicsQuality);
        btn.onclick = () => {
          this.graphicsQuality = btn.dataset.gfx === 'medium' ? 'medium' : 'high';
          try { localStorage.setItem('ar_combat_gfx_quality', this.graphicsQuality); } catch {}
          this.scene3d.setGraphicsQuality(this.graphicsQuality);
          gfxGroup.querySelectorAll('.seg').forEach((x) => x.classList.toggle('active', x === btn));
        };
      });
    }

    // v0.5.0 HUD & Accessibility settings (persisted in localStorage)
    this._initAccessibilitySettings();

    $('chk-demo').onchange = (e) => { this.forceDemo = e.target.checked; };
    $('inp-name').oninput = (e) => { this.playerName = e.target.value.trim() || 'שחקן'; };

    // Menu Actions (iOS user-gesture rule: request motion permission FIRST & synchronously!)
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
      this._cancelGuestReconnect();
      this._clearAllGraceTimers();
      this._connToPlayer.clear();
      this._playerToConn.clear();
      this.stateSeq = 0;
      this.lastAppliedStateSeq = 0;
      this._rejectedByHost = false;
      try {
        const code = await this.net.hostRoom();
        this.isMultiplayer = true;
        this._activeRoomCode = code;
        this.myId = this.net.peerId;
        this.hostId = this.myId;
        this.players.clear();
        this._registerPlayer(this.myId, this.playerName, this.shirtColor, true);
        this._showLobbyRoom(code, true);
      } catch (err) {
        this._setMenuError(err.message || 'שגיאה ביצירת חדר');
      }
    };

    $('btn-join-room').onclick = async () => {
      this._requestMotionFromGesture();
      sound.unlock();
      const code = $('inp-room-code').value.trim();
      await this._joinRoomByCode(code);
    };

    $('btn-leave-room').onclick = () => {
      this._leaveMultiplayerRoom(true);
    };

    const copyBtn = $('btn-copy-code');
    if (copyBtn) {
      copyBtn.onclick = async () => {
        const code = ($('lobby-code')?.textContent || this.net.roomCode || '').trim();
        if (!code || code === '----') return;
        const ok = await this._copyText(code);
        copyBtn.textContent = ok ? '✓ הועתק!' : 'קוד: ' + code;
        clearTimeout(this._copyTimer);
        this._copyTimer = setTimeout(() => { copyBtn.textContent = '📋 העתק קוד'; }, 1800);
      };
    }

    const copyLinkBtn = $('btn-copy-link');
    if (copyLinkBtn) {
      copyLinkBtn.onclick = async () => {
        const code = ($('lobby-code')?.textContent || this.net.roomCode || '').trim();
        if (!code || code === '----') return;
        const url = this._buildRoomJoinUrl(code);
        this._lastCopiedLink = url;
        const ok = await this._copyText(url);
        copyLinkBtn.textContent = ok ? '✓ הועתק!' : 'קישור מוכן';
        clearTimeout(this._copyLinkTimer);
        this._copyLinkTimer = setTimeout(() => { copyLinkBtn.textContent = '🔗 העתק קישור'; }, 1800);
      };
    }

    const btnRecRetry = $('btn-reconnect-retry');
    if (btnRecRetry) {
      btnRecRetry.onclick = () => {
        if (!this._reconnecting) return;
        clearTimeout(this._reconnectTimer);
        this._attemptGuestReconnect();
      };
    }
    const btnRecMenu = $('btn-reconnect-menu');
    if (btnRecMenu) {
      btnRecMenu.onclick = () => {
        this._cancelGuestReconnect();
        this._leaveMultiplayerRoom(false);
        this.exitToMenu();
      };
    }
    const btnHostDcMenu = $('btn-host-dc-menu');
    if (btnHostDcMenu) {
      btnHostDcMenu.onclick = () => {
        $('host-disconnect-modal')?.classList.add('hidden');
        this._leaveMultiplayerRoom(false);
        this.exitToMenu();
      };
    }

    const retryCamBtn = $('btn-retry-cam');
    if (retryCamBtn) {
      retryCamBtn.onclick = async () => {
        retryCamBtn.disabled = true;
        retryCamBtn.textContent = '⏳ מנסה שוב...';
        const ok = await this.cameraFeed.start(false);
        if (ok === 'cancelled') {
          // Round was left / ended / restarted while waiting: do not touch state or banners.
          retryCamBtn.disabled = false;
          retryCamBtn.textContent = '↻ נסה להפעיל מצלמה שוב';
          return;
        }
        this.inDemoMode = !ok;
        this.scene3d.setDemoMode(this.inDemoMode);
        $('demo-aim-pad').classList.toggle('hidden', !this.inDemoMode);
        this._updateReadyChecklist();
        retryCamBtn.disabled = false;
        retryCamBtn.textContent = '↻ נסה להפעיל מצלמה שוב';
      };
    }

    $('btn-start-match').onclick = () => {
      this._requestMotionFromGesture();
      sound.unlock();
      if (this.net.role === 'host') {
        this._hostEnforceUniqueColors();
        const durSec = this.roundMinutes * 60;
        this.net.send({ t: 'start', stateSeq: this._nextStateSeq(), mode: this.mode, durSec, roster: this._serializePlayers() });
        this._startMatch(durSec);
      }
    };

    $('btn-dismiss-rotate').onclick = () => {
      this.rotateDismissed = true;
      $('rotate-overlay').classList.add('hidden');
    };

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
    const btnZoom = $('btn-zoom');
    if (btnZoom) btnZoom.onclick = () => { sound.unlock(); this.cycleZoom(); };
    const btnWebxr = $('btn-webxr');
    if (btnWebxr) btnWebxr.onclick = () => { sound.unlock(); this.toggleWebXR(); };
    const btnPlace = $('btn-place-anchor');
    if (btnPlace) btnPlace.onclick = () => { sound.unlock(); this.placeSurfaceAnchor(); };
    // WebXR surface anchoring is experimental and OFF by default until verified on a physical Android ARCore device.
    // Opt-in: ?webxr=1 URL parameter, or the "WebXR ניסיוני (Android ARCore)" toggle in Settings.
    this._initWebXROptIn();
    this._initFullscreen();
    $('btn-enable-gyro').onclick = () => {
      this._requestMotionFromGesture();
      sound.unlock();
      this.input.recenter();
      setTimeout(() => this._updateGyroUi(true), 600);
    };

    $('btn-scoreboard').onclick = () => {
      this._renderScoreboard($('sb-body'));
      $('scoreboard-modal').classList.remove('hidden');
    };
    $('btn-close-sb').onclick = () => $('scoreboard-modal').classList.add('hidden');
    $('btn-exit').onclick = () => this.exitToMenu();

    $('btn-rematch').onclick = () => {
      this._requestMotionFromGesture();
      sound.unlock();
      if (this.isMultiplayer && this.net.role === 'guest') {
        // Guests cannot start a round: ask the host and keep the end screen visible.
        if (!this.rematchRequested) {
          this.rematchRequested = true;
          this.net.send({ t: 'rematch_request', id: this.myId });
        }
        this._setRematchUi('waiting');
        return;
      }
      $('round-end-overlay').classList.add('hidden');
      if (this.isMultiplayer && this.net.role === 'host') {
        this._hostStartRematch();
      } else if (!this.isMultiplayer) {
        this._startMatch();
      }
    };

    const readyBtn = $('btn-ready');
    if (readyBtn) readyBtn.onclick = () => { sound.unlock(); this._markLocalReady(true); };
    for (const id of ['btn-calibrate-shirt', 'btn-ready-calibrate']) {
      const b = $(id);
      if (b) b.onclick = () => { sound.unlock(); this._calibrateShirtColor(); };
    }
    $('btn-back-menu').onclick = () => this.exitToMenu();

    $('demo-aim-pad').querySelectorAll('button').forEach((b) => {
      b.addEventListener('pointerdown', (e) => { e.preventDefault(); this.demoPadDir = b.dataset.aim; });
      const stop = () => { this.demoPadDir = null; };
      b.addEventListener('pointerup', stop);
      b.addEventListener('pointercancel', stop);
      b.addEventListener('pointerleave', stop);
    });
  }

  setReconnectConfig({ graceMs, maxAttempts, baseDelayMs } = {}) {
    if (typeof graceMs === 'number' && graceMs >= 100) this.reconnectGraceMs = graceMs;
    if (typeof maxAttempts === 'number' && maxAttempts >= 1) this.reconnectMaxAttempts = maxAttempts;
    if (typeof baseDelayMs === 'number' && baseDelayMs >= 50) this.reconnectBaseDelayMs = baseDelayMs;
  }

  _nextStateSeq() {
    this.stateSeq = (this.stateSeq || 0) + 1;
    return this.stateSeq;
  }

  _acceptStateSeq(msg) {
    if (!shouldApplyStateSeq(msg?.stateSeq, this.lastAppliedStateSeq)) return false;
    if (typeof msg?.stateSeq === 'number') this.lastAppliedStateSeq = msg.stateSeq;
    return true;
  }

  _genReconnectToken() {
    try {
      if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    } catch {}
    return 'rt-' + Math.random().toString(36).slice(2) + '-' + Date.now().toString(36);
  }

  _saveSession() {
    try {
      if (!this.isMultiplayer || this.net.role !== 'guest' || !this._activeRoomCode) return;
      sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({
        roomCode: this._activeRoomCode,
        reconnectToken: this.reconnectToken,
        playerId: this.myId,
        name: this.playerName,
        shirtColor: this.shirtColor
      }));
    } catch {}
  }

  _clearSession() {
    try { sessionStorage.removeItem(SESSION_STORAGE_KEY); } catch {}
  }

  _buildRoomJoinUrl(code) {
    const url = new URL(window.location.href);
    url.search = '';
    url.hash = '';
    url.searchParams.set('room', String(code));
    return url.toString();
  }

  async _copyText(text) {
    let ok = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch {}
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        ta.remove();
      } catch {}
    }
    return ok;
  }

  async _renderLobbyQr(code) {
    const wrap = $('lobby-qr-wrap');
    const canvas = $('lobby-qr-canvas');
    const urlEl = $('lobby-join-url');
    if (!wrap || !canvas) return;
    const joinUrl = this._buildRoomJoinUrl(code);
    wrap.classList.remove('hidden');
    if (urlEl) urlEl.textContent = joinUrl;
    canvas.dataset.qrUrl = joinUrl;
    try {
      await QRCode.toCanvas(canvas, joinUrl, {
        width: 112,
        margin: 1,
        color: { dark: '#070b12', light: '#ffffff' }
      });
    } catch {}
  }

  _initDeepLinkJoin() {
    try {
      const room = (new URLSearchParams(window.location.search).get('room') || '').trim();
      if (/^\d{4}$/.test(room)) {
        this._deepLinkRoom = room;
        const inp = $('inp-room-code');
        if (inp) inp.value = room;
        const codeEl = $('deeplink-room-code');
        if (codeEl) codeEl.textContent = room;
        $('deeplink-join-banner')?.classList.remove('hidden');
      }
    } catch {}

    const joinBtn = $('btn-deeplink-join');
    if (joinBtn) {
      joinBtn.onclick = async () => {
        this._requestMotionFromGesture();
        sound.unlock();
        const code = ($('inp-room-code')?.value || this._deepLinkRoom || '').trim();
        await this._joinRoomByCode(code);
      };
    }
    const dismissBtn = $('btn-deeplink-dismiss');
    if (dismissBtn) {
      dismissBtn.onclick = () => $('deeplink-join-banner')?.classList.add('hidden');
    }
  }

  async _joinRoomByCode(code) {
    this._setMenuError('');
    this._cancelGuestReconnect();
    this._rejectedByHost = false;
    this.lastAppliedStateSeq = 0;
    try {
      this.reconnectToken = this._genReconnectToken();
      await this.net.joinRoom(code);
      this.isMultiplayer = true;
      this._activeRoomCode = String(code).trim();
      this.myId = this.net.peerId;
      this._saveSession();
      this.net.send({
        t: 'join',
        id: this.myId,
        name: this.playerName,
        shirtColor: this.shirtColor,
        reconnectToken: this.reconnectToken
      });
      $('deeplink-join-banner')?.classList.add('hidden');
      this._showLobbyRoom(this._activeRoomCode, false);
    } catch (err) {
      this._clearSession();
      this._setMenuError(err.message || 'שגיאה בהצטרפות לחדר');
    }
  }

  _leaveMultiplayerRoom(sendLeave = true) {
    this._cancelGuestReconnect();
    this._clearAllGraceTimers();
    if (sendLeave && this.isMultiplayer && this.net.role === 'guest') {
      try { this.net.send({ t: 'leave', id: this.myId }); } catch {}
    }
    this.net.disconnect({ intentional: true });
    this._clearSession();
    this.isMultiplayer = false;
    this._activeRoomCode = null;
    this.reconnectToken = null;
    this.hostId = null;
    this.players.clear();
    this.readyPlayers.clear();
    this._connToPlayer.clear();
    this._playerToConn.clear();
    this.stateSeq = 0;
    this.lastAppliedStateSeq = 0;
    $('lobby-room')?.classList.add('hidden');
    $('lobby-qr-wrap')?.classList.add('hidden');
    $('lobby-idle')?.classList.remove('hidden');
    this._setMenuFlowStep('menu');
  }

  _clearAllGraceTimers() {
    for (const t of this._graceTimers.values()) clearTimeout(t);
    this._graceTimers.clear();
  }

  _resolvePlayerId(fromPid) {
    return this._connToPlayer.get(fromPid) || fromPid;
  }

  _sendToPlayer(playerId, msg) {
    const targetConn = this._playerToConn.get(playerId) || playerId;
    this.net.send(msg, targetConn);
  }

  _broadcastRoster(extra = {}) {
    if (this.net.role !== 'host') return;
    this.net.send({
      t: 'roster',
      stateSeq: this._nextStateSeq(),
      mode: this.mode,
      roster: this._serializePlayers(),
      ...extra
    });
  }

  _hostStartGraceWindow(pid) {
    const p = this.players.get(pid);
    if (!p) return;
    p.status = 'reconnecting';
    p.connected = false;
    clearTimeout(this._graceTimers.get(pid));
    this._graceTimers.set(pid, setTimeout(() => {
      this._hostFinalizeDisconnect(pid);
    }, this.reconnectGraceMs));
    this._renderLobbyPlayers();
    this._renderReadyList();
    this._broadcastRoster();
  }

  _hostFinalizeDisconnect(pid) {
    clearTimeout(this._graceTimers.get(pid));
    this._graceTimers.delete(pid);
    const p = this.players.get(pid);
    if (!p) return;
    const oldConn = this._playerToConn.get(pid);
    if (oldConn) this._connToPlayer.delete(oldConn);
    this._playerToConn.delete(pid);
    this.players.delete(pid);
    this.readyPlayers.delete(pid);
    if (this._pendingReady) this._pendingReady.delete(pid);
    this.rematchRequests.delete(pid);

    this._renderLobbyPlayers();
    this._refreshShirtSwatches();
    this._renderReadyList();
    this._broadcastRoster({ leftPlayerId: pid, leftPlayerName: p.name });
    this._toast(`${p.name} התנתק מהחדר`);

    if (this.state === 'playing') {
      if (this.roundPhase === 'ready' || this.roundPhase === 'loading') {
        this._hostCheckAllReady();
      } else if (this.mode === 'pvp' && this.players.size <= 1) {
        this._toast('כל היריבים התנתקו — הסיבוב הסתיים');
        this.net.send({ t: 'round_end', stateSeq: this._nextStateSeq(), reason: 'opponents_left', roster: this._serializePlayers() });
        this._showRoundEnd();
      }
    }
  }

  _cancelGuestReconnect() {
    this._reconnecting = false;
    this._reconnectAttempt = 0;
    clearTimeout(this._reconnectTimer);
    this._reconnectTimer = null;
    $('reconnect-banner')?.classList.add('hidden');
  }

  _updateReconnectBanner(attempt, maxAttempts) {
    const el = $('reconnect-status-text');
    if (el) el.textContent = `החיבור אבד — מתחבר מחדש לחדר… (ניסיון ${attempt}/${maxAttempts})`;
    $('reconnect-banner')?.classList.remove('hidden');
  }

  _startGuestReconnect(reason) {
    if (this._reconnecting || this._rejectedByHost) return;
    if (!this.isMultiplayer || !this._activeRoomCode) return;
    this._reconnecting = true;
    this._reconnectAttempt = 0;
    this._updateReconnectBanner(1, this.reconnectMaxAttempts);
    const delay = reason === 'host_closed' ? Math.min(250, this.reconnectBaseDelayMs) : Math.min(350, this.reconnectBaseDelayMs);
    clearTimeout(this._reconnectTimer);
    this._reconnectTimer = setTimeout(() => this._attemptGuestReconnect(), delay);
  }

  async _attemptGuestReconnect() {
    if (!this._reconnecting || !this._activeRoomCode) return;
    this._reconnectAttempt += 1;
    if (this._reconnectAttempt > this.reconnectMaxAttempts) {
      this._onHostPermanentlyDisconnected();
      return;
    }
    this._updateReconnectBanner(this._reconnectAttempt, this.reconnectMaxAttempts);
    try {
      await this.net.joinRoom(this._activeRoomCode);
      if (!this._reconnecting) return;
      this.net.send({
        t: 'reconnect',
        token: this.reconnectToken,
        playerId: this.myId,
        name: this.playerName,
        shirtColor: this.shirtColor
      });
    } catch {
      if (!this._reconnecting) return;
      if (this._reconnectAttempt >= this.reconnectMaxAttempts) {
        this._onHostPermanentlyDisconnected();
        return;
      }
      const backoff = Math.min(5000, this.reconnectBaseDelayMs * Math.pow(2, this._reconnectAttempt - 1));
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = setTimeout(() => this._attemptGuestReconnect(), backoff);
    }
  }

  _onHostPermanentlyDisconnected() {
    this._cancelGuestReconnect();
    clearInterval(this._readyRetry);
    this._leaveMultiplayerRoom(false);
    this.exitToMenu();
    $('host-disconnect-modal')?.classList.remove('hidden');
  }

  _initNetHandlers() {
    this.net.setHandlers({
      onPeerJoin: () => {},
      onPeerLeave: (fromPid, reason) => {
        if (this.net.role === 'host') {
          const pid = this._resolvePlayerId(fromPid);
          if (this._connToPlayer.get(fromPid) === pid) this._connToPlayer.delete(fromPid);
          if (this._playerToConn.get(pid) === fromPid) this._playerToConn.delete(pid);
          if (!this.players.has(pid)) return;
          this._hostStartGraceWindow(pid);
        } else if (fromPid === 'host') {
          if (this._rejectedByHost) return;
          this._startGuestReconnect(reason);
        }
      },
      onMessage: (msg, fromPid) => this._handleNetMessage(msg, fromPid)
    });
  }

  _registerPlayer(id, name, shirtColor, isHost = false, reconnectToken = null) {
    this.players.set(id, {
      id,
      name: name || 'שחקן',
      shirtColor: shirtColor || 'red',
      isHost: Boolean(isHost),
      connected: true,
      status: 'connected',
      reconnectToken: reconnectToken || null,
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
    return Array.from(this.players.values()).map((p) => {
      const { reconnectToken, ...pub } = p;
      return pub;
    });
  }

  _applyRoster(list) {
    this.players.clear();
    let foundHost = null;
    for (const p of list) {
      const status = p.status || (p.connected === false ? 'disconnected' : 'connected');
      this.players.set(p.id, { ...p, status, connected: status === 'connected' });
      if (p.isHost) foundHost = p.id;
    }
    this.hostId = foundHost || (list[0] ? list[0].id : this.hostId);
    const me = this.players.get(this.myId);
    if (me) {
      this.hp = me.hp;
      this.shield = me.shield;
      this.alive = me.alive;
      if (me.shirtColor && me.shirtColor !== this.shirtColor) {
        this.shirtColor = me.shirtColor;
        this._saveSession();
      }
    }
    this._renderLobbyPlayers();
    this._renderReadyList();
    this._updateHud();
  }

  _setMenuFlowStep(step) {
    const sMenu = $('step-ind-menu');
    const sLobby = $('step-ind-lobby');
    if (!sMenu || !sLobby) return;
    if (step === 'lobby') {
      sMenu.className = 'step done';
      sLobby.className = 'step active';
    } else {
      sMenu.className = 'step active';
      sLobby.className = 'step';
    }
  }

  _updateLobbyMeta() {
    const modePill = $('lobby-mode-pill');
    if (modePill) {
      const modeLbl = this.mode === 'coop' ? 'שיתופי (רחפנים)' : 'קרב PvP';
      modePill.textContent = `${modeLbl} | ${this.roundMinutes} דק׳`;
    }
    const countPill = $('lobby-count-pill');
    if (countPill) {
      const all = Array.from(this.players.values());
      const connCount = all.filter((p) => p.status !== 'reconnecting' && p.connected !== false).length || Math.max(1, all.length);
      const recCount = all.filter((p) => p.status === 'reconnecting').length;
      countPill.textContent = recCount > 0
        ? `● ${connCount} מחוברים · ↻ ${recCount} מתחבר מחדש`
        : `● ${connCount} מחוברים`;
    }
  }

  _showLobbyRoom(code, isHost) {
    $('lobby-idle').classList.add('hidden');
    $('lobby-room').classList.remove('hidden');
    $('lobby-code').textContent = code;
    const copyBtn = $('btn-copy-code');
    if (copyBtn) copyBtn.textContent = '📋 העתק קוד';
    const copyLinkBtn = $('btn-copy-link');
    if (copyLinkBtn) copyLinkBtn.textContent = '🔗 העתק קישור';
    if (isHost) {
      this._renderLobbyQr(code);
    } else {
      $('lobby-qr-wrap')?.classList.add('hidden');
    }
    $('btn-start-match').classList.toggle('hidden', !isHost);
    $('lobby-wait-msg').classList.toggle('hidden', isHost);
    this._setMenuFlowStep('lobby');
    this._updateLobbyMeta();
    this._renderLobbyPlayers();
  }

  _renderLobbyPlayers() {
    const el = $('lobby-players');
    el.innerHTML = '';
    this._updateLobbyMeta();
    for (const p of this.players.values()) {
      const sw = SHIRT_COLORS.find((c) => c.id === p.shirtColor) || SHIRT_COLORS[0];
      const isHost = Boolean(p.isHost || (this.hostId && p.id === this.hostId));
      const status = p.status || (p.connected === false ? 'disconnected' : 'connected');
      const statusHtml = status === 'reconnecting'
        ? '<span class="status-badge reconnecting">↻ מתחבר מחדש</span>'
        : status === 'disconnected'
          ? '<span class="status-badge disconnected">✕ מנותק</span>'
          : '<span class="status-badge connected">● מחובר</span>';
      const row = document.createElement('div');
      row.className = 'lobby-player-item';
      row.dataset.playerId = p.id;
      row.dataset.status = status;
      row.innerHTML = `
        <div class="lp-main">
          <strong>${this._esc(p.name)}${p.id === this.myId ? ' (אתה)' : ''}</strong>
          <span class="role-badge ${isHost ? 'host' : 'guest'}">${isHost ? '★ מארח' : '● אורח'}</span>
        </div>
        <div class="lp-badges">
          ${statusHtml}
          <span><i class="swatch-dot" style="background:${sw.hex}"></i>${sw.label}</span>
        </div>`;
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
    if (this.webxr) this.webxr.stopSession();
    this._stopXRRenderLoop();
    this.scene3d.clearAnchoredObjects();
    $('btn-place-anchor')?.classList.add('hidden');
    $('btn-webxr')?.classList.remove('active');
    this.state = 'playing';
    $('menu-screen').classList.add('hidden');
    $('hud').classList.remove('hidden');
    $('round-end-overlay').classList.add('hidden');
    $('respawn-overlay').classList.add('hidden');
    $('scoreboard-modal').classList.add('hidden');
    this._setRematchUi(this.isMultiplayer && this.net.role === 'guest' ? 'guest' : 'host');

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
    this._applyADSState(false);
    this.reloading = false;
    this.firing = false;
    this._resetAmmo();
    this.selectWeapon('scar', true);
    this.input.recenter();

    const durSec = overrideDurSec || this.roundMinutes * 60;
    this.roundDurationSec = durSec;
    // v0.4.0: the round timer does NOT start until everyone is ready and the 3-2-1 countdown ends.
    this.roundEndAt = 0;
    this.roundPhase = 'loading';
    this.combatLive = false;
    this.localReady = false;
    this.cameraReady = false;
    this.readyPlayers = new Set(this._pendingReady ? Array.from(this._pendingReady) : []);
    this._pendingReady = new Set();
    this.rematchRequested = false;
    this.rematchRequests = new Set();
    this._lastHitAt.clear();
    this._pickupSeen.clear();
    this._lastPickupAt.clear();
    this._soloTargets = [];
    this._coopAttackIdx = 0;

    if (!needsMotionPermission()) this.input.requestGyroPermission().catch(() => {});
    this._matchStartedAt = performance.now();

    const camOk = await this.cameraFeed.start(this.forceDemo);
    if (camOk === 'cancelled') return; // exited / ended / superseded while the camera request was pending
    this.inDemoMode = !camOk;
    this.scene3d.setDemoMode(this.inDemoMode);
    $('demo-aim-pad').classList.toggle('hidden', !this.inDemoMode);

    $('hud-room').classList.toggle('hidden', !this.isMultiplayer);
    if (this.isMultiplayer) $('room-val').textContent = this.net.roomCode;
    $('hud-wave').classList.toggle('hidden', this.mode !== 'coop');
    $('hud-ai-badge').classList.toggle('hidden', this.mode !== 'pvp');

    if (this.mode === 'pvp') {
      this.detector.init();
    }

    // Spawn floating 3D AR weapons & ammo pickups around the room!
    this.scene3d.pickups.spawnInitialSet();

    this.scene3d.clearEnemies();
    this.coopEnemies.clear();
    this.coopWave = 1;
    this.coopTeamScore = 0;
    if (this.mode === 'coop' && (!this.isMultiplayer || this.net.role === 'host')) {
      this._spawnCoopWave(1);
    }

    this._renderTimerIdle();
    this._showReadyOverlay();
    this._updateHud();
    if (this.inDemoMode) {
      this._toast('מצב הדגמה פעיל (ללא מצלמה)');
    }

    // Wait for AI detector in PvP (bounded), then auto-ready.
    if (this.mode === 'pvp') {
      await this._waitForDetector(20000);
    }
    if (this.state !== 'playing' || this.roundPhase !== 'loading') return;
    this.cameraReady = true;
    this.roundPhase = 'ready';
    this._updateReadyChecklist();
    this._markLocalReady(false);
  }

  _waitForDetector(timeoutMs) {
    const t0 = Date.now();
    return new Promise((resolve) => {
      const check = () => {
        const st = this.detector.status;
        if (st === 'ready' || st === 'unavailable' || Date.now() - t0 > timeoutMs || this.state !== 'playing') resolve();
        else setTimeout(check, 120);
      };
      check();
    });
  }

  _renderTimerIdle() {
    const remSec = Math.max(0, Math.round(this.roundDurationSec));
    const mm = String(Math.floor(remSec / 60)).padStart(2, '0');
    const ss = String(remSec % 60).padStart(2, '0');
    $('hud-timer').textContent = `${mm}:${ss}`;
  }

  // --- v0.4.0/v0.5.0 Ready / Loading sync + shared 3-2-1 countdown ---
  _showReadyOverlay() {
    const ov = $('ready-overlay');
    if (!ov) return;
    ov.classList.remove('hidden');
    $('ready-count').classList.add('hidden');
    $('ready-panel').classList.remove('hidden');
    const lobbyStep = $('ready-step-lobby');
    if (lobbyStep) lobbyStep.classList.toggle('hidden', !this.isMultiplayer);
    const btn = $('btn-ready');
    btn.disabled = true;
    btn.textContent = '⏳ טוען מצלמה וזיהוי...';
    $('ready-status').textContent = this.mode === 'pvp'
      ? 'טוען מצלמה ומודל זיהוי AI...'
      : 'מכין את המצלמה ושדה הקרב...';
    $('btn-ready-calibrate').classList.toggle('hidden', this.mode !== 'pvp');
    this._updateReadyChecklist();
    this._renderReadyList();
  }

  _updateReadyChecklist() {
    const stepCam = $('step-cam');
    const stepAi = $('step-ai');
    const deniedBanner = $('cam-denied-banner');
    const hudNotice = $('hud-cam-notice');
    const isDenied = this.cameraFeed.lastError === 'denied';

    if (deniedBanner) deniedBanner.classList.toggle('hidden', !isDenied);
    if (hudNotice) hudNotice.classList.toggle('hidden', !isDenied);

    if (stepCam) {
      if (this.cameraFeed.active) {
        stepCam.className = 'ready-step done';
        stepCam.innerHTML = '<span class="step-ico" aria-hidden="true">✓</span><span class="step-txt">מצלמה אחורית פעילה ומוכנה</span>';
      } else if (isDenied) {
        stepCam.className = 'ready-step warn';
        stepCam.innerHTML = '<span class="step-ico" aria-hidden="true">⚠</span><span class="step-txt">הרשאת מצלמה נדחתה — פועל במצב הדגמה</span>';
      } else if (this.inDemoMode) {
        stepCam.className = 'ready-step done';
        stepCam.innerHTML = '<span class="step-ico" aria-hidden="true">ℹ</span><span class="step-txt">מצב הדגמה פעיל (ללא מצלמה)</span>';
      } else {
        stepCam.className = 'ready-step loading';
        stepCam.innerHTML = '<span class="step-ico" aria-hidden="true">⏳</span><span class="step-txt">מפעיל מצלמה...</span>';
      }
    }

    if (stepAi) {
      if (this.mode !== 'pvp') {
        stepAi.classList.add('hidden');
      } else {
        stepAi.classList.remove('hidden');
        const st = this.detector.status;
        if (st === 'ready') {
          stepAi.className = 'ready-step done';
          stepAi.innerHTML = '<span class="step-ico" aria-hidden="true">✓</span><span class="step-txt">מערכת זיהוי AI מוכנה</span>';
        } else if (st === 'unavailable') {
          stepAi.className = 'ready-step warn';
          stepAi.innerHTML = '<span class="step-ico" aria-hidden="true">⚠</span><span class="step-txt">זיהוי AI לא זמין — ממשיך ללא זיהוי אוטומטי</span>';
        } else {
          stepAi.className = 'ready-step loading';
          stepAi.innerHTML = '<span class="step-ico" aria-hidden="true">⏳</span><span class="step-txt">טוען מודל זיהוי AI...</span>';
        }
      }
    }
  }

  _updateReadyWaitingStatus() {
    const el = $('ready-status');
    if (!el || !this.isMultiplayer) return;
    const waiting = Array.from(this.players.values()).filter((p) => !this.readyPlayers.has(p.id));
    if (waiting.length === 0) {
      el.textContent = '✓ כולם מוכנים! מתחילים ספירה לאחור...';
    } else {
      const names = waiting.map((p) => p.name).join(', ');
      el.textContent = `⏳ ממתין ל: ${names} (${this.players.size - waiting.length}/${this.players.size} מוכנים)`;
    }
  }

  _renderReadyList() {
    const el = $('ready-players');
    if (!el) return;
    if (!this.isMultiplayer) { el.innerHTML = ''; return; }
    el.innerHTML = Array.from(this.players.values()).map((p) => {
      const rdy = this.readyPlayers.has(p.id);
      const isHost = Boolean(p.isHost || (this.hostId && p.id === this.hostId));
      const status = p.status || (p.connected === false ? 'disconnected' : 'connected');
      const stateLabel = status === 'reconnecting'
        ? '<span class="status-badge reconnecting">↻ מתחבר מחדש</span>'
        : status === 'disconnected'
          ? '<span class="status-badge disconnected">✕ מנותק</span>'
          : (rdy ? '✓ מוכן' : '⏳ ממתין...');
      return `<div class="ready-player ${rdy && status === 'connected' ? 'ok' : ''}"><span>${this._esc(p.name)}${p.id === this.myId ? ' (אתה)' : ''}${isHost ? ' ★' : ''}</span><span>${stateLabel}</span></div>`;
    }).join('');
  }

  _markLocalReady(manual) {
    if (this.state !== 'playing') return;
    if (this.roundPhase !== 'ready' && this.roundPhase !== 'loading') return;
    if (!this.cameraReady && !manual) return;
    if (this.localReady) return;
    this.localReady = true;
    const btn = $('btn-ready');
    if (btn) { btn.disabled = true; btn.textContent = '✓ מוכן'; }

    if (!this.isMultiplayer) {
      this._beginCountdown(Date.now());
      return;
    }
    if (this.net.role === 'host') {
      this.readyPlayers.add(this.myId);
      this._renderReadyList();
      this._hostCheckAllReady();
    } else {
      this.readyPlayers.add(this.myId);
      this._renderReadyList();
      this._updateReadyWaitingStatus();
      this.net.send({ t: 'ready', id: this.myId });
      // Re-send until the host starts the countdown (covers messages lost during loading)
      clearInterval(this._readyRetry);
      this._readyRetry = setInterval(() => {
        if (this.state !== 'playing' || this.roundPhase === 'countdown' || this.roundPhase === 'live' || this.net.role !== 'guest') {
          clearInterval(this._readyRetry);
          return;
        }
        this.net.send({ t: 'ready', id: this.myId });
      }, 1000);
    }
  }

  _hostCheckAllReady() {
    if (this.net.role !== 'host' || this.state !== 'playing') return;
    if (this.roundPhase !== 'ready' && this.roundPhase !== 'loading') return;
    const ids = Array.from(this.players.keys());
    const allReady = ids.length > 0 && ids.every((id) => this.readyPlayers.has(id));
    this.net.send({ t: 'ready_state', stateSeq: this._nextStateSeq(), ready: Array.from(this.readyPlayers) });
    this._updateReadyWaitingStatus();
    if (allReady && this.localReady) {
      const startAt = Date.now();
      this.net.send({ t: 'countdown', startAt, durMs: COUNTDOWN_MS, durSec: this.roundDurationSec });
      this._beginCountdown(startAt);
    }
  }

  _beginCountdown(startAt) {
    if (this.state !== 'playing') return;
    if (this.roundPhase === 'countdown' || this.roundPhase === 'live') return;
    this.roundPhase = 'countdown';
    this.countdownStartAt = startAt || Date.now();
    this.combatLive = false;
    this.firing = false;
    const ov = $('ready-overlay');
    if (ov) ov.classList.remove('hidden');
    $('ready-panel')?.classList.add('hidden');
    $('ready-count')?.classList.remove('hidden');
    this._updateCountdownUi();
  }

  _updateCountdownUi() {
    if (this.roundPhase !== 'countdown') return;
    const el = this.countdownStartAt || Date.now();
    const passed = Date.now() - el;
    const c = $('ready-count');
    if (passed < COUNTDOWN_MS) {
      const n = 3 - Math.floor(passed / 1000);
      const txt = String(Math.max(1, n));
      if (c && c.textContent !== txt) {
        c.textContent = txt;
        c.classList.remove('pop');
        void c.offsetWidth;
        c.classList.add('pop');
        sound.playEmpty?.();
      }
      return;
    }
    if (c && c.textContent !== 'צא!') {
      c.textContent = 'צא!';
      c.classList.add('go');
    }
    if (passed >= COUNTDOWN_MS + 650) this._goLive();
  }

  _goLive() {
    if (this.state !== 'playing' || this.roundPhase === 'live') return;
    this.roundPhase = 'live';
    this.combatLive = true;
    this.roundEndAt = Date.now() + this.roundDurationSec * 1000;
    $('ready-overlay')?.classList.add('hidden');
    $('ready-count')?.classList.remove('go');
  }

  // v0.7.0 review fix: restore the host's round phase for a reconnecting guest.
  // Handles 'live', 'countdown' (resume the shared 3-2-1 from the host's elapsed time, or go
  // straight to 'live' if the countdown already finished) and 'ready'/'loading'.
  _restoreRoundPhaseFromReconnect(msg) {
    if (this.state !== 'playing') return;
    if (msg.roundPhase === 'live') {
      this.roundPhase = 'live';
      this.combatLive = true;
      this.roundEndAt = Date.now() + Math.max(0, msg.remainingSec || 0) * 1000;
      $('ready-overlay')?.classList.add('hidden');
      $('ready-count')?.classList.remove('go');
      return;
    }
    if (msg.roundPhase === 'countdown') {
      clearInterval(this._readyRetry);
      this._readyRetry = null;
      const elapsed = Number.isFinite(msg.countdownElapsedMs) ? Math.max(0, msg.countdownElapsedMs) : 0;
      if (elapsed >= COUNTDOWN_MS + 650) {
        // Countdown already over on the host: join the live round with the host's remaining time.
        this._goLive();
        if (Number.isFinite(msg.remainingSec)) {
          this.roundEndAt = Date.now() + Math.max(0, msg.remainingSec) * 1000;
        }
        return;
      }
      // Resume the countdown where the host is; the normal tick loop drives the rest and _goLive().
      this.roundPhase = 'ready';
      this._beginCountdown(Date.now() - elapsed);
      this._updateCountdownUi();
      return;
    }
    if (msg.roundPhase === 'ready' || msg.roundPhase === 'loading') {
      if (this.roundPhase === 'ready' || this.roundPhase === 'loading') {
        this._renderReadyList();
        if (this.localReady) this._updateReadyWaitingStatus();
      }
    }
  }

  _requestMotionFromGesture() {
    try { this.input.requestGyroPermission().catch(() => {}); } catch {}
  }

  _updateGyroUi(force) {
    const now = performance.now();
    const inp = this.input;
    const banner = $('btn-enable-gyro');
    // Compute sensor recency before the throttle so a visible "enable gyro" banner can hide
    // on the very first frame sensor data arrives, even when frames are slow (~250ms/frame under load).
    const recent = inp.gyroActive && now - inp.lastOrientationAt < 1500;
    const fallback = inp.motionFallbackActive;
    const bannerVisible = !banner.classList.contains('hidden');
    const mustHideBanner = bannerVisible && (recent || fallback);
    if (!force && !mustHideBanner && this._lastGyroUi && now - this._lastGyroUi < 300) return;
    this._lastGyroUi = now;
    const status = $('gyro-status');
    const isTouch = (navigator.maxTouchPoints || 0) > 0 || 'ontouchstart' in window;
    const elapsed = now - (this._matchStartedAt || now);
    let showBanner = false;
    let sub = 'כדי שהרחפנים והנשקים יישארו במקום בחדר כשמסובבים את הטלפון';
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

    if (this.state === 'playing') {
      status.classList.remove('hidden');
      if (this.webxr && this.webxr.active) {
        status.classList.remove('warn');
        $('gyro-status-text').textContent = this.webxr.surfaceDetected ? 'WebXR • משטח מזוהה' : 'WebXR • סורק משטח...';
      } else if (recent) { status.classList.remove('warn'); $('gyro-status-text').textContent = 'ג׳ירוסקופ פעיל'; }
      else if (fallback) { status.classList.remove('warn'); $('gyro-status-text').textContent = 'חיישני תנועה (גיבוי)'; }
      else { status.classList.add('warn'); $('gyro-status-text').textContent = 'ג׳ירוסקופ כבוי • גרור לכיוון'; }
    } else {
      status.classList.add('hidden');
    }
  }


  // --- v0.4.0 shirt color uniqueness & calibration ---
  _takenShirtColors() {
    if (!this.isMultiplayer) return new Set();
    return new Set(Array.from(this.players.values()).filter((p) => p.id !== this.myId).map((p) => p.shirtColor));
  }

  _chooseShirtColor(colorId, silent = false) {
    const taken = this._takenShirtColors();
    if (taken.has(colorId)) {
      const lbl = (SHIRT_COLORS.find((c) => c.id === colorId) || {}).label || colorId;
      if (!silent) this._toast(`הצבע ${lbl} כבר תפוס ע״י שחקן אחר — בחר צבע אחר`);
      this._refreshShirtSwatches();
      return false;
    }
    this.shirtColor = colorId;
    const me = this.players.get(this.myId);
    if (me) me.shirtColor = colorId;
    if (this.isMultiplayer) {
      if (this.net.role === 'guest') this.net.send({ t: 'color_change', shirtColor: colorId });
      else if (this.net.role === 'host') {
        this._renderLobbyPlayers();
        this._broadcastRoster();
      }
    }
    this._refreshShirtSwatches();
    return true;
  }

  _refreshShirtSwatches() {
    this._syncShirtSelectedLabel();
    const wrap = $('shirt-swatches');
    if (!wrap) return;
    const taken = this._takenShirtColors();
    wrap.querySelectorAll('.shirt-btn').forEach((b) => {
      const isTaken = taken.has(b.dataset.color);
      b.classList.toggle('taken', isTaken);
      b.classList.toggle('active', b.dataset.color === this.shirtColor);
      b.disabled = isTaken;
      const lbl = (SHIRT_COLORS.find((c) => c.id === b.dataset.color) || {}).label || '';
      b.title = isTaken ? `${lbl} (תפוס)` : lbl;
    });
    const note = $('shirt-calib-status');
    if (note && this.calibratedShirt) {
      const lbl = (SHIRT_COLORS.find((c) => c.id === this.calibratedShirt.color) || {}).label || '';
      note.textContent = `זוהה בכיול: ${lbl} (${Math.round(this.calibratedShirt.confidence * 100)}%)`;
    }
  }

  // Sample the center of the live camera image and classify the shirt color.
  async _calibrateShirtColor() {
    const status = $('shirt-calib-status');
    let startedHere = false;
    if (!this.cameraFeed.active && !this.forceDemo) {
      if (status) status.textContent = 'מפעיל מצלמה לכיול...';
      const ok = await this.cameraFeed.start(false);
      if (ok === 'cancelled') return;
      startedHere = ok;
    }
    const video = $('cam-video');
    let result = null;
    if (this.cameraFeed.active && video && video.videoWidth > 0) {
      try {
        const c = document.createElement('canvas');
        c.width = 160; c.height = 120;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(video, 0, 0, c.width, c.height);
        
        // Torso-like central region
        result = classifyShirtColorDetailed(ctx, c.width * 0.2, c.height * 0.2, c.width * 0.6, c.height * 0.7);
      } catch { result = null; }
    }
    if (startedHere && this.state === 'menu') this.cameraFeed.stop();

    if (!result) {
      // No camera (demo mode): confirm the currently selected distinct color.
      const ok = this._chooseShirtColor(this.shirtColor, true);
      const lbl = (SHIRT_COLORS.find((c) => c.id === this.shirtColor) || {}).label || '';
      const txt = ok ? `צבע החולצה אושר: ${lbl}` : 'הצבע הנוכחי תפוס — בחר צבע אחר';
      if (status) status.textContent = txt;
      this._toast(txt);
      return { confirmed: ok, color: this.shirtColor };
    }

    this.calibratedShirt = result;
    const lbl = (SHIRT_COLORS.find((c) => c.id === result.color) || {}).label || result.color;
    const pct = Math.round(result.confidence * 100);
    let txt;
    if (this._takenShirtColors().has(result.color)) {
      txt = `זוהה ${lbl} (${pct}%) — הצבע תפוס, לבשו צבע אחר או בחרו צבע פנוי`;
    } else {
      this._chooseShirtColor(result.color, true);
      txt = `זוהה צבע חולצה: ${lbl} (ביטחון ${pct}%)`;
    }
    if (status) status.textContent = txt;
    this._toast(txt);
    this._refreshShirtSwatches();
    return result;
  }

  _hostEnforceUniqueColors() {
    const seen = new Set();
    for (const p of this.players.values()) {
      if (seen.has(p.shirtColor)) p.shirtColor = pickFreeShirtColor(null, Array.from(seen));
      seen.add(p.shirtColor);
    }
  }

  _hostStartRematch() {
    this._hostEnforceUniqueColors();
    const durSec = this.roundMinutes * 60;
    for (const p of this.players.values()) {
      p.kills = 0; p.deaths = 0; p.streak = 0; p.hp = MAX_HP; p.shield = MAX_SHIELD; p.alive = true; p.respawnAt = 0;
    }
    this.rematchRequests = new Set();
    this.net.send({ t: 'start', stateSeq: this._nextStateSeq(), mode: this.mode, durSec, roster: this._serializePlayers() });
    this._startMatch(durSec);
  }

  _setRematchUi(mode) {
    const btn = $('btn-rematch');
    const msg = $('rematch-status');
    if (!btn) return;
    if (mode === 'waiting') {
      btn.textContent = 'ממתין למארח...';
      btn.disabled = true;
      if (msg) { msg.textContent = '⏳ הבקשה לסיבוב חוזר נשלחה למארח'; msg.classList.remove('hidden'); }
    } else if (mode === 'guest') {
      btn.textContent = 'בקש סיבוב חוזר';
      btn.disabled = false;
      if (msg) msg.classList.add('hidden');
    } else if (mode === 'host-requested') {
      btn.textContent = 'התחל סיבוב חדש';
      btn.disabled = false;
      if (msg) { msg.textContent = `🔔 ${this.rematchRequests.size} שחקנים מבקשים סיבוב חוזר`; msg.classList.remove('hidden'); }
    } else {
      btn.textContent = 'התחל סיבוב חדש';
      btn.disabled = false;
      if (msg) msg.classList.add('hidden');
    }
  }

  exitToMenu() {
    clearInterval(this._readyRetry);
    this._readyRetry = null;
    this.state = 'menu';
    this.roundPhase = 'idle';
    this.combatLive = false;
    $('ready-overlay')?.classList.add('hidden');
    this.firing = false;
    this.userZoom = 1;
    this._updateZoomUi();
    this._applyADSState(false);
    this.scene3d.setZoomTarget(1, true);
    if (this.webxr) this.webxr.stopSession();
    this._stopXRRenderLoop();
    this.scene3d.clearAnchoredObjects();
    $('btn-place-anchor')?.classList.add('hidden');
    this.cameraFeed.stop();
    this.scene3d.setDemoMode(false);
    this.scene3d.clearEnemies();
    this.scene3d.pickups.clear();
    $('sniper-scope').classList.add('hidden');
    $('pickup-ring').classList.add('hidden');
    $('hud').classList.add('hidden');
    $('btn-enable-gyro').classList.add('hidden');
    $('gyro-status').classList.add('hidden');
    $('menu-screen').classList.remove('hidden');
    $('round-end-overlay').classList.add('hidden');
    $('respawn-overlay').classList.add('hidden');
    $('scoreboard-modal').classList.add('hidden');
    $('hud-cam-notice')?.classList.add('hidden');
    $('settings-modal')?.classList.add('hidden');
    if ($('lobby-room')?.classList.contains('hidden')) {
      this._setMenuFlowStep('menu');
    }
  }

  // --- Weapons & Firing ---
  selectWeapon(id, immediate = false) {
    if (!WEAPONS[id]) return;
    if (this.reloading) {
      clearTimeout(this.reloadTimeout);
      this.reloading = false;
      this.scene3d.weapons.cancelReload();
    }
    this.weaponId = id;
    if (immediate) this.scene3d.weapons.setWeaponImmediate(id);
    else this.scene3d.weapons.swapToWeapon(id);
    if (this.ads) this._applyADSState(false);
    $('btn-weapon-lbl').textContent = WEAPONS[id].shortName;
    this._updateHud();
  }

  cycleWeapon() {
    const idx = WEAPON_ORDER.indexOf(this.weaponId);
    const next = WEAPON_ORDER[(idx + 1) % WEAPON_ORDER.length];
    this.selectWeapon(next, false);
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
    const hideCrosshair = active && (cfg.scopeOverlay || cfg.adsHolo);
    $('sniper-scope').classList.toggle('hidden', !useScope);
    $('crosshair').classList.toggle('hidden', hideCrosshair);
    this.scene3d.weapons.setADS(active, useScope);
    const totalZoom = Math.min(4, (this.userZoom || 1) * (active ? cfg.videoZoom : 1));
    const dims = this.cameraFeed.getVideoDimensions();
    const useAligned = this.cameraFeed.active || this.scene3d.cameraOverlayAligned;
    this.scene3d.syncOverlayDimensions(dims.videoW, dims.videoH, useAligned);
    const demoFov = (!useAligned && (this.userZoom || 1) <= 1.01) ? (active ? cfg.adsFov : BASE_FOV) : null;
    this.scene3d.setZoomTarget(totalZoom, false, demoFov);
  }

  _updateZoomUi() {
    const lbl = $('btn-zoom-lbl');
    if (lbl) lbl.textContent = `${Number.isInteger(this.userZoom) ? this.userZoom : this.userZoom.toFixed(1)}×`;
    $('btn-zoom')?.classList.toggle('active', this.userZoom > 1.01);
  }

  setUserZoom(scale, immediate = false) {
    const z = Math.max(1, Math.min(4, Number(scale) || 1));
    this.userZoom = z;
    this._updateZoomUi();
    const cfg = WEAPONS[this.weaponId];
    const totalZoom = Math.min(4, z * (this.ads && cfg ? cfg.videoZoom : 1));
    const dims = this.cameraFeed.getVideoDimensions();
    const useAligned = this.cameraFeed.active || this.scene3d.cameraOverlayAligned;
    this.scene3d.syncOverlayDimensions(dims.videoW, dims.videoH, useAligned);
    const demoFov = (!useAligned && z <= 1.01) ? (this.ads && cfg ? cfg.adsFov : BASE_FOV) : null;
    this.scene3d.setZoomTarget(totalZoom, immediate, demoFov);
  }

  cycleZoom() {
    const idx = this.ZOOM_STEPS.findIndex((v) => Math.abs(v - this.userZoom) < 0.05);
    const next = this.ZOOM_STEPS[(idx + 1) % this.ZOOM_STEPS.length];
    this.setUserZoom(next, false);
    this._toast(`זום ${Number.isInteger(next) ? next : next.toFixed(1)}×`);
  }

  _readWebXROptIn() {
    let fromUrl = false;
    try { fromUrl = new URLSearchParams(window.location.search).get('webxr') === '1'; } catch {}
    let fromSetting = false;
    try { fromSetting = localStorage.getItem('ar_combat_webxr_experimental') === 'true'; } catch {}
    return fromUrl || fromSetting;
  }

  _initWebXROptIn() {
    this.webxrOptIn = this._readWebXROptIn();
    const chk = $('chk-webxr-exp');
    if (chk) {
      chk.checked = this.webxrOptIn;
      chk.onchange = () => this.setWebXROptIn(chk.checked);
    }
    this._refreshWebXRButton();
  }

  setWebXROptIn(enabled) {
    this.webxrOptIn = !!enabled;
    try { localStorage.setItem('ar_combat_webxr_experimental', this.webxrOptIn ? 'true' : 'false'); } catch {}
    const chk = $('chk-webxr-exp');
    if (chk) chk.checked = this.webxrOptIn;
    if (!this.webxrOptIn && this.webxr) { this.webxr.stopSession(); this._stopXRRenderLoop(); }
    this._refreshWebXRButton();
  }

  _refreshWebXRButton() {
    const b = $('btn-webxr');
    if (!b) return;
    if (!this.webxrOptIn) { b.classList.add('hidden'); return; }
    this.webxr.checkSupport().then((ok) => {
      b.classList.toggle('hidden', !(ok && this.webxrOptIn));
    });
  }

  _scheduleNextFrame() {
    if (this._xrLoopActive || this._rafId) return; // XR loop drives frames; never stack rAF chains
    this._rafId = window.requestAnimationFrame((t) => {
      this._rafId = 0;
      this._loop(t);
    });
  }

  /** Switch frame driving to the Three.js XR animation loop bound to the session frame clock. */
  _startXRRenderLoop() {
    if (this._xrLoopActive) return;
    this._xrLoopActive = true;
    if (this._rafId) { window.cancelAnimationFrame(this._rafId); this._rafId = 0; }
    const renderer = this.scene3d.renderer;
    renderer.xr.enabled = true;
    renderer.setAnimationLoop((time, xrFrame) => {
      if (!this._xrLoopActive) return;
      this.xrFrameCount += 1;
      if (xrFrame) this.webxr.processXRFrame(xrFrame);
      this._loop(time);
    });
  }

  /** Leave the XR animation loop and cleanly resume the normal window rAF loop (single chain). */
  _stopXRRenderLoop() {
    const renderer = this.scene3d.renderer;
    try { renderer.setAnimationLoop(null); } catch {}
    try { renderer.xr.enabled = false; } catch {}
    if (!this._xrLoopActive) return;
    this._xrLoopActive = false;
    this._scheduleNextFrame();
  }

  async toggleWebXR() {
    if (!this.webxrOptIn) {
      $('btn-webxr')?.classList.add('hidden');
      return false;
    }
    if (this.webxr.active) {
      await this.webxr.stopSession();
      this._stopXRRenderLoop();
      this.scene3d.setSurfaceReticlePose(null);
      $('btn-place-anchor')?.classList.add('hidden');
      $('btn-webxr')?.classList.remove('active');
      this._updateGyroUi(true);
      this._toast('חזרה למצב ג׳ירוסקופ AR');
      return false;
    }
    const ok = await this.webxr.startSession({
      renderer: this.scene3d.renderer,
      domOverlayRoot: $('hud'),
      onSurfacePose: (pose) => {
        this.scene3d.setSurfaceReticlePose(pose);
        $('btn-place-anchor')?.classList.remove('hidden');
      },
      onEnd: () => {
        this._stopXRRenderLoop();
        this.scene3d.setSurfaceReticlePose(null);
        $('btn-place-anchor')?.classList.add('hidden');
        $('btn-webxr')?.classList.remove('active');
        this._updateGyroUi(true);
      }
    });
    if (ok === 'cancelled') {
      $('btn-webxr')?.classList.remove('active');
      $('btn-place-anchor')?.classList.add('hidden');
      this._updateGyroUi(true);
      return 'cancelled';
    }
    if (ok === true) {
      this._startXRRenderLoop();
      $('btn-webxr')?.classList.add('active');
      this._updateGyroUi(true);
      this._toast('WebXR פעיל — כוון למשטח לעיגון');
      return true;
    }
    this._updateGyroUi(true);
    this._toast('WebXR לא נתמך — ממשיך במצב ג׳ירוסקופ');
    return false;
  }

  async placeSurfaceAnchor() {
    const anchor = await this.webxr.placeAnchor();
    if (!anchor) {
      this._toast('לא זוהה משטח לעיגון עדיין');
      return null;
    }
    this.scene3d.addAnchoredObject(anchor);
    this._toast(`אובייקט עוגן למשטח (#${this.webxr.anchors.length})`);
    return anchor;
  }

  getARDiagnostics() {
    return {
      input: this.input.getCalibrationStats(),
      zoom: {
        userZoom: this.userZoom,
        effectiveZoom: Number(this.scene3d.currentZoom.toFixed(3)),
        targetZoom: Number(this.scene3d.targetZoom.toFixed(3)),
        videoZoom: Number(this.cameraFeed.zoom.toFixed(3)),
        hardwareZoom: Number(this.cameraFeed.hardwareZoom.toFixed(3)),
        digitalZoom: Number(this.cameraFeed.digitalZoom.toFixed(3)),
        cameraFovDeg: Number(this.scene3d.camera.fov.toFixed(3)),
        targetFovDeg: Number(this.scene3d.targetFov.toFixed(3)),
      },
      webxr: this.webxr.getStatus(),
      anchors: this.scene3d.getAnchoredObjects(),
    };
  }

  _isFullscreenSupported() {
    const doc = document;
    const root = doc.documentElement;
    const enabled = Boolean(doc.fullscreenEnabled || doc.webkitFullscreenEnabled);
    const hasReq = Boolean(root && (typeof root.requestFullscreen === 'function' || typeof root.webkitRequestFullscreen === 'function'));
    return enabled && hasReq;
  }

  _isFullscreenActive() {
    return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  }

  _syncFullscreenUi() {
    const supported = this._isFullscreenSupported();
    const active = supported && this._isFullscreenActive();
    const hudBtn = $('btn-fullscreen');
    const menuBtn = $('btn-menu-fullscreen');
    if (hudBtn) {
      hudBtn.classList.toggle('hidden', !supported);
      hudBtn.classList.toggle('active', active);
      hudBtn.setAttribute('aria-label', active ? 'צא ממסך מלא' : 'מסך מלא');
      hudBtn.title = active ? 'צא ממסך מלא' : 'מסך מלא';
      hudBtn.textContent = active ? '⤢' : '⛶';
    }
    if (menuBtn) {
      menuBtn.classList.toggle('hidden', !supported);
      menuBtn.classList.toggle('active', active);
      menuBtn.setAttribute('aria-label', active ? 'צא ממסך מלא' : 'מסך מלא');
      menuBtn.title = active ? 'צא ממסך מלא' : 'מסך מלא';
      menuBtn.textContent = active ? '⤢ צא ממסך מלא' : '⛶ מסך מלא';
    }
  }

  _initFullscreen() {
    this._syncFullscreenUi();
    const onToggle = () => { sound.unlock(); this.toggleFullscreen(); };
    const hudBtn = $('btn-fullscreen');
    const menuBtn = $('btn-menu-fullscreen');
    if (hudBtn) hudBtn.onclick = onToggle;
    if (menuBtn) menuBtn.onclick = onToggle;
    const onFsChange = () => this._syncFullscreenUi();
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
  }

  async toggleFullscreen() {
    if (!this._isFullscreenSupported()) return false;
    try {
      if (this._isFullscreenActive()) {
        if (typeof document.exitFullscreen === 'function') await document.exitFullscreen();
        else if (typeof document.webkitExitFullscreen === 'function') await document.webkitExitFullscreen();
      } else {
        const root = document.documentElement;
        if (typeof root.requestFullscreen === 'function') await root.requestFullscreen();
        else if (typeof root.webkitRequestFullscreen === 'function') await root.webkitRequestFullscreen();
      }
      this._syncFullscreenUi();
      return this._isFullscreenActive();
    } catch {
      this._syncFullscreenUi();
      return false;
    }
  }

  startFire() {
    if (this.state !== 'playing' || !this.alive || !this.combatLive) return;
    this.firing = true;
    this._tryShoot();
  }

  stopFire() {
    this.firing = false;
  }

  _tryShoot() {
    if (this.state !== 'playing' || !this.alive || this.reloading || !this.combatLive) return;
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

    const dmg = cfg.dmg;

    // Spawn glowing 3D tracer from barrel tip downrange (or to hit enemy)
    const muzzleWorld = this.scene3d.weapons.getMuzzleWorldPosition();
    const camDir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.scene3d.camera.quaternion).normalize();
    let tracerEnd = this.scene3d.camera.position.clone().addScaledVector(camDir, 32);

    if (this.mode === 'coop') {
      const hitEnemy = this.scene3d.raycastEnemy();
      if (hitEnemy) {
        tracerEnd = hitEnemy.mesh.group.position.clone();
        const scr = this.scene3d.projectToScreen(tracerEnd);
        if (scr.visible) this._spawnDamageNumber(dmg, scr.x, scr.y);
        this._handleCoopShotHit(hitEnemy.id, dmg);
      }
    } else if (this.mode === 'pvp') {
      const person = this.detector.getCrosshairTarget();
      if (person) {
        const cx = person.x + person.w * 0.5;
        const cy = person.y + person.h * 0.3;
        const confirmed = this._handlePvpShotHit(person, dmg);
        if (confirmed) this._spawnDamageNumber(dmg, cx, cy);
      }
    }

    if (!this.scene3d.weapons.hiddenForScope) {
      this.scene3d.spawnTracer(muzzleWorld, tracerEnd, cfg.id === 'sniper' ? 0xfff59d : 0xffca28);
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
      this.scene3d.weapons.cancelReload();
      this._updateHud();
    }, cfg.reloadTime * 1000);
  }

  // --- Floating 3D AR Pickup Handler (Aim-to-Pick-Up) ---
  _onPickupCollected(item) {
    const cfg = item.cfg;
    sound.playPickup(cfg.kind === 'weapon');

    if (cfg.kind === 'weapon') {
      const wId = cfg.weaponId;
      const wCfg = WEAPONS[wId];
      this.ammo[wId].mag = wCfg.magSize;
      this.ammo[wId].reserve = Math.min(wCfg.maxReserve, this.ammo[wId].reserve + wCfg.magSize * 2);
      this.selectWeapon(wId, false);
    } else if (cfg.kind === 'ammo') {
      for (const id of WEAPON_ORDER) {
        const wCfg = WEAPONS[id];
        const add = id === this.weaponId ? wCfg.magSize * 2 : wCfg.magSize;
        this.ammo[id].reserve = Math.min(wCfg.maxReserve, this.ammo[id].reserve + add);
      }
    } else if (cfg.kind === 'shield') {
      this.shield = Math.min(MAX_SHIELD, this.shield + 50);
    } else if (cfg.kind === 'medkit') {
      this.hp = Math.min(MAX_HP, this.hp + 50);
    }

    const me = this.players.get(this.myId);
    if (me) { me.hp = this.hp; me.shield = this.shield; }

    // v0.4.0: tell the host about HP/shield pickups so the authoritative state includes them
    if ((cfg.kind === 'shield' || cfg.kind === 'medkit') && this.isMultiplayer) {
      if (this.net.role === 'guest') {
        this.net.send({ t: 'pickup', pickupId: item.id, kind: cfg.kind });
      } else if (this.net.role === 'host') {
        this._hostApplyPickup(this.myId, item.id, cfg.kind, true);
      }
    }
    this._toast(cfg.toast);
    this._updateHud();
  }

  // --- PvP Hit Attribution & Damage ---
  // Returns resolution { target, confidence, reason } (see resolvePvpTargetByColor)
  _resolvePvpTargetDetailed(detectedPerson) {
    if (!this.isMultiplayer) {
      return { target: null, confidence: 1, reason: 'solo', solo: true };
    }
    const opponents = Array.from(this.players.values()).filter((p) => p.id !== this.myId && p.alive);
    return resolvePvpTargetByColor(opponents, detectedPerson);
  }

  _resolvePvpTarget(detectedPerson) {
    if (!this.isMultiplayer) return null;
    return this._resolvePvpTargetDetailed(detectedPerson).target;
  }

  _uncertainFeedback(reason) {
    const now = performance.now();
    if (now - this._uncertainToastAt < 900) return;
    this._uncertainToastAt = now;
    const conf = this.lastPvpResolution ? Math.round((this.lastPvpResolution.confidence || 0) * 100) : 0;
    this._toast(reason === 'duplicate_colors' ? 'זיהוי לא ודאי — צבעי חולצה כפולים' : `זיהוי לא ודאי (${conf}%) — לא נספרה פגיעה`);
  }

  // Solo training: targets have 100 HP; a kill counts only when target HP reaches 0.
  _soloTargetFor(person) {
    const cx = person.x + person.w * 0.5;
    const cy = person.y + person.h * 0.5;
    let best = null, bestD = 0.22;
    for (const t of this._soloTargets) {
      const d = Math.hypot(t.cx - cx, t.cy - cy);
      if (d < bestD) { best = t; bestD = d; }
    }
    if (!best) {
      best = { cx, cy, hp: SOLO_TARGET_HP };
      this._soloTargets.push(best);
    }
    best.cx = cx; best.cy = cy;
    return best;
  }

  _handlePvpShotHit(detectedPerson, dmg) {
    if (!this.isMultiplayer) {
      const t = this._soloTargetFor(detectedPerson);
      t.hp = Math.max(0, t.hp - dmg);
      const killed = t.hp <= 0;
      this._flashHitmarker(killed);
      sound.playHit(killed);
      if (killed) {
        const me = this.players.get(this.myId);
        if (me) me.kills += 1;
        this._soloTargets = this._soloTargets.filter((x) => x !== t);
        this._toast('פגיעה במטרה! +1');
      }
      this._updateHud();
      return true;
    }

    const res = this._resolvePvpTargetDetailed(detectedPerson);
    this.lastPvpResolution = res;
    const target = res.target;
    if (!target) {
      this._uncertainFeedback(res.reason);
      return false;
    }

    this._flashHitmarker(false);
    sound.playHit(false);

    if (this.net.role === 'host') {
      this._hostApplyPvpHit(this.myId, target.id, this.weaponId);
    } else {
      // Host looks up damage by weaponId; dmg is informational only.
      this.net.send({ t: 'hit', targetId: target.id, weaponId: this.weaponId, dmg: WEAPONS[this.weaponId].dmg, confidence: res.confidence });
    }
    return true;
  }

  _hostApplyPvpHit(shooterId, targetId, weaponId, claimedDmg = null) {
    const shooter = this.players.get(shooterId);
    const target = this.players.get(targetId);
    const now = Date.now();
    const v = validateHitReport({
      shooter, target, weaponId,
      matchActive: this.state === 'playing' && this.combatLive && this.mode === 'pvp',
      now,
      lastHitAt: this._lastHitAt.get(shooterId)
    });
    this.lastHitValidation = v;
    if (!v.ok) return false;
    this._lastHitAt.set(shooterId, now);
    const dmg = v.dmg; // authoritative weapon damage; claimed dmg is ignored
    void claimedDmg;

    const prevShield = target.shield;
    let rem = dmg;
    if (target.shield > 0) {
      const absorb = Math.min(target.shield, rem);
      target.shield -= absorb;
      rem -= absorb;
    }
    if (rem > 0) target.hp = Math.max(0, target.hp - rem);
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
        this.net.send({ t: 'respawn', stateSeq: this._nextStateSeq(), playerId: targetId, roster: this._serializePlayers() });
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
      if (evt.eliminated) this._enterRespawn(evt.shooterName);
    }
  }

  _triggerLocalDamageFeedback(shieldBroken = false) {
    sound.playDamage(shieldBroken);
    if (navigator.vibrate && !this.reducedMotion) navigator.vibrate(shieldBroken ? [80, 40, 120] : 55);
    const fl = $('damage-flash');
    if (this.reducedMotion) {
      fl.classList.add('calm', 'show');
      setTimeout(() => fl.classList.remove('show'), 260);
    } else {
      fl.classList.remove('calm');
      fl.classList.add('show');
      setTimeout(() => fl.classList.remove('show'), 190);
    }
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
      this.net.send({ t: 'coop_hit', enemyId, dmg, weaponId: this.weaponId });
      return;
    }
    this._hostApplyCoopHit(this.myId, enemyId, dmg);
  }

  _hostApplyCoopHit(shooterId, enemyId, dmg, weaponId = null) {
    if (this.state !== 'playing' || !this.combatLive) return;
    const shooter = this.players.get(shooterId);
    if (this.isMultiplayer && shooterId !== this.myId) {
      if (!shooter || !shooter.alive) return;
      if (weaponId !== null) {
        if (!WEAPONS[weaponId]) return;
        dmg = WEAPONS[weaponId].dmg;
      } else {
        const maxDmg = Math.max(...Object.values(WEAPONS).map((w) => w.dmg));
        dmg = Math.max(0, Math.min(Number(dmg) || 0, maxDmg));
      }
    }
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
        this._broadcastRoster();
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
        this._distributeCoopEnemyAttack(e, e.type === 'bot' ? 18 : 14);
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

  // v0.4.0: spread drone/bot attacks across all alive team members (host + guests)
  _distributeCoopEnemyAttack(enemy, dmg) {
    if (this.state !== 'playing' || !this.combatLive) return;
    if (!this.isMultiplayer) {
      this._applyCoopEnemyDamage(dmg);
      return;
    }
    const aliveIds = Array.from(this.players.values()).filter((p) => p.alive).map((p) => p.id);
    if (aliveIds.length === 0) return;
    const targetId = aliveIds[this._coopAttackIdx % aliveIds.length];
    this._coopAttackIdx++;
    this._hostApplyCoopDamageToPlayer(targetId, dmg, enemy ? enemy.type : 'drone');
  }

  _hostApplyCoopDamageToPlayer(targetId, dmg, enemyType = 'drone') {
    const target = this.players.get(targetId);
    if (!target || !target.alive) return;
    // Keep host's own authoritative record in sync with local vitals
    const meRec = this.players.get(this.myId);
    if (meRec) { meRec.hp = this.hp; meRec.shield = this.shield; meRec.alive = this.alive; }

    const prevShield = target.shield;
    let rem = dmg;
    if (target.shield > 0) {
      const ab = Math.min(target.shield, rem);
      target.shield -= ab;
      rem -= ab;
    }
    if (rem > 0) target.hp = Math.max(0, target.hp - rem);
    const shieldBroken = prevShield > 0 && target.shield === 0;
    let eliminated = false;
    if (target.hp <= 0) {
      eliminated = true;
      target.alive = false;
      target.deaths += 1;
      target.streak = 0;
      target.respawnAt = Date.now() + RESPAWN_SECONDS * 1000;
      setTimeout(() => {
        if (this.state !== 'playing') return;
        const p = this.players.get(targetId);
        if (!p || p.alive) return;
        p.alive = true; p.hp = MAX_HP; p.shield = MAX_SHIELD; p.respawnAt = 0;
        if (targetId === this.myId) this._onLocalRespawn();
        this.net.send({ t: 'respawn', stateSeq: this._nextStateSeq(), playerId: targetId, roster: this._serializePlayers() });
        this._updateHud();
      }, RESPAWN_SECONDS * 1000);
    }

    const evt = {
      t: 'coop_damage',
      targetId,
      dmg,
      enemyType,
      hp: target.hp,
      shield: target.shield,
      shieldBroken,
      eliminated,
      roster: this._serializePlayers()
    };
    this.net.send(evt);
    this._onCoopDamageEvent(evt);
  }

  _onCoopDamageEvent(evt) {
    if (evt.roster) this._applyRoster(evt.roster);
    if (evt.targetId === this.myId) {
      const src = evt.enemyType === 'bot' ? 'רובוט אויב' : 'רחפן אויב';
      this._triggerLocalDamageFeedback(evt.shieldBroken);
      this._showDamageDirection(src);
      if (evt.eliminated) this._enterRespawn(src);
    } else {
      const victim = this.players.get(evt.targetId);
      if (victim && evt.eliminated) this._toast(`${victim.name} חוסל ע״י ${evt.enemyType === 'bot' ? 'רובוט' : 'רחפן'}!`);
    }
    this._updateHud();
  }

  _showDamageDirection(srcName) {
    const el = $('dmg-direction');
    if (!el) return;
    el.textContent = `⚠ נפגעת מ${srcName}!`;
    el.classList.remove('hidden');
    clearTimeout(this._dirTimer);
    this._dirTimer = setTimeout(() => el.classList.add('hidden'), 1200);
  }

  // v0.4.0: host validates & applies HP/shield pickups authoritatively
  _hostApplyPickup(playerId, pickupId, kind, localAlreadyApplied = false) {
    if (this.net.role !== 'host') return false;
    const p = this.players.get(playerId);
    if (!p || !p.alive || this.state !== 'playing') return false;
    if (kind !== 'medkit' && kind !== 'shield' && kind !== 'hp') return false;
    const key = `${playerId}:${pickupId || ''}`;
    const now = Date.now();
    if (pickupId && this._pickupSeen.has(key)) return false; // duplicate pickup id
    const rateKey = `${playerId}:${kind}`;
    const last = this._lastPickupAt.get(rateKey) || 0;
    if (now - last < 120) return false; // unreasonable pickup rate (pickups are collected one at a time)
    if (pickupId) this._pickupSeen.set(key, now);
    this._lastPickupAt.set(rateKey, now);

    if (playerId === this.myId) {
      if (!localAlreadyApplied) {
        if (kind === 'shield') this.shield = Math.min(MAX_SHIELD, this.shield + 50);
        else this.hp = Math.min(MAX_HP, this.hp + 50);
      }
      p.hp = this.hp;
      p.shield = this.shield;
    } else {
      if (kind === 'shield') p.shield = Math.min(MAX_SHIELD, p.shield + 50);
      else p.hp = Math.min(MAX_HP, p.hp + 50);
    }
    this.net.send({ t: 'pickup_applied', stateSeq: this._nextStateSeq(), playerId, kind, roster: this._serializePlayers() });
    this._updateHud();
    return true;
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
    const meSync = this.players.get(this.myId);
    if (meSync) { meSync.hp = this.hp; meSync.shield = this.shield; }
    if (this.hp <= 0) {
      const me = this.players.get(this.myId);
      if (me) { me.deaths += 1; me.streak = 0; }
      this._enterRespawn('רחפן אויב');
      setTimeout(() => {
        if (this.state === 'playing') this._onLocalRespawn();
      }, RESPAWN_SECONDS * 1000);
    }
  }

  // --- Network Message Handling ---
  _handleNetMessage(msg, fromPid) {
    if (!msg || !msg.t) return;
    const resolvedPid = this.net.role === 'host' ? this._resolvePlayerId(fromPid) : fromPid;

    if (msg.t === 'join' && this.net.role === 'host') {
      const pid = fromPid || msg.id;
      // Reject late joins once a match is already in progress
      if (this.state === 'playing') {
        this.net.send({ t: 'room_rejected', reason: 'in_progress', message: 'המשחק כבר התחיל' }, fromPid);
        setTimeout(() => this.net.closeGuestConn(fromPid), 60);
        return;
      }
      // Reject when room is full
      if (!this.players.has(pid) && this.players.size >= MAX_ROOM_PLAYERS) {
        this.net.send({ t: 'room_rejected', reason: 'room_full', message: 'החדר מלא' }, fromPid);
        setTimeout(() => this.net.closeGuestConn(fromPid), 60);
        return;
      }
      const taken = Array.from(this.players.values()).filter((p) => p.id !== pid).map((p) => p.shirtColor);
      const color = pickFreeShirtColor(msg.shirtColor, taken);
      if (!this.players.has(pid)) {
        this._registerPlayer(pid, msg.name, color, false, msg.reconnectToken || null);
      } else {
        const p = this.players.get(pid);
        p.name = msg.name || p.name;
        p.shirtColor = color;
        p.status = 'connected';
        p.connected = true;
        if (msg.reconnectToken) p.reconnectToken = msg.reconnectToken;
      }
      this._connToPlayer.set(fromPid, pid);
      this._playerToConn.set(pid, fromPid);
      if (color !== msg.shirtColor) {
        this._sendToPlayer(pid, { t: 'color_assigned', playerId: pid, shirtColor: color, reason: 'taken' });
      }
      this._renderLobbyPlayers();
      this._refreshShirtSwatches();
      this._broadcastRoster();
      return;
    }

    if (msg.t === 'reconnect' && this.net.role === 'host') {
      let existing = null;
      if (msg.token) {
        for (const p of this.players.values()) {
          if (!p.isHost && p.reconnectToken && p.reconnectToken === msg.token) {
            existing = p;
            break;
          }
        }
      }
      if (!existing && msg.playerId && this.players.has(msg.playerId) && !this.players.get(msg.playerId).isHost) {
        const cand = this.players.get(msg.playerId);
        if (!cand.reconnectToken || cand.reconnectToken === msg.token) existing = cand;
      }
      if (!existing) {
        this.net.send({
          t: 'room_rejected',
          reason: 'session_expired',
          message: 'פג תוקף החיבור מחדש — החדר המשיך בלעדיך'
        }, fromPid);
        setTimeout(() => this.net.closeGuestConn(fromPid), 60);
        return;
      }
      clearTimeout(this._graceTimers.get(existing.id));
      this._graceTimers.delete(existing.id);
      const oldConn = this._playerToConn.get(existing.id);
      if (oldConn && oldConn !== fromPid) this._connToPlayer.delete(oldConn);
      this._connToPlayer.set(fromPid, existing.id);
      this._playerToConn.set(existing.id, fromPid);
      existing.status = 'connected';
      existing.connected = true;

      const remainingSec = this.combatLive && this.roundEndAt
        ? Math.max(0, Math.ceil((this.roundEndAt - Date.now()) / 1000))
        : this.roundDurationSec;
      // v0.7.0 review fix: relative countdown progress (clock-skew safe across devices)
      const countdownElapsedMs = this.roundPhase === 'countdown'
        ? Math.max(0, Date.now() - (this.countdownStartAt || Date.now()))
        : undefined;

      this.net.send({
        t: 'reconnect_accepted',
        stateSeq: this._nextStateSeq(),
        playerId: existing.id,
        roomCode: this.net.roomCode,
        mode: this.mode,
        state: this.state,
        roundPhase: this.roundPhase,
        countdownElapsedMs,
        durSec: this.roundDurationSec,
        remainingSec,
        ready: Array.from(this.readyPlayers),
        coopWave: this.coopWave,
        coopTeamScore: this.coopTeamScore,
        roster: this._serializePlayers()
      }, fromPid);

      this._renderLobbyPlayers();
      this._renderReadyList();
      this._broadcastRoster();
      return;
    }

    if (msg.t === 'leave' && this.net.role === 'host') {
      this._hostFinalizeDisconnect(resolvedPid);
      return;
    }

    if (msg.t === 'room_rejected' && this.net.role === 'guest') {
      this._rejectedByHost = true;
      const reasonMap = {
        in_progress: 'המשחק כבר התחיל',
        room_full: 'החדר מלא',
        session_expired: 'פג תוקף החיבור מחדש — החדר המשיך בלעדיך'
      };
      const errMsg = reasonMap[msg.reason] || msg.message || 'הכניסה לחדר נדחתה';
      this._leaveMultiplayerRoom(false);
      if (this.state !== 'menu') this.exitToMenu();
      this._setMenuError(errMsg);
      return;
    }

    if (msg.t === 'reconnect_accepted' && this.net.role === 'guest') {
      this._cancelGuestReconnect();
      if (!this._acceptStateSeq(msg)) return;
      this.myId = msg.playerId || this.myId;
      this.mode = msg.mode || this.mode;
      this._applyRoster(msg.roster || []);
      this.readyPlayers = new Set(msg.ready || []);
      this.coopWave = msg.coopWave ?? this.coopWave;
      this.coopTeamScore = msg.coopTeamScore ?? this.coopTeamScore;
      if (msg.durSec) this.roundDurationSec = msg.durSec;
      if (msg.state === 'playing') {
        if (this.state === 'playing') {
          this._restoreRoundPhaseFromReconnect(msg);
        } else {
          // Guest is back in the menu/lobby while the host is already in a match:
          // set the match up first (async camera load), then restore the host's round phase.
          const snap = { ...msg };
          Promise.resolve(this._startMatch(msg.durSec)).then(() => {
            if (this.state !== 'playing' || this.net.role !== 'guest') return;
            this.readyPlayers = new Set(snap.ready || Array.from(this.readyPlayers));
            this._restoreRoundPhaseFromReconnect(snap);
            this._updateHud();
          });
        }
      } else if (msg.state === 'ended') {
        this._showRoundEnd();
      }
      this._saveSession();
      this._updateHud();
      this._toast('החיבור לחדר שוחזר ✓');
      return;
    }

    if (msg.t === 'color_change' && this.net.role === 'host') {
      const p = this.players.get(resolvedPid);
      if (!p) return;
      const taken = Array.from(this.players.values()).filter((q) => q.id !== resolvedPid).map((q) => q.shirtColor);
      const color = pickFreeShirtColor(msg.shirtColor, taken);
      p.shirtColor = color;
      if (color !== msg.shirtColor) this._sendToPlayer(resolvedPid, { t: 'color_assigned', playerId: resolvedPid, shirtColor: color, reason: 'taken' });
      this._renderLobbyPlayers();
      this._refreshShirtSwatches();
      this._broadcastRoster();
      return;
    }
    if (msg.t === 'color_assigned') {
      if (msg.playerId === this.myId && msg.shirtColor) {
        this.shirtColor = msg.shirtColor;
        const me = this.players.get(this.myId);
        if (me) me.shirtColor = msg.shirtColor;
        this._saveSession();
        const lbl = (SHIRT_COLORS.find((c) => c.id === msg.shirtColor) || {}).label || msg.shirtColor;
        this._toast(`הצבע שבחרת תפוס — שובצת לצבע ${lbl}`);
        this._refreshShirtSwatches();
      }
      return;
    }
    if (msg.t === 'ready' && this.net.role === 'host') {
      this._pendingReady = this._pendingReady || new Set();
      this._pendingReady.add(resolvedPid);
      if (this.state === 'playing') {
        this.readyPlayers.add(resolvedPid);
        this._renderReadyList();
        this._hostCheckAllReady();
      }
      return;
    }
    if (msg.t === 'ready_state' && this.net.role === 'guest') {
      if (!this._acceptStateSeq(msg)) return;
      this.readyPlayers = new Set(msg.ready || []);
      this._renderReadyList();
      if (this.localReady && this.roundPhase === 'ready') {
        this._updateReadyWaitingStatus();
      }
      return;
    }
    if (msg.t === 'countdown' && this.net.role === 'guest') {
      if (msg.durSec) this.roundDurationSec = msg.durSec;
      if (this.state !== 'playing') return;
      this._beginCountdown(Date.now());
      return;
    }
    if (msg.t === 'pickup' && this.net.role === 'host') {
      this._hostApplyPickup(resolvedPid, msg.pickupId, msg.kind);
      return;
    }
    if (msg.t === 'pickup_applied') {
      if (!this._acceptStateSeq(msg)) return;
      if (msg.roster) this._applyRoster(msg.roster);
      return;
    }
    if (msg.t === 'coop_damage') {
      this._onCoopDamageEvent(msg);
      return;
    }
    if (msg.t === 'rematch_request' && this.net.role === 'host') {
      this.rematchRequests.add(resolvedPid);
      const p = this.players.get(resolvedPid);
      if (this.state === 'ended') {
        this._toast(`${p ? p.name : 'שחקן'} מבקש סיבוב חדש`);
        this._setRematchUi('host-requested');
      }
      return;
    }
    if (msg.t === 'roster') {
      if (!this._acceptStateSeq(msg)) return;
      this.mode = msg.mode || this.mode;
      this._applyRoster(msg.roster || []);
      const me = this.players.get(this.myId);
      if (me && me.shirtColor && me.shirtColor !== this.shirtColor && this.state === 'menu') {
        this.shirtColor = me.shirtColor;
      }
      this._refreshShirtSwatches();
      return;
    }
    if (msg.t === 'start') {
      if (!this._acceptStateSeq(msg)) return;
      this.mode = msg.mode || this.mode;
      if (msg.roster) this._applyRoster(msg.roster);
      $('round-end-overlay').classList.add('hidden');
      this._startMatch(msg.durSec);
      return;
    }
    if (msg.t === 'hit' && this.net.role === 'host') {
      this._hostApplyPvpHit(resolvedPid, msg.targetId, msg.weaponId, msg.dmg);
      return;
    }
    if (msg.t === 'damage') {
      this._onDamageEvent(msg);
      return;
    }
    if (msg.t === 'respawn') {
      if (!this._acceptStateSeq(msg)) return;
      if (msg.roster) this._applyRoster(msg.roster);
      if (msg.playerId === this.myId) this._onLocalRespawn();
      return;
    }
    if (msg.t === 'coop_hit' && this.net.role === 'host') {
      this._hostApplyCoopHit(resolvedPid, msg.enemyId, msg.dmg, typeof msg.weaponId === 'string' ? msg.weaponId : null);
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
      if (!this._acceptStateSeq(msg)) return;
      if (msg.roster) this._applyRoster(msg.roster);
      this._showRoundEnd();
    }
  }

  // --- HUD & Visual Helpers ---
  _spawnDamageNumber(dmg, normX, normY) {
    const host = $('dmg-popups');
    if (!host) return;
    const el = document.createElement('div');
    el.className = 'dmg-num' + (dmg >= 50 ? ' crit' : '');
    el.dir = 'ltr';
    el.textContent = `-${dmg}`;
    const jitterX = (Math.random() - 0.5) * 4;
    const jitterY = (Math.random() - 0.5) * 3;
    el.style.left = `${Math.max(10, Math.min(90, normX * 100 + jitterX))}%`;
    el.style.top = `${Math.max(14, Math.min(82, normY * 100 + jitterY))}%`;
    host.appendChild(el);
    setTimeout(() => el.remove(), 780);
  }

  _flashHitmarker(isKill) {
    const hm = $('hitmarker');
    hm.classList.add('show');
    clearTimeout(this._hmTimer);
    this._hmTimer = setTimeout(() => hm.classList.remove('show'), isKill ? 280 : 160);
  }

  _toast(text) {
    const el = $('hud-toast');
    el.textContent = text;
    el.classList.remove('hidden');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
  }

  _syncShirtSelectedLabel() {
    const lbl = $('shirt-selected-lbl');
    if (!lbl) return;
    const sw = SHIRT_COLORS.find((c) => c.id === this.shirtColor) || SHIRT_COLORS[0];
    lbl.textContent = sw.label;
  }

  _initAccessibilitySettings() {
    const osReduced = (() => {
      try { return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch { return false; }
    })();
    try {
      const savedHand = localStorage.getItem('ar_combat_handedness');
      this.handedness = savedHand === 'left' ? 'left' : 'right';
      const savedSize = localStorage.getItem('ar_combat_btn_size');
      this.btnSize = (savedSize === 'sm' || savedSize === 'lg') ? savedSize : 'md';
      const savedRm = localStorage.getItem('ar_combat_reduced_motion');
      this.reducedMotion = savedRm === null ? osReduced : savedRm === 'true';
    } catch {
      this.handedness = 'right';
      this.btnSize = 'md';
      this.reducedMotion = osReduced;
    }

    this._applyDisplaySettings();

    const handGroup = $('hand-group');
    if (handGroup) {
      handGroup.querySelectorAll('.seg').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.hand === this.handedness);
        btn.onclick = () => {
          this.handedness = btn.dataset.hand === 'left' ? 'left' : 'right';
          try { localStorage.setItem('ar_combat_handedness', this.handedness); } catch {}
          this._applyDisplaySettings();
          handGroup.querySelectorAll('.seg').forEach((x) => x.classList.toggle('active', x === btn));
        };
      });
    }

    const sizeGroup = $('btnsize-group');
    if (sizeGroup) {
      sizeGroup.querySelectorAll('.seg').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.btnsize === this.btnSize);
        btn.onclick = () => {
          this.btnSize = (btn.dataset.btnsize === 'sm' || btn.dataset.btnsize === 'lg') ? btn.dataset.btnsize : 'md';
          try { localStorage.setItem('ar_combat_btn_size', this.btnSize); } catch {}
          this._applyDisplaySettings();
          sizeGroup.querySelectorAll('.seg').forEach((x) => x.classList.toggle('active', x === btn));
        };
      });
    }

    const rmChk = $('chk-reduced-motion');
    if (rmChk) {
      rmChk.checked = this.reducedMotion;
      rmChk.onchange = (e) => {
        this.reducedMotion = Boolean(e.target.checked);
        try { localStorage.setItem('ar_combat_reduced_motion', String(this.reducedMotion)); } catch {}
        this._applyDisplaySettings();
      };
    }

    const modal = $('settings-modal');
    const openSettings = () => { if (modal) modal.classList.remove('hidden'); };
    const closeSettings = () => { if (modal) modal.classList.add('hidden'); };
    $('btn-menu-settings')?.addEventListener('click', openSettings);
    $('btn-hud-settings')?.addEventListener('click', openSettings);
    $('btn-close-settings')?.addEventListener('click', closeSettings);
    modal?.addEventListener('click', (e) => { if (e.target === modal) closeSettings(); });
  }

  _applyDisplaySettings() {
    const root = document.documentElement;
    root.dataset.handedness = this.handedness;
    root.dataset.btnSize = this.btnSize;
    root.dataset.reducedMotion = String(this.reducedMotion);
  }

  _updateAiBadge(status, label) {
    const el = $('hud-ai-badge');
    if (!el) return;
    el.classList.remove('ready', 'err');
    let prefix = '⏳ ';
    if (status === 'ready') { el.classList.add('ready'); prefix = '✓ '; }
    else if (status === 'unavailable') { el.classList.add('err'); prefix = '✕ '; }
    $('ai-text').textContent = prefix + label;
    if (this.state === 'playing' && (this.roundPhase === 'loading' || this.roundPhase === 'ready')) {
      this._updateReadyChecklist();
    }
  }

  _updateHud() {
    $('hp-fill').style.width = `${Math.max(0, (this.hp / MAX_HP) * 100)}%`;
    const lowHp = this.hp <= 30;
    $('hp-fill').classList.toggle('low', lowHp);
    $('hp-low-tag')?.classList.toggle('hidden', !lowHp);
    $('hp-val').textContent = String(Math.ceil(this.hp));

    $('sh-fill').style.width = `${Math.max(0, (this.shield / MAX_SHIELD) * 100)}%`;
    $('sh-val').textContent = String(Math.ceil(this.shield));

    const cfg = WEAPONS[this.weaponId];
    const a = this.ammo[this.weaponId];
    const lowAmmo = a.mag <= Math.max(2, Math.ceil(cfg.magSize * 0.2));
    $('weapon-name').textContent = cfg.name;
    $('ammo-mag').textContent = String(a.mag);
    $('ammo-res').textContent = String(a.reserve);
    $('ammo-box')?.classList.toggle('low', lowAmmo);
    $('ammo-low-tag')?.classList.toggle('hidden', !lowAmmo);

    const me = this.players.get(this.myId);
    $('kills-val').textContent = String(me ? me.kills : 0);
    $('wave-val').textContent = String(this.coopWave);
  }

  _renderScoreboard(tbody) {
    const sorted = Array.from(this.players.values()).sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
    tbody.innerHTML = sorted.map((p, idx) => {
      const sw = SHIRT_COLORS.find((c) => c.id === p.shirtColor) || SHIRT_COLORS[0];
      const isHost = Boolean(p.isHost || (this.hostId && p.id === this.hostId));
      const isMe = p.id === this.myId;
      return `<tr class="${isMe ? 'me-row' : ''}">
        <td class="mono"><b>#${idx + 1}</b></td>
        <td>${this._esc(p.name)}${isMe ? ' (אתה)' : ''}${isHost && this.isMultiplayer ? ' ★' : ''}</td>
        <td><i class="swatch-dot" style="background:${sw.hex}"></i>${sw.label}</td>
        <td><b>${p.kills}</b></td>
        <td>${p.deaths}</td>
        <td>${p.streak}</td>
      </tr>`;
    }).join('');
  }

  _renderResultsSummary(sorted) {
    const badge = $('end-mode-badge');
    const cards = $('end-summary-cards');
    const me = this.players.get(this.myId);
    const myRank = Math.max(1, sorted.findIndex((p) => p.id === this.myId) + 1);
    const totalKills = sorted.reduce((acc, p) => acc + (p.kills || 0), 0);

    if (this.mode === 'coop') {
      if (badge) badge.textContent = '⚡ מצב שיתופי (Co-op)';
      if (cards) {
        cards.innerHTML = `
          <div class="stat-card highlight"><span class="stat-card-lbl">ניקוד קבוצתי</span><span class="stat-card-val mono">${this.coopTeamScore}</span></div>
          <div class="stat-card highlight"><span class="stat-card-lbl">גל שהגעתם אליו</span><span class="stat-card-val mono">גל ${this.coopWave}</span></div>
          <div class="stat-card"><span class="stat-card-lbl">רחפנים שחוסלו</span><span class="stat-card-val mono">${totalKills}</span></div>
          <div class="stat-card"><span class="stat-card-lbl">החיסולים שלך</span><span class="stat-card-val mono">${me ? me.kills : 0}</span></div>
        `;
      }
    } else if (!this.isMultiplayer) {
      if (badge) badge.textContent = '🎯 אימון סולו';
      if (cards) {
        cards.innerHTML = `
          <div class="stat-card highlight"><span class="stat-card-lbl">הריגות באימון</span><span class="stat-card-val mono">${me ? me.kills : 0}</span></div>
          <div class="stat-card"><span class="stat-card-lbl">רצף נוכחי</span><span class="stat-card-val mono">${me ? me.streak : 0}</span></div>
          <div class="stat-card"><span class="stat-card-lbl">משך סיבוב</span><span class="stat-card-val mono">${Math.round(this.roundDurationSec / 60)} דק׳</span></div>
        `;
      }
    } else {
      if (badge) badge.textContent = '🏆 קרב PvP';
      if (cards) {
        cards.innerHTML = `
          <div class="stat-card highlight"><span class="stat-card-lbl">הדירוג שלך</span><span class="stat-card-val mono" dir="ltr">#${myRank} / ${sorted.length}</span></div>
          <div class="stat-card"><span class="stat-card-lbl">הריגות</span><span class="stat-card-val mono">${me ? me.kills : 0}</span></div>
          <div class="stat-card"><span class="stat-card-lbl">מיתות</span><span class="stat-card-val mono">${me ? me.deaths : 0}</span></div>
          <div class="stat-card"><span class="stat-card-lbl">רצף</span><span class="stat-card-val mono">${me ? me.streak : 0}</span></div>
        `;
      }
    }
  }

  _showRoundEnd() {
    if (this.state === 'ended') return;
    this.state = 'ended';
    this.roundPhase = 'ended';
    this.combatLive = false;
    this.firing = false;
    this.userZoom = 1;
    this._updateZoomUi();
    if (this.ads) this._applyADSState(false);
    this.scene3d.setZoomTarget(1, true);
    if (this.webxr) this.webxr.stopSession();
    this._stopXRRenderLoop();
    this.scene3d.clearAnchoredObjects();
    $('btn-place-anchor')?.classList.add('hidden');
    // v0.4.0: stop camera tracks on the round-end screen (privacy + battery). Rematch restarts it.
    this.cameraFeed.stop();
    $('ready-overlay')?.classList.add('hidden');
    $('ai-target-box').classList.add('hidden');
    $('hud-cam-notice')?.classList.add('hidden');
    this.rematchRequested = false;
    this._setRematchUi(this.isMultiplayer && this.net.role === 'guest' ? 'guest' : 'host');
    const sorted = Array.from(this.players.values()).sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
    const top = sorted[0];
    $('winner-text').textContent = this.mode === 'coop'
      ? `ניקוד קבוצתי: ${this.coopTeamScore} • הגעתם לגל ${this.coopWave}`
      : (!this.isMultiplayer
        ? `אימון סולו הסתיים • ${top ? top.kills : 0} הריגות`
        : (top ? `🏆 המנצח: ${top.name} עם ${top.kills} הריגות!` : 'הסיבוב הסתיים'));
    this._renderResultsSummary(sorted);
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

    if (this.state === 'playing' && this.roundPhase === 'countdown') {
      this._updateCountdownUi();
    }

    if (this.state === 'playing') {
      if (this.demoPadDir === 'left') this.input.addManual(1.6 * dt, 0);
      else if (this.demoPadDir === 'right') this.input.addManual(-1.6 * dt, 0);
      else if (this.demoPadDir === 'up') this.input.addManual(0, 1.2 * dt);
      else if (this.demoPadDir === 'down') this.input.addManual(0, -1.2 * dt);

      this.input.update(dt);
      this.scene3d.setCameraOrientation(this.input.yaw, this.input.pitch);
      this._updateGyroUi(false);
      this.scene3d.weapons.setSway(this.input.swayX, this.input.swayY);

      // Subtle lens flare when aiming upward toward a light angle
      const flare = $('lens-flare');
      if (flare) {
        const upFactor = Math.max(0, Math.min(1, (this.input.pitch - 0.18) / 0.55));
        flare.style.opacity = (upFactor * 0.85).toFixed(2);
      }

      if (this.firing && WEAPONS[this.weaponId].auto) {
        this._tryShoot();
      }

      this.crosshairSpread += (7 - this.crosshairSpread) * Math.min(1, dt * 12);
      $('crosshair').style.setProperty('--spread', `${this.crosshairSpread.toFixed(1)}px`);

      // World-anchored floating 3D pickups + Aim-to-Pick-Up lock ring
      const hover = this.alive && this.combatLive
        ? this.scene3d.pickups.update(dt, now, this.scene3d.camera, (item) => this._onPickupCollected(item))
        : null;
      const ringEl = $('pickup-ring');
      if (hover) {
        ringEl.classList.remove('hidden');
        $('pickup-ring-lbl').textContent = hover.label;
        const arc = $('pr-arc');
        arc.style.stroke = hover.color;
        arc.style.strokeDashoffset = String((RING_CIRCUMFERENCE * (1 - hover.progress)).toFixed(1));
      } else {
        ringEl.classList.add('hidden');
      }

      // Round timer (frozen until the shared countdown finished)
      if (!this.combatLive) this._renderTimerIdle();
      const remMs = this.combatLive ? Math.max(0, this.roundEndAt - Date.now()) : Infinity;
      if (this.combatLive) {
      const remSec = Math.ceil(remMs / 1000);
      const mm = String(Math.floor(remSec / 60)).padStart(2, '0');
      const ss = String(remSec % 60).padStart(2, '0');
      $('hud-timer').textContent = `${mm}:${ss}`;
      if (remMs <= 0) {
        if (this.isMultiplayer && this.net.role === 'host') {
          this.net.send({ t: 'round_end', stateSeq: this._nextStateSeq(), roster: this._serializePlayers() });
        }
        this._showRoundEnd();
      }
      }

      if (!this.alive && this.respawnUntil > 0) {
        const left = Math.max(0, Math.ceil((this.respawnUntil - Date.now()) / 1000));
        $('respawn-count').textContent = String(left);
      }

      if (this.combatLive && this.mode === 'coop' && (!this.isMultiplayer || this.net.role === 'host')) {
        this._updateCoopHost(dt, Date.now());
      }

      // PvP AI person detection + floating red HP bar over opponent's head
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
          const res = this.isMultiplayer ? this._resolvePvpTargetDetailed(target) : null;
          const opp = res ? res.target : null;
          let oppHpPct = opp ? Math.max(0, Math.min(100, (opp.hp / MAX_HP) * 100)) : 100;
          const sw = SHIRT_COLORS.find((c) => c.id === target.shirtColor);
          let lbl;
          if (!this.isMultiplayer) {
            const cx = target.x + target.w * 0.5, cy = target.y + target.h * 0.5;
            const st = this._soloTargets.find((t) => Math.hypot(t.cx - cx, t.cy - cy) < 0.22);
            oppHpPct = st ? Math.max(0, Math.min(100, st.hp)) : 100;
            lbl = 'מטרת אימון';
          } else if (opp) {
            lbl = opp.name;
          } else {
            const opponents = Array.from(this.players.values()).filter((p) => p.id !== this.myId && p.alive).length;
            lbl = opponents >= 2 ? 'זיהוי לא ודאי' : (sw ? `מטרה (${sw.label})` : 'מטרה');
          }
          $('pvp-hp-fill').style.width = `${oppHpPct}%`;
          $('ai-target-lbl').textContent = lbl;
          box.classList.toggle('uncertain', !!res && !opp && this.players.size >= 3);
        } else {
          box.classList.add('hidden');
        }
      } else {
        $('ai-target-box').classList.add('hidden');
      }
    }

    this.scene3d.update(dt, now);
    this._scheduleNextFrame();
  }
}
