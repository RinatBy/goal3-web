'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const output=path.join(root,'_site');
const files=['index.html','client.js','style.css','jsmpeg.min.js','JSMPEG-LICENSE.txt'];
fs.mkdirSync(output,{recursive:true});
for(const file of files)fs.copyFileSync(path.join(root,'cloud/web',file),path.join(output,file));
const html=fs.readFileSync(path.join(output,'index.html'),'utf8').replace('</head>',
 '<meta name="goal3-api" content="https://goal3-api.uplay2.ru/cloud/"></head>');
fs.writeFileSync(path.join(output,'index.html'),html);
fs.writeFileSync(path.join(output,'CNAME'),'goal3.uplay2.ru\n');
fs.writeFileSync(path.join(output,'.nojekyll'),'');
assert.match(html,/name="goal3-api" content="https:\/\/goal3-api\.uplay2\.ru\/cloud\/"/);
assert.match(html,/id="create"/);
assert.doesNotMatch(html,/START_LOCAL|host\.html|trycloudflare/);
assert.deepEqual(fs.readdirSync(output).sort(),[...files,'CNAME','.nojekyll'].sort());
console.log('Cloud page built: GitHub Pages frontend, direct VDS API, no private runtime files.');
