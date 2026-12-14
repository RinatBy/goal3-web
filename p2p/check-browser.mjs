import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {chromium} from 'playwright';
import signal from './signal.cjs';
import {makeProbeRom} from './core/probe-rom.mjs';
import {PeerRoom} from './web/peer-room.mjs';

// A delayed close from an old data channel must not remove its replacement.
{
  const events = [];
  const room = new PeerRoom('', {peer: (...args) => events.push(args)});
  const link = () => ({id: 'guest', pc: {close() {}}, pending: []});
  const channel = readyState => ({label: 'goal3', readyState, close() {}});
  const previous = link(), previousChannel = channel('connecting');
  room.links.set('guest', previous);
  room.attach(previous, previousChannel);
  room.drop('guest');
  const current = link(), currentChannel = channel('open');
  room.links.set('guest', current);
  room.attach(current, currentChannel);
  previousChannel.onclose();
  assert.equal(room.links.get('guest'), current);
  assert.equal(events.filter(event => event[1] === true).length, 1);
  currentChannel.onopen();
  assert.equal(events.filter(event => event[1] === true).length, 1);
  room.drop('guest');
}

const rom = makeProbeRom();
const digest = createHash('sha256').update(rom).digest('hex');
const server = signal.createSignalingServer({origins: ['http://127.0.0.1:8095'], rom});
const site = 'http://127.0.0.1:8095/';
const webroot = resolve(process.argv[2] || '_p2p');
const mime = {html: 'text/html', mjs: 'text/javascript', css: 'text/css', wasm: 'application/wasm'};
const files = [
  'index.html', 'client.mjs', 'peer-room.mjs', 'game-core.mjs', 'menu-hover.mjs', 'style.css',
  'goal3-core.mjs', 'goal3-core.wasm', 'checkpoint.mjs', 'keyboard-settings.mjs'
];
const web = createServer(async (req, res) => {
  const file = new URL(req.url, site).pathname.slice(1) || 'index.html';
  if (!files.includes(file)) { res.writeHead(404).end(); return; }
  try {
    let body = await readFile(resolve(webroot, file));
    if (file === 'index.html') {
      const ws = 'ws://127.0.0.1:' + server.http.address().port + '/ws';
      body = body.toString().replace(/wss:\/\/goal3-api\.uplay2\.ru\/p2p(?:-t343)?\/ws/, ws);
    }
    if (file === 'game-core.mjs') body = body.toString()
      .replace(/const ROM_SHA256 = '[a-f0-9]+'/, "const ROM_SHA256 = '" + digest + "'")
      .replace('bytes.length !== T343_ROM_SIZE', 'bytes.length !== ' + rom.length);
    res.writeHead(200, {'Content-Type': mime[file.split('.').at(-1)]}).end(body);
  } catch {
    res.writeHead(500).end();
  }
});
let browser;
let pages = [];
const diagnostics = [];
const signalTrace = [];
function traceSignals(page, name) {
  page.on('websocket', ws => {
    for (const [event, direction] of [['framesent','out'],['framereceived','in']]) {
      ws.on(event, ({payload}) => {
        if (typeof payload !== 'string') return;
        try {
          const m = JSON.parse(payload);
          if (m.hostEpoch > 0 && (m.type === 'room' || m.type === 'signal')) {
            signalTrace.push([name,direction,m.type,m.hostEpoch,m.attempt,m.signal?.type,
              m.from?.slice(0,6),m.to?.slice(0,6),m.host?.slice(0,6)]);
            if (signalTrace.length > 120) signalTrace.shift();
          }
        } catch {}
      });
    }
  });
}
try {
  server.http.listen(0, '127.0.0.1');
  await once(server.http, 'listening');
  web.listen(8095, '127.0.0.1');
  await once(web, 'listening');
  browser = await chromium.launch();
  pages = await Promise.all([browser.newPage(), browser.newPage()]);
  const [host, guest] = pages;
  traceSignals(host,'creator');
  traceSignals(guest,'guest');
  await host.addInitScript(() => {
    window.testAudio = {output: null, samples: 0};
    const send = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function (data) {
      if (data instanceof ArrayBuffer && data.byteLength === 20) {
        window.testAudio.masks = [...new Uint8Array(data, 4, 12)];
      }
      return send.call(this, data);
    };
    const createGain = AudioContext.prototype.createGain;
    AudioContext.prototype.createGain = function () {
      window.testAudio.output = createGain.call(this);
      return window.testAudio.output;
    };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      window.testAudio.samples++;
      return start.apply(this, args);
    };
  });
  const errors = [];
  const transfers = new Map();
  for (const page of pages) {
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error' || message.type() === 'warning') diagnostics.push(message.text());
    });
    page.on('requestfailed', request => diagnostics.push(request.failure()?.errorText));
    page.on('response', response => {
      if (response.url().endsWith('/rom/' + digest) && response.status() === 200) {
        transfers.set(page, (transfers.get(page) || 0) + 1);
      }
    });
    await page.goto(site);
  }
  const controlValues = page => page.locator('#controls-dialog [data-key]').evaluateAll(fields => fields.map(field => field.value));
  const standardKeys = ['↑', '↓', '←', '→', 'Z', 'X', 'Enter', 'Shift'];
  async function openControls(page, scope) {
    await page.locator(scope + ' [data-controls]').click();
    await page.locator('#controls-dialog').waitFor();
    assert.equal(await page.locator('#controls-title').textContent(), 'Управление');
    assert.equal(await page.locator('#controls-help').count(), 0);
    assert.equal(await page.locator('#controls-title').evaluate(title => getComputedStyle(title).outlineStyle), 'none');
    assert.equal(await page.locator('#controls-dialog [data-key]').count(), 8);
  }
  async function assignKey(page, id, key) {
    await page.locator('#controls-dialog [data-key="' + id + '"]').focus();
    await page.keyboard.press(key);
  }
  async function closeControls(page, button = 'controls-close') {
    await page.locator('#' + button).click();
    await page.locator('#controls-dialog').waitFor({state: 'hidden'});
  }
  async function checkLobbySlots(page, occupiedSlots, compact = false) {
    const layout = await page.evaluate(() => {
      const teams = [...document.querySelectorAll('.lobby-team')];
      const cards = [...document.querySelectorAll('#players .seat')];
      return {
        slots: teams.map(team => [...team.querySelectorAll('.seat')].map(card => Number(card.dataset.slot))),
        occupied: cards.filter(card => card.classList.contains('occupied')).map(card => Number(card.dataset.slot)).sort((a, b) => a - b),
        roles: cards.filter(card => card.querySelector('.seat-role')).map(card => [Number(card.dataset.slot), card.querySelector('.seat-role').textContent]),
        names: cards.map(card => [Number(card.dataset.slot), card.querySelector('b').textContent]),
        short: cards.every(card => getComputedStyle(card.querySelector('.seat-state')).clipPath === 'inset(50%)'),
        boxes: teams.map(team => team.getBoundingClientRect().toJSON()),
        grids: teams.map(team => [...team.querySelectorAll('.seat')].map(card => card.getBoundingClientRect().toJSON())),
        divider: getComputedStyle(document.querySelector('.lobby-actions')).borderTopWidth,
        fits: document.documentElement.scrollWidth <= innerWidth
      };
    });
    assert.deepEqual(layout.slots, [[1, 3, 5, 7, 9, 11], [2, 4, 6, 8, 10, 12]]);
    assert.deepEqual(layout.occupied, occupiedSlots);
    assert.deepEqual(layout.roles, [[1, 'Ведущий'], [11, 'Вратарь'], [2, 'Выбор команды'], [12, 'Вратарь']]);
    assert.ok(layout.names.filter(([slot]) => !occupiedSlots.includes(slot)).every(([slot, name]) => name === slot + '.'));
    assert.ok(layout.names.filter(([slot]) => occupiedSlots.includes(slot)).every(([slot, name]) => name.startsWith(slot + '. ') && name.length > String(slot).length + 2));
    assert.ok(layout.short && layout.fits);
    assert.equal(layout.divider, '1px');
    for (const [a, b, c, d, e, f] of layout.grids) {
      assert.ok(a.top === b.top && b.top === c.top && d.top === e.top && e.top === f.top && d.top > a.bottom);
      assert.ok(a.right < b.left && b.right < c.left);
    }
    if (compact) assert.ok(layout.boxes[0].bottom < layout.boxes[1].top);
    else assert.ok(layout.boxes[0].right < layout.boxes[1].left && layout.boxes[0].top === layout.boxes[1].top);
  }
  await openControls(host, '#home');
  assert.deepEqual(await controlValues(host), standardKeys);
  await assignKey(host, 'up', 'x');
  await host.getByText('Эта клавиша уже назначена на «B».', {exact: true}).waitFor();
  assert.deepEqual(await controlValues(host), standardKeys);
  await assignKey(host, 'up', 'w');
  assert.equal((await controlValues(host))[0], 'W');
  assert.equal(await host.evaluate(() => document.activeElement?.dataset.key), 'up', 'Focus stays on the assigned field');
  await closeControls(host);
  await openControls(host, '#home');
  assert.deepEqual(await controlValues(host), standardKeys, 'Closing discards changes');
  await assignKey(host, 'up', 'w');
  await closeControls(host, 'controls-save');
  await host.reload({waitUntil: 'domcontentloaded'});
  await openControls(host, '#home');
  assert.equal((await controlValues(host))[0], 'W', 'Saved keys survive reload');
  await closeControls(host);
  await openControls(guest, '#home');
  assert.deepEqual(await controlValues(guest), standardKeys, 'Different browser profiles keep their own bindings');
  await closeControls(guest);
  let guestSockets = 0;
  guest.on('websocket', () => guestSockets++);
  await guest.addInitScript(() => {
    window.testMatch = {hidden: false, blockAnimation: false, draws: 0, hiddenPackets: 0, input: 0, nonzeroInputs: 0};
    const send = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function (data) {
      if (ArrayBuffer.isView(data) && data.byteLength === 1) {
        window.testMatch.input = new Uint8Array(data.buffer, data.byteOffset, 1)[0];
        if (window.testMatch.input) window.testMatch.nonzeroInputs++;
      }
      return send.call(this, data);
    };
    Object.defineProperty(document, 'hidden', {get: () => window.testMatch.hidden});
    window.testVisibility = hidden => {
      window.testMatch.hidden = hidden;
      window.testMatch.blockAnimation = hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    };
    const animationFrame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => animationFrame(function run(time) {
      if (window.testMatch.blockAnimation) animationFrame(run);
      else callback(time);
    });
    const messages = Object.getOwnPropertyDescriptor(RTCDataChannel.prototype, 'onmessage');
    Object.defineProperty(RTCDataChannel.prototype, 'onmessage', {
      ...messages,
      set(listener) {
        messages.set.call(this, function (event) {
          if (document.hidden && event.data instanceof ArrayBuffer) window.testMatch.hiddenPackets++;
          listener.call(this, event);
        });
      }
    });
    const draw = CanvasRenderingContext2D.prototype.putImageData;
    CanvasRenderingContext2D.prototype.putImageData = function (...args) {
      window.testMatch.draws++;
      return draw.apply(this, args);
    };
  });
  await guest.reload({waitUntil: 'domcontentloaded'});
  await guest.setViewportSize({width: 360, height: 740});
  for (const [page, compact] of [[host, false], [guest, true]]) {
    const {name, settings, settingsZone, settingsDivider, create, form, code, join, placeholders, sideBorder, topBorder, fits} = await page.evaluate(() => {
      const area = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
      const divider = getComputedStyle(document.getElementById('join-form'));
      return {
        name: area('#name'), settings: area('#home [data-controls]'), settingsZone: area('.entry-controls'),
        settingsDivider: getComputedStyle(document.querySelector('.entry-controls')).borderInlineStartWidth,
        create: area('#create'), form: area('#join-form'),
        code: area('#code'), join: area('#join'),
        placeholders: ['name', 'code'].map(id => {
          const input = document.getElementById(id);
          return [input.placeholder, input.getAttribute('aria-label'), input.value, getComputedStyle(input, '::placeholder').textTransform];
        }),
        sideBorder: divider.borderInlineStartWidth, topBorder: divider.borderBlockStartWidth,
        fits: document.documentElement.scrollWidth <= innerWidth
      };
    });
    assert.ok(fits && name.bottom < create.top && name.bottom < form.top);
    assert.deepEqual(placeholders.map(([placeholder, label, , transform]) => [placeholder, label, transform]), [
      ['Твоё имя', 'Твоё имя', 'none'], ['Код комнаты', 'Код комнаты', 'none']
    ]);
    assert.ok(placeholders.every(([placeholder, , value]) => value !== placeholder));
    assert.equal(settingsDivider, '1px');
    assert.ok(name.width >= 100 && name.right < settings.left && Math.abs(name.bottom - settings.bottom) <= 1);
    assert.ok(Math.abs(settingsZone.top - name.top) <= 1 && Math.abs(settingsZone.bottom - name.bottom) <= 1);
    assert.ok(Math.abs(settings.top - name.top) <= 1);
    assert.ok(settings.bottom < create.top && Math.abs(settings.right - join.right) <= 1);
    assert.ok(code.width >= 120 && code.right < join.left && Math.abs(code.bottom - join.bottom) <= 1);
    if (compact) {
      assert.equal(topBorder, '1px');
      assert.ok(create.bottom < form.top && Math.abs(create.left - form.left) <= 1);
    } else {
      assert.equal(sideBorder, '1px');
      assert.ok(create.right < form.left && Math.abs(create.bottom - join.bottom) <= 1);
      assert.ok(Math.abs(form.top - create.top) <= 1 && Math.abs(form.bottom - create.bottom) <= 1);
      assert.ok(Math.abs(code.top - create.top) <= 1 && Math.abs(code.bottom - create.bottom) <= 1);
    }
  }
  await host.getByRole('button', {name: '\u0421\u043e\u0437\u0434\u0430\u0442\u044c \u043a\u043e\u043c\u043d\u0430\u0442\u0443'}).click();
  await host.locator('#players [data-slot="1"][data-state="ready"]').waitFor();
  await checkLobbySlots(host, [1]);
  assert.equal(transfers.get(host), 1, 'The first lobby loads its ROM over HTTPS/HTTP');
  assert.equal(await host.locator('.roomline #invite').isVisible(), true);
  assert.equal(await host.locator('.roomline #leave').isVisible(), true);
  await openControls(host, '#lobby');
  assert.equal((await controlValues(host))[0], 'W');
  await closeControls(host);
  const players = await host.locator('#players').boundingBox();
  const start = await host.locator('#start').boundingBox();
  assert.ok(start.y - (players.y + players.height) >= 16, 'Separate the player cards from Start');
  await host.locator('#start').click({timeout: 10000});
  await host.waitForFunction(() => {
    const canvas = document.querySelector('#screen');
    return canvas.clientWidth > 0 && canvas.width === 512 && canvas.height === 224;
  });
  console.log('The host started a match alone and rendered a frame.');
  for (const viewport of [{width: 1920, height: 1080}, {width: 1280, height: 720}, {width: 390, height: 720}]) {
    await host.setViewportSize(viewport);
    const roster = host.locator('.match-roster');
    await roster.getByText('В игре', {exact: true}).waitFor();
    assert.equal(await host.locator('.roomline').isVisible(), false);
    assert.equal(await host.locator('.masthead #leave').isVisible(), true);
    const side = await roster.boundingBox();
    const screen = await host.locator('#match .screen').boundingBox();
    const title = await host.locator('.masthead h1').boundingBox();
    const leave = await host.locator('.masthead #leave').boundingBox();
    assert.ok(Math.abs((title.y + title.height / 2) - (leave.y + leave.height / 2)) <= 1);
    assert.ok(Math.abs((leave.x + leave.width) - (screen.x + screen.width)) <= 1);
    if (viewport.width >= 1100) {
      assert.ok(side.x >= 0 && side.x + side.width < screen.x);
      assert.ok(Math.abs(side.y - screen.y) <= 1);
    } else {
      assert.ok(side.y >= screen.y + screen.height && Math.abs(side.x - screen.x) <= 1);
    }
    if (viewport.width >= 1100) {
      const narrowFrame = await host.evaluate(() => {
        const canvas = document.querySelector('#screen');
        const {width, height} = canvas;
        try {
          canvas.width = 256;
          canvas.height = 224;
          const frame = canvas.getBoundingClientRect();
          const controls = document.querySelector('#match .touch').getBoundingClientRect();
          return {
            visible: frame.height > 100 && frame.top >= 0 && frame.bottom <= controls.top + 1,
            fits: controls.bottom <= innerHeight,
            scale: getComputedStyle(canvas).objectFit
          };
        } finally {
          canvas.width = width;
          canvas.height = height;
        }
      });
      assert.deepEqual(narrowFrame, {visible: true, fits: true, scale: 'contain'},
        'A 256×224 cartridge and its controls must fit a desktop browser window');
    }
    const enter = host.getByRole('button', {name: 'На весь экран', exact: true});
    const exit = host.getByRole('button', {name: 'Выйти из полноэкранного режима', exact: true});
    await enter.click();
    await exit.waitFor();
    await openControls(host, '#match .toolbar');
    const modal = await host.evaluate(() => {
      const dialog = document.getElementById('controls-dialog');
      const box = dialog.getBoundingClientRect();
      return {withinFullscreen: document.fullscreenElement?.contains(dialog),
        fits: box.x >= 0 && box.y >= 0 && box.right <= innerWidth && box.bottom <= innerHeight};
    });
    assert.deepEqual(modal, {withinFullscreen: true, fits: true});
    await host.locator('#controls-reset').click();
    assert.deepEqual(await controlValues(host), standardKeys);
    await closeControls(host, 'controls-save');
    assert.equal(await roster.isVisible(), false);
    assert.equal(await host.locator('.masthead #leave').isVisible(), false);
    const layout = await host.evaluate(() => {
      const match = document.fullscreenElement;
      const area = selector => {
        const {left, top, right, bottom, height} = match.querySelector(selector).getBoundingClientRect();
        return {left, top, right, bottom, height};
      };
      return {
        full: match.getBoundingClientRect().toJSON(),
        screen: area('.screen'), panel: area('.touch'), tools: area('.match-tools'),
        dpad: area('.dpad'), game: area('.game-buttons'),
        scrolling: match.scrollHeight > match.clientHeight + 1 ||
          match.scrollWidth > match.clientWidth + 1,
        scale: getComputedStyle(match.querySelector('canvas')).objectFit
      };
    });
    const close = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 1);
    close(layout.screen.left, layout.full.left);
    close(layout.screen.right, layout.full.right);
    close(layout.screen.bottom, layout.panel.top);
    close(layout.panel.bottom, layout.full.bottom);
    assert.equal(layout.scale, 'contain');
    assert.equal(layout.scrolling, false);
    if (viewport.width > 760) {
      assert.ok(layout.screen.height > layout.full.height * 0.8);
      assert.ok(layout.dpad.right <= layout.tools.left);
      assert.ok(layout.tools.right <= layout.game.left);
    } else {
      assert.ok(layout.dpad.right <= layout.game.left);
      assert.ok(layout.tools.top >= Math.max(layout.dpad.bottom, layout.game.bottom));
    }
    await exit.click();
    await enter.waitFor();
    assert.equal(await roster.isVisible(), true);
    assert.equal(await host.locator('.masthead #leave').isVisible(), true);
    assert.equal(await host.evaluate(() => document.fullscreenElement), null);
  }
  await host.setViewportSize({width: 1280, height: 720});
  console.log('Fullscreen fitted both displays, kept the game proportions, and returned to the page.');
  const menuHover = await host.evaluate(async () => {
    const {attachMenuHover} = await import('/menu-hover.mjs');
    const fixture = document.createElement('div');
    fixture.className = 'screen';
    fixture.style.width = '1026px';
    const canvas = document.createElement('canvas');
    fixture.append(canvas);
    document.body.append(fixture);
    const hover = attachMenuHover(canvas);
    const hint = fixture.querySelector('.menu-hover-hint');
    const highlight = fixture.querySelector('.menu-hover-highlight');
    const mode = [[48, 16], [68, 17], [154, 17], [48, 177], [75, 177]];
    // Bright lettering at the positions visible in the three menu captures.
    const teams = [[64, 18], [85, 18], [60, 42], [162, 42], [60, 50], [162, 50]];
    const songs = [[64, 19], [85, 19], [81, 41], [162, 41], [82, 51], [162, 51], [220, 51]];
    const field = [[64, 24], [92, 24], [64, 88], [93, 88], [32, 152], [52, 152]];
    const locker = [[74, 16], [142, 17], [54, 138], [148, 138], [53, 185], [150, 185]];
    const frame = (letters, width = 512, height = 224, left = 128) => {
      const stride = width + 8;
      const image = new Uint16Array(stride * height);
      const top = (height - 224) / 2;
      for (let y = 0; y < 224; y++) image.fill(0x0167, (y + top) * stride + left, (y + top) * stride + left + 256);
      for (const [x, y] of letters) {
        const offset = (y + top) * stride + left + x;
        image.fill(0xad75, offset, offset + 8);
      }
      return {image, width, height, stride, left, top};
    };
    const draw = ({image, width, height, stride}) => hover.frame(image, width, height, stride);
    const move = (x, y, {left, top}) => {
      const bounds = canvas.getBoundingClientRect();
      const scale = bounds.width / canvas.width;
      canvas.dispatchEvent(new PointerEvent('pointermove', {
        pointerType: 'mouse', clientX: bounds.left + (left + x) * scale, clientY: bounds.top + (top + y) * scale
      }));
      return hint.hidden ? '' : hint.textContent;
    };
    const show = (x, y, screen) => {
      canvas.dispatchEvent(new PointerEvent('pointerleave'));
      canvas.width = screen.width;
      canvas.height = screen.height;
      move(x, y, screen);
      draw(screen);
      return hint.hidden ? '' : hint.textContent;
    };

    const modeFrame = frame(mode);
    const versus = show(90, 83, modeFrame);
    const hintPosition = hint.getBoundingClientRect();
    const gameRight = canvas.getBoundingClientRect().left + canvas.clientWidth * 0.75;
    const inRightBand = hintPosition.left >= gameRight && hintPosition.right <= fixture.getBoundingClientRect().right;
    const passThrough = getComputedStyle(hint).pointerEvents === 'none';
    const difficulty = move(135, 205, modeFrame);
    const teamsFrame = frame(teams);
    const teamLeft = show(71, 76, teamsFrame);
    const teamRight = move(177, 108, teamsFrame);
    const songsFrame = frame(songs);
    const teamBeforeSongs = move(176, 61, teamsFrame);
    await new Promise(resolve => setTimeout(resolve, 150));
    draw(songsFrame);
    const clearedOnSongs = hint.hidden && highlight.hidden;
    const songsOnEntry = show(176, 61, songsFrame);
    const teamAfterSongs = show(176, 61, teamsFrame);
    const fieldFrame = frame(field);
    const region = show(150, 49, fieldFrame);
    const surface = move(129, 112, fieldFrame);
    const condition = move(195, 175, fieldFrame);
    const lockerFrame = frame(locker);
    const tactics = show(72, 140, lockerFrame);
    const weather = move(167, 140, lockerFrame);
    const kickoff = move(75, 187, lockerFrame);
    const song = move(176, 187, lockerFrame);

    await new Promise(resolve => setTimeout(resolve, 150));
    draw(frame([]));
    const hiddenInMatch = hint.hidden;
    fixture.style.width = '292px';
    const narrow = frame(field, 256, 240, 0);
    const onNarrowScreen = show(108, 50, narrow);
    const narrowBounds = hint.getBoundingClientRect();
    const screenBounds = fixture.getBoundingClientRect();
    const fitsNarrowScreen = narrowBounds.left >= screenBounds.left && narrowBounds.right <= screenBounds.right;
    const shifted = frame(teams, 512, 224, 256);
    const onRightHalf = show(175, 61, shifted);
    hover.dispose();
    const removed = !fixture.querySelector('.menu-hover-hint');
    fixture.remove();
    return {versus, difficulty, teamLeft, teamRight, region, surface, condition, tactics, weather, kickoff, song,
      inRightBand, passThrough, hiddenInMatch, onNarrowScreen, fitsNarrowScreen, onRightHalf, removed,
      teamBeforeSongs, clearedOnSongs, songsOnEntry, teamAfterSongs};
  });
  assert.deepEqual(menuHover, {
    versus: 'Матч вдвоём — игра друг против друга', difficulty: 'Обычная сложность',
    teamLeft: 'Италия', teamRight: 'Аргентина', region: 'Южная Америка', surface: 'Земля', condition: 'Ужасное',
    tactics: 'Обсуждение тактики', weather: 'Прогноз погоды', kickoff: 'Начать матч', song: 'Песня болельщиков',
    inRightBand: true, passThrough: true, hiddenInMatch: true, onNarrowScreen: 'Африка',
    fitsNarrowScreen: true, onRightHalf: 'Неккэцу', removed: true,
    teamBeforeSongs: 'Неккэцу', clearedOnSongs: true, songsOnEntry: '', teamAfterSongs: 'Неккэцу'
  });
  console.log('Russian hover hints passed on all four menus and stayed inside narrow game windows.');
  const sound = host.locator('#sound');
  const soundOn = host.getByRole('button', {name: 'Включить звук', exact: true});
  const soundOff = host.getByRole('button', {name: 'Выключить звук', exact: true});
  await soundOn.waitFor();
  assert.equal(await host.evaluate(() => window.testAudio.output), null);
  await soundOn.click();
  await soundOff.waitFor();
  await host.waitForFunction(() => window.testAudio.samples > 0);
  assert.equal(await host.evaluate(() => window.testAudio.output.gain.value), 1);
  await soundOff.click();
  await soundOn.waitFor();
  assert.equal(await host.evaluate(() => window.testAudio.output.gain.value), 0);
  const mutedSamples = await host.evaluate(() => window.testAudio.samples);
  await latestFrame(host, 50);
  assert.equal(await host.evaluate(() => window.testAudio.samples), mutedSamples);
  await soundOn.click();
  await soundOff.waitFor();
  await host.waitForFunction(samples => window.testAudio.samples > samples, mutedSamples);
  await sound.click();
  await soundOn.waitFor();
  assert.equal(await host.evaluate(() => window.testAudio.output.gain.value), 0);
  console.log('The match started silent and sound was enabled and disabled twice.');
  const soloCode = await host.locator('#roomcode').textContent();
  await host.reload({waitUntil: 'domcontentloaded'});
  await host.getByText('Матч продолжен.', {exact: true}).waitFor();
  assert.equal(await host.locator('#roomcode').textContent(), soloCode);
  await host.locator('.masthead #leave').click();
  assert.equal(await host.locator('.masthead #leave').count(), 0);
  await host.locator('#create').click();
  await host.locator('#roomcode').waitFor();
  await host.locator('#players [data-slot="1"][data-state="ready"]').waitFor();
  assert.equal(transfers.get(host), 1, 'Reloading uses the cached ROM');
  const code = await host.locator('#roomcode').textContent();
  assert.equal(await host.locator('.roomline #invite').isVisible(), true);
  assert.equal(await host.locator('.roomline #leave').isVisible(), true);
  let beginRom, finishRom;
  const romRequested = new Promise(resolve => { beginRom = resolve; });
  const romMayLoad = new Promise(resolve => { finishRom = resolve; });
  await guest.route('**/rom/**', async route => {
    beginRom();
    await romMayLoad;
    await route.continue();
  }, {times: 1});
  await guest.locator('#code').fill(code);
  await guest.locator('#join').click();
  const requestedInTime = AbortSignal.timeout(10000);
  await Promise.race([romRequested, once(requestedInTime, 'abort').then(() => {
    throw new Error('Guest did not request the ROM');
  })]);
  await guest.evaluate(() => window.testVisibility(true));
  finishRom();
  await host.locator('#players [data-slot="2"][data-state="ready"]').waitFor();
  await checkLobbySlots(host, [1, 2]);
  await guest.evaluate(() => window.testVisibility(false));
  await guest.locator('#roomcode').waitFor();
  assert.equal(await guest.locator('#roomcode').textContent(), code);
  await checkLobbySlots(guest, [1, 2], true);
  await openControls(guest, '#lobby');
  await assignKey(guest, 'up', 'w');
  await closeControls(guest, 'controls-save');
  async function reloadLobby(player, observer, seat) {
    await Promise.all([
      observer.locator('#players .seat.reconnecting[data-slot="' + seat + '"][title*="Связь потеряна"]').waitFor(),
      player.reload({waitUntil: 'domcontentloaded'})
    ]);
    await player.locator('#roomcode').waitFor();
    assert.equal(await player.locator('#roomcode').textContent(), code);
    assert.equal(await player.locator('#seat').textContent(), 'Твоё место ' + seat);
    await observer.locator('.seat.reconnecting').waitFor({state: 'hidden'});
    assert.equal(await player.locator('#players .seat.mine').getAttribute('data-slot'), String(seat));
  }
  await reloadLobby(guest, host, 2);
  await reloadLobby(host, guest, 1);
  console.log('Both browsers returned to the same lobby and seat after reload.');
  const observer = await browser.newPage();
  traceSignals(observer,'third');
  observer.on('pageerror', error => errors.push(error.message));
  observer.on('console', message => {
    if (message.type() === 'error' || message.type() === 'warning') diagnostics.push('Third player: ' + message.text());
  });
  observer.on('requestfailed', request => diagnostics.push('Third player: ' + request.failure()?.errorText));
  await observer.goto(site);
  await observer.locator('#name').fill('Наблюдатель');
  await observer.locator('#code').fill(code);
  await observer.locator('#join').click();
  await host.locator('#players [data-slot="3"][data-state="ready"]').waitFor();
  await checkLobbySlots(host, [1, 2, 3]);
  // Only 3P-12P are drag sources; 1P/2P accept a replacement without becoming empty.
  const card = (page, slot) => page.locator('#players [data-slot="' + slot + '"]');
  const nameAt = (page, slot) => card(page, slot).locator('b').textContent();
  const firstName = await nameAt(host, 1), secondName = await nameAt(host, 2), thirdName = await nameAt(host, 3);
  const withoutSlot = name => name.slice(name.indexOf('. ') + 2);
  async function dragSlots(from, to, page = host) {
    await page.locator('#players [data-slot="' + from + '"][draggable="true"]').waitFor();
    const source = await card(page, from).boundingBox();
    const target = await card(page, to).boundingBox();
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    try {
      const x = target.x + target.width / 2, y = target.y + target.height / 2;
      await page.mouse.move(x, y, {steps: 14});
      await page.mouse.move(x + 1, y + 1);
    } finally { await page.mouse.up(); }
  }
  assert.notEqual(await card(host, 1).getAttribute('draggable'), 'true', '1P cannot be dragged');
  assert.notEqual(await card(host, 2).getAttribute('draggable'), 'true', '2P cannot be dragged');
  assert.notEqual(await card(guest, 3).getAttribute('draggable'), 'true', 'Guest cannot reorder participants');
  assert.notEqual(await card(host, 12).getAttribute('draggable'), 'true', 'Empty seat is a target, not a source');
  await dragSlots(3, 12);
  await observer.waitForFunction(() => document.querySelector('#seat').textContent.endsWith(' 12'));
  for (const page of [host, guest, observer]) {
    await page.waitForFunction(name => document.querySelector('#players [data-slot="12"] b').textContent === name,
      '12. ' + withoutSlot(thirdName));
    assert.equal(await card(page, 3).getAttribute('data-state'), 'empty');
    await checkLobbySlots(page, [1, 2, 12], page === guest);
  }
  await reloadLobby(observer, host, 12);
  await host.locator('#players [data-slot="12"][data-state="ready"]').waitFor();
  await dragSlots(12, 3);
  await observer.waitForFunction(() => document.querySelector('#seat').textContent.endsWith(' 3'));
  await dragSlots(3, 1);
  await host.waitForFunction(() => document.querySelector('#seat').textContent.endsWith(' 3'));
  await observer.waitForFunction(() => document.querySelector('#seat').textContent.endsWith(' 1'));
  await host.waitForFunction(name => document.querySelector('#players [data-slot="1"] b').textContent === name,
    '1. ' + withoutSlot(thirdName));
  await observer.locator('#start').waitFor({state:'visible'});
  await host.locator('#start').waitFor({state:'hidden'});
  assert.notEqual(await card(host, 3).getAttribute('draggable'), 'true', 'The old 1P cannot reorder after replacement');
  assert.equal(await card(observer, 3).getAttribute('draggable'), 'true', 'The new 1P can reorder');
  await observer.locator('#players [data-slot="2"][data-state="ready"]').waitFor();
  await observer.locator('#players [data-slot="3"][data-state="ready"]').waitFor();
  assert.equal(await observer.locator('#start').isEnabled(), true, 'New host has fresh links and can start');
  await reloadLobby(observer, host, 1);
  await observer.locator('#players [data-slot="2"][data-state="ready"]').waitFor();
  await observer.locator('#players [data-slot="3"][data-state="ready"]').waitFor();
  await dragSlots(3, 2, observer);
  await host.waitForFunction(() => document.querySelector('#seat').textContent.endsWith(' 2'));
  await guest.waitForFunction(() => document.querySelector('#seat').textContent.endsWith(' 3'));
  await dragSlots(3, 2, observer);
  await host.waitForFunction(() => document.querySelector('#seat').textContent.endsWith(' 3'));
  await guest.waitForFunction(() => document.querySelector('#seat').textContent.endsWith(' 2'));
  await dragSlots(3, 1, observer);
  await host.waitForFunction(() => document.querySelector('#seat').textContent.endsWith(' 1'));
  await observer.waitForFunction(() => document.querySelector('#seat').textContent.endsWith(' 3'));
  for (const page of [host, guest, observer]) {
    await page.waitForFunction(name => document.querySelector('#players [data-slot="1"] b').textContent === name,
      '1. ' + withoutSlot(firstName));
    assert.equal(await nameAt(page, 2), '2. ' + withoutSlot(secondName));
    assert.equal(await nameAt(page, 3), '3. ' + withoutSlot(thirdName));
    await checkLobbySlots(page, [1, 2, 3], page === guest);
  }
  assert.equal(await host.locator('#start').isVisible(), true);
  assert.equal(await guest.locator('#start').isVisible(), false);
  assert.equal(await observer.locator('#start').isVisible(), false);
  assert.notEqual(await card(host,1).getAttribute('draggable'),'true');
  assert.notEqual(await card(host,2).getAttribute('draggable'),'true');
  assert.equal(await card(host,3).getAttribute('draggable'),'true', 'Reorder rights follow the current 1P');
  await reloadLobby(host, guest, 1);
  await host.locator('#players [data-slot="3"][data-state="ready"]').waitFor();
  await reloadLobby(guest, host, 2);
  await host.locator('#players [data-slot="2"][data-state="ready"]').waitFor();
  await host.locator('#players [data-slot="3"][data-state="ready"]').waitFor();
  console.log('Priority seats stayed occupied, transferred the host to 1P, rebuilt peer links, and preserved assignments through reconnect.');
  await guest.evaluate(() => window.testVisibility(true));
  await host.locator('#start').click({timeout: 20000});
  assert.equal(transfers.get(guest), 1, 'The guest loads the ROM automatically');
  const socketsAtStart = guestSockets;
  await guest.locator('#match').waitFor();
  for (const page of [host, observer]) {
    await page.locator('#match-players li').nth(1).getByText('Отошёл', {exact: true}).waitFor();
  }
  await latestFrame(host, 140);
  assert.ok(await guest.evaluate(() => window.testMatch.hiddenPackets < 10),
    'The host sends no frame stream to a guest hidden at startup');
  assert.equal(await host.locator('#match-notice').isVisible(), false);
  assert.equal(await guest.locator('#roomcode').textContent(), code);
  await guest.evaluate(() => window.testVisibility(false));
  await guest.getByText('Матч продолжен.', {exact: true}).waitFor();
  await guest.waitForFunction(() => window.testMatch.draws >= 5);
  assert.equal(guestSockets, socketsAtStart);
  assert.equal(await guest.locator('#seat').textContent(), 'Твоё место 2');
  await observer.locator('#match-players li').nth(1).getByText('В игре', {exact: true}).waitFor();
  const guestGuide = guest.locator('[data-bindings="up down left right"]');
  assert.equal(await guestGuide.textContent(), 'W ↓ ← →');
  assert.equal(await host.locator('[data-bindings="up down left right"]').textContent(), '↑ ↓ ← →');
  await host.locator('#screen').focus();
  await host.keyboard.down('ArrowUp');
  await host.waitForFunction(() => window.testAudio.masks?.[0] === 1 && window.testAudio.masks[1] === 0);
  await host.keyboard.up('ArrowUp');
  await host.waitForFunction(() => window.testAudio.masks?.[0] === 0);
  await guest.locator('#screen').focus();
  await guest.keyboard.down('w');
  await guest.waitForFunction(() => window.testMatch.input === 1);
  await host.waitForFunction(() => window.testAudio.masks?.[1] === 1 && window.testAudio.masks[0] === 0);
  await openControls(guest, '#match .toolbar');
  await guest.waitForFunction(() => window.testMatch.input === 0);
  await guest.keyboard.up('w');
  const modalState = await guest.evaluate(() => ({draws: window.testMatch.draws, inputs: window.testMatch.nonzeroInputs}));
  await assignKey(guest, 'up', 'i');
  await guest.waitForFunction(count => window.testMatch.draws >= count + 5, modalState.draws);
  assert.equal(await guest.evaluate(() => window.testMatch.nonzeroInputs), modalState.inputs);
  assert.equal(await host.locator('#match-notice').isVisible(), false);
  await closeControls(guest, 'controls-save');
  assert.equal(await guest.evaluate(() => document.activeElement?.id), 'screen');
  assert.equal(await guestGuide.textContent(), 'I ↓ ← →');
  await guest.keyboard.press('w');
  assert.equal(await guest.evaluate(() => window.testMatch.nonzeroInputs), modalState.inputs);
  await guest.keyboard.down('i');
  await guest.waitForFunction(() => window.testMatch.input === 1);
  await guest.keyboard.up('i');
  await guest.waitForFunction(() => window.testMatch.input === 0);
  await openControls(guest, '#match .toolbar');
  await guest.locator('#controls-reset').click();
  await closeControls(guest, 'controls-save');
  assert.equal(await guestGuide.textContent(), '↑ ↓ ← →');
  assert.equal(await guest.locator('#roomcode').textContent(), code);
  assert.equal(guestSockets, socketsAtStart);
  console.log('Keyboard remapping worked on the home page, in the lobby, in fullscreen and during a live match.');
  await guest.evaluate(() => {
    window.testMatch.hiddenPackets = 0;
    window.testVisibility(true);
  });
  await latestFrame(host, 300);
  assert.ok(await guest.evaluate(() => window.testMatch.hiddenPackets < 10),
    'The host stops forwarding frames to a guest hidden during play');
  assert.equal(await host.locator('#match-notice').isVisible(), false);
  const draws = await guest.evaluate(() => {
    window.testVisibility(false);
    return window.testMatch.draws;
  });
  await guest.getByText('Матч продолжен.', {exact: true}).waitFor();
  await guest.waitForFunction(count => window.testMatch.draws >= count + 5, draws);
  assert.equal(guestSockets, socketsAtStart);
  assert.equal(await guest.locator('#roomcode').textContent(), code);
  await guest.evaluate(() => {
    window.testMatch.blockAnimation = true;
    const status = document.getElementById('status');
    const observer = new MutationObserver(() => {
      if (status.textContent === 'Синхронизируем матч…') {
        window.testMatch.blockAnimation = false;
        window.testMatch.caughtUpAfterStall = true;
        observer.disconnect();
      }
    });
    observer.observe(status, {childList: true});
  });
  await guest.waitForFunction(() => window.testMatch.caughtUpAfterStall, null, {polling: 50});
  await guest.getByText('Матч продолжен.', {exact: true}).waitFor();
  assert.equal(guestSockets, socketsAtStart);
  assert.equal(await host.locator('#match-notice').isVisible(), false);
  console.log('The guest kept its seat while hidden at startup, in play, and after a stalled frame loop.');
  await observer.locator('.masthead #leave').click();
  await host.getByText('Наблюдатель вышел из игры', {exact: true}).waitFor();
  for (const page of [host, guest]) {
    await page.locator('#match-players li').nth(2).getByText('Вышел', {exact: true}).waitFor();
  }
  await observer.close();
  for (const page of pages) await page.waitForFunction(() => {
    const canvas = document.querySelector('#screen');
    return canvas.clientWidth > 0 && canvas.width === 512 && canvas.height === 224;
  });
  const guide = guest.getByRole('list', {name: 'Управление с клавиатуры'});
  assert.equal(await guide.isVisible(), true);
  assert.deepEqual(await guide.locator('kbd').allTextContents(), ['↑ ↓ ← →', 'Z', 'X', 'Enter', 'Shift']);
  assert.deepEqual(await guide.locator('span').allTextContents(), ['Движение', 'A', 'B', 'START', 'SELECT']);
  const fitsMobile = await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  assert.ok(fitsMobile, 'Match controls fit a narrow mobile viewport');
  async function latestFrame(page, minimumFrame) {
    await page.waitForFunction(async minimum => {
      const open = indexedDB.open('goal3-match-checkpoints', 1);
      const db = await new Promise((resolve, reject) => {
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      return new Promise((resolve, reject) => {
        const session = JSON.parse(sessionStorage.getItem('goal3-t343-lobby-session-v1'));
        const request = db.transaction('latest').objectStore('latest').get(session.token);
        request.onsuccess = () => {
          db.close();
          resolve(request.result?.frame >= minimum);
        };
        request.onerror = () => { db.close(); reject(request.error); };
      });
    }, minimumFrame);
  }

  async function reloadMatch(player, observer, seat) {
    await Promise.all([
      observer.locator('#match-notice').waitFor({state: 'visible'}),
      observer.locator('#match-players').getByText(/Переподключается · [0-9]+ с/).waitFor(),
      player.reload({waitUntil: 'domcontentloaded'})
    ]);
    for (const page of [player, observer]) {
      await page.getByText('Матч продолжен.', {exact: true}).waitFor();
      assert.equal(await page.locator('#match').isVisible(), true);
      assert.equal(await page.locator('#match-notice').isVisible(), false);
      assert.equal(await page.locator('#roomcode').textContent(), code);
    }
    assert.equal(await player.locator('#seat').textContent(), 'Твоё место ' + seat);
  }

  await latestFrame(host, 30);
  await reloadMatch(guest, host, 2);
  await latestFrame(host, 80);
  await reloadMatch(host, guest, 1);
  await latestFrame(host, 130);
  console.log('Both players recovered their running match from a checkpoint after reload.');
  // Both active canvases keep receiving frames after signaling goes away.
  await server.close();
  await guest.evaluate(() => new Promise(resolve => setTimeout(resolve, 6000)));
  assert.equal(await guest.locator('#match').isVisible(), true);
  assert.equal(await host.locator('#match').isVisible(), true);
  assert.deepEqual(errors, []);
  console.log('Two Chromium pages joined by code, synchronized, and kept playing after signaling stopped.');
} catch (error) {
  console.error('Browser diagnostics:', diagnostics);
  console.error('Signaling trace:', JSON.stringify(signalTrace));
  console.error('Room statuses:', await Promise.all(browser?.contexts().flatMap(context => context.pages()).map(page => page.evaluate(() => ({
    status: document.getElementById('status')?.textContent,
    seat: document.getElementById('seat')?.textContent,
    players: [...document.querySelectorAll('#players .occupied')].map(card => ({slot: card.dataset.slot, state: card.dataset.state}))
  })).catch(() => null)) || []));
  throw error;
} finally {
  await browser?.close();
  web.close();
  if (server.http.listening) await server.close();
}
