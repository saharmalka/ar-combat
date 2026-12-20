import Peer from 'peerjs';

const PEER_PREFIX = 'arcombat-v1-';
const RELAY_ALLOWED = import.meta.env.VITE_RELAY !== '0';

export class NetManager {
  constructor() {
    this.role = null; // 'host' | 'guest' | 'solo'
    this.roomCode = null;
    this.peerId = 'p-' + Math.random().toString(36).slice(2, 9);
    this.peer = null;
    this.conns = new Map(); // guestId -> PeerJS DataConnection
    this.hostConn = null;   // for guest
    this.ws = null;         // optional relay WebSocket
    this.transport = 'none'; // 'peerjs' | 'relay'
    this._intentionalClose = false;
    this._leftEmitted = new Set();

    // v0.7.0 Heartbeat keepalive (configurable for fast automated tests)
    this.heartbeatIntervalMs = 2500;
    this.heartbeatTimeoutMs = 7500;
    this._hbTimer = null;
    this._lastSeen = new Map(); // pid (or 'host') -> timestamp
    this._missedTicks = new Map(); // pid (or 'host') -> consecutive missed heartbeat ticks
    this._relayPeers = new Set(); // active guest pids on relay host
    this._suppressHeartbeatReplies = false;

    this.handlers = {
      onMessage: () => {},
      onPeerJoin: () => {},
      onPeerLeave: () => {},
      onStatus: () => {}
    };
  }

  setHandlers(h) {
    this.handlers = { ...this.handlers, ...h };
  }

  setHeartbeatConfig({ intervalMs, timeoutMs } = {}) {
    if (typeof intervalMs === 'number' && intervalMs >= 50) this.heartbeatIntervalMs = intervalMs;
    if (typeof timeoutMs === 'number' && timeoutMs >= 100) this.heartbeatTimeoutMs = timeoutMs;
    if (this._hbTimer) {
      this._stopHeartbeat();
      this._startHeartbeat();
    }
  }

