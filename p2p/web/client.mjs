import {fetchRom, loadGame} from './game-core.mjs';
import {PeerRoom} from './peer-room.mjs';
import {discardLatest, readLatest, saveLatest} from './checkpoint.mjs';
import {setupKeyboardSettings} from './keyboard-settings.mjs';

const label = {
  name: 'Твоё имя', create: 'Создать комнату', 'room-code': 'Код комнаты', join: 'Войти',
  room: 'Комната', invite: 'Скопировать приглашение', leave: 'Выйти',
  retry: '\u041f\u043e\u0432\u0442\u043e\u0440\u0438\u0442\u044c \u0437\u0430\u0433\u0440\u0443\u0437\u043a\u0443', start: 'Начать матч', sound: 'Включить звук',
  mute: 'Выключить звук', fullscreen: 'На весь экран', exitFullscreen: 'Выйти из полноэкранного режима',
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
  seat: 'Твоё место', online: 'В комнате', players: 'Игроки',
  playing: 'В игре', away: 'Отошёл', syncing: 'Синхронизация…', left: 'Вышел',
  reconnecting: 'Переподключаемся к комнате…',
  'resume-expired': 'Время на возвращение истекло. Войди в комнату заново.',
  'players-changed': 'Состав комнаты изменился. Дождись готовности игроков.',
  'swap-unavailable': 'Не удалось поменять игроков местами. Попробуй снова.',
  checkpoint: 'Не удалось восстановить матч из сохранения.',
  paused: 'Матч на паузе · восстановление связи',
  resumed: 'Матч продолжен.', catchingUp: 'Синхронизируем матч…'
};

const PORTS = 12;
const PACKET_SIZE = 4 + PORTS + 4;
const CHECK_INTERVAL = 120;
const INPUT_TTL = 700;
const RECONNECT_MS = 45000;
const FRAME_QUEUE_LIMIT = 90;
const GUEST_REPLAY_LIMIT = 60;
const STATE_TIMEOUT = 15000;
const SESSION_KEY = 'goal3-t343-lobby-session-v1';
const $ = id => document.getElementById(id);
const exitButton = $('leave');
const lobbyActions = exitButton.parentElement;
const matchHeader = document.querySelector('.masthead');
const signalUrl = document.querySelector('meta[name="goal3-signal"]').content;
const pressedKeys = new Set();
let room, game, running = false, keyboard = 0, touch = 0, pad = 0;
let preparation;
let resumeSession, retryUntil = 0, retryTimer;
let startRequested = false;
let swapPending = false, dragSource = null, dragTarget = null;
let recoverable = false, paused = false;
let checkpointAt = 0, pendingWrite;
let outgoingState, incomingState;
let guestResync = false, guestSync, guestSyncId = 0;
let syncId = 0;
let nextFrame = 0, nextAt = 0, received = [], lastPacket = 0, lastSent = -1;
const ready = new Set();
const connected = new Set();
const remote = new Map();
const awayGuests = new Map();
const matchPlayers = new Map();
const sentPresence = new Map();
let peerPresence = {};
let rosterView = '', playerNoticeTimer;
const masks = new Uint8Array(PORTS);
const edges = new Uint8Array(PORTS);
for (const element of document.querySelectorAll('[data-text]')) element.textContent = label[element.dataset.text];
$('code').value = new URLSearchParams(location.search).get('room') || '';
const status = key => { $('status').textContent = label[key] || key; };
const control = type => JSON.stringify({type});
const keySettings = setupKeyboardSettings({
  parent: () => running ? $('match') : document.querySelector('main'),
  onOpen: releaseLocalInput,
  onClose() {
    releaseLocalInput();
    if (running) $('screen').focus({preventScroll: true});
  }
});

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
  for (const timer of document.querySelectorAll('[data-reconnect-at]')) {
    const seconds = Math.max(0, Math.ceil((Number(timer.dataset.reconnectAt) - now) / 1000));
    const message = (timer.closest('#match-players') ? 'Переподключается' : 'Связь потеряна') + ' · ' + seconds + ' с';
    if (timer.textContent !== message) timer.textContent = message;
    const seat = timer.closest('.seat');
    if (seat) seat.title = seat.querySelector('b').textContent + ' — ' + message;
  }

  const notice = $('match-notice');
  notice.hidden = !running || !paused;
  if (notice.hidden) return;
  const waiting = room.room.players.filter(player => player.reconnectAt !== undefined);
  const text = waiting.map(player => {
    const seconds = Math.max(0, Math.ceil((player.reconnectAt - now) / 1000));
    return (player.name || label.player + ' ' + player.slot) + ' · ' + seconds + ' с';
  });
  const message = text.length ? 'Связь потеряна — ' + text.join(', ') : label.paused;
  if (notice.textContent !== message) notice.textContent = message;
}

