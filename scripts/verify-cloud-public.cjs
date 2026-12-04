'use strict';
const assert=require('node:assert/strict');
const {WebSocket}=require('ws');
const site='https://goal3.uplay2.ru';
const api='https://goal3-api.uplay2.ru/cloud/';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function get(path,validate){
 let last;
 for(let attempt=0;attempt<8;attempt++){
  try{
   const response=await fetch(path,{signal:AbortSignal.timeout(12000),headers:{'Cache-Control':'no-cache'}});
   assert.equal(response.status,200,path+' must return HTTP 200');
   return await validate(response);
  }catch(error){last=error;if(attempt<7)await pause(5000);}
 }
 throw last;
}
async function checkControl(){
 await new Promise((resolve,reject)=>{
  const ws=new WebSocket(api.replace('https:','wss:')+'ws',{origin:site});
  let finished=false;
  const timeout=setTimeout(()=>finish(new Error('Direct cloud WebSocket timed out')),15000);
  function finish(error){
   if(finished)return;
   finished=true;clearTimeout(timeout);
   if(ws.readyState===WebSocket.OPEN)ws.close();else ws.terminate();
   if(error)reject(error);else resolve();
  }
  ws.on('error',finish);
  ws.on('open',()=>ws.send(JSON.stringify({type:'join',code:'00000000',name:'Pages check',slot:0})));
  ws.on('message',raw=>{
   try{const message=JSON.parse(raw);assert.equal(message.type,'error');assert.equal(message.message,'Room not found');finish();}
   catch(error){finish(error);}
  });
  ws.on('close',()=>{if(!finished)finish(new Error('Control closed before a response'));});
 });
}
(async()=>{
 await get(api+'api/health',async response=>{const health=await response.json();assert.equal(health.ok,true);assert.equal(health.maxPlayers,12);});
 await checkControl();
 if(!process.argv.includes('--api-only')){
  const html=await get(site+'/',async response=>{
   const text=await response.text();
   assert.match(text,/name="goal3-api" content="https:\/\/goal3-api\.uplay2\.ru\/cloud\/"/);
   assert.match(text,/src="client\.[a-f0-9]{12}\.js"/);
   return text;
  });
  const client=html.match(/src="(client\.[a-f0-9]{12}\.js)"/)[1];
  const decoder=html.match(/src="(jsmpeg\.min\.[a-f0-9]{12}\.js)"/)[1];
  await get(site+'/'+client,async response=>assert.match(await response.text(),/new URL\(path,apiBase\)/));
  await get(site+'/'+decoder,async response=>assert.match(await response.text(),/JSMpeg/));
 }
 console.log('Direct VDS health and browser-origin WebSocket passed. No room created and no game input sent.');
})().catch(error=>{console.error(error);process.exitCode=1;});
