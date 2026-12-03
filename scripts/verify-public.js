'use strict';
const assert = require('node:assert/strict');
const {WebSocket} = require('ws');
const site = 'https://goal3.uplay2.ru';
const api = 'https://goal3-api.uplay2.ru';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function get(url) {
  let last;
  for (let attempt=0;attempt<8;attempt++) {
    try {
      const response=await fetch(url,{signal:AbortSignal.timeout(15000)});
      assert.equal(response.status,200, url+' must return HTTP 200');
      return response;
    } catch (error) { last=error; if(attempt<7)await pause(5000); }
  }
  throw last;
}
async function checkInput() {
  await new Promise((resolve,reject)=>{
    const host=new WebSocket(api.replace('https:','wss:'),{origin:site});
    let guest, finished=false;
    const timeout=setTimeout(()=>finish(new Error('Public input smoke timed out')),15000);
    function finish(error) {
      if(finished)return;
      finished=true;clearTimeout(timeout);
      host.close();guest?.close();
      if(error){host.terminate();guest?.terminate();reject(error);}else resolve();
    }
    host.on('error',finish);
    host.on('open',()=>host.send(JSON.stringify({type:'create'})));
    host.on('message',raw=>{
      const message=JSON.parse(raw);
      if(message.type==='created'){
        guest=new WebSocket(api.replace('https:','wss:'),{origin:site});
        guest.on('error',finish);
        guest.on('open',()=>guest.send(JSON.stringify({type:'join',code:message.code,name:'Deployment check',slot:12})));
        guest.on('message',raw=>{
          const event=JSON.parse(raw);
          if(event.type==='joined')host.send(JSON.stringify({type:'host-start'}));
          if(event.type==='started')guest.send(JSON.stringify({type:'input',buttons:{a:true}}));
          if(event.type==='error')finish(new Error(event.message));
        });
      }
      if(message.type==='input'&&message.slot===12&&message.buttons.a)finish();
      if(message.type==='error')finish(new Error(message.message));
    });
  });
}
(async()=>{
  assert.match(await (await get(site+'/')).text(),/GOAL 3 ONLINE/);
  assert.match(await (await get(site+'/config.js')).text(),/goal3-api\.uplay2\.ru/);
  await get(site+'/client.js');
  const health=await (await get(api+'/api/health')).json();
  assert.equal(health.ok,true);assert.equal(health.maxPlayers,12);
  await checkInput();
  console.log('Public checks passed: HTTPS page, browser scripts, API health, WSS guest slot 12 and input delivery.');
})().catch(error=>{console.error(error);process.exitCode=1;});