function updateRoom() {
  if (!room?.room) return;
  const {players, code} = room.room;
  $('home').hidden = true;
  $('room').hidden = false;
  $('roomcode').textContent = code;
  $('seat').textContent = label.seat + ' ' + room.slot;
  $('start').hidden = !room.isHost;
  $('start').disabled = running || startRequested || swapPending || !game ||
    !players.some(player => player.slot === 1) ||
    (players.length > 1 && !players.some(player => player.slot === 2)) ||
    players.some(player => player.reconnectAt !== undefined ||
      (player.id !== room.id && !ready.has(player.id)));
  renderLobbyPlayers(players);
  updateReconnectTimers();
}

function renderLobbyPlayers(players) {
  clearLobbyDrag();
  const bySlot = new Map(players.map(player => [player.slot, player]));
  for (const team of [1, 2]) {
    const seats = [];
    for (let slot = team; slot <= PORTS; slot += 2) {
      const player = bySlot.get(slot);
      const item = document.createElement('div');
      item.className = 'seat';
      item.dataset.slot = slot;
      if (slot <= 2) item.classList.add('priority-seat');
      const name = document.createElement('b');
      name.textContent = player ? slot + '. ' + (player.name || label.player) : slot + '.';
      item.append(name);
      if (slot <= 2 || slot > PORTS - 2) {
        const role = document.createElement('span');
        role.className = 'seat-role';
        role.textContent = slot === 1 ? 'Ведущий' : slot === 2 ? 'Выбор команды' : 'Вратарь';
        if (slot === 1) role.title = 'Ведущий: управление игрой и выбор команды';
        item.append(role);
      }
      const state = document.createElement('span');
      state.className = 'seat-state';
      let key = 'empty';
      if (player) {
        item.classList.add('occupied');
        item.dataset.player = player.id;
        item.draggable = slot > 2 && canSwapSeats() && player.reconnectAt === undefined;
        if (player.id === room.id) item.classList.add('mine');
        if (player.reconnectAt !== undefined) {
          key = 'reconnecting';
          item.classList.add('reconnecting');
          state.dataset.reconnectAt = player.reconnectAt;
        } else if (player.id === room.id) {
          key = game ? 'ready' : 'needsRom';
        } else if (room.isHost) {
          key = ready.has(player.id) ? 'ready' : (connected.has(player.id) ? 'needsRom' : 'joining');
        } else {
          key = player.id === room.host && !connected.has(player.id) ? 'joining' : 'online';
        }
      }
      item.dataset.state = key;
      state.textContent = key === 'empty' ? 'Свободно' : label[key];
      item.title = name.textContent + ' — ' + state.textContent;
      item.append(state);
      seats.push(item);
    }
    $('team-' + team).replaceChildren(...seats);
  }
}

function canSwapSeats() {
  return !!room?.isHost && room.slot === 1 && room.canSignal && room.room?.swapAllowed === true &&
    !room.room.locked && !running && !startRequested && !swapPending;
}

function setDragTarget(card) {
  if (dragTarget === card) return;
  dragTarget?.classList.remove('drop-target');
  dragTarget = card;
  dragTarget?.classList.add('drop-target');
}

