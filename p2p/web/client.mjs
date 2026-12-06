import {fetchRom, loadGame} from './game-core.mjs';
import {PeerRoom} from './peer-room.mjs';

const label = {
  name: 'Твоё имя', create: 'Создать комнату', 'room-code': 'Код комнаты', join: 'Войти',
  room: 'Комната', invite: 'Скопировать приглашение', leave: 'Выйти',
  retry: '\u041f\u043e\u0432\u0442\u043e\u0440\u0438\u0442\u044c \u0437\u0430\u0433\u0440\u0443\u0437\u043a\u0443', start: 'Начать матч', sound: 'Включить звук',
  muted: 'Звук включён', fullscreen: 'На весь экран',
  connection: 'Не удалось подключиться к серверу комнат.', direct: 'Прямое соединение не установлено.',
  entered: 'Когда все будут готовы, ведущий сможет начать матч.',
  loading: 'Загружаем игру…', badRom: 'Не удалось загрузить файл игры.',
  core: 'Не удалось запустить эмулятор.', copied: 'Ссылка скопирована.',
  missing: 'Комната не найдена. Проверь код.', started: 'Матч уже идёт.',
  full: 'Все места заняты.', busy: 'Сервер комнат занят. Попробуйте позже.',
  'host-left': 'Ведущий вышел из комнаты.', closed: 'Соединение с комнатой закрыто.',
  slow: 'Соединение слишком медленное.', desync: 'Матч остановлен: состояние игры разошлось.',
  lost: 'Матч остановлен: прервалась связь с ведущим.', match: 'Матч начался.',
  ready: 'Готов', joining: 'Подключение…', needsRom: 'Загружает игру', player: 'Игрок',
  seat: 'Твоё место', online: 'В комнате',
  reconnecting: 'Переподключаемся к комнате…',
  'resume-expired': 'Время на возвращение истекло. Войди в комнату заново.',
  'players-changed': 'Состав комнаты изменился. Дождись готовности игроков.'
};

const PORTS = 12;
const PACKET_SIZE = 4 + PORTS + 4;
const CHECK_INTERVAL = 120;
const INPUT_TTL = 700;
const RECONNECT_MS = 45000;
const SESSION_KEY = 'goal3-lobby-session-v1';
const $ = id => document.getElementById(id);
const signalUrl = document.querySelector('meta[name="goal3-signal"]').content;
const keys = {
  ArrowUp: 1, ArrowDown: 2, ArrowLeft: 4, ArrowRight: 8, KeyZ: 16, KeyX: 32,
  Enter: 64, NumpadEnter: 64, ShiftLeft: 128, ShiftRight: 128
};
let room, game, running = false, keyboard = 0, touch = 0, pad = 0;
let preparation;
let resumeSession, retryUntil = 0, retryTimer;
let startRequested = false;
let nextFrame = 0, nextAt = 0, received = [], lastPacket = 0, lastSent = -1;
const ready = new Set();
const connected = new Set();
const remote = new Map();
const masks = new Uint8Array(PORTS);
const edges = new Uint8Array(PORTS);
for (const element of document.querySelectorAll('[data-text]')) element.textContent = label[element.dataset.text];
$('code').value = new URLSearchParams(location.search).get('room') || '';
const status = key => { $('status').textContent = label[key] || key; };
const control = type => JSON.stringify({type});

function storeSession(value) {
  resumeSession = value;
  try {
    if (value) sessionStorage.setItem(SESSION_KEY, JSON.stringify(value));
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // The open tab can still retry if browser storage is unavailable.
  }
}

function updateReconnectTimers() {
  const now = performance.now();
  for (const timer of $('players').querySelectorAll('[data-reconnect-at]')) {
    const seconds = Math.max(0, Math.ceil((Number(timer.dataset.reconnectAt) - now) / 1000));
    timer.textContent = 'Связь потеряна · ' + seconds + ' с';
  }
}

