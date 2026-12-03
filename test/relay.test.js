'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {WebSocket} = require('ws');
const {createRelay} = require('../server');
const {createHostAgent} = require('../host-agent');
const origin = 'https://goal3.uplay2.ru';
const delay = ms => new Promise(resolve=>setTimeout(resolve,ms));
async function listen(server) { await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve)); return `http://127.0.0.1:${server.address().port}`; }
async function client(url, source = origin) {
  const ws = new WebSocket(url.replace(/^http/,'ws'),{origin:source});
  const messages=[]; ws.on('message',raw=>messages.push(JSON.parse(raw)));
  await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});
  return {ws,send:value=>ws.send(JSON.stringify(value)), async next(type, predicate=()=>true) {
    const deadline=Date.now()+2500;
    while(Date.now()<deadline) { const i=messages.findIndex(value=>value.type===type&&predicate(value)); if(i>=0)return messages.splice(i,1)[0]; await delay(5); }
    throw Error(`Missing message: ${type}`);
  }};
}
async function fixture(t, options) {
  const relay=createRelay(options), url=await listen(relay.server); t.after(()=>relay.close()); return {relay,url};
}
test('eleven guests get independent slots and input; stopped matches reject new inputs',async t=>{
  const {url}=await fixture(t); const host=await client(url);host.send({type:'create'});const {code}=await host.next('created');
  const guests=[];
  for(let slot=2;slot<=12;slot++){const player=await client(url);player.send({type:'join',code,slot,name:`Player ${slot}`});assert.equal((await player.next('joined')).slot,slot);guests.push(player);}
  const duplicate=await client(url);duplicate.send({type:'join',code,slot:12});assert.match((await duplicate.next('error')).message,/занято/);
  host.send({type:'host-start'});await host.next('started');
  for(let i=0;i<guests.length;i++){guests[i].send({type:'input',buttons:{a:true,b:'truthy',unexpected:true}});const state=await host.next('input',m=>m.slot===i+2&&m.buttons.a);assert.equal(state.buttons.b,false);assert.equal(Object.keys(state.buttons).length,8);}
  host.send({type:'host-stop'});await host.next('stopped');
  for(let slot=2;slot<=12;slot++){const cleared=await host.next('input',m=>m.slot===slot&&!m.buttons.a);assert.ok(Object.values(cleared.buttons).every(v=>v===false));}
});
test('room isolation prevents cross-room signaling and disconnect releases the player',async t=>{
  const {url}=await fixture(t);const host=await client(url), other=await client(url);host.send({type:'create'});other.send({type:'create'});const {code}=await host.next('created');const foreignCode=(await other.next('created')).code;assert.notEqual(code,foreignCode);
  const guest=await client(url);guest.send({type:'join',code,slot:2});await guest.next('joined');host.send({type:'host-start'});await host.next('started');guest.send({type:'input',buttons:{left:true}});await host.next('input',m=>m.buttons.left);guest.ws.close();assert.equal((await host.next('input',m=>m.slot===2)).buttons.left,false);
  const replacement=await client(url);host.send({type:'host-stop'});await host.next('stopped');replacement.send({type:'join',code,slot:2});assert.equal((await replacement.next('joined')).slot,2);
  host.ws.close();await replacement.next('host-left');
});
test('missing input heartbeat releases held buttons',async t=>{
  const {url}=await fixture(t,{inputTtl:100});const host=await client(url);host.send({type:'create'});const {code}=await host.next('created');const player=await client(url);player.send({type:'join',code,slot:2});await player.next('joined');host.send({type:'host-start'});await host.next('started');player.send({type:'input',buttons:{right:true}});await host.next('input',m=>m.buttons.right);assert.equal((await host.next('input',m=>!m.buttons.right)).buttons.right,false);
});
test('unapproved browser origins cannot open a WebSocket',async t=>{
  const {url}=await fixture(t);
  await assert.rejects(client(url,'https://unrelated.example'),/403/);
});
test('local host agent receives remote input and clears it after disconnect',async t=>{
  const {url}=await fixture(t);const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'goal3-agent-'));const inputFile=path.join(temporary,'inputs.json');
  const agent=createHostAgent({remoteOrigin:url,inputFile});const local=await listen(agent.server);t.after(async()=>{await agent.close();fs.rmSync(temporary,{recursive:true,force:true});});
  const host=await client(local,local);host.send({type:'create'});const {code}=await host.next('created');const player=await client(url);player.send({type:'join',code,slot:12});await player.next('joined');host.send({type:'host-start'});await host.next('started');player.send({type:'input',buttons:{b:true}});await host.next('input',m=>m.buttons.b);
  let state=JSON.parse(fs.readFileSync(inputFile));assert.equal(state.slots[12].b,true);assert.equal(state.connected,true);
  host.ws.close();await delay(60);state=JSON.parse(fs.readFileSync(inputFile));assert.equal(state.connected,false);assert.ok(Object.values(state.slots).every(buttons=>Object.values(buttons).every(v=>!v)));
  await assert.rejects(client(local,'https://unrelated.example'),/403/);
});
test('native binding table has 88 independent keys and no modifier keys',()=>{
  const table=require('../windows/bindings.json');const keys=Object.values(table).flatMap(Object.values);assert.equal(keys.length,88);assert.equal(new Set(keys.map(k=>k.sdl)).size,88);assert.equal(new Set(keys.map(k=>k.vk)).size,88);assert.ok(keys.every(k=>![16,17,18,91,92].includes(k.vk)));
});

test('a temporary Windows file lock does not disconnect the host or lose the latest input',async t=>{
  const {url}=await fixture(t);
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'goal3-lock-'));
  const inputFile=path.join(temporary,'inputs.json');
  const realRename=fs.renameSync;
  let failNext=false;
  fs.renameSync=(source,target)=>{
    if(target===inputFile&&failNext){failNext=false;const error=new Error('Temporary file sharing lock');error.code='EBUSY';throw error;}
    return realRename(source,target);
  };
  const agent=createHostAgent({remoteOrigin:url,inputFile});
  const local=await listen(agent.server);
  t.after(async()=>{fs.renameSync=realRename;await agent.close();fs.rmSync(temporary,{recursive:true,force:true});});
  const host=await client(local,local);
  host.send({type:'create'});
  const {code}=await host.next('created');
  const player=await client(url);
  player.send({type:'join',code,slot:2});
  await player.next('joined');
  host.send({type:'host-start'});await host.next('started');
  failNext=true;
  player.send({type:'input',buttons:{a:true}});
  await host.next('input',message=>message.buttons.a);
  const deadline=Date.now()+1500;
  let state;
  do {await delay(20);state=JSON.parse(fs.readFileSync(inputFile));}while(!state.slots[2].a&&Date.now()<deadline);
  assert.equal(failNext,false);
  assert.equal(state.slots[2].a,true);
  assert.equal(host.ws.readyState,WebSocket.OPEN);
});