function clearLobbyDrag() {
  dragSource?.card.classList.remove('dragging');
  dragSource = null;
  setDragTarget(null);
}

function setupLobbyDrag() {
  const roster = $('players');
  const cardAt = event => event.target.closest('.seat[data-slot]');
  const targetAt = event => {
    const card = cardAt(event);
    return dragSource && canSwapSeats() && card && Number(card.dataset.slot) !== dragSource.slot &&
      (card.dataset.state === 'empty' || (card.dataset.player && card.dataset.state !== 'reconnecting')) ? card : null;
  };
  roster.addEventListener('dragstart', event => {
    const card = cardAt(event);
    if (!canSwapSeats() || !card?.draggable) { event.preventDefault(); return; }
    clearLobbyDrag();
    dragSource = {card, id: card.dataset.player, slot: Number(card.dataset.slot)};
    card.classList.add('dragging');
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', 'goal3-seat');
  });
  roster.addEventListener('dragover', event => {
    const card = targetAt(event);
    setDragTarget(card);
    if (card) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
    }
  });
  roster.addEventListener('dragleave', event => {
    if (dragTarget && !dragTarget.contains(event.relatedTarget)) setDragTarget(null);
  });
  roster.addEventListener('drop', event => {
    const card = targetAt(event);
    if (dragSource) event.preventDefault();
    if (!card) { clearLobbyDrag(); return; }
    const request = {type: 'swap', from: dragSource.id, to: card.dataset.player || null,
      fromSlot: dragSource.slot, toSlot: Number(card.dataset.slot)};
    clearLobbyDrag();
    swapPending = true;
    room.signal(request);
    updateRoom();
  });
  roster.addEventListener('dragend', clearLobbyDrag);
}

setupLobbyDrag();

function presentPlayers() {
  const presence = {};
  if (document.hidden) presence[room.id] = 'away';
  for (const [id, guest] of awayGuests) presence[id] = guest.request ? 'syncing' : 'away';
  const message = JSON.stringify({type: 'presence', players: presence});
  for (const id of connected) {
    if (sentPresence.get(id) !== message && room.send(id, message, true)) sentPresence.set(id, message);
  }
  return presence;
}

function refreshMatchPlayers() {
  if (!running || !room?.room) return;
  const {players} = room.room;
  const presence = room.isHost ? presentPlayers() : peerPresence;
  const active = new Map(players.map(player => [player.slot, player]));
  const departed = [...matchPlayers.values()].filter(player => !player.left && !active.has(player.slot));
  for (const player of departed) matchPlayers.set(player.slot, {...player, left: true});
  for (const [slot, player] of active) matchPlayers.set(slot, player);

  if (departed.length) {
    const notice = $('player-notice');
    notice.textContent = departed.map(({name, slot}) => name || label.player + ' ' + slot).join(', ') +
      (departed.length === 1 ? ' вышел из игры' : ' вышли из игры');
    notice.hidden = false;
    clearTimeout(playerNoticeTimer);
    playerNoticeTimer = setTimeout(() => { notice.hidden = true; }, 7000);
  }

  const rows = [...matchPlayers.values()].sort((a, b) => a.slot - b.slot).map(player => {
    const mine = player.id === room.id;
    let state = 'playing';
    if (player.left) state = 'left';
    else if (player.reconnectAt !== undefined) state = 'reconnecting';
    else if (mine && !room.isHost && guestSync) state = document.hidden ? 'away' : 'syncing';
    else state = presence[player.id] || state;
    return {name: player.slot + '. ' + (player.name || label.player), mine, state, reconnectAt: player.reconnectAt};
  });
  const view = JSON.stringify(rows);
  if (view === rosterView) return;
  rosterView = view;
  $('match-players').replaceChildren(...rows.map(({name, mine, state, reconnectAt}) => {
    const item = document.createElement('li');
    item.className = state + (mine ? ' mine' : '');
    const playerName = document.createElement('b');
    playerName.textContent = name;
    playerName.title = name;
    const caption = document.createElement('span');
    if (state === 'reconnecting') caption.dataset.reconnectAt = reconnectAt;
    else caption.textContent = label[state];
    item.append(playerName, caption);
    return item;
  }));
}

