'use strict';
const $ = id => document.getElementById(id);
const config = window.GOAL3_CONFIG;
const localHost = ['127.0.0.1','localhost'].includes(location.hostname) && !new URLSearchParams(location.search).has('guest');
const apiOrigin = config.apiOrigin;
const socketUrl = localHost ? location.origin.replace(/^http/,'ws') : apiOrigin.replace(/^http/,'ws');
let ws, role, mySlot, shareStream, started = false, gamepadFrame;
let iceServers = [{urls:'stun:stun.l.google.com:19302'}];
const pcs = new Map(), pendingCandidates = new Map(), knownPlayers = new Map();
const buttonNames = ['up','down','left','right','a','b','start','select'];
const sources = {keyboard:{}, touch:{}, gamepad:{}};
let lastButtons = '';
const send = value => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(value)); };
const status = message => { $('status').textContent = message; };
function closePeer(id) { pcs.get(id)?.close(); pcs.delete(id); pendingCandidates.delete(id); }
function cleanup() {
  for (const id of pcs.keys()) closePeer(id);
  for (const track of shareStream?.getTracks() || []) track.stop();
  shareStream = null; started = false; clearInputs(); cancelAnimationFrame(gamepadFrame);
}
function clearInputs() { for (const source of Object.values(sources)) for (const key of buttonNames) source[key] = false; pushInput(true); }
function pushInput(force = false) {
  if (role !== 'player') return;
  const buttons = Object.fromEntries(buttonNames.map(key=>[key, started && Object.values(sources).some(source=>source[key]) ]));
  const serialized = JSON.stringify(buttons);
  if (force || serialized !== lastButtons) { lastButtons = serialized; send({type:'input',buttons}); }
}
function showLobby() { $('home').classList.add('hidden'); $('lobby').classList.remove('hidden'); $('controls').classList.toggle('hidden',role !== 'player'); }
async function connect() {
  if (ws?.readyState === WebSocket.OPEN) return;
  try {
    const response = await fetch(apiOrigin + '/api/ice', {cache:'no-store'});
    if (response.ok) { const result=await response.json(); iceServers=result.iceServers || iceServers; $('networkNote').textContent=result.turnConfigured ? '' : 'Если видео не появится через мобильную сеть, попробуйте Wi-Fi. TURN пока не настроен.'; }
  } catch { $('networkNote').textContent='Не удалось проверить сетевой сервис. Проверьте HTTPS и DNS.'; }
  await new Promise((resolve,reject) => {
    ws = new WebSocket(socketUrl);
    const timeout=setTimeout(()=>{ws.close();reject(Error('Сервер не ответил за 10 секунд'));},10000);
    ws.onopen=()=>{clearTimeout(timeout);resolve();};
    ws.onerror=()=>{clearTimeout(timeout);reject(Error('Не удалось подключиться к игровому серверу'));};
    ws.onclose=()=>{clearTimeout(timeout);cleanup();status('Связь с сервером потеряна. Обновите страницу для нового входа.');};
    ws.onmessage=event=>handle(JSON.parse(event.data)).catch(error=>{console.error(error);status(error.message);});
  });
}
function renderRoom(message) {
  started = message.started;
  $('players').replaceChildren();
  const bySlot = new Map(message.players.map(player=>[player.slot,player]));
  bySlot.set(1,message.hostPlayer);
  for (let slot=1;slot<=message.maxPlayers;slot++) {
    const player=bySlot.get(slot), card=document.createElement('div'), label=document.createElement('b'), name=document.createElement('span');
    card.className='player'+(player?' occupied':''); label.textContent=`Место ${slot}`; name.textContent=player?.name || 'Свободно'; card.append(label,name); $('players').append(card);
  }
  $('roomState').textContent=started?'Матч идёт':'Вход открыт';
  if (role === 'host') {
    const current=new Set(message.players.map(player=>player.id));
    for (const id of pcs.keys()) if (!current.has(id)) closePeer(id);
    knownPlayers.clear();
    for (const player of message.players) { knownPlayers.set(player.id,player); if (shareStream && !pcs.has(player.id)) makePeer(player.id).catch(error=>status(error.message)); }
  }
  if (!started) clearInputs();
}
async function handle(message) {
  if (message.type === 'created') {
    $('roomcode').textContent=message.code; showLobby(); $('hosttools').classList.remove('hidden');
    $('invite').value=`${config.inviteOrigin}/?room=${message.code}`;
    status('Пригласите игроков, включите трансляцию и разрешите управление.');
  } else if (message.type === 'joined') {
    mySlot=message.slot; $('roomcode').textContent=message.code; $('invite').value=`${config.inviteOrigin}/?room=${message.code}`; $('slotlabel').textContent=`Ваше место: ${mySlot}`; showLobby(); pollGamepad(); status('Вы подключены. Дождитесь трансляции и начала матча.');
  } else if (message.type === 'room') renderRoom(message);
  else if (message.type === 'error') { status(message.message); $('homeError').textContent=message.message; }
  else if (message.type === 'peer-joined' && role === 'host') { knownPlayers.set(message.id,message); if (shareStream) await makePeer(message.id); }
  else if (message.type === 'signal') await handleSignal(message);
  else if (message.type === 'started') { started=true; status('Управление включено. Ведущий: вернитесь в окно Mednafen.'); }
  else if (message.type === 'stopped') { started=false;clearInputs();status('Управление выключено. Вход в комнату открыт.'); }
  else if (message.type === 'host-left') { cleanup();status('Ведущий вышел. Комната закрыта.'); }
}
function makePC(id) {
  const pc=new RTCPeerConnection({iceServers}); pcs.set(id,pc);
  if (!pendingCandidates.has(id)) pendingCandidates.set(id,[]);
  pc.onicecandidate=event=>{if(event.candidate)send({type:'signal',to:id,data:{candidate:event.candidate}});};
  pc.onconnectionstatechange=()=>{if(pc.connectionState==='failed')status('Не удалось передать видео. Попробуйте другую сеть; возможно, потребуется TURN.');};
  return pc;
}
async function makePeer(id) {
  if (pcs.has(id) || !shareStream) return;
  const pc=makePC(id);
  for (const track of shareStream.getTracks()) {
    const sender=pc.addTrack(track,shareStream);
    if (track.kind==='video') {
      const parameters=sender.getParameters(); parameters.encodings=[{maxBitrate:2500000,maxFramerate:60}];
      sender.setParameters(parameters).catch(()=>{});
    }
  }
  await pc.setLocalDescription(await pc.createOffer()); send({type:'signal',to:id,data:{description:pc.localDescription}});
}
async function flush(id) {
  const pc=pcs.get(id); if(!pc?.remoteDescription)return;
  for (const candidate of pendingCandidates.get(id)||[]) await pc.addIceCandidate(candidate);
  pendingCandidates.set(id,[]);
}
async function handleSignal(message) {
  const id=message.from; let pc=pcs.get(id);
  if (message.data.candidate && !pc) { const pending=pendingCandidates.get(id)||[]; pending.push(message.data.candidate); pendingCandidates.set(id,pending); return; }
  if (!pc && role==='player') {
    pc=makePC(id);
    pc.ontrack=event=>{ $('screen').srcObject=event.streams[0]; $('screen').classList.remove('hidden'); $('sound').classList.remove('hidden'); $('screen').play().catch(()=>status('Нажмите «Включить видео и звук».')); };
  }
  if (!pc) return;
  if (message.data.description) {
    await pc.setRemoteDescription(message.data.description); await flush(id);
    if (role==='player') { await pc.setLocalDescription(await pc.createAnswer());send({type:'signal',data:{description:pc.localDescription}}); }
  }
  if (message.data.candidate) { if(pc.remoteDescription)await pc.addIceCandidate(message.data.candidate);else pendingCandidates.get(id).push(message.data.candidate); }
}
for (let slot=2;slot<=config.maxPlayers;slot++) { const option=document.createElement('option');option.value=slot;option.textContent=`Место ${slot}`;$('slot').append(option); }
$('create').onclick=async()=>{
  if(!localHost){$('homeError').textContent='Ведущий запускает START_LOCAL.bat на своём компьютере и создаёт комнату на открывшейся местной странице.';return;}
  try{role='host';await connect();send({type:'create'});}catch(error){$('homeError').textContent=error.message;}
};
$('join').onclick=async()=>{try{role='player';await connect();send({type:'join',code:$('code').value.toUpperCase().trim(),name:$('name').value||'Игрок',slot:Number($('slot').value)});}catch(error){$('homeError').textContent=error.message;}};
$('copy').onclick=async()=>{try{await navigator.clipboard.writeText($('invite').value);status('Ссылка скопирована');}catch{$('invite').select();status('Скопируйте выделенную ссылку');}};
$('share').onclick=async()=>{
  try{
    if(shareStream){for(const id of pcs.keys())closePeer(id);for(const track of shareStream.getTracks())track.stop();}
    shareStream=await navigator.mediaDevices.getDisplayMedia({video:{frameRate:{ideal:30,max:60}},audio:true});
    const currentStream=shareStream;
    $('screen').srcObject=shareStream;$('screen').muted=true;$('screen').classList.remove('hidden');
    shareStream.getVideoTracks()[0].addEventListener('ended',()=>{if(shareStream!==currentStream)return;for(const id of pcs.keys())closePeer(id);shareStream=null;send({type:'host-stop'});status('Трансляция остановлена');});
    for(const id of knownPlayers.keys())await makePeer(id);
    status('Трансляция включена. Разрешите управление и вернитесь в Mednafen.');
  }catch(error){status('Не удалось включить трансляцию: '+error.message);}
};
$('start').onclick=()=>send({type:'host-start'});
$('stop').onclick=()=>send({type:'host-stop'});
$('sound').onclick=()=>{$('screen').muted=false;$('screen').play().catch(error=>status(error.message));};
document.querySelectorAll('[data-b]').forEach(element=>{
  const key=element.dataset.b;
  element.addEventListener('pointerdown',event=>{event.preventDefault();element.setPointerCapture(event.pointerId);sources.touch[key]=true;pushInput();});
  const release=event=>{event.preventDefault();sources.touch[key]=false;pushInput();};
  for(const name of ['pointerup','pointercancel','lostpointercapture'])element.addEventListener(name,release);
});
const keyMap={ArrowUp:'up',ArrowDown:'down',ArrowLeft:'left',ArrowRight:'right',z:'a',x:'b',Enter:'start',Shift:'select'};
window.addEventListener('keydown',event=>{
  if(role!=='player'||event.repeat||event.target.closest('input,select,textarea,[contenteditable]'))return;
  const key=keyMap[event.key]||keyMap[event.key.toLowerCase()];if(key){event.preventDefault();sources.keyboard[key]=true;pushInput();}
});
window.addEventListener('keyup',event=>{const key=keyMap[event.key]||keyMap[event.key.toLowerCase()];if(key){sources.keyboard[key]=false;pushInput();}});
window.addEventListener('blur',clearInputs);
document.addEventListener('visibilitychange',()=>{if(document.hidden)clearInputs();});
window.addEventListener('pagehide',()=>{clearInputs();ws?.close();});
function pollGamepad(){
  if(role!=='player')return;
  const pad=[...(navigator.getGamepads?.()||[])].find(Boolean), keys=sources.gamepad;
  for(const key of buttonNames)keys[key]=false;
  if(pad&&!document.hidden){keys.up=pad.buttons[12]?.pressed||pad.axes[1]<-.5;keys.down=pad.buttons[13]?.pressed||pad.axes[1]>.5;keys.left=pad.buttons[14]?.pressed||pad.axes[0]<-.5;keys.right=pad.buttons[15]?.pressed||pad.axes[0]>.5;keys.a=pad.buttons[0]?.pressed;keys.b=pad.buttons[1]?.pressed;keys.select=pad.buttons[8]?.pressed;keys.start=pad.buttons[9]?.pressed;}
  pushInput();gamepadFrame=requestAnimationFrame(pollGamepad);
}
setInterval(()=>pushInput(true),250);
const requestedRoom=new URLSearchParams(location.search).get('room');if(requestedRoom)$('code').value=requestedRoom.toUpperCase().replace(/[^A-F0-9]/g,'').slice(0,12);
if(localHost){$('home').querySelector('details').open=true;$('home').querySelector('h2').textContent='Создать комнату';$('join').closest('.join').classList.add('hidden');}
