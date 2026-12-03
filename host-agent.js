'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {WebSocketServer, WebSocket} = require('ws');
const {servePublic} = require('./server');
const {REMOTE_SLOTS, emptyInputs, sanitizeButtons} = require('./protocol');

function createHostAgent(options = {}) {
  const remoteOrigin = options.remoteOrigin || process.env.GOAL3_API_ORIGIN || 'https://goal3-api.uplay2.ru';
  const upstreamOrigin = options.upstreamOrigin || 'https://goal3.uplay2.ru';
  const inputFile = options.inputFile || path.join(__dirname, 'windows', 'input-state.json');
  let browser = null, upstream = null, isHost = false, started = false, receivedAt = 0, states = emptyInputs();
  let lastWriteError = '';
  function persist() {
    const value = {slots:states, connected:upstream?.readyState === WebSocket.OPEN && isHost && started && Date.now() - receivedAt < 2000, updatedAt:Date.now()};
    try {
      fs.mkdirSync(path.dirname(inputFile), {recursive:true});
      fs.writeFileSync(inputFile + '.tmp', JSON.stringify(value));
      fs.renameSync(inputFile + '.tmp', inputFile);
      lastWriteError = '';
    } catch (error) {
      // Windows can briefly lock the destination while the input bridge reads it.
      // Keep the latest in-memory state; the 100 ms heartbeat retries the write.
      if (lastWriteError !== error.message) console.error('Input state write failed:', error.message);
      lastWriteError = error.message;
    }
  }
  function reset() { states = emptyInputs(); started = false; persist(); }
  const server = http.createServer((req, res) => {
    const address = server.address();
    if (!['127.0.0.1','localhost'].some(host => req.headers.host === `${host}:${address.port}`)) { res.writeHead(403); return res.end('Forbidden'); }
    if (req.url === '/api/health') { res.writeHead(200, {'Content-Type':'application/json'}); return res.end(JSON.stringify({ok:true, mode:'local-host', remoteOrigin})); }
    servePublic(req, res);
  });
  const wss = new WebSocketServer({noServer:true, maxPayload:16384, perMessageDeflate:false});
  server.on('upgrade', (req, socket, head) => {
    const port = server.address().port;
    if (![`http://127.0.0.1:${port}`, `http://localhost:${port}`].includes(req.headers.origin) || browser) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return;
    }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
  });
  wss.on('connection', ws => {
    browser = ws; isHost = false; reset();
    const remote = new WebSocket(remoteOrigin.replace(/^http/, 'ws'), {origin:upstreamOrigin, maxPayload:16384});
    upstream = remote;
    const queue = [];
    remote.on('open', () => { for (const message of queue) remote.send(message); queue.length = 0; });
    ws.on('message', raw => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (!['create','host-start','host-stop','kick','signal'].includes(m?.type)) return;
      if (m.type === 'create') isHost = true;
      if (remote.readyState === WebSocket.OPEN) remote.send(raw);
      else if (remote.readyState === WebSocket.CONNECTING && queue.length < 16) queue.push(raw.toString());
    });
    remote.on('message', raw => {
      if (browser !== ws) return;
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      receivedAt = Date.now();
      if (isHost && m.type === 'input' && REMOTE_SLOTS.includes(m.slot)) { states[m.slot] = sanitizeButtons(m.buttons); persist(); }
      if (m.type === 'started') { started = true; persist(); }
      if (m.type === 'stopped' || m.type === 'host-left') reset();
      if (ws.readyState === WebSocket.OPEN) ws.send(raw.toString());
    });
    remote.on('error', () => { if (browser !== ws) return; reset(); if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({type:'error', message:'Нет связи с игровым сервером. Проверьте адрес и HTTPS.'})); });
    remote.on('close', () => { if (browser !== ws) return; reset(); if (ws.readyState === WebSocket.OPEN) ws.close(1011, 'Relay disconnected'); });
    ws.on('error', () => {});
    ws.on('close', () => { browser = null; isHost = false; remote.close(); reset(); });
  });
  const heartbeat = setInterval(() => { try { persist(); } catch(error) { console.error(error.message); } }, 100);
  persist();
  async function close() {
    clearInterval(heartbeat); reset(); browser?.terminate(); upstream?.terminate(); wss.close();
    await new Promise(resolve => server.close(resolve));
  }
  return {server, close};
}
if (require.main === module) {
  const agent = createHostAgent();
  agent.server.listen(Number(process.env.HOST_AGENT_PORT || 8088), '127.0.0.1', () => console.log(`Goal3 host: http://127.0.0.1:${agent.server.address().port}`));
  for (const signal of ['SIGINT','SIGTERM']) process.on(signal, () => agent.close().then(() => process.exit(0)));
}
module.exports = {createHostAgent};