function updateRoom() {
  if (!room?.room) return;
  const {players, code} = room.room;
  $('home').hidden = true;
  $('room').hidden = false;
  $('roomcode').textContent = code;
  $('seat').textContent = label.seat + ' ' + room.slot;
  $('start').hidden = !room.isHost;
  $('start').disabled = running || startRequested || !game ||
    players.some(player => player.reconnectAt !== undefined ||
      (player.id !== room.id && !ready.has(player.id)));
  $('players').replaceChildren(...players.map(player => {
    const item = document.createElement('div');
    item.className = 'seat' + (player.id === room.id ? ' mine' : '');
    const name = document.createElement('b');
    name.textContent = player.slot + '. ' + (player.name || label.player);
    const state = document.createElement('span');
    if (player.reconnectAt !== undefined) {
      item.classList.add('reconnecting');
      state.dataset.reconnectAt = player.reconnectAt;
    } else if (player.id === room.id) {
      state.textContent = label[game ? 'ready' : 'needsRom'];
    } else if (room.isHost) {
      state.textContent = label[ready.has(player.id) ? 'ready' : (connected.has(player.id) ? 'needsRom' : 'joining')];
    } else {
      state.textContent = label[player.id === room.host && !connected.has(player.id) ? 'joining' : 'online'];
    }
    item.append(name, state);
    return item;
  }));
  updateReconnectTimers();
}

function leave(message = '', keepSession = false) {
  clearTimeout(retryTimer);
  if (!keepSession) {
    retryUntil = 0;
    storeSession(null);
  }
  running = false;
  startRequested = false;
  preparation?.abort();
  preparation = null;
  room?.close();
  room = null;
  game?.dispose();
  game = null;
  keyboard = touch = pad = 0;
  nextFrame = nextAt = lastPacket = 0;
  lastSent = -1;
  received = [];
  connected.clear();
  ready.clear();
  remote.clear();
  masks.fill(0);
  edges.fill(0);
  $('retry').hidden = true;
  $('sound').textContent = label.sound;
  $('lobby').hidden = false;
  $('match').hidden = true;
  $('room').hidden = true;
  $('home').hidden = false;
  $('create').disabled = $('join').disabled = keepSession;
  status(message);
}

function reconnect() {
  if (!resumeSession) { leave('closed'); return; }
  retryUntil ||= performance.now() + RECONNECT_MS;
  const remaining = retryUntil - performance.now();
  if (remaining <= 0) { leave('resume-expired'); return; }
  leave('reconnecting', true);
  retryTimer = setTimeout(() => enter('resume'), Math.min(750, remaining));
}

function enter(type) {
  if (room) return;
  const restoring = type === 'resume';
  const remaining = restoring ? retryUntil - performance.now() : 10000;
  if (restoring && (!resumeSession || remaining <= 0)) { leave('resume-expired'); return; }
  $('create').disabled = $('join').disabled = true;
  status(restoring ? 'reconnecting' : 'joining');
  room = new PeerRoom(signalUrl, {
    room(message) {
      const firstUpdate = $('room').hidden;
      if (firstUpdate) {
        retryUntil = 0;
        const {code} = message;
        if (room.resumeToken) storeSession({code, token: room.resumeToken});
        $('code').value = code;
      }
      if (room.isHost && startRequested && message.locked) beginMatch();
      updateRoom();
      if (firstUpdate) void prepareGame();
    },
    peer(id, open, error) {
      if (open) {
        connected.add(id);
        if (!room.isHost && game) room.send(id, control('ready'));
      } else {
        connected.delete(id);
        ready.delete(id);
        remote.delete(id);
        if (error) status(error);
        if (!room.isHost && running) leave(error || 'lost');
      }
      updateRoom();
    },
    data: peerData,
    closed: () => { if (!running) reconnect(); },
    error: reason => {
      if (restoring && !room.room && (reason === 'connection' || reason === 'resume-active')) {
        reconnect();
      } else if (!room.room || reason === 'host-left') {
        leave(reason);
      } else {
        startRequested = false;
        updateRoom();
        status(reason);
      }
    }
  });
  const request = restoring ? {type, ...resumeSession} :
    {type, reconnect: true, name: $('name').value, code: $('code').value.trim().toUpperCase()};
  room.connect(request, Math.min(10000, remaining));
}

