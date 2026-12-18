// Static file server for dist/ + multi-client WebSocket relay (/relay)
// Supports 1 host + up to 5 guests per 4-digit room code for local/CI multiplayer testing.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer } from 'ws';

const PORT = +process.argv[2] || 8080;
const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), 'dist');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wasm': 'application/wasm'
};

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, path.normalize(p));
  if (!f.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  fs.stat(f, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('not found'); }
    const ext = path.extname(f);
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': p.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'
    };
    res.writeHead(200, headers);
    fs.createReadStream(f).pipe(res);
  });
});

// room -> { host: { ws, pid } | null, guests: Map<pid, ws> }
const rooms = new Map();
const wss = new WebSocketServer({ server, path: '/relay', maxPayload: 128 * 1024 });

function send(ws, obj) {
  try { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); } catch {}
}

wss.on('connection', (ws, req) => {
  const q = new URL(req.url, 'http://x').searchParams;
  const room = String(q.get('room') || '').slice(0, 8);
  const role = q.get('role');
  const pid = String(q.get('pid') || Math.random().toString(36).slice(2, 10)).slice(0, 24);

  if (!/^\d{4}$/.test(room) || !['host', 'guest'].includes(role)) {
    return ws.close(1008, 'bad');
  }

  let r = rooms.get(room);
  if (role === 'host') {
    if (r && r.host) { send(ws, { _r: 'taken' }); return ws.close(); }
    r = { host: { ws, pid }, guests: new Map() };
    rooms.set(room, r);
    send(ws, { _r: 'hosting', pid });
  } else {
    if (!r || !r.host) { send(ws, { _r: 'nohost' }); return ws.close(); }
    if (r.guests.size >= 5) { send(ws, { _r: 'full' }); return ws.close(); }
    r.guests.set(pid, ws);
    send(ws, { _r: 'open', pid });
    send(r.host.ws, { _r: 'peer_open', pid });
  }

  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (role === 'host') {
      // Host can target specific guest via _to or broadcast to all guests
      const target = msg._to;
      if (target) {
        const g = r.guests.get(target);
        if (g) send(g, msg);
      } else {
        for (const g of r.guests.values()) send(g, msg);
      }
    } else {
      // Guest messages go to host with _from stamped
      msg._from = pid;
      if (r.host) send(r.host.ws, msg);
    }
  });

  ws.on('close', () => {
    if (!rooms.has(room)) return;
    if (role === 'host') {
      for (const g of r.guests.values()) send(g, { _r: 'close' });
      rooms.delete(room);
    } else {
      r.guests.delete(pid);
      if (r.host) send(r.host.ws, { _r: 'peer_close', pid });
    }
  });
});

setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 15000);

server.listen(PORT, '0.0.0.0', () => console.log(`serving ${ROOT} on :${PORT} (+ /relay)`));
