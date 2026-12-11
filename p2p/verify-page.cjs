'use strict';
const assert = require('node:assert/strict');
const site = 'https://goal3.uplay2.ru/';

async function get(path) {
  const response = await fetch(new URL(path, site), {
    signal: AbortSignal.timeout(12000), headers: {'Cache-Control': 'no-cache'}
  });
  assert.equal(response.status, 200);
  return response;
}

(async () => {
  let error;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const html = await (await get('')).text();
      assert.match(html, /wss:\/\/goal3-api\.uplay2\.ru\/p2p\/ws/);
      const script = html.match(/src="(assets\/[a-f0-9]{16}\/client\.mjs)"/)?.[1];
      assert.ok(script, 'Missing content-addressed browser entry point');
      assert.match(html, /class="keyboard-guide"/);
      assert.match(html, /<a class="home-guide" href="\/guide\/">Справочник игрока<\/a>/);
      const guide = await get('guide/');
      assert.match(guide.headers.get('content-type'), /text\/html/);
      const guideHtml = await guide.text();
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
      console.log('Game page, browser client and WebAssembly served over HTTPS.');
      return;
    } catch (failure) {
      error = failure;
      if (attempt < 7) await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
  throw error;
})().catch(error => { console.error(error); process.exitCode = 1; });