function leave(message = '', keepSession = false) {
  keySettings.close();
  clearTimeout(retryTimer);
  if (!keepSession) {
    retryUntil = 0;
    if (resumeSession?.token) void discardLatest(resumeSession.token).catch(() => {});
    storeSession(null);
    matchPlayers.clear();
  }
  sentPresence.clear();
  peerPresence = {};
  rosterView = '';
  clearTimeout(playerNoticeTimer);
  $('player-notice').hidden = true;
  cancelSync();
  incomingState = guestSync = null;
  guestResync = false;
  awayGuests.clear();
  pendingWrite = null;
  checkpointAt = 0;
  recoverable = paused = false;
  $('match-notice').hidden = true;
  running = false;
  startRequested = false;
  swapPending = false;
  clearLobbyDrag();
  preparation?.abort();
  preparation = null;
  room?.close();
  room = null;
  game?.dispose();
  game = null;
  clearLocalInput();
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
  $('sound').disabled = false;
  $('lobby').hidden = false;
  $('match').hidden = true;
  lobbyActions.append(exitButton);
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
      if (restoring && firstUpdate && message.locked && message.recoverable) start(true, true);
      if (recoverable && message.players.some(player => player.reconnectAt !== undefined)) pauseMatch();
      updateRoom();
      if (firstUpdate) void prepareGame();
      else synchronize();
    },
    swap(result) {
      if (!swapPending) return;
      swapPending = false;
      updateRoom();
      status(result.ok ? (game ? 'entered' : 'loading') : 'swap-unavailable');
    },
    peer(id, open, error) {
      if (open) {
        connected.add(id);
        if (!room.isHost) {
          if (game) room.send(id, control('ready'));
          if (document.hidden) updateGuestVisibility();
        }
      } else {
        connected.delete(id);
        ready.delete(id);
        remote.delete(id);
        awayGuests.delete(id);
        sentPresence.delete(id);
        if (!room.isHost) peerPresence = {};
        if (error) status(error);
        if (recoverable && running) {
          cancelSync();
          incomingState = null;
          pauseMatch();
          const host = room.room?.players.find(player => player.id === room.host);
          if (!room.canSignal || (!room.isHost && id === room.host && host?.reconnectAt === undefined)) {
            reconnect();
            return;
          }
        } else if (!room.isHost && running) {
          leave(error || 'lost');
        }
      }
      updateRoom();
    },
    data: peerData,
    closed: () => { if (!running || (recoverable && paused)) reconnect(); },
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
  const request = restoring ? {type, ...resumeSession, slotSwap: true, hostTransfer: true} :
    {type, reconnect: true, matchRecovery: true, slotSwap: true, hostTransfer: true, name: $('name').value,
      code: $('code').value.trim().toUpperCase()};
  room.connect(request, Math.min(10000, remaining));
}

function beginMatch() {
  const matchRecovery = !!room.room.recoverable;
  const startMessage = JSON.stringify({type: 'start', matchRecovery, guestResync: true});
  start(matchRecovery);
  if (recoverable) checkpoint(performance.now());
  for (const id of connected) if (ready.has(id)) room.send(id, startMessage);
}

function start(matchRecovery, restoring = false) {
  startRequested = false;
  recoverable = !!matchRecovery && !!resumeSession;
  if (!recoverable) storeSession(null);
  running = true;
  paused = restoring;
  checkpointAt = 0;
  nextAt = performance.now();
  nextFrame = 0;
  lastPacket = nextAt;
  $('lobby').hidden = true;
  $('match').hidden = false;
  matchHeader.append(exitButton);
  refreshMatchPlayers();
  updateReconnectTimers();
  $('screen').focus();
  status(restoring ? 'paused' : 'match');
}

