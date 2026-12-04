'use strict';
// Run against a private test room with one real browser occupying seat 1.
// GOAL3_WS_MODULE may point to the existing relay's installed ws package.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const WebSocket = require(process.env.GOAL3_WS_MODULE || 'ws');
const [base, code, statePath] = process.argv.slice(2);
if (!base || !/^[A-Z2-9]{8}$/.test(code || '')) throw Error('Usage: smoke.cjs BASE_URL ROOM_CODE [PRIVATE_STATE_PATH]');
const origin = 'https://goal3-api.uplay2.ru';
const clients = [], streams = [];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const endpoint = path => new URL(path, base).href.replace(/^http/, 'ws');
async function join(slot) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(endpoint('ws'), {origin});
    const timeout = setTimeout(() => {ws.terminate();reject(Error('Join timed out'));}, 8000);
    clients.push(ws);
    ws.on('open', () => ws.send(JSON.stringify({type:'join', code, slot, name:'Protocol test '+slot})));
    ws.on('error', reject);
    ws.on('message', data => {
      const message = JSON.parse(data);
      if (message.type === 'joined') {clearTimeout(timeout);resolve({ws, ...message});}
      if (message.type === 'error') {clearTimeout(timeout);reject(Error(message.message));}
    });
  });
}
async function waitMask(expected) {
  if (!statePath) return;
  for (let i=0;i<60;i++) {
    const masks = fs.readFileSync(statePath, 'utf8').trim().split(/\s+/).map(Number);
    if (masks[11] === expected) return;
    await delay(25);
  }
  throw Error('Seat 12 input mask did not become '+expected);
}
(async () => {
  try {
    const players = [];
    for (let slot=2;slot<=12;slot++) {
      const player = await join(slot);
      assert.equal(player.slot, slot);players.push(player);
      const stream = new WebSocket(endpoint('stream')+'?token='+encodeURIComponent(player.token), {origin});
      const record = {ws:stream, bytes:0};streams.push(record);
      stream.on('message', data => {record.bytes += data.length;});
      stream.on('error', () => {});
    }
    await assert.rejects(join(0), /occupied|busy/i);
    const last = players.at(-1);
    last.ws.send(JSON.stringify({type:'input',mask:16}));
    await waitMask(16);
    await delay(1100);
    await waitMask(0);
    last.ws.send(JSON.stringify({type:'input',mask:16}));
    await waitMask(16);
    last.ws.close();
    await waitMask(0);
    await delay(1500);
    assert.ok(streams.slice(0,-1).every(record => record.bytes > 1024), 'Every connected seat must receive the shared stream');
    console.log(JSON.stringify({ok:true,seats:12,streamReceivers:11,minimumReceivedBytes:Math.min(...streams.slice(0,-1).map(s=>s.bytes)),staleRelease:statePath?true:'not-inspected',disconnectRelease:statePath?true:'not-inspected'}));
  } finally {
    for (const {ws} of streams) ws.close();
    for (const ws of clients) ws.close();
    setTimeout(() => {for(const {ws} of streams)ws.terminate();for(const ws of clients)ws.terminate();},1000).unref();
  }
})().catch(error => {console.error(error.message);process.exitCode=1;});