  _useRelayFirst() {
    const q = new URLSearchParams(window.location.search);
    return RELAY_ALLOWED && (q.has('relay') || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
  }

  _markSeen(pid) {
    this._lastSeen.set(pid, Date.now());
    this._missedTicks.set(pid, 0);
  }

  _emitPeerLeaveOnce(pid, reason = 'close') {
    if (this._intentionalClose) return;
    const key = String(pid);
    if (this._leftEmitted.has(key)) return;
    this._leftEmitted.add(key);
    this._lastSeen.delete(key);
    this._missedTicks.delete(key);
    this._relayPeers.delete(key);
    this.handlers.onPeerLeave(pid, reason);
  }

  _startHeartbeat() {
    this._stopHeartbeat();
    const now = Date.now();
    if (this.role === 'guest') {
      this._lastSeen.set('host', now);
    }
    const maxMissed = Math.max(2, Math.ceil(this.heartbeatTimeoutMs / Math.max(50, this.heartbeatIntervalMs)));
    this._hbTimer = setInterval(() => {
      if (this.transport === 'none' || this._intentionalClose) return;
      const t = Date.now();
      if (this.role === 'guest') {
        const last = this._lastSeen.get('host') || t;
        const missed = (this._missedTicks.get('host') || 0) + 1;
        this._missedTicks.set('host', missed);
        if (missed >= maxMissed && t - last >= this.heartbeatTimeoutMs) {
          this._dropGuestTransport('timeout');
          return;
        }
        this._sendRaw({ _hb: 'ping', ts: t });
      } else if (this.role === 'host') {
        const activePeers = this.transport === 'peerjs'
          ? Array.from(this.conns.keys())
          : Array.from(this._relayPeers);
        for (const pid of activePeers) {
          const last = this._lastSeen.get(pid) || t;
          const missed = (this._missedTicks.get(pid) || 0) + 1;
          this._missedTicks.set(pid, missed);
          if (missed >= maxMissed && t - last >= this.heartbeatTimeoutMs) {
            if (this.transport === 'peerjs') {
              const c = this.conns.get(pid);
              this.conns.delete(pid);
              try { c && c.close(); } catch {}
            }
            this._emitPeerLeaveOnce(pid, 'timeout');
            continue;
          }
          this._sendRaw({ _hb: 'ping', ts: t }, pid);
        }
      }
    }, this.heartbeatIntervalMs);
  }

  _stopHeartbeat() {
    if (this._hbTimer) {
      clearInterval(this._hbTimer);
      this._hbTimer = null;
    }
  }

  _dropGuestTransport(reason = 'timeout') {
    this._stopHeartbeat();
    const ws = this.ws;
    const conn = this.hostConn;
    const peer = this.peer;
    this.ws = null;
    this.hostConn = null;
    this.peer = null;
    this.transport = 'none';
    try { ws && ws.close(); } catch {}
    try { conn && conn.close(); } catch {}
    try { peer && peer.destroy(); } catch {}
    this._emitPeerLeaveOnce('host', reason);
  }

  _handleIncoming(msg, fromPid) {
    if (!msg || typeof msg !== 'object') return;
    this._markSeen(fromPid);
    if (msg._hb === 'ping') {
      if (!this._suppressHeartbeatReplies) {
        this._sendRaw({ _hb: 'pong', ts: msg.ts }, this.role === 'host' ? fromPid : null);
      }
      return;
    }
    if (msg._hb === 'pong') {
      return;
    }
    this.handlers.onMessage(msg, fromPid);
  }

  disconnect(opts = {}) {
    const intentional = opts.intentional !== false;
    this._intentionalClose = intentional;
    this._stopHeartbeat();
    this._lastSeen.clear();
    this._missedTicks.clear();
    this._relayPeers.clear();
    this._leftEmitted.clear();

    const ws = this.ws;
    this.ws = null;
    try { ws && ws.close(); } catch {}

    for (const c of this.conns.values()) { try { c.close(); } catch {} }
    this.conns.clear();

    const hc = this.hostConn;
    this.hostConn = null;
    try { hc && hc.close(); } catch {}

    const p = this.peer;
    this.peer = null;
    try { p && p.destroy(); } catch {}

    this.role = null;
    this.roomCode = null;
    this.transport = 'none';
  }

  closeGuestConn(pid) {
    if (this.role !== 'host') return;
    if (this.transport === 'peerjs') {
      const c = this.conns.get(pid);
      if (c) {
        this.conns.delete(pid);
        try { c.close(); } catch {}
      }
    }
    this._relayPeers.delete(pid);
    this._lastSeen.delete(pid);
  }

  async hostRoom(code) {
    this.disconnect({ intentional: true });
    this._intentionalClose = false;
    this.role = 'host';
    this.roomCode = code || String(Math.floor(1000 + Math.random() * 9000));
    if (this._useRelayFirst()) {
      return this._hostRelay(this.roomCode);
    }
    return this._hostPeerJS(this.roomCode);
  }

  async joinRoom(code) {
    this.disconnect({ intentional: true });
    this._intentionalClose = false;
    this.role = 'guest';
    this.roomCode = String(code).trim();
    if (!/^\d{4}$/.test(this.roomCode)) {
      throw new Error('קוד החדר חייב להכיל 4 ספרות');
    }
    if (this._useRelayFirst()) {
      return this._joinRelay(this.roomCode);
    }
    return this._joinPeerJS(this.roomCode);
  }

  // --- PeerJS WebRTC P2P ---
  _hostPeerJS(code) {
    return new Promise((resolve, reject) => {
      const fullId = PEER_PREFIX + code;
      const p = new Peer(fullId, { debug: 0 });
      this.peer = p;
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('אין חיבור לשרת החיבורים (PeerJS). בדוק אינטרנט ונסה שוב.'));
        }
      }, 10000);