function beginMatch() {
  for (const id of connected) if (ready.has(id)) room.send(id, control('start'));
  start();
}

function start() {
  startRequested = false;
  storeSession(null);
  running = true;
  nextAt = performance.now();
  nextFrame = 0;
  lastPacket = nextAt;
  $('lobby').hidden = true;
  $('match').hidden = false;
  $('screen').focus();
  status('match');
}

function peerData(id, payload) {
  if (typeof payload === 'string') {
    let data;
    try { data = JSON.parse(payload); } catch { return; }
    if (!data) return;
    if (room.isHost && data.type === 'ready') {
      ready.add(id);
      updateRoom();
    } else if (game && !room.isHost && id === room.host && data.type === 'start' && !running) {
      start();
    }
    return;
  }
  if (!running || !(payload instanceof ArrayBuffer)) return;
  if (room.isHost && payload.byteLength === 1) {
    const mask = new Uint8Array(payload)[0];
    const player = room.room.players.find(player => player.id === id);
    if (player) {
      const previous = remote.get(id)?.mask || 0;
      edges[player.slot - 1] |= mask & ~previous;
      remote.set(id, {mask, at: performance.now()});
    }
  } else if (!room.isHost && id === room.host && payload.byteLength === PACKET_SIZE) {
    const index = new DataView(payload).getUint32(0, true);
    if (index !== nextFrame + received.length || received.length >= 90) {
      leave('desync');
      return;
    }
    received.push(payload);
    lastPacket = performance.now();
  }
}

function inputMask() { return keyboard | touch | pad; }
function setInput(source, value) {
  const before = inputMask();
  if (source === 'keyboard') keyboard = value;
  else if (source === 'touch') touch = value;
  else pad = value;
  if (running && room?.isHost) edges[0] |= inputMask() & ~before;
  sendInput();
}

function sendInput(force = false) {
  const mask = inputMask();
  if (!running || !room || room.isHost || (!force && mask === lastSent)) return;
  if (room.send(room.host, Uint8Array.of(mask))) lastSent = mask;
}

function pollPad() {
  const controller = document.hasFocus() && [...(navigator.getGamepads?.() || [])].find(Boolean);
  let mask = 0;
  if (running && controller) {
    const dpad = [[12, 1, 1, -1], [13, 2, 1, 1], [14, 4, 0, -1], [15, 8, 0, 1]];
    for (const [button, flag, axis, sign] of dpad) {
      if (controller.buttons[button]?.pressed || controller.axes[axis] * sign > 0.5) mask |= flag;
    }
    for (const [button, flag] of [[0, 16], [1, 32], [9, 64], [8, 128]]) {
      if (controller.buttons[button]?.pressed) mask |= flag;
    }
  }
  if (mask !== pad) setInput('pad', mask);
}

function hostFrame(now) {
  masks.fill(0);
  masks[0] = inputMask();
  for (const player of room.room.players) {
    const state = remote.get(player.id);
    if (state && now - state.at < INPUT_TTL) masks[player.slot - 1] = state.mask;
  }
  for (let i = 0; i < PORTS; i++) masks[i] |= edges[i];
  edges.fill(0);
  game.frame(masks);
  const data = new ArrayBuffer(PACKET_SIZE);
  const view = new DataView(data);
  view.setUint32(0, nextFrame, true);
  new Uint8Array(data, 4, PORTS).set(masks);
  if (nextFrame % CHECK_INTERVAL === 0) view.setUint32(4 + PORTS, game.hash(), true);
  nextFrame++;
  for (const id of connected) room.send(id, data);
}

