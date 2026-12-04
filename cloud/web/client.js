'use strict';
const $=id=>document.getElementById(id);
let socket, player, slot, room, lastMask=-1, gamepadMask=0, keyboardMask=0, touchMask=0, playing=false;
const keys={ArrowUp:0,ArrowDown:1,ArrowLeft:2,ArrowRight:3,KeyZ:4,KeyX:5,Enter:6,NumpadEnter:6,ShiftLeft:7,ShiftRight:7};
const base=new URL('./',location.href);
const apiBase=new URL(document.querySelector('meta[name="goal3-api"]')?.content||'./',base);
const wsUrl=path=>new URL(path,apiBase).href.replace(/^http/,'ws');
const status=text=>{$('status').textContent=text;};
for(let i=1;i<=12;i++){const o=document.createElement('option');o.value=i;o.textContent='\u0418\u0433\u0440\u043e\u043a '+i;$('slot').append(o);}
$('code').value=new URLSearchParams(location.search).get('room')||'';
function input(force=false){
 const mask=playing?(keyboardMask|touchMask|gamepadMask):0;
 if(socket?.readyState===WebSocket.OPEN&&(force||mask!==lastMask)){socket.send(JSON.stringify({type:'input',mask}));lastMask=mask;}
}
function release(){keyboardMask=touchMask=gamepadMask=0;input(true);}
function cleanup(){
 playing=false;release();player?.destroy();player=null;
 $('home').hidden=false;$('game').hidden=true;$('create').disabled=$('join').disabled=false;
}
function join(create){
 if(socket&&(socket.readyState===WebSocket.OPEN||socket.readyState===WebSocket.CONNECTING))return;
 $('create').disabled=$('join').disabled=true;
 status('\u041f\u043e\u0434\u043a\u043b\u044e\u0447\u0430\u0435\u043c\u0441\u044f \u043a \u0438\u0433\u0440\u0435\u2026');
 socket=new WebSocket(wsUrl('ws'));
 let closeReason='';
 const connection=socket;
 const timeout=setTimeout(()=>{closeReason='\u0421\u0435\u0440\u0432\u0435\u0440 \u043d\u0435 \u043e\u0442\u0432\u0435\u0442\u0438\u043b. \u041f\u043e\u043f\u0440\u043e\u0431\u0443\u0439\u0442\u0435 \u0435\u0449\u0451 \u0440\u0430\u0437.';connection.close();},10000);
 connection.addEventListener('open',()=>clearTimeout(timeout),{once:true});
 connection.addEventListener('close',()=>clearTimeout(timeout),{once:true});
 socket.onopen=()=>socket.send(JSON.stringify({type:create?'create':'join',name:$('name').value||'\u0418\u0433\u0440\u043e\u043a',code:$('code').value.trim().toUpperCase(),slot:create?0:Number($('slot').value)}));
 socket.onerror=()=>{closeReason=closeReason||'\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u043f\u043e\u0434\u043a\u043b\u044e\u0447\u0438\u0442\u044c\u0441\u044f \u043a \u0438\u0433\u0440\u043e\u0432\u043e\u043c\u0443 \u0441\u0435\u0440\u0432\u0435\u0440\u0443. \u041f\u0440\u043e\u0432\u0435\u0440\u044c\u0442\u0435 \u043f\u043e\u0434\u043a\u043b\u044e\u0447\u0435\u043d\u0438\u0435 \u0438 \u043f\u043e\u0432\u0442\u043e\u0440\u0438\u0442\u0435.';status(closeReason);};
 socket.onclose=()=>{if(socket!==connection)return;cleanup();status(closeReason||'\u0421\u043e\u0435\u0434\u0438\u043d\u0435\u043d\u0438\u0435 \u0437\u0430\u043a\u0440\u044b\u0442\u043e. \u041c\u043e\u0436\u043d\u043e \u0432\u043e\u0439\u0442\u0438 \u0441\u043d\u043e\u0432\u0430 \u043f\u043e \u043a\u043e\u0434\u0443 \u043a\u043e\u043c\u043d\u0430\u0442\u044b.');};
 socket.onmessage=event=>{
  const message=JSON.parse(event.data);
  if(message.type==='joined'){
   slot=message.slot;room=message.code;playing=true;
   $('roomcode').textContent=room;$('myseat').textContent='\u0412\u0430\u0448\u0435 \u043c\u0435\u0441\u0442\u043e: '+slot;
   $('home').hidden=true;$('game').hidden=false;$('screen').focus();
   let videoLogged=false,audioLogged=false;
   player=new JSMpeg.Player(wsUrl('stream')+'?token='+encodeURIComponent(message.token),{
    canvas:$('screen'),autoplay:true,audio:true,pauseWhenHidden:false,maxAudioLag:.15,
    onVideoDecode(){if(!videoLogged){videoLogged=true;console.info('Goal3 video decoded');status('\u0412\u044b \u0432 \u0438\u0433\u0440\u0435. \u0412\u0430\u0448\u0435 \u043c\u0435\u0441\u0442\u043e: '+slot);}},
    onAudioDecode(){if(!audioLogged){audioLogged=true;console.info('Goal3 audio decoded');}}
   });
   input(true);
  }else if(message.type==='room'){
   playing=message.state==='playing';
   if(!playing)status('\u0418\u0433\u0440\u0430 \u0437\u0430\u043f\u0443\u0441\u043a\u0430\u0435\u0442\u0441\u044f \u043d\u0430 \u0441\u0435\u0440\u0432\u0435\u0440\u0435\u2026');
   $('players').replaceChildren();
   for(let i=1;i<=12;i++){
    const p=message.players.find(p=>p.slot===i),card=document.createElement('div');
    card.className='seat'+(p?' occupied':'')+(i===slot?' mine':'');
    const label=document.createElement('b'),name=document.createElement('span');
    label.textContent='\u0418\u0433\u0440\u043e\u043a '+i;name.textContent=p?.name||'\u0421\u0432\u043e\u0431\u043e\u0434\u043d\u043e';card.append(label,name);$('players').append(card);
   }
  }else if(message.type==='error'||message.type==='closed'){
   const reasons={
    'The server is busy. Join the existing room or try again shortly.':'\u0421\u0435\u0440\u0432\u0435\u0440 \u0437\u0430\u043d\u044f\u0442. \u0412\u043e\u0439\u0434\u0438\u0442\u0435 \u043f\u043e \u043a\u043e\u0434\u0443 \u0438\u043b\u0438 \u043f\u043e\u0432\u0442\u043e\u0440\u0438\u0442\u0435 \u0447\u0435\u0440\u0435\u0437 10 \u0441\u0435\u043a\u0443\u043d\u0434.',
    'Room not found':'\u041a\u043e\u043c\u043d\u0430\u0442\u0430 \u043d\u0435 \u043d\u0430\u0439\u0434\u0435\u043d\u0430. \u041f\u0440\u043e\u0432\u0435\u0440\u044c\u0442\u0435 \u043a\u043e\u0434.',
    'This seat is occupied':'\u042d\u0442\u043e \u043c\u0435\u0441\u0442\u043e \u0437\u0430\u043d\u044f\u0442\u043e. \u0412\u044b\u0431\u0435\u0440\u0438\u0442\u0435 \u0434\u0440\u0443\u0433\u043e\u0435.'
   };
   closeReason=reasons[message.message]||message.message;status(closeReason);console.warn(closeReason);
  }
 };
}
$('create').onclick=()=>join(true);$('join').onclick=()=>join(false);
$('leave').onclick=()=>{release();socket?.close();};
$('copy').onclick=async()=>{const url=new URL(base);url.searchParams.set('room',room);try{await navigator.clipboard.writeText(url.href);status('\u0421\u0441\u044b\u043b\u043a\u0430 \u0441\u043a\u043e\u043f\u0438\u0440\u043e\u0432\u0430\u043d\u0430. \u041e\u0442\u043f\u0440\u0430\u0432\u044c\u0442\u0435 \u0435\u0451 \u0434\u0440\u0443\u0437\u044c\u044f\u043c.');}catch{status('\u041a\u043e\u0434 \u043a\u043e\u043c\u043d\u0430\u0442\u044b: '+room);}};
$('sound').onclick=()=>{
 if(!player)return;
 player.volume=1;
 if(player.audioOut?.unlock)player.audioOut.unlock(()=>{$('sound').textContent='\u0417\u0432\u0443\u043a \u0432\u043a\u043b\u044e\u0447\u0451\u043d';});
 else player.audioOut?.context?.resume();
 $('sound').textContent='\u0417\u0432\u0443\u043a \u0432\u043a\u043b\u044e\u0447\u0451\u043d';
};
$('fullscreen').onclick=()=>{$('game').requestFullscreen?.().catch(()=>{});};
for(const el of document.querySelectorAll('[data-b]')){
 const bit=1<<Number(el.dataset.b);
 el.onpointerdown=e=>{e.preventDefault();el.setPointerCapture(e.pointerId);touchMask|=bit;input();};
 for(const name of ['pointerup','pointercancel','lostpointercapture'])el.addEventListener(name,e=>{e.preventDefault();touchMask&=~bit;input();});
}
window.addEventListener('keydown',e=>{if(!playing||/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)||!(e.code in keys))return;e.preventDefault();keyboardMask|=1<<keys[e.code];input();});
window.addEventListener('keyup',e=>{if(!(e.code in keys))return;keyboardMask&=~(1<<keys[e.code]);input();});
window.addEventListener('blur',release);
document.addEventListener('visibilitychange',()=>{if(document.hidden)release();});
window.addEventListener('pagehide',()=>{release();socket?.close();});
setInterval(()=>input(true),200);
function poll(){
 let mask=0;const pad=Array.from(navigator.getGamepads?.()||[]).find(Boolean);
 if(pad&&playing&&!document.hidden&&document.hasFocus()){
  if(pad.axes[1]<-.5||pad.buttons[12]?.pressed)mask|=1;
  if(pad.axes[1]>.5||pad.buttons[13]?.pressed)mask|=2;
  if(pad.axes[0]<-.5||pad.buttons[14]?.pressed)mask|=4;
  if(pad.axes[0]>.5||pad.buttons[15]?.pressed)mask|=8;
  if(pad.buttons[0]?.pressed||pad.buttons[2]?.pressed)mask|=16;
  if(pad.buttons[1]?.pressed||pad.buttons[3]?.pressed)mask|=32;
  if(pad.buttons[9]?.pressed)mask|=64;if(pad.buttons[8]?.pressed)mask|=128;
 }
 if(mask!==gamepadMask){gamepadMask=mask;input();}
 requestAnimationFrame(poll);
}poll();