      p.on('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.transport = 'peerjs';
        this._startHeartbeat();
        this.handlers.onStatus('hosting', code);
        resolve(code);
      });

      p.on('connection', (conn) => {
        const pid = conn.metadata?.pid || conn.peer;
        conn.on('open', () => {
          this._leftEmitted.delete(String(pid));
          this.conns.set(pid, conn);
          this._markSeen(pid);
          this.handlers.onPeerJoin(pid);
        });
        conn.on('data', (data) => {
          this._handleIncoming(data, pid);
        });
        conn.on('close', () => {
          if (this.conns.get(pid) === conn) this.conns.delete(pid);
          this._emitPeerLeaveOnce(pid, 'close');
        });
        conn.on('error', () => {
          if (this.conns.get(pid) === conn) this.conns.delete(pid);
          this._emitPeerLeaveOnce(pid, 'error');
        });
      });

      p.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          if (err.type === 'unavailable-id') {
            reject(new Error('קוד החדר תפוס, נסה ליצור חדר חדש.'));
          } else {
            reject(new Error('אין חיבור לשרת החיבורים (PeerJS). נסה שוב.'));
          }
        }
      });
    });
  }

  _joinPeerJS(code) {
    return new Promise((resolve, reject) => {
      const p = new Peer(undefined, { debug: 0 });
      this.peer = p;
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('לא הצלחנו לחבר בין המכשירים ישירות. בדוק ששני המכשירים מחוברים לאינטרנט.'));
        }
      }, 12000);

      p.on('open', () => {
        const conn = p.connect(PEER_PREFIX + code, { reliable: true, metadata: { pid: this.peerId } });
        this.hostConn = conn;
        conn.on('open', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.transport = 'peerjs';
          this._leftEmitted.delete('host');
          this._markSeen('host');
          this._startHeartbeat();
          this.handlers.onStatus('connected', code);
          resolve(code);
        });
        conn.on('data', (data) => this._handleIncoming(data, 'host'));
        conn.on('close', () => {
          if (this.hostConn === conn) {
            this._stopHeartbeat();
            this._emitPeerLeaveOnce('host', 'close');
          }
        });
        conn.on('error', () => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(new Error('לא הצלחנו לחבר בין המכשירים ישירות.'));
          } else if (this.hostConn === conn) {
            this._stopHeartbeat();
            this._emitPeerLeaveOnce('host', 'error');
          }
        });
      });

      p.on('disconnected', () => {
        if (settled && this.peer === p && !this._intentionalClose) {
          this._stopHeartbeat();
          this._emitPeerLeaveOnce('host', 'disconnected');
        }
      });

      p.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          if (err.type === 'peer-unavailable') {
            reject(new Error('לא נמצא חדר עם הקוד הזה. בדוק את 4 הספרות ונסה שוב.'));
          } else {
            reject(new Error('אין חיבור לשרת החיבורים (PeerJS).'));
          }
        }
      });
    });
  }

  // --- Local WebSocket Relay (for local server / Playwright tests) ---
  _relayUrl(code, role) {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/relay?room=${code}&role=${role}&pid=${this.peerId}`;
  }

  _hostRelay(code) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this._relayUrl(code, 'host'));
      this.ws = ws;
      let settled = false;

      ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg._r === 'hosting') {
          if (!settled) {
            settled = true;
            this.transport = 'relay';
            this._startHeartbeat();
            this.handlers.onStatus('hosting', code);
            resolve(code);
          }
          return;
        }
        if (msg._r === 'taken') {
          if (!settled) { settled = true; reject(new Error('קוד החדר תפוס')); }
          return;
        }
        if (msg._r === 'peer_open') {
          this._leftEmitted.delete(String(msg.pid));
          this._relayPeers.add(msg.pid);
          this._markSeen(msg.pid);
          this.handlers.onPeerJoin(msg.pid);
          return;
        }
        if (msg._r === 'peer_close') {
          this._relayPeers.delete(msg.pid);
          this._emitPeerLeaveOnce(msg.pid, 'close');
          return;
        }
        this._handleIncoming(msg, msg._from || 'guest');
      };
      ws.onerror = () => {
        if (!settled) { settled = true; reject(new Error('שגיאת חיבור לשרת')); }
      };
      ws.onclose = () => {
        if (this.ws !== ws) return;
        this._stopHeartbeat();
        if (!settled) {
          settled = true;
          reject(new Error('החיבור לשרת נסגר'));
        }
      };
    });
  }

  _joinRelay(code) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this._relayUrl(code, 'guest'));
      this.ws = ws;
      let settled = false;

      ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg._r === 'open') {
          if (!settled) {
            settled = true;
            this.transport = 'relay';
            this._leftEmitted.delete('host');
            this._markSeen('host');
            this._startHeartbeat();
            this.handlers.onStatus('connected', code);
            resolve(code);
          }
          return;
        }
        if (msg._r === 'nohost') {
          if (!settled) { settled = true; reject(new Error('לא נמצא חדר עם הקוד הזה')); }
          return;
        }
        if (msg._r === 'full') {
          if (!settled) { settled = true; reject(new Error('החדר מלא')); }
          return;
        }
        if (msg._r === 'close') {
          if (this.ws === ws) {
            this._stopHeartbeat();
            this.transport = 'none';
            this._emitPeerLeaveOnce('host', 'host_closed');
          }
          return;
        }
        this._handleIncoming(msg, 'host');
      };
      ws.onerror = () => {
        if (!settled) { settled = true; reject(new Error('שגיאת חיבור לשרת')); }
      };
      ws.onclose = () => {
        if (this.ws !== ws) return;
        this._stopHeartbeat();
        this.transport = 'none';
        if (!settled) {
          settled = true;
          reject(new Error('החיבור לשרת נסגר'));
        } else {
          this._emitPeerLeaveOnce('host', 'close');
        }
      };
    });
  }

  _sendRaw(msg, targetGuestId = null) {
    if (this.transport === 'relay') {
      if (!this.ws || this.ws.readyState !== 1) return;
      const payload = targetGuestId ? { ...msg, _to: targetGuestId } : msg;
      this.ws.send(JSON.stringify(payload));
      return;
    }
    if (this.transport === 'peerjs') {
      if (this.role === 'guest') {
        if (this.hostConn && this.hostConn.open) this.hostConn.send(msg);
      } else if (this.role === 'host') {
        if (targetGuestId) {
          const c = this.conns.get(targetGuestId);
          if (c && c.open) c.send(msg);
        } else {
          for (const c of this.conns.values()) {
            if (c.open) c.send(msg);
          }
        }
      }
    }
  }

  // Send to host (if guest) or broadcast to all guests (if host)
  send(msg, targetGuestId = null) {
    this._sendRaw(msg, targetGuestId);
  }
}
