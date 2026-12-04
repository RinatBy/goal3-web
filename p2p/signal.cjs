'use strict';
const {createServer} = require('node:http');
const {randomInt, randomUUID} = require('node:crypto');
const {WebSocketServer, WebSocket} = require('ws');

const CAPACITY = 12;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_LIMIT = 12;
const HEARTBEAT_MS = 15000;

function createSignalingServer({origins = ['https://goal3.uplay2.ru']} = {}) {
  const rooms = new Map();
  const allowedOrigins = new Set(origins);
  const http = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/health') {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
    res.end(JSON.stringify({ok: true, mode: 'signaling', capacity: CAPACITY, rooms: rooms.size}));
  });
  const wss = new WebSocketServer({noServer: true, perMessageDeflate: false, maxPayload: 16384});
  http.on('upgrade', (req, stream, head) => {
    if (req.url !== '/ws' || !allowedOrigins.has(req.headers.origin) || wss.clients.size >= 160) {
      stream.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, stream, head, ws => wss.emit('connection', ws));
  });

  function send(peer, message) {
    if (peer.ws.readyState !== WebSocket.OPEN) return;
    if (peer.ws.bufferedAmount > 65536) {
      peer.ws.terminate();
      return;
    }
    peer.ws.send(JSON.stringify(message));
  }

  function broadcast(room) {
    const players = [...room.peers.values()].map(({id, name, slot}) => ({id, name, slot}));
    players.sort((left, right) => left.slot - right.slot);
    for (const peer of room.peers.values()) {
      send(peer, {type: 'room', code: room.code, host: room.host.id, players, locked: room.locked});
    }
  }

  function newRoom(host) {
    let code;
    do {
      code = Array.from({length: 8}, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');
    } while (rooms.has(code));
    const room = {code, host, peers: new Map(), locked: false};
    rooms.set(code, room);
    return room;
  }

  function enter(peer, data) {
    if (data.type !== 'create' && data.type !== 'join') return;
    if (data.type === 'create' && rooms.size >= ROOM_LIMIT) {
      send(peer, {type: 'error', reason: 'busy'});
      return;
    }
    const code = typeof data.code === 'string' ? data.code.trim().toUpperCase() : '';
    const room = data.type === 'create' ? newRoom(peer) : rooms.get(code);
    if (!room) {
      send(peer, {type: 'error', reason: 'missing'});
      return;
    }
    if (room.locked) {
      send(peer, {type: 'error', reason: 'started'});
      return;
    }
    const used = new Set([...room.peers.values()].map(player => player.slot));
    const slot = Array.from({length: CAPACITY}, (_, index) => index + 1).find(n => !used.has(n));
    if (!slot) {
      send(peer, {type: 'error', reason: 'full'});
      return;
    }
    peer.slot = slot;
    peer.name = typeof data.name === 'string' ? data.name.trim().slice(0, 24) : '';
    peer.room = room;
    room.peers.set(peer.id, peer);
    send(peer, {type: 'joined', id: peer.id, code: room.code, slot, host: room.host.id});
    broadcast(room);
  }

  function forward(peer, data) {
    const room = peer.room;
    const target = room.peers.get(data.to);
    if (!target || target === peer || (target !== room.host && peer !== room.host)) return;
    const signal = data.signal;
    if (!signal || typeof signal !== 'object') return;
    if (signal.type === 'offer' || signal.type === 'answer') {
      const expected = peer === room.host ? 'offer' : 'answer';
      if (signal.type !== expected || typeof signal.sdp !== 'string' || signal.sdp.length > 12000) return;
      send(target, {type: 'signal', from: peer.id, signal: {type: expected, sdp: signal.sdp}});
    } else if (signal.type === 'candidate' && typeof signal.candidate === 'string' &&
               signal.candidate.length <= 2048) {
      const {candidate, sdpMid, sdpMLineIndex, usernameFragment} = signal;
      send(target, {type: 'signal', from: peer.id,
        signal: {type: 'candidate', candidate, sdpMid, sdpMLineIndex, usernameFragment}});
    }
  }

  wss.on('connection', ws => {
    const peer = {ws, id: randomUUID(), room: null, connectedAt: Date.now(), alive: true};
    let second = 0;
    let messages = 0;
    ws.on('pong', () => { peer.alive = true; });
    ws.on('error', () => ws.terminate());
    ws.on('message', (raw, binary) => {
      if (binary) { ws.close(1003, 'Signaling only'); return; }
      const now = Math.floor(Date.now() / 1000);
      if (second !== now) { second = now; messages = 0; }
      if (++messages > 80) { ws.close(1008, 'Rate limit'); return; }
      let data;
      try { data = JSON.parse(raw); } catch { return; }
      if (!data || typeof data !== 'object') return;
      if (!peer.room) enter(peer, data);
      else if (data.type === 'signal') forward(peer, data);
      else if (data.type === 'lock' && peer.room.host === peer) {
        peer.room.locked = true;
        broadcast(peer.room);
      }
    });
    ws.on('close', () => {
      const room = peer.room;
      if (!room) return;
      room.peers.delete(peer.id);
      if (room.host === peer) {
        rooms.delete(room.code);
        for (const guest of room.peers.values()) {
          send(guest, {type: 'closed', reason: 'host-left'});
          guest.ws.close(1000, 'Host left');
        }
      } else {
        broadcast(room);
      }
    });
    ws.peer = peer;
  });
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      const peer = ws.peer;
      if (!peer.alive || (!peer.room && Date.now() - peer.connectedAt > HEARTBEAT_MS)) {
        ws.terminate();
      } else {
        peer.alive = false;
        ws.ping();
      }
    }
  }, HEARTBEAT_MS).unref();

  function close() {
    clearInterval(heartbeat);
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    return new Promise(resolve => http.close(resolve));
  }
  return {http, close};
}

if (require.main === module) {
  const signal = createSignalingServer();
  signal.http.listen(8094, '127.0.0.1', () => console.log('Goal 3 signaling ready'));
  process.once('SIGTERM', () => signal.close().then(() => process.exit(0)));
}
module.exports = {createSignalingServer};