function checkpoint(now) {
  if (!recoverable || pendingWrite || now < checkpointAt || !resumeSession) return;
  checkpointAt = now + 1000;
  try {
    const operation = saveLatest(resumeSession.token, {
      frame: nextFrame, hash: game.hash(), bytes: game.snapshot()
    });
    pendingWrite = operation;
    void operation.catch(error => console.warn('Match checkpoint write failed', error)).finally(() => {
      if (pendingWrite === operation) pendingWrite = null;
    });
  } catch (error) {
    console.warn('Match checkpoint capture failed', error);
  }
}

function cancelSync() {
  if (outgoingState) clearTimeout(outgoingState.timer);
  outgoingState = null;
}

function pauseMatch() {
  if (paused) return;
  paused = true;
  received = [];
  clearLocalInput();
  lastSent = -1;
  remote.clear();
  edges.fill(0);
  status('paused');
  updateReconnectTimers();
  if (room.isHost) {
    for (const guest of awayGuests.values()) guest.frames = null;
    for (const id of connected) room.send(id, control('pause'));
  }
}

function resumeMatch() {
  paused = false;
  nextAt = lastPacket = performance.now();
  status('resumed');
  updateReconnectTimers();
  if (room.isHost) {
    for (const [id, guest] of awayGuests) void synchronizeGuest(id, guest);
  }
}

function finishSync(round) {
  if (outgoingState !== round || round.pending.size) return;
  const message = JSON.stringify({type: 'play', sync: round.id});
  for (const id of round.players) {
    if (!room.send(id, message) || outgoingState !== round) {
      room.drop(id, 'direct');
      return;
    }
  }
  cancelSync();
  resumeMatch();
}

function synchronize() {
  if (!recoverable || !running || !paused || !room?.isHost || !game || outgoingState ||
      room.room.players.some(player => player.reconnectAt !== undefined)) return;
  const players = room.room.players.map(player => player.id)
    .filter(id => id !== room.id && !awayGuests.has(id));
  if (players.some(id => !ready.has(id) || !connected.has(id))) return;
  if (!players.length) { resumeMatch(); return; }
  let bytes;
  try { bytes = game.snapshot(); } catch { leave('checkpoint'); return; }
  const link = room;
  const round = {id: ++syncId, players, pending: new Set(players)};
  const current = () => outgoingState === round && room === link;
  outgoingState = round;
  const header = JSON.stringify({type: 'state', sync: round.id, frame: nextFrame, size: bytes.length,
    hash: game.hash(), guestResync: true});
  round.timer = setTimeout(() => {
    if (!current()) return;
    cancelSync();
    for (const id of round.pending) link.drop(id, 'direct');
  }, STATE_TIMEOUT);
  for (const id of players) {
    if (!current()) break;
    if (!link.send(id, header)) { link.drop(id, 'direct'); continue; }
    const includePlayer = () => current() && round.players.includes(id);
    void link.sendState(id, bytes, includePlayer).then(sent => {
      if (includePlayer() && !sent) link.drop(id, 'direct');
    });
  }
}

function updateGuestPresence(id, request = 0) {
  if (!connected.has(id) || (running && !recoverable)) return;
  const guest = {request, frames: null};
  awayGuests.set(id, guest);
  if (!running) return;
  remote.delete(id);
  const player = room.room.players.find(player => player.id === id);
  if (player) edges[player.slot - 1] = 0;

  const round = outgoingState;
  if (round?.players.includes(id)) {
    round.players = round.players.filter(playerId => playerId !== id);
    round.pending.delete(id);
    finishSync(round);
  }
  void synchronizeGuest(id, guest);
}

function failGuestSync(id, guest) {
  guest.frames = null;
  room.send(id, JSON.stringify({type: 'catchup-failed', request: guest.request}));
}

