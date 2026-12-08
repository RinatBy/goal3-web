const MENU_HOVER_ENABLED = true;

const WIDTH = 256;
const HEIGHT = 224;
const SCAN_INTERVAL = 120;

const teams = ['Неккэцу', 'Италия', 'Германия', 'Аргентина', 'Бразилия', 'Камерун'];

function teamRows(left, right) {
  return teams.map((name, index) => {
    const top = 54 + index * 16;
    return [left, top, right, top + 14, name];
  });
}

const menus = [
  {
    letters: [[48, 15, 58, 25], [64, 13, 90, 25], [144, 13, 202, 25],
      [48, 174, 58, 185], [64, 172, 104, 186]],
    options: [
      [46, 10, 204, 28, 'Выбери режим игры'],
      [56, 35, 175, 51, 'Лига Nekketsu — игра на одного'],
      [60, 51, 219, 68, 'Пароль — продолжить игру по коду'],
      [60, 73, 175, 92, 'Матч вдвоём — игра друг против друга'],
      [60, 96, 188, 114, 'Пенальти — для одного или двух игроков'],
      [46, 170, 183, 188, 'Выбери сложность'],
      [60, 195, 101, 211, 'Легко'],
      [116, 195, 149, 211, 'Обычная сложность'],
      [163, 195, 214, 211, 'Сложно']
    ]
  },
  {
    // Require both player-number headings above the dots. The song list has
    // a similar dotted separator, but no lettering in the left heading area.
    letters: [[62, 12, 73, 25], [80, 14, 111, 25], [55, 38, 79, 48], [158, 38, 183, 48],
      [55, 48, 105, 53], [158, 48, 209, 53]],
    options: [
      [62, 10, 188, 26, 'Матч друг против друга'],
      [55, 37, 106, 53, 'Игроки 1 и 3'],
      [157, 37, 210, 53, 'Игроки 2 и 4'],
      ...teamRows(49, 111),
      ...teamRows(146, 216)
    ]
  },
  {
    // Three rows begin with a football icon. Only the active option stays bright.
    letters: [[62, 20, 74, 32], [89, 20, 133, 32], [62, 83, 74, 97],
      [90, 83, 134, 97], [29, 148, 42, 162], [49, 147, 91, 162]],
    options: [
      [62, 18, 211, 34, 'Где сыграем матч?'],
      [41, 43, 76, 57, 'Азия'],
      [87, 43, 123, 57, 'Африка'],
      [134, 43, 171, 57, 'Южная Америка'],
      [182, 43, 212, 57, 'Европа'],
      [62, 82, 205, 98, 'Выбери покрытие поля'],
      [87, 105, 107, 121, 'Трава'],
      [119, 105, 138, 121, 'Земля'],
      [150, 105, 172, 121, 'Песок'],
      [28, 146, 237, 163, 'Выбери состояние поля'],
      [46, 170, 84, 185, 'Отличное'],
      [94, 170, 132, 185, 'Нормальное'],
      [142, 170, 175, 185, 'Плохое'],
      [183, 170, 217, 185, 'Ужасное']
    ]
  },
  {
    // The title and menu labels are fixed, while the team name can change.
    letters: [[72, 12, 84, 24], [132, 12, 190, 25], [49, 133, 108, 146],
      [146, 133, 212, 146], [49, 181, 100, 195], [146, 181, 219, 195]],
    options: [
      [71, 11, 198, 26, 'Раздевалка команды'],
      [48, 132, 116, 147, 'Обсуждение тактики'],
      [145, 132, 214, 147, 'Прогноз погоды'],
      [41, 179, 104, 197, 'Начать матч'],
      [145, 179, 220, 197, 'Песня болельщиков']
    ]
  }
];

function hasLettering(pixels, stride, offset, [left, top, right, bottom]) {
  let light = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const color = pixels[offset + y * stride + x];
      if ((color >> 5 & 63) >= 29 && ++light >= 8) return true;
    }
  }
  return false;
}

function readMenu(pixels, width, height, stride) {
  if ((width !== WIDTH && width !== WIDTH * 2) ||
      (height !== HEIGHT && height !== HEIGHT + 16)) return;
  const top = (height - HEIGHT) / 2;
  const lefts = width === WIDTH ? [0] : [WIDTH / 2, 0, WIDTH];

  for (const left of lefts) {
    const offset = top * stride + left;
    const background = pixels[offset + 112 * stride + 12];
    const green = background >> 5 & 63;
    const blue = background & 31;
    if ((background >> 11) > 5 || green < 7 || green > 18 || blue < 4 || blue > 11) continue;
    if (pixels[offset + 30 * stride + 246] !== background ||
        pixels[offset + 193 * stride + 240] !== background) continue;

    const menu = menus.find(candidate => candidate.letters.every(
      box => hasLettering(pixels, stride, offset, box)));
    if (menu) return {menu, left, top};
  }
}

