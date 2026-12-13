'use strict';
const {createServer} = require('node:http');
const {createHash, randomBytes, randomInt, randomUUID} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {WebSocketServer, WebSocket} = require('ws');

const CAPACITY = 12;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_LIMIT = 12;
const HEARTBEAT_MS = 15000;
const RECONNECT_MS = 45000;
const UPDATE_REQUIRED = 'Обнови страницу игры (Ctrl+F5) и войди снова.';

function createSignalingServer({origins = ['https://goal3.uplay2.ru'], rom = null, sameOrigin = null,
  reconnectMs = RECONNECT_MS} = {}) {
  const rooms = new Map();
  const romTickets = new Map();
  const allowedOrigins = new Set(origins);
  const romVersion = rom ? createHash('sha256').update(rom).digest('hex') : null;
  const http = createServer((req, res) => {
    if (romVersion && req.url === '/rom/' + romVersion) {
      res.setHeader('Vary', 'Origin');
      res.setHeader('Cache-Control', 'no-store');
      const origin = req.headers.origin ?? sameOrigin;
      if (!allowedOrigins.has(origin)) { res.writeHead(403).end(); return; }
      res.setHeader('Access-Control-Allow-Origin', origin);
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {'Access-Control-Allow-Methods': 'GET',
          'Access-Control-Allow-Headers': 'Authorization', 'Access-Control-Max-Age': '600'}).end();
        return;
      }
      const authorization = req.headers.authorization || '';
      const peer = authorization.startsWith('Bearer ') && romTickets.get(authorization.slice(7));
      if (req.method !== 'GET' || !peer || peer.ws.readyState !== WebSocket.OPEN) {
        res.writeHead(403).end();
        return;
      }
      const now = Date.now();
      if (peer.lastRomFetch && now - peer.lastRomFetch < 1000) { res.writeHead(429).end(); return; }
      peer.lastRomFetch = now;
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': rom.length,
        'X-Content-Type-Options': 'nosniff'
      }).end(rom);
      return;
    }
    if (req.method !== 'GET' || req.url !== '/health') {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
    res.end(JSON.stringify({ok: true, mode: 'signaling', capacity: CAPACITY, rooms: rooms.size, romVersion,
      lobbyReconnectMs: reconnectMs, matchRecovery: true}));
  });
  let stopping = false;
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
    const now = Date.now();
    const players = [...room.peers.values()].map(({id, name, slot, reconnectUntil}) => ({
      id, name, slot, ...(reconnectUntil ? {reconnectMs: Math.max(0, reconnectUntil - now)} : {})
    }));
    players.sort((left, right) => left.slot - right.slot);
    for (const peer of room.peers.values()) {
      send(peer, {type: 'room', code: room.code, host: room.host.id, hostEpoch: room.hostEpoch, players, locked: room.locked,
        recoverable: room.locked, swapAllowed: canSwap(room), negotiatedChannels: !!room.hostTransferred});
    }
  }

  function newRoom(host) {
    let code;
    do {
      code = Array.from({length: 8}, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');
    } while (rooms.has(code));
    const room = {code, host, hostEpoch: 0, peers: new Map(), locked: false};
    rooms.set(code, room);
    return room;
  }

  function fillPrioritySlots(room) {
    if (room.locked) return;
    const members = [...room.peers.values()];
    if (!members.some(member => member.slot === 2)) {
      const next = members.filter(member => member.slot > 2 && member.slotSwap &&
        !member.reconnectUntil && member.ws.readyState === WebSocket.OPEN)
        .sort((left, right) => left.slot - right.slot)[0];
      if (next) { next.slot = 2; room.swapped = true; }
    }
  }

  function hasPrioritySlots(room) {
    const slots = new Set([...room.peers.values()].map(member => member.slot));
    return slots.has(1) && (slots.size === 1 || slots.has(2));
  }

  function remove(peer) {
    const room = peer.room;
    if (!room) return;
    clearTimeout(peer.reconnectTimer);
    romTickets.delete(peer.romTicket);
    room.peers.delete(peer.id);
    peer.room = null;
    if (room.host === peer) {
      rooms.delete(room.code);
      for (const guest of room.peers.values()) {
        clearTimeout(guest.reconnectTimer);
        romTickets.delete(guest.romTicket);
        guest.room = null;
        send(guest, {type: 'closed', reason: 'host-left'});
        guest.ws.close(1000, 'Host left');
      }
    } else {
      fillPrioritySlots(room);
      broadcast(room);
    }
  }

  function attach(peer, room, slot, name, resumeToken) {
    Object.assign(peer, {room, slot, name, resumeToken});
    room.peers.set(peer.id, peer);
    fillPrioritySlots(room);
    if (romVersion) {
      peer.romTicket = randomBytes(24).toString('base64url');
      romTickets.set(peer.romTicket, peer);
    }
    send(peer, {type: 'joined', id: peer.id, code: room.code, slot: peer.slot, host: room.host.id, hostEpoch: room.hostEpoch,
      romTicket: peer.romTicket, resumeToken});
    broadcast(room);
  }

  function resume(peer, data) {
    const room = typeof data.code === 'string' && rooms.get(data.code);
    if (!room) { send(peer, {type: 'error', reason: 'resume-expired'}); return; }
    const token = typeof data.token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(data.token) && data.token;
    const previous = token && [...room.peers.values()].find(member => member.resumeToken === token);
    if (!previous) { send(peer, {type: 'error', reason: 'resume-expired'}); return; }
    if ((room.swapped && !peer.slotSwap) || (room.hostTransferred && !peer.hostTransfer)) {
      send(peer, {type: 'error', reason: UPDATE_REQUIRED}); return;
    }
    if (!previous.reconnectUntil) { send(peer, {type: 'error', reason: 'resume-active'}); return; }
    if (previous.reconnectUntil <= Date.now()) {
      remove(previous);
      send(peer, {type: 'error', reason: 'resume-expired'});
      return;
    }
    clearTimeout(previous.reconnectTimer);
    room.peers.delete(previous.id);
    previous.room = null;
    if (room.host === previous) { room.host = peer; room.hostEpoch++; }
    attach(peer, room, previous.slot, previous.name, previous.resumeToken);
  }

  function enter(peer, data) {
    peer.slotSwap = data.slotSwap === true;
    peer.hostTransfer = data.hostTransfer === true;
    if (data.type === 'resume') { resume(peer, data); return; }
    if (data.type !== 'create' && data.type !== 'join') return;
    if (data.reconnect !== true || data.matchRecovery !== true) {
      send(peer, {type: 'error', reason: UPDATE_REQUIRED});
      return;
    }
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
    if ((room.swapped && !peer.slotSwap) || (room.hostTransferred && !peer.hostTransfer)) {
      send(peer, {type: 'error', reason: UPDATE_REQUIRED});
      return;
    }
    const used = new Set([...room.peers.values()].map(player => player.slot));
    const slot = Array.from({length: CAPACITY}, (_, index) => index + 1).find(n => !used.has(n));
    if (!slot) {
      send(peer, {type: 'error', reason: 'full'});
      return;
    }
    const name = typeof data.name === 'string' ? data.name.trim().slice(0, 24) : '';
    const resumeToken = randomBytes(32).toString('base64url');
    attach(peer, room, slot, name, resumeToken);
  }

  function canSwap(room) {
    return !room.locked && [...room.peers.values()].every(member => member.slotSwap && member.hostTransfer);
  }

  function swap(peer, data) {
    const room = peer.room;
    const from = room.peers.get(data.from);
    const targetSlot = data.toSlot;
    const to = [...room.peers.values()].find(member => member.slot === targetSlot);
    const empty = data.to === null;
    if (peer !== room.host || peer.slot !== 1 || !canSwap(room) || !from || from.slot <= 2 ||
        !Number.isInteger(targetSlot) || targetSlot < 1 || targetSlot > CAPACITY ||
        from.slot !== data.fromSlot || from.slot === targetSlot ||
        from.reconnectUntil || from.ws.readyState !== WebSocket.OPEN ||
        (empty ? !!to : (!to || to.id !== data.to || to.reconnectUntil || to.ws.readyState !== WebSocket.OPEN))) {
      send(peer, {type: 'swap-result', ok: false, reason: 'swap-unavailable'});
      return;
    }
    const previousSlot = from.slot;
    from.slot = targetSlot;
    if (to) to.slot = previousSlot;
    if (targetSlot === 1) {
      room.host = from;
      room.hostEpoch++;
      room.hostTransferred = true;
    }
    room.swapped = true;
    broadcast(room);
    send(peer, {type: 'swap-result', ok: true});
  }

  function forward(peer, data) {
    const room = peer.room;
    if (room.hostTransferred && data.hostEpoch !== room.hostEpoch) return;
    const attempt = Number.isSafeInteger(data.attempt) && data.attempt > 0 ? data.attempt : undefined;
    if (room.hostTransferred && attempt === undefined) return;
    const target = room.peers.get(data.to);
    if (!target || target.reconnectUntil || target === peer ||
        (target !== room.host && peer !== room.host)) return;
    const signal = data.signal;
    if (!signal || typeof signal !== 'object') return;
    if (signal.type === 'offer' || signal.type === 'answer') {
      const expected = peer === room.host ? 'offer' : 'answer';
      if (signal.type !== expected || typeof signal.sdp !== 'string' || signal.sdp.length > 12000) return;
      send(target, {type: 'signal', from: peer.id, hostEpoch: room.hostEpoch, attempt, signal: {type: expected, sdp: signal.sdp}});
    } else if (signal.type === 'candidate' && typeof signal.candidate === 'string' &&
               signal.candidate.length <= 2048) {
      const {candidate, sdpMid, sdpMLineIndex, usernameFragment} = signal;
      send(target, {type: 'signal', from: peer.id, hostEpoch: room.hostEpoch, attempt,
        signal: {type: 'candidate', candidate, sdpMid, sdpMLineIndex, usernameFragment}});
    }
  }

  function retryLink(peer, data) {
    const room = peer.room;
    if (!room.hostTransferred || room.locked || peer === room.host || peer.reconnectUntil || room.host.reconnectUntil ||
        data.hostEpoch !== room.hostEpoch || !Number.isSafeInteger(data.attempt) || data.attempt <= 0) return;
    send(room.host, {type:'link-retry', from:peer.id, hostEpoch:room.hostEpoch, attempt:data.attempt});
  }

  wss.on('connection', ws => {
    const peer = {ws, id: randomUUID(), room: null, connectedAt: Date.now(), alive: true};
    let second = 0;
    let messages = 0;
    ws.on('pong', () => { peer.alive = true; });
    ws.on('error', () => ws.terminate());
    ws.on('message', (raw, binary) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (binary) { ws.close(1003, 'Signaling only'); return; }
      const now = Math.floor(Date.now() / 1000);
      if (second !== now) { second = now; messages = 0; }
      if (++messages > 80) { ws.close(1008, 'Rate limit'); return; }
      let data;
      try { data = JSON.parse(raw); } catch { return; }
      if (!data || typeof data !== 'object') return;
      if (!peer.room) enter(peer, data);
      else if (data.type === 'signal') forward(peer, data);
      else if (data.type === 'link-retry') retryLink(peer, data);
      else if (data.type === 'swap') swap(peer, data);
      else if (data.type === 'leave') {
        remove(peer);
        ws.close(1000, 'Left room');
      } else if (data.type === 'lock' && peer.room.host === peer && !peer.room.locked) {
        const room = peer.room;
        const expected = new Set(Array.isArray(data.players) ? data.players : []);
        if (!hasPrioritySlots(room) || [...room.peers.values()].some(member => member.reconnectUntil) ||
            expected.size !== room.peers.size || [...room.peers.keys()].some(id => !expected.has(id))) {
          send(peer, {type: 'error', reason: 'players-changed'});
          return;
        }
        room.locked = true;
        broadcast(room);
      }
    });
    ws.on('close', () => {
      romTickets.delete(peer.romTicket);
      const room = peer.room;
      if (!room) return;
      if (stopping) { remove(peer); return; }
      peer.reconnectUntil = Date.now() + reconnectMs;
      peer.reconnectTimer = setTimeout(() => remove(peer), reconnectMs).unref();
      broadcast(room);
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
    stopping = true;
    clearInterval(heartbeat);
    for (const room of rooms.values()) {
      for (const peer of room.peers.values()) clearTimeout(peer.reconnectTimer);
    }
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    return new Promise(resolve => http.close(resolve));
  }
  return {http, close};
}

if (require.main === module) {
  const rom = process.env.GOAL3_ROM ? readFileSync(process.env.GOAL3_ROM) : null;
  const sameOrigin = process.env.GOAL3_SIGNAL_ORIGIN;
  const origins = sameOrigin ? [sameOrigin] : undefined;
  const signal = createSignalingServer({rom, origins, sameOrigin});
  const port = Number(process.env.GOAL3_SIGNAL_PORT ?? 8094);
  signal.http.listen(port, '127.0.0.1', () => console.log('Goal 3 signaling ready'));
  process.once('SIGTERM', () => signal.close().then(() => process.exit(0)));
}
module.exports = {createSignalingServer};