async function synchronizeGuest(id, guest) {
  if (paused || !game || !guest.request || guest.frames || awayGuests.get(id) !== guest) return;
  const link = room;
  const frames = [];
  guest.frames = frames;
  const current = () => room === link && awayGuests.get(id) === guest && guest.frames === frames;
  const sync = ++syncId;
  let bytes;
  try { bytes = game.snapshot(); } catch { failGuestSync(id, guest); return; }
  const header = JSON.stringify({type: 'state', sync, request: guest.request,
    frame: nextFrame, size: bytes.length, hash: game.hash()});
  const sent = link.send(id, header) && await link.sendState(id, bytes, current);
  if (!current()) return;
  if (!sent) { failGuestSync(id, guest); return; }
  // The ordered channel delivers the snapshot, its replay, then live frames.
  if (!link.send(id, JSON.stringify({type: 'play', sync}))) return;
  for (const frame of frames) if (!link.send(id, frame)) return;
  awayGuests.delete(id);
}

function clearGuestInput() {
  clearLocalInput();
  lastSent = -1;
}

function requestGuestSync() {
  if (!recoverable) { leave('desync'); return; }
  if (!guestResync) { reconnect(); return; }
  if (document.hidden) { updateGuestVisibility(); return; }
  received = [];
  incomingState = null;
  clearGuestInput();
  const request = ++guestSyncId;
  guestSync = {request, deadline: performance.now() + STATE_TIMEOUT};
  status('catchingUp');
  if (!room.send(room.host, JSON.stringify({type: 'catchup', request}))) reconnect();
}

function updateGuestVisibility() {
  if (!room || room.isHost || !connected.has(room.host)) return;
  if (!running) {
    if (document.hidden) {
      guestSync = {request: 0};
      room.send(room.host, control('away'));
    } else if (guestSync) {
      room.send(room.host, control('visible'));
    }
    return;
  }
  if (!recoverable || !guestResync) {
    guestSync = null;
    return;
  }
  if (document.hidden) {
    if (guestSync?.request === 0) return;
    guestSync = {request: 0};
    received = [];
    incomingState = null;
    clearGuestInput();
    room.send(room.host, control('away'));
  } else if (guestSync?.request === 0) {
    requestGuestSync();
  }
}

function acceptState(id, data) {
  if (!recoverable || !running || !game || !Number.isSafeInteger(data.sync) ||
      !Number.isInteger(data.frame) || data.frame < 0 || data.frame > 0xffffffff ||
      !game.acceptsStateSize(data.size) || !Number.isInteger(data.hash)) return;
  const personal = data.request !== undefined;
  if (personal ? !guestSync || guestSync.request !== data.request || document.hidden : guestSync) return;
  if (!personal) {
    if (data.guestResync === true) guestResync = true;
    pauseMatch();
  }
  incomingState = {id, sync: data.sync, frame: data.frame, hash: data.hash, personal,
    bytes: new Uint8Array(data.size), offset: 0};
}

function acceptStateChunk(data) {
  const state = incomingState;
  if (data.byteLength < 1 || data.byteLength > 12 * 1024 ||
      state.offset + data.byteLength > state.bytes.length) { leave('checkpoint'); return; }
  state.bytes.set(new Uint8Array(data), state.offset);
  state.offset += data.byteLength;
  if (state.offset !== state.bytes.length) return;
  if (!game.restore(state.bytes) || game.hash() !== state.hash) { leave('checkpoint'); return; }
  state.bytes = null;
  nextFrame = state.frame;
  received = [];
  if (!state.personal) room.send(state.id, JSON.stringify({type: 'restored', sync: state.sync}));
}

