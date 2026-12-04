'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..');
const output=path.join(root,'_site');
const files=['index.html','client.js','style.css','jsmpeg.min.js','JSMPEG-LICENSE.txt'];
fs.mkdirSync(output,{recursive:true});
for(const file of fs.readdirSync(output)){
 assert.match(file,/^(index\.html|client(?:\.[a-f0-9]{12})?\.js|style(?:\.[a-f0-9]{12})?\.css|jsmpeg\.min(?:\.[a-f0-9]{12})?\.js|JSMPEG-LICENSE\.txt|CNAME|\.nojekyll)$/);
 fs.unlinkSync(path.join(output,file));
}
const names={};
for(const file of files.filter(file=>file!=='index.html')){
 const bytes=fs.readFileSync(path.join(root,'cloud/web',file));
 const hash=createHash('sha256').update(bytes).digest('hex').slice(0,12);
 names[file]=/\.(js|css)$/.test(file)?file.replace(/(\.[^.]+)$/,'.'+hash+'$1'):file;
 fs.writeFileSync(path.join(output,names[file]),bytes);
}
let html=fs.readFileSync(path.join(root,'cloud/web/index.html'),'utf8').replace('</head>',
 '<meta name="goal3-api" content="https://goal3-api.uplay2.ru/cloud/"></head>');
for(const [file,name] of Object.entries(names))html=html.replaceAll('"'+file+'"','"'+name+'"');
fs.writeFileSync(path.join(output,'index.html'),html);
fs.writeFileSync(path.join(output,'CNAME'),'goal3.uplay2.ru\n');
fs.writeFileSync(path.join(output,'.nojekyll'),'');
assert.match(html,/name="goal3-api" content="https:\/\/goal3-api\.uplay2\.ru\/cloud\/"/);
assert.match(html,/id="create"/);
assert.doesNotMatch(html,/START_LOCAL|host\.html|trycloudflare/);
assert.deepEqual(fs.readdirSync(output).sort(),['index.html',...Object.values(names),'CNAME','.nojekyll'].sort());
console.log('Cloud page built: GitHub Pages frontend, direct VDS API, no private runtime files.');
