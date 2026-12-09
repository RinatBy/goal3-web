const STORAGE_KEY = 'goal3-keyboard-v1';
const ACTIONS = [
  {id: 'up', label: 'Вверх', bit: 1, defaults: ['ArrowUp']},
  {id: 'down', label: 'Вниз', bit: 2, defaults: ['ArrowDown']},
  {id: 'left', label: 'Влево', bit: 4, defaults: ['ArrowLeft']},
  {id: 'right', label: 'Вправо', bit: 8, defaults: ['ArrowRight']},
  {id: 'a', label: 'A', bit: 16, defaults: ['KeyZ']},
  {id: 'b', label: 'B', bit: 32, defaults: ['KeyX']},
  {id: 'start', label: 'Start', bit: 64, defaults: ['Enter', 'NumpadEnter']},
  {id: 'select', label: 'Select', bit: 128, defaults: ['ShiftLeft', 'ShiftRight']}
];

function defaultBindings() {
  return Object.fromEntries(ACTIONS.map(({id, defaults}) => [id, [...defaults]]));
}

function validCode(code) {
  return typeof code === 'string' && /^[A-Za-z][A-Za-z0-9]{0,40}$/.test(code) &&
    !['Tab', 'Escape', 'Unidentified', 'MetaLeft', 'MetaRight'].includes(code);
}

function validatedBindings(value) {
  const used = new Set();
  const bindings = {};
  for (const action of ACTIONS) {
    const codes = value?.[action.id];
    if (!Array.isArray(codes) || !codes.length ||
        (codes.length > 1 && codes.join(' ') !== action.defaults.join(' '))) return;
    for (const code of codes) {
      if (!validCode(code) || used.has(code)) return;
      used.add(code);
    }
    bindings[action.id] = [...codes];
  }
  return bindings;
}

function loadBindings() {
  try {
    return validatedBindings(JSON.parse(localStorage.getItem(STORAGE_KEY))) || defaultBindings();
  } catch {
    return defaultBindings();
  }
}

function createLookup(bindings) {
  const lookup = new Map();
  for (const {id, bit} of ACTIONS) {
    for (const code of bindings[id]) lookup.set(code, bit);
  }
  return lookup;
}

function keyLabel(code) {
  const names = {
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
    Space: 'Пробел', ShiftLeft: 'Shift L', ShiftRight: 'Shift R',
    ControlLeft: 'Ctrl L', ControlRight: 'Ctrl R',
    AltLeft: 'Alt L', AltRight: 'Alt R',
    NumpadEnter: 'Num Enter', Backquote: '`', Minus: '-', Equal: '=',
    BracketLeft: '[', BracketRight: ']', Backslash: 'Обратная черта',
    Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/'
  };
  if (Object.hasOwn(names, code)) return names[code];
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (code.startsWith('Numpad')) return 'Num ' + code.slice(6);
  return code;
}

function bindingLabel(codes) {
  if (codes.length > 1 && codes.includes('Enter')) return 'Enter';
  if (codes.length > 1 && codes.includes('ShiftLeft')) return 'Shift';
  return codes.map(keyLabel).join(' / ');
}

export function setupKeyboardSettings({parent, onOpen, onClose}) {
  const dialog = document.getElementById('controls-dialog');
  const title = document.getElementById('controls-title');
  const message = document.getElementById('controls-message');
  const fields = [...dialog.querySelectorAll('[data-key]')];
  const hints = [...document.querySelectorAll('[data-bindings]')];
  let bindings = loadBindings();
  let lookup = createLookup(bindings);
  let draft;

  function closeDialog() {
    if (!dialog.open) return;
    dialog.close();
    // Restore input synchronously. The native close event is queued and could
    // otherwise release a newly pressed gameplay key after the dialog closes.
    onClose();
  }

  function updateFields() {
    for (const field of fields) field.value = bindingLabel(draft[field.dataset.key]);
  }

  function updateHints() {
    for (const hint of hints) {
      hint.textContent = hint.dataset.bindings.split(' ').map(id => bindingLabel(bindings[id])).join(' ');
    }
  }

  for (const button of document.querySelectorAll('[data-controls]')) {
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-controls', 'controls-dialog');
    button.addEventListener('keydown', event => {
      if (['Enter', 'NumpadEnter', 'Space'].includes(event.code)) event.stopPropagation();
    });
    button.addEventListener('click', () => {
      if (dialog.open) return;
      draft = structuredClone(bindings);
      message.textContent = '';
      updateFields();
      parent().append(dialog);
      onOpen();
      dialog.showModal();
      title.focus({preventScroll: true});
    });
  }

  dialog.addEventListener('keydown', event => {
    const field = event.target.closest?.('[data-key]');
    if (!field || event.code === 'Tab' || event.code === 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || event.metaKey) return;
    if (!validCode(event.code)) {
      message.textContent = 'Выбери другую клавишу.';
      return;
    }
    const id = field.dataset.key;
    const existing = ACTIONS.find(action => action.id !== id && draft[action.id].includes(event.code));
    if (existing) {
      message.textContent = 'Эта клавиша уже назначена на «' + existing.label + '».';
      return;
    }
    draft[id] = [event.code];
    updateFields();
    message.textContent = '';
    title.focus({preventScroll: true});
  });

  document.getElementById('controls-reset').onclick = () => {
    draft = defaultBindings();
    message.textContent = '';
    updateFields();
  };
  document.getElementById('controls-close').onclick = closeDialog;
  document.getElementById('controls-save').onclick = () => {
    bindings = draft;
    lookup = createLookup(bindings);
    updateHints();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(bindings));
    } catch {
      message.textContent = 'Клавиши применены в этой вкладке, но браузер не сохранил их.';
      return;
    }
    closeDialog();
  };
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    closeDialog();
  });

  updateHints();
  return {
    get open() { return dialog.open; },
    mask: code => lookup.get(code) || 0,
    close: closeDialog
  };
}
