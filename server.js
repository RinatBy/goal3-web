'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {WebSocketServer, WebSocket} = require('ws');
const {MAX_PLAYERS, REMOTE_SLOTS, emptyButtons, sanitizeButtons} = require('./protocol');

const PUBLIC = path.join(__dirname, 'public');
const MIME = {'.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.json':'application/json; charset=utf-8'};
function send(ws, value) { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(value)); }
function servePublic(req, res) {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); }
  catch { res.writeHead(400); return res.end('Bad request'); }
  if (pathname === '/') pathname = '/index.html';
  const file = path.resolve(PUBLIC, '.' + pathname);
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(file, (error, bytes) => {
    if (error) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {'Content-Type':MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer'});
    res.end(bytes);
  });
}
function createRelay(options = {}) {
  const rooms = new Map(), peers = new Map();
  const allowedOrigins = new Set(options.allowedOrigins || (process.env.ALLOWED_ORIGINS || 'https://goal3.uplay2.ru,https://rinatby.github.io,http://127.0.0.1:8088,http://localhost:8088').split(',').map(s => s.trim()));
  const inputTtl = options.inputTtl || 1500;
  const iceServers = [{urls:'stun:stun.l.google.com:19302'}];
  const turnUrls = (process.env.TURN_URLS || '').split(',').filter(Boolean);
  const server = http.createServer((req, res) => {
    const origin = req.headers.origin;
    if (origin && allowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (req.url === '/api/health') {
      res.writeHead(200, {'Content-Type':'application/json', 'Cache-Control':'no-store'});
      return res.end(JSON.stringify({ok:true, maxPlayers:MAX_PLAYERS, rooms:rooms.size}));
    }
    if (req.url === '/api/ice') {
      const entries = [...iceServers];
      if (turnUrls.length && process.env.TURN_SECRET) {
        // TURN credentials are issued only to visitors of the game frontend.
        if (!allowedOrigins.has(origin)) { res.writeHead(403); return res.end('Forbidden'); }
        const username = `${Math.floor(Date.now()/1000) + 3600}:goal3`;
        entries.push({urls:turnUrls, username, credential:crypto.createHmac('sha1', process.env.TURN_SECRET).update(username).digest('base64')});
      }
      res.writeHead(200, {'Content-Type':'application/json', 'Cache-Control':'no-store'});
      return res.end(JSON.stringify({iceServers:entries, turnConfigured:entries.length > 1}));
    }
    servePublic(req, res);
  });
  const wss = new WebSocketServer({noServer:true, maxPayload:16384, perMessageDeflate:false});
  server.on('upgrade', (req, socket, head) => {
    if (!allowedOrigins.has(req.headers.origin) || wss.clients.size >= 128) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return;
    }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
  });
  function snapshot(room) {
    return {type:'room', code:room.code, started:room.started, maxPlayers:MAX_PLAYERS,
      hostPlayer:{name:'Ведущий · геймпад', slot:1},
      players:[...room.players.values()].map(({id, name, slot}) => ({id, name, slot}))};
  }
  function broadcast(room, value) { send(room.host, value); for (const ws of room.players.keys()) send(ws, value); }
  function release(room, player) {
    player.buttons = emptyButtons(); player.lastInput = 0;
    send(room.host, {type:'input', slot:player.slot, buttons:player.buttons});
  }
  wss.on('connection', ws => {
    ws.id = crypto.randomBytes(8).toString('hex'); ws.alive = true;
    ws.windowStart = Date.now(); ws.messages = 0; ws.connectedAt = Date.now();
    peers.set(ws.id, ws);
    ws.on('error', () => {});
    ws.on('pong', () => { ws.alive = true; });
    ws.on('message', raw => {
      if (Date.now() - ws.windowStart >= 1000) { ws.windowStart = Date.now(); ws.messages = 0; }
      if (++ws.messages > 120) { ws.close(1008, 'Rate limit'); return; }
      let m;
      try { m = JSON.parse(raw); } catch { send(ws, {type:'error', message:'Некорректное сообщение'}); return; }
      if (!m || typeof m.type !== 'string') return;
      if (m.type === 'create') {
        if (ws.room) return;
        if (rooms.size >= 8) { send(ws, {type:'error', message:'Сервер занят. Попробуйте позже.'}); return; }
        let code;
        do { code = crypto.randomBytes(6).toString('hex').toUpperCase(); } while (rooms.has(code));
        const room = {code, host:ws, players:new Map(), started:false};
        rooms.set(code, room); ws.room = code; ws.role = 'host';
        send(ws, {type:'created', code}); send(ws, snapshot(room)); return;
      }
      if (m.type === 'join') {
        if (ws.room) return;
        const room = rooms.get(String(m.code || '').toUpperCase());
        if (!room) { send(ws, {type:'error', message:'Комната не найдена'}); return; }
        if (room.started) { send(ws, {type:'error', message:'Матч уже идёт. Ведущий может открыть вход.'}); return; }
        const used = new Set([...room.players.values()].map(p => p.slot));
        let slot = Number(m.slot);
        if (!Number.isInteger(slot) || (slot !== 0 && !REMOTE_SLOTS.includes(slot))) { send(ws, {type:'error', message:'Выберите слот 2–12'}); return; }
        if (!slot) slot = REMOTE_SLOTS.find(n => !used.has(n));
        if (!slot || used.has(slot)) { send(ws, {type:'error', message:'Место занято'}); return; }
        const name = String(m.name || 'Игрок').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0,20) || 'Игрок';
        room.players.set(ws, {id:ws.id, name, slot, buttons:emptyButtons(), lastInput:0});
        ws.room = room.code; ws.role = 'player';
        send(ws, {type:'joined', code:room.code, slot});
        send(room.host, {type:'peer-joined', id:ws.id, name, slot});
        broadcast(room, snapshot(room)); return;
      }
      const room = rooms.get(ws.room);
      if (!room) return;
      if (m.type === 'signal' && m.data && typeof m.data === 'object') {
        if (ws.role === 'host') {
          const target = peers.get(String(m.to));
          if (target?.room === room.code && target.role === 'player') send(target, {type:'signal', from:ws.id, data:m.data});
        } else send(room.host, {type:'signal', from:ws.id, data:m.data});
      } else if (m.type === 'input' && ws.role === 'player' && room.started) {
        const player = room.players.get(ws);
        player.buttons = sanitizeButtons(m.buttons); player.lastInput = Date.now();
        send(room.host, {type:'input', slot:player.slot, buttons:player.buttons});
      } else if (m.type === 'host-start' && ws.role === 'host') {
        room.started = true; broadcast(room, {type:'started'}); broadcast(room, snapshot(room));
      } else if (m.type === 'host-stop' && ws.role === 'host') {
        room.started = false;
        for (const player of room.players.values()) release(room, player);
        broadcast(room, {type:'stopped'}); broadcast(room, snapshot(room));
      } else if (m.type === 'kick' && ws.role === 'host') {
        const target = peers.get(String(m.id));
        if (target?.room === room.code && target.role === 'player') target.close(4001, 'Removed');
      }
    });
    ws.on('close', () => {
      peers.delete(ws.id);
      const room = rooms.get(ws.room);
      if (!room) return;
      if (ws.role === 'host') {
        rooms.delete(room.code);
        for (const player of room.players.keys()) { send(player, {type:'host-left'}); player.close(4002, 'Host left'); }
      } else {
        const player = room.players.get(ws);
        if (player) release(room, player);
        room.players.delete(ws); broadcast(room, snapshot(room));
      }
    });
  });
  const expiry = setInterval(() => {
    const now = Date.now();
    for (const room of rooms.values()) {
      send(room.host, {type:'host-heartbeat'});
      for (const player of room.players.values()) {
        if (player.lastInput && now - player.lastInput > inputTtl) release(room, player);
      }
    }
    for (const ws of wss.clients) if (!ws.room && now - ws.connectedAt > 10000) ws.close(1008, 'Join timeout');
  }, 250);
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) { if (!ws.alive) ws.terminate(); else { ws.alive = false; ws.ping(); } }
  }, 10000);
  function close() {
    clearInterval(expiry); clearInterval(heartbeat);
    for (const ws of wss.clients) ws.terminate();
    wss.close(); return new Promise(resolve => server.close(resolve));
  }
  return {server, close};
}
if (require.main === module) {
  const relay = createRelay();
  relay.server.listen(Number(process.env.PORT || 8091), process.env.HOST || '127.0.0.1', () => console.log(`Goal3 relay listening on ${relay.server.address().address}:${relay.server.address().port}`));
  for (const signal of ['SIGINT','SIGTERM']) process.on(signal, () => relay.close().then(() => process.exit(0)));
}
module.exports = {createRelay, servePublic};
