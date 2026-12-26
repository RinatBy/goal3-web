'use strict';
// Page layout only; the hashed emulator, game client, controls and server are unchanged.
const CSS = "\n/* Keep the browser's height-fitting match layout, but remove the empty frame. */\n#match:not(:fullscreen) .screen {\n  background: transparent;\n  border: 0;\n  border-radius: 0;\n  box-shadow: none;\n  overflow: visible;\n}\n#match:not(:fullscreen) .screen > canvas {\n  background: transparent;\n}\n@media (min-width:761px) and (min-height:500px) {\n  @supports (width: 1cqh) {\n    #match:not(:fullscreen) .screen {\n      container-type: size;\n      place-items: center;\n    }\n    #match:not(:fullscreen) .screen > canvas {\n      width: min(100%, calc(100cqh * var(--match-frame-ratio, 1.5714285714285714)));\n      height: auto;\n      max-height: 100%;\n      object-fit: contain;\n    }\n  }\n}\n/* Match the visible frame, while retaining a usable minimum for the controls. */\nmain:has(#match:not([hidden], :fullscreen)) > .masthead,\nmain:has(#match:not([hidden], :fullscreen)) > #status,\nmain:has(#match:not([hidden], :fullscreen)) > footer,\n#match:not(:fullscreen) > #match-notice {\n  width: min(100%, max(440px, var(--match-frame-width, 100%)));\n  margin-inline: auto;\n}\n#match:not(:fullscreen) > .touch {\n  width: min(100%, max(600px, var(--match-frame-width, 100%)));\n  margin-inline: auto;\n}\n";

function frameLayout() {
  const match = document.getElementById('match');
  const canvas = document.getElementById('screen');
  if (!match || !canvas || typeof ResizeObserver !== 'function') return;
  const main = match.closest('main');
  if (!main) return;
  let queued = 0;
  let lastWidth = -1;
  let lastRatio = 0;
  function schedule() {
    if (queued) return;
    queued = requestAnimationFrame(() => {
      queued = 0;
      if (match.hidden || document.fullscreenElement === match || !canvas.width || !canvas.height) return;
      const ratio = canvas.width / canvas.height;
      if (ratio !== lastRatio) {
        lastRatio = ratio;
        main.style.setProperty('--match-frame-ratio', String(ratio));
      }
      const bounds = canvas.getBoundingClientRect();
      const visibleWidth = Math.min(bounds.width, bounds.height * ratio);
      if (visibleWidth > 0 && Math.abs(visibleWidth - lastWidth) > 0.25) {
        lastWidth = visibleWidth;
        main.style.setProperty('--match-frame-width', visibleWidth.toFixed(2) + 'px');
      }
    });
  }
  const resize = new ResizeObserver(schedule);
  resize.observe(canvas);
  // Canvas resolution may change; only layout is affected.
  const dimensions = new MutationObserver(schedule);
  dimensions.observe(canvas, {attributes: true, attributeFilter: ['width', 'height']});
  document.addEventListener('fullscreenchange', schedule);
  schedule();
}

function decorateMatchFrame(html) {
  if (!html.includes('</head>') || !html.includes('</body>') || html.includes('id="match-frame-css"')) throw Error('Unexpected game markup for frame styling');
  return html.replace('</head>', '<style id="match-frame-css">\n'+CSS+'\n</style>\n</head>')
    .replace('</body>', '<script id="match-frame-layout">('+frameLayout.toString()+')();</script>\n</body>');
}

module.exports = {decorateMatchFrame};
