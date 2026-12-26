'use strict';
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const site = 'https://goal3.uplay2.ru/';

async function get(path) {
  const response = await fetch(new URL(path, site), {
    signal: AbortSignal.timeout(12000), headers: {'Cache-Control': 'no-cache'}
  });
  assert.equal(response.status, 200);
  return response;
}

function verifyWinter(html) {
  assert.match(html, /<style id="ny-weather-css">/);
  const overlay = html.match(/<div class="ny-weather" aria-hidden="true" inert>/);
  assert.ok(overlay && overlay.index < html.indexOf('<main'), 'Seasonal decoration must precede the interface');
  assert.match(html, /\.ny-weather \{[^}]*pointer-events:none[^}]*z-index:0/);
  assert.match(html, /body > main \{position:relative;z-index:1\}/);
  assert.equal((html.match(/class="ny-flake"/g) || []).length, 54);
  assert.equal((html.match(/class="ny-swag"/g) || []).length, 5);
  assert.equal((html.match(/class="ny-bulb(?: ny-twinkle)?"/g) || []).length, 44);
  assert.equal((html.match(/class="ny-bulb ny-twinkle"/g) || []).length, 10);
  assert.match(html, /calc\(var\(--pulse\) \* \.315\)/);
}

(async () => {
  let error;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const html = await (await get('')).text();
      verifyWinter(html);
      assert.match(html, /<style id="match-frame-css">/);
      assert.match(html, /#match:not\(:fullscreen\) \.screen \{\s*background: transparent;/);
      assert.match(html, /<script id="match-frame-layout">/);
      assert.match(html, /--match-frame-width/);
      assert.match(html, /wss:\/\/goal3-api\.uplay2\.ru\/p2p-t343\/ws/);
      const script = html.match(/src="(assets\/[a-f0-9]{16}\/client\.mjs)"/)?.[1];
      assert.equal(script, 'assets/2ce04975159889ef/client.mjs');
      assert.match(html, /<title>Goal 3 Online<\/title>/);
      assert.match(html, /<h1>Goal 3 <em>Online<\/em><\/h1>/);
      assert.match(html, /style-fit-de142210\.css/);
      assert.match(html, /class="keyboard-guide"/);
      assert.match(html, /<a class="home-guide" href="\/guide\/">Справочник игрока<\/a>/);
      const guide = await get('guide/');
      assert.match(guide.headers.get('content-type'), /text\/html/);
      const guideHtml = await guide.text();
      verifyWinter(guideHtml);
      assert.match(guideHtml, /<title>Goal 3 Online — Справочник игрока<\/title>/);
      assert.match(guideHtml, /<link rel="canonical" href="https:\/\/goal3\.uplay2\.ru\/guide\/">/);
      assert.match(guideHtml, /<a class="back" href="\/">Вернуться в игру<\/a>/);
      const legacyGuide = await (await get('guide.html')).text();
      assert.match(legacyGuide, /location\.replace\('\/guide\/' \+ location\.search \+ location\.hash\)/);
      assert.match(guideHtml, /Основное управление/);
      assert.match(guideHtml, /Как сделать суперудар/);
      const style = await (await get(script.replace('client.mjs', 'style.css'))).text();
      assert.match(style, /\.lobby-actions:has\(button:not\(\[hidden\]\)\)/);
      const client = await (await get(script)).text();
      assert.match(client, /PeerRoom/);
      assert.match(client, /\u0421\u043e\u0437\u0434\u0430\u0442\u044c \u043a\u043e\u043c\u043d\u0430\u0442\u0443/);
      assert.doesNotMatch(client, /\uFFFD/);
      const wasm = await get(script.replace('client.mjs', 'goal3-core.wasm'));
      assert.match(wasm.headers.get('content-type'), /application\/wasm/);
      const bytes = Buffer.from(await wasm.arrayBuffer());
      assert.equal(bytes.subarray(0, 4).toString('hex'), '0061736d');
      const files = ["Authors","Copying","bridge.c","build.sh","checkpoint.mjs","client.mjs","fceumm-mod-source.tar.gz","game-core.mjs","goal3-core.mjs","goal3-core.wasm","keyboard-settings.mjs","menu-hover.mjs","peer-room.mjs","style-fit-de142210.css","style.css"];
      const digest = createHash('sha256');
      for (const name of files) {
        const response = await get('assets/2ce04975159889ef/' + name);
        digest.update(Buffer.from(await response.arrayBuffer()));
      }
      assert.equal(digest.digest('hex'), '94885663ac06869bc5c9ca4db92522933b470622d9a15b9ba709c20358bb27a0', 'Published T343 assets differ from tested release');
      const game = await (await get('assets/2ce04975159889ef/game-core.mjs')).text();
      const rom = game.match(/const ROM_SHA256 = '([a-f0-9]{64})';/)?.[1];
      assert.ok(rom, 'Missing T343 ROM fingerprint');
      const preflight = await fetch('https://goal3-api.uplay2.ru/p2p-t343/rom/' + rom, {
        method: 'OPTIONS',
        headers: {Origin: 'https://goal3.uplay2.ru', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization'},
        signal: AbortSignal.timeout(12000)
      });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://goal3.uplay2.ru');
      console.log('Game page, guide, exact T343 Wide assets and ROM authorization preflight verified over HTTPS.');
      return;
    } catch (failure) {
      error = failure;
      if (attempt < 7) await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
  throw error;
})().catch(error => { console.error(error); process.exitCode = 1; });
