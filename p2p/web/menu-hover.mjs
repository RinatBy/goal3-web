const MENU_HOVER_ENABLED = true;

const WIDTH = 256;
const HEIGHT = 224;
const FRAME_WIDTH = 512;
const OFFSET = (FRAME_WIDTH - WIDTH) / 2;
const SCAN_INTERVAL = 120;

const options = [
  [46, 10, 204, 28, 'Выбери режим игры'],
  [56, 35, 175, 51, 'Лига Nekketsu — игра на одного'],
  [60, 51, 219, 68, 'Пароль — продолжить игру по коду'],
  [60, 73, 175, 92, 'Матч вдвоём — игра друг против друга'],
  [60, 96, 188, 114, 'Пенальти — для одного или двух игроков'],
  [46, 170, 183, 188, 'Выбери сложность'],
  [60, 195, 101, 211, 'Легко'],
  [116, 195, 149, 211, 'Обычная сложность'],
  [163, 195, 214, 211, 'Сложно']
];

const lettering = [
  [48, 15, 58, 25], [64, 13, 90, 25], [144, 13, 202, 25],
  [48, 174, 58, 185], [64, 172, 104, 186]
];

function isModeMenu(pixels, width, height, stride) {
  if (width !== FRAME_WIDTH || height !== HEIGHT) return false;
  const background = pixels[112 * stride + OFFSET + 12];
  const green = (background >> 5) & 63;
  const blue = background & 31;
  if ((background >> 11) > 5 || green < 7 || green > 18 || blue < 4 || blue > 11) return false;
  if (pixels[30 * stride + OFFSET + 220] !== background ||
      pixels[193 * stride + OFFSET + 25] !== background) return false;

  // The same five fixed areas contain the two menu headings and their ball icons.
  return lettering.every(([left, top, right, bottom]) => {
    let light = 0;
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        const color = pixels[y * stride + OFFSET + x];
        if (((color >> 5) & 63) >= 29) light++;
        if (light >= 8) return true;
      }
    }
    return false;
  });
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
  let hover;
  let menu = false;
  let nextScan = 0;

  function clear() {
    hover = undefined;
    menu = false;
    nextScan = 0;
    highlight.hidden = hint.hidden = true;
  }

  function paint() {
    highlight.hidden = hint.hidden = !menu || !hover;
    if (hint.hidden) return;
    const {option, left, top, scale, areaWidth, areaHeight} = hover;
    const [x1, y1, x2, y2, text] = option;
    Object.assign(highlight.style, {
      left: left + x1 * scale + 'px', top: top + y1 * scale + 'px',
      width: (x2 - x1) * scale + 'px', height: (y2 - y1) * scale + 'px'
    });
    const hintLeft = left + WIDTH * scale + 8;
    const hintWidth = Math.min(256, areaWidth - hintLeft - 8);
    hint.hidden = hintWidth < 64;
    if (hint.hidden) return;
    hint.textContent = text;
    hint.style.left = hintLeft + 'px';
    hint.style.maxWidth = hintWidth + 'px';
    hint.classList.toggle('compact', hintWidth < 130);
    const center = top + (y1 + y2) / 2 * scale;
    hint.style.top = Math.max(0, Math.min(center - hint.offsetHeight / 2, areaHeight - hint.offsetHeight)) + 'px';
  }

  function move(event) {
    if (event.pointerType !== 'mouse' || canvas.width !== FRAME_WIDTH || canvas.height !== HEIGHT) {
      clear();
      return;
    }
    const bounds = canvas.getBoundingClientRect();
    const scale = Math.min(bounds.width / FRAME_WIDTH, bounds.height / HEIGHT);
    if (!scale) { clear(); return; }
    const imageLeft = bounds.left + (bounds.width - WIDTH * scale) / 2;
    const imageTop = bounds.top + (bounds.height - HEIGHT * scale) / 2;
    const x = (event.clientX - imageLeft) / scale;
    const y = (event.clientY - imageTop) / scale;
    const option = options.find(([x1, y1, x2, y2]) => x >= x1 && x < x2 && y >= y1 && y < y2);
    if (!option) { clear(); return; }
    if (hover?.option === option) return;
    const parent = screen.getBoundingClientRect();
    hover = {
      option, scale,
      left: imageLeft - parent.left - screen.clientLeft,
      top: imageTop - parent.top - screen.clientTop,
      areaWidth: screen.clientWidth,
      areaHeight: screen.clientHeight
    };
    paint();
  }

  canvas.addEventListener('pointermove', move, {signal});
  canvas.addEventListener('pointerleave', clear, {signal});
  window.addEventListener('resize', clear, {signal});
  window.addEventListener('scroll', clear, {capture: true, passive: true, signal});
  document.addEventListener('fullscreenchange', clear, {signal});

  return {
    frame(pixels, width, height, stride) {
      if (!hover) return;
      const now = performance.now();
      if (now < nextScan) return;
      nextScan = now + SCAN_INTERVAL;
      const found = isModeMenu(pixels, width, height, stride);
      if (menu !== found) {
        menu = found;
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