function peerData(id, payload) {
  if (typeof payload === 'string') {
    let data;
    try { data = JSON.parse(payload); } catch { return; }
    if (!data) return;
    if (room.isHost) {
      if (data.type === 'ready') {
        ready.add(id);
        updateRoom();
        synchronize();
      } else if (data.type === 'away') {
        updateGuestPresence(id);
      } else if (data.type === 'visible' && !running) {
        awayGuests.delete(id);
      } else if (data.type === 'catchup' && running && Number.isSafeInteger(data.request) && data.request > 0) {
        updateGuestPresence(id, data.request);
      } else if (data.type === 'restored' && outgoingState?.id === data.sync) {
        outgoingState.pending.delete(id);
        finishSync(outgoingState);
      }
    } else if (id === room.host && data.type === 'presence') {
      const players = data.players;
      if (!players || typeof players !== 'object') return;
      peerPresence = Object.fromEntries(room.room.players.flatMap(({id}) => {
        const state = players[id];
        return state === 'away' || state === 'syncing' ? [[id, state]] : [];
      }));
      refreshMatchPlayers();
    } else if (id === room.host && game) {
      if (data.type === 'start' && !running) {
        guestResync = data.guestResync === true;
        start(data.matchRecovery);
        updateGuestVisibility();
      } else if (data.type === 'pause' && recoverable && running) {
        incomingState = null;
        pauseMatch();
      } else if (data.type === 'state') {
        acceptState(id, data);
      } else if (data.type === 'play' && incomingState?.sync === data.sync && incomingState.bytes === null) {
        if (incomingState.personal) guestSync = null;
        incomingState = null;
        resumeMatch();
        updateGuestVisibility();
      } else if (data.type === 'catchup-failed' && guestSync?.request && guestSync.request === data.request) {
        reconnect();
      }
    }
    return;
  }
  if (!running || !(payload instanceof ArrayBuffer)) return;
  if (paused || guestSync) {
    if (incomingState?.id === id && incomingState.bytes) acceptStateChunk(payload);
    return;
  }
  if (room.isHost && payload.byteLength === 1 && !awayGuests.has(id)) {
    const mask = new Uint8Array(payload)[0];
    const player = room.room.players.find(player => player.id === id);
    if (player) {
      const previous = remote.get(id)?.mask || 0;
      edges[player.slot - 1] |= mask & ~previous;
      remote.set(id, {mask, at: performance.now()});
    }
  } else if (!room.isHost && id === room.host && payload.byteLength === PACKET_SIZE) {
    const index = new DataView(payload).getUint32(0, true);
    if (index !== nextFrame + received.length || received.length >= FRAME_QUEUE_LIMIT) {
      requestGuestSync();
      return;
    }
    received.push(payload);
    lastPacket = performance.now();
  }
}

function clearLocalInput() {
  pressedKeys.clear();
  keyboard = touch = pad = 0;
  if (room?.slot) edges[room.slot - 1] = 0;
}

function releaseLocalInput() {
  clearLocalInput();
  sendInput(true);
}

function inputMask() { return keyboard | touch | pad; }
function setInput(source, value) {
  const before = inputMask();
  if (source === 'keyboard') keyboard = value;
  else if (source === 'touch') touch = value;
  else pad = value;
  if (running && room?.isHost) edges[room.slot - 1] |= inputMask() & ~before;
  sendInput();
}

function sendInput(force = false) {
  const mask = inputMask();
  if (!running || paused || guestSync || !room || room.isHost || (!force && mask === lastSent)) return;
  if (room.send(room.host, Uint8Array.of(mask))) lastSent = mask;
}

