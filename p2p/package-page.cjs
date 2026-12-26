'use strict';
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {decorateWinter} = require('./winter-theme.cjs');
const {decorateMatchFrame} = require('./match-frame.cjs');

const source = path.resolve(process.argv[2] || '_p2p');
const output = path.resolve(process.argv[3] || '_site');
const assets = [
  'style.css', 'client.mjs', 'peer-room.mjs', 'game-core.mjs', 'menu-hover.mjs', 'checkpoint.mjs', 'keyboard-settings.mjs', 'goal3-core.mjs',
  'goal3-core.wasm', 'fceumm-mod-source.tar.gz', 'bridge.c', 'build.sh', 'Copying', 'Authors'
];
const hash = createHash('sha256');
for (const name of assets) hash.update(fs.readFileSync(path.join(source, name)));
const assetDir = 'assets/' + hash.digest('hex').slice(0, 16);
fs.mkdirSync(path.join(output, assetDir), {recursive: true});
for (const name of assets) fs.copyFileSync(path.join(source, name), path.join(output, assetDir, name));
const html = fs.readFileSync(path.join(source, 'index.html'), 'utf8')
  .replace('href="style.css"', 'href="' + assetDir + '/style.css"')
  .replace('src="client.mjs"', 'src="' + assetDir + '/client.mjs"')
  .replace('href="Copying"', 'href="' + assetDir + '/Copying"')
  .replace('href="fceumm-mod-source.tar.gz"', 'href="' + assetDir + '/fceumm-mod-source.tar.gz"')
  .replace('href="bridge.c"', 'href="' + assetDir + '/bridge.c"')
  .replace('href="build.sh"', 'href="' + assetDir + '/build.sh"');
fs.writeFileSync(path.join(output, 'index.html'), html);
// The canonical guide is a clean directory URL; keep old links working.
fs.mkdirSync(path.join(output, 'guide'), {recursive: true});
fs.writeFileSync(path.join(output, 'guide', 'index.html'), decorateWinter(fs.readFileSync(path.join(source, 'guide.html'), 'utf8')));
fs.writeFileSync(path.join(output, 'guide.html'), "<!doctype html>\n<html lang=\"ru\">\n<head>\n  <meta charset=\"utf-8\">\n  <title>Справочник игрока — Goal 3 Online</title>\n  <link rel=\"canonical\" href=\"https://goal3.uplay2.ru/guide/\">\n  <script>location.replace('/guide/' + location.search + location.hash);</script>\n  <noscript><meta http-equiv=\"refresh\" content=\"0;url=/guide/\"></noscript>\n</head>\n<body><p>Справочник перенесён: <a href=\"/guide/\">открыть страницу</a>.</p></body>\n</html>\n");
fs.writeFileSync(path.join(output, '.nojekyll'), '');
fs.writeFileSync(path.join(output, 'CNAME'), 'goal3.uplay2.ru\n');
console.log('Packaged browser game and corresponding emulator source: ' + assetDir);


// Promote the already-tested T343 Wide release without rebuilding it on Timeweb.
// The original package above remains intact for a fast rollback.
const assert = require('node:assert/strict');
const t343Base = new URL('https://goal3-api.uplay2.ru/t343/wide-polish.2ce04975159889ef/');
const t343AssetDir = 'assets/2ce04975159889ef';
const t343Files = [
  "Authors",
  "Copying",
  "bridge.c",
  "build.sh",
  "checkpoint.mjs",
  "client.mjs",
  "fceumm-mod-source.tar.gz",
  "game-core.mjs",
  "goal3-core.mjs",
  "goal3-core.wasm",
  "keyboard-settings.mjs",
  "menu-hover.mjs",
  "peer-room.mjs",
  "style-fit-de142210.css",
  "style.css"
];
const t343AssetsSha256 = '94885663ac06869bc5c9ca4db92522933b470622d9a15b9ba709c20358bb27a0';
const t343IndexSha256 = '121b45daaddb9ef6f9ddca228cf9098e0e4f5325cd72ea55950af68109c2c5a9';

async function download(relative) {
  let error;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const url = new URL(relative, t343Base);
      const response = await fetch(url, {redirect: 'error', signal: AbortSignal.timeout(45000)});
      assert.equal(response.status, 200, 'Unable to retrieve ' + url);
      return Buffer.from(await response.arrayBuffer());
    } catch (failure) {
      error = failure;
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
  throw error;
}

function replaceExactly(html, before, after) {
  assert.equal(html.split(before).length, 2, 'Unexpected test page markup: ' + before);
  return html.replace(before, after);
}

async function promoteT343() {
  const [index, ...files] = await Promise.all([
    download('index.html'),
    ...t343Files.map(name => download(t343AssetDir + '/' + name))
  ]);
  assert.equal(createHash('sha256').update(index).digest('hex'), t343IndexSha256, 'T343 index changed');
  const digest = createHash('sha256');
  for (const file of files) digest.update(file);
  assert.equal(digest.digest('hex'), t343AssetsSha256, 'T343 assets changed');
  let html = index.toString('utf8');
  assert.match(html, /wss:\/\/goal3-api\.uplay2\.ru\/p2p-t343\/ws/);
  html = replaceExactly(html, '<title>Goal 3 Online — тест T343</title>', '<title>Goal 3 Online</title>');
  html = replaceExactly(html, '<h1>Goal 3 <em>T343 Wide</em></h1>', '<h1>Goal 3 <em>Online</em></h1>');
  html = replaceExactly(html, 'href="https://goal3.uplay2.ru/guide/"', 'href="/guide/"');
  fs.mkdirSync(path.join(output, t343AssetDir), {recursive: true});
  for (let i = 0; i < t343Files.length; i++) {
    fs.writeFileSync(path.join(output, t343AssetDir, t343Files[i]), files[i]);
  }
  fs.writeFileSync(path.join(output, 'index.html'), decorateMatchFrame(decorateWinter(html)));
  console.log('Promoted verified T343 Wide release: ' + t343AssetDir);
}

promoteT343().catch(error => { console.error(error); process.exitCode = 1; });
