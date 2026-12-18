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
    this.handlers = { onMessage: () => {}, onPeerJoin: () => {}, onPeerLeave: () => {}, onStatus: () => {} };
  }

  setHandlers(h) {
    this.handlers = { ...this.handlers, ...h };
  }

  _useRelayFirst() {
    const q = new URLSearchParams(window.location.search);
    return RELAY_ALLOWED && (q.has('relay') || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
  }

  disconnect() {
    try { this.ws && this.ws.close(); } catch {}
    this.ws = null;
    for (const c of this.conns.values()) { try { c.close(); } catch {} }
    this.conns.clear();
    try { this.hostConn && this.hostConn.close(); } catch {}
    this.hostConn = null;
    try { this.peer && this.peer.destroy(); } catch {}
    this.peer = null;
    this.role = null;
    this.roomCode = null;
    this.transport = 'none';
  }

  async hostRoom(code) {
    this.disconnect();
    this.role = 'host';
    this.roomCode = code || String(Math.floor(1000 + Math.random() * 9000));
    if (this._useRelayFirst()) {
      return this._hostRelay(this.roomCode);
    }
    return this._hostPeerJS(this.roomCode);
  }

  async joinRoom(code) {
    this.disconnect();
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
        this.handlers.onStatus('hosting', code);
        resolve(code);
      });

      p.on('connection', (conn) => {
        const pid = conn.metadata?.pid || conn.peer;
        conn.on('open', () => {
          this.conns.set(pid, conn);
          this.handlers.onPeerJoin(pid);
        });
        conn.on('data', (data) => {
          this.handlers.onMessage(data, pid);
        });
        conn.on('close', () => {
          this.conns.delete(pid);
          this.handlers.onPeerLeave(pid);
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
          this.handlers.onStatus('connected', code);
          resolve(code);
        });
        conn.on('data', (data) => this.handlers.onMessage(data, 'host'));
        conn.on('close', () => this.handlers.onPeerLeave('host'));
        conn.on('error', () => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(new Error('לא הצלחנו לחבר בין המכשירים ישירות.'));
          }
        });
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
          this.handlers.onPeerJoin(msg.pid);
          return;
        }
        if (msg._r === 'peer_close') {
          this.handlers.onPeerLeave(msg.pid);
          return;
        }
        this.handlers.onMessage(msg, msg._from || 'guest');
      };
      ws.onerror = () => {
        if (!settled) { settled = true; reject(new Error('שגיאת חיבור לשרת')); }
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
          this.handlers.onPeerLeave('host');
          return;
        }
        this.handlers.onMessage(msg, 'host');
      };
      ws.onerror = () => {
        if (!settled) { settled = true; reject(new Error('שגיאת חיבור לשרת')); }
      };
    });
  }

  // Send to host (if guest) or broadcast to all guests (if host)
  send(msg, targetGuestId = null) {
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
}