function pollPad() {
  const controller = document.hasFocus() && [...(navigator.getGamepads?.() || [])].find(Boolean);
  let mask = 0;
  if (running && controller && !keySettings.open) {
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
  masks[room.slot - 1] = inputMask();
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
  for (const id of connected) {
    const guest = awayGuests.get(id);
    if (!guest) room.send(id, data);
    else if (guest.frames?.length === GUEST_REPLAY_LIMIT) failGuestSync(id, guest);
    else guest.frames?.push(data);
  }
}

function guestFrame() {
  const data = received.shift();
  game.frame(new Uint8Array(data, 4, PORTS));
  if (nextFrame % CHECK_INTERVAL === 0 &&
      new DataView(data).getUint32(4 + PORTS, true) !== game.hash()) {
    requestGuestSync();
    return false;
  }
  nextFrame++;
  return true;
}

function tick(now) {
  requestAnimationFrame(tick);
  if (!running || paused || !game) return;
  if (guestSync) {
    if (guestSync.deadline && now > guestSync.deadline) reconnect();
    return;
  }
  pollPad();
  const ms = 1000 / game.fps;
  if (room.isHost) {
    if (now - nextAt > ms * 5) nextAt = now;
    for (let i = 0; i < 3 && now >= nextAt && running && !paused; i++, nextAt += ms) hostFrame(now);
    checkpoint(now);
  } else if (now - lastPacket > 5000) {
    if (recoverable) reconnect();
    else leave('lost');
  } else if (received.length && now >= nextAt) {
    const count = Math.min(3, Math.max(1, received.length - 2));
    for (let i = 0; i < count; i++) if (!guestFrame()) break;
    nextAt = nextAt + ms < now - ms ? now : nextAt + ms;
  }
}

$('create').onclick = () => enter('create');
$('join-form').onsubmit = event => { event.preventDefault(); enter('join'); };
exitButton.onclick = () => {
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
    if (running && recoverable && room.isHost) {
      const saved = await readLatest(resumeSession.token).catch(() => null);
      if (room !== currentRoom) { candidate.dispose(); return; }
      if (!saved || !Number.isInteger(saved.frame) || saved.frame < 0 || saved.frame > 0xffffffff ||
          !candidate.restore(saved.bytes) || candidate.hash() !== saved.hash) {
        candidate.dispose();
        currentRoom.signal({type: 'leave'});
        leave('checkpoint');
        return;
      }
      nextFrame = saved.frame;
    }
    game = candidate;
    if (!room.isHost) room.send(room.host, control('ready'));
    status(paused ? 'paused' : 'entered');
    updateRoom();
    synchronize();
  } catch (error) {
    if (room === currentRoom && recoverable && running) {
      currentRoom.signal({type: 'leave'});
      leave('checkpoint');
    } else if (room === currentRoom) {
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
  const button = $('sound');
  const currentGame = game;
  if (!currentGame || button.disabled) return;
  button.disabled = true;
  try {
    const enabled = await currentGame.toggleSound();
    if (game === currentGame) button.textContent = enabled ? label.mute : label.sound;
  } catch (error) {
    console.warn('Could not switch game audio', error);
  } finally {
    if (game === currentGame) button.disabled = false;
  }
};
$('fullscreen').onclick = () => {
  if (document.fullscreenElement === $('match')) {
    document.exitFullscreen().catch(() => {});
  } else {
    $('match').requestFullscreen?.().catch(() => {});
  }
};
document.addEventListener('fullscreenchange', () => {
  const active = document.fullscreenElement === $('match');
  $('fullscreen').textContent = label[active ? 'exitFullscreen' : 'fullscreen'];
});
for (const element of document.querySelectorAll('[data-bit]')) {
  const bit = Number(element.dataset.bit);
  element.onpointerdown = event => {
    if (!running || paused || guestSync || keySettings.open) return;
    event.preventDefault();
    element.setPointerCapture(event.pointerId);
    setInput('touch', touch | bit);
  };
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    element.addEventListener(name, () => setInput('touch', touch & ~bit));
  }
}
function updateKeyboard() {
  let value = 0;
  for (const code of pressedKeys) value |= keySettings.mask(code);
  setInput('keyboard', value);
}

window.addEventListener('keydown', event => {
  if (!running || keySettings.open || !keySettings.mask(event.code)) return;
  event.preventDefault();
  if (paused || guestSync || event.repeat) return;
  pressedKeys.add(event.code);
  updateKeyboard();
});
window.addEventListener('keyup', event => {
  if (pressedKeys.delete(event.code)) updateKeyboard();
});
window.addEventListener('blur', releaseLocalInput);
document.addEventListener('visibilitychange', () => {
  updateGuestVisibility();
  refreshMatchPlayers();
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
setInterval(() => {
  refreshMatchPlayers();
  updateReconnectTimers();
}, 250);
requestAnimationFrame(tick);