export function attachMenuHover(canvas) {
  if (!MENU_HOVER_ENABLED || !canvas.parentElement) return;
  const screen = canvas.parentElement;
  const highlight = document.createElement('div');
  highlight.className = 'menu-hover-highlight';
  highlight.hidden = true;
  const hint = document.createElement('div');
  hint.className = 'menu-hover-hint';
  hint.hidden = true;
  screen.append(highlight, hint);

  const events = new AbortController();
  const {signal} = events;
  let pointer, active, rendered;
  let nextScan = 0;

  function hide() {
    rendered = undefined;
    highlight.hidden = hint.hidden = true;
  }

  function clear() {
    pointer = active = undefined;
    nextScan = 0;
    hide();
  }

  function paint() {
    if (!active || !pointer) { hide(); return; }
    const bounds = canvas.getBoundingClientRect();
    const scale = Math.min(bounds.width / canvas.width, bounds.height / canvas.height);
    if (!scale) { hide(); return; }
    const imageLeft = bounds.left + (bounds.width - canvas.width * scale) / 2 + active.left * scale;
    const imageTop = bounds.top + (bounds.height - canvas.height * scale) / 2 + active.top * scale;
    const x = (pointer.x - imageLeft) / scale;
    const y = (pointer.y - imageTop) / scale;
    const option = active.menu.options.find(([x1, y1, x2, y2]) => x >= x1 && x < x2 && y >= y1 && y < y2);
    if (!option) { hide(); return; }
    if (rendered === option) return;
    rendered = option;

    const parent = screen.getBoundingClientRect();
    const left = imageLeft - parent.left - screen.clientLeft;
    const top = imageTop - parent.top - screen.clientTop;
    const [x1, y1, x2, y2, text] = option;
    highlight.hidden = hint.hidden = false;
    Object.assign(highlight.style, {
      left: left + x1 * scale + 'px', top: top + y1 * scale + 'px',
      width: (x2 - x1) * scale + 'px', height: (y2 - y1) * scale + 'px'
    });

    const gap = 8;
    const after = left + WIDTH * scale + gap;
    const rightRoom = screen.clientWidth - after - gap;
    const leftRoom = left - 2 * gap;
    const side = Math.max(leftRoom, rightRoom) >= 86;
    const hintWidth = Math.min(256, side ? Math.max(leftRoom, rightRoom) : screen.clientWidth - 2 * gap);
    hint.textContent = text;
    hint.style.left = '0px';
    hint.style.maxWidth = hintWidth + 'px';
    hint.classList.toggle('compact', hintWidth < 150);
    const hintLeft = side && rightRoom >= leftRoom ? after
      : side ? left - gap - hint.offsetWidth
      : Math.max(gap, Math.min(left + x1 * scale, screen.clientWidth - hint.offsetWidth - gap));
    const below = top + y2 * scale + gap;
    const hintTop = side ? top + (y1 + y2) * scale / 2 - hint.offsetHeight / 2
      : below + hint.offsetHeight <= screen.clientHeight ? below : top + y1 * scale - hint.offsetHeight - gap;
    hint.style.left = hintLeft + 'px';
    hint.style.top = Math.max(0, Math.min(hintTop, screen.clientHeight - hint.offsetHeight)) + 'px';
  }

  canvas.addEventListener('pointermove', event => {
    if (event.pointerType !== 'mouse') { clear(); return; }
    pointer = {x: event.clientX, y: event.clientY};
    paint();
  }, {signal});
  canvas.addEventListener('pointerleave', clear, {signal});
  window.addEventListener('resize', clear, {signal});
  window.addEventListener('scroll', clear, {capture: true, passive: true, signal});
  document.addEventListener('fullscreenchange', clear, {signal});

  return {
    frame(pixels, width, height, stride) {
      if (!pointer) return;
      const now = performance.now();
      if (now < nextScan) return;
      nextScan = now + SCAN_INTERVAL;
      const found = readMenu(pixels, width, height, stride);
      if (found?.menu !== active?.menu || found?.left !== active?.left || found?.top !== active?.top) {
        active = found;
        rendered = undefined;
        paint();
      }
    },
    dispose() {
      events.abort();
      highlight.remove();
      hint.remove();
    }
  };
}