function guestFrame() {
  const data = received.shift();
  game.frame(new Uint8Array(data, 4, PORTS));
  if (nextFrame % CHECK_INTERVAL === 0 &&
      new DataView(data).getUint32(4 + PORTS, true) !== game.hash()) {
    leave('desync');
    return;
  }
  nextFrame++;
}

function tick(now) {
  requestAnimationFrame(tick);
  if (!running || !game) return;
  pollPad();
  const ms = 1000 / game.fps;
  if (room.isHost) {
    if (now - nextAt > ms * 5) nextAt = now;
    for (let i = 0; i < 3 && now >= nextAt && running; i++, nextAt += ms) hostFrame(now);
  } else if (now - lastPacket > 5000) {
    leave('lost');
  } else if (received.length && now >= nextAt) {
    const count = Math.min(3, Math.max(1, received.length - 2));
    for (let i = 0; i < count && running; i++) guestFrame();
    nextAt = nextAt + ms < now - ms ? now : nextAt + ms;
  }
}

$('create').onclick = () => enter('create');
$('join-form').onsubmit = event => { event.preventDefault(); enter('join'); };
$('leave').onclick = () => {
  room?.signal({type: 'leave'});
  leave();
};
$('invite').onclick = async () => {
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set('room', room.room.code);
  try {
    await navigator.clipboard.writeText(url.href);
    status('copied');
  } catch {
    status(url.href);
  }
};
async function prepareGame() {
  if (game || preparation || !room?.room) return;
  const currentRoom = room;
  const transfer = new AbortController();
  preparation = transfer;
  $('retry').hidden = true;
  status('loading');
  try {
    const bytes = await fetchRom(signalUrl, currentRoom.romTicket, transfer.signal);
    const candidate = await loadGame(bytes, $('screen'));
    if (room !== currentRoom) { candidate.dispose(); return; }
    game = candidate;
    if (!room.isHost) room.send(room.host, control('ready'));
    status('entered');
    updateRoom();
  } catch (error) {
    if (room === currentRoom) {
      console.warn('Cartridge setup failed', error);
      status(error.message === 'core' ? 'core' : 'badRom');
      $('retry').hidden = false;
    }
  } finally {
    if (preparation === transfer) preparation = null;
  }
}
$('retry').onclick = () => void prepareGame();
$('start').onclick = () => {
  if (!room?.isHost || $('start').disabled) return;
  room.signal({type: 'lock', players: room.room.players.map(player => player.id)});
  if (room.resumeToken) {
    startRequested = true;
    updateRoom();
  } else {
    beginMatch();
  }
};
$('sound').onclick = async () => {
  await game?.sound();
  $('sound').textContent = label.muted;
};
$('fullscreen').onclick = () => $('match').requestFullscreen?.().catch(() => {});
for (const element of document.querySelectorAll('[data-bit]')) {
  const bit = Number(element.dataset.bit);
  element.onpointerdown = event => {
    if (!running) return;
    event.preventDefault();
    element.setPointerCapture(event.pointerId);
    setInput('touch', touch | bit);
  };
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    element.addEventListener(name, () => setInput('touch', touch & ~bit));
  }
}
window.addEventListener('keydown', event => {
  if (!running || !keys[event.code]) return;
  event.preventDefault();
  setInput('keyboard', keyboard | keys[event.code]);
});
window.addEventListener('keyup', event => {
  if (keys[event.code]) setInput('keyboard', keyboard & ~keys[event.code]);
});
window.addEventListener('blur', () => {
  keyboard = touch = pad = 0;
  sendInput(true);
});
window.addEventListener('pagehide', () => room?.close());
window.addEventListener('pageshow', event => {
  if (event.persisted && resumeSession && room?.closed) reconnect();
});
try {
  const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY));
  if (typeof saved?.code === 'string' && typeof saved.token === 'string' &&
      (!$('code').value || $('code').value === saved.code)) {
    resumeSession = saved;
    reconnect();
  }
} catch {
  // A fresh tab can join by code.
}
setInterval(() => sendInput(true), 120);
setInterval(updateReconnectTimers, 250);
requestAnimationFrame(tick);
