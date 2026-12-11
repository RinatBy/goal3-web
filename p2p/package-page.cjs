'use strict';
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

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
fs.copyFileSync(path.join(source, 'guide.html'), path.join(output, 'guide.html'));
fs.writeFileSync(path.join(output, '.nojekyll'), '');
fs.writeFileSync(path.join(output, 'CNAME'), 'goal3.uplay2.ru\n');
console.log('Packaged browser game and corresponding emulator source: ' + assetDir);
