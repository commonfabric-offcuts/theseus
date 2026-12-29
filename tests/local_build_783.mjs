// Execute actual complete-Build renderer code, then the shared native oracle/comparator.
// CSS values below are a declaration model, never measured browser geometry.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { rendererFixture783,checkRenderers783 } from './cover_783_renderers.mjs';
import { WORDS783 } from './cover_783_oracle.mjs';
import { assertBuild783 } from './cover_783_comparator.mjs';
const [folder,phase]=process.argv.slice(2);
const subject=await import(pathToFileURL(path.join(folder,'reply-stacks.mjs')));
const {Reader}=await import(pathToFileURL(path.join(folder,'reader.mjs')));
const css=fs.readFileSync(path.join(folder,'stack-look.css'),'utf8');
// Model the final rail rule or the archived folder rule, not earlier overridden declarations.
const rules=[...css.matchAll(/\.reply-stack\s*>\s*\.dossier-cover\s*\{([^}]+)\}/g)];
const rule=rules.map(m=>m[1]).filter(text=>text.includes('background:')).at(-1);
assert.ok(rule,'actual cover rule');
const properties=new Map(rule.split(';').filter(s=>s.includes(':')).map(s=>s.split(':').map(v=>v.trim())));
const folders=[...css.matchAll(/^\s*--stack-folder:\s*(#[\da-f]{6});/gmi)].map(m=>m[1]);
assert.equal(folders.length,2,'light and dark folder declarations');
const rgb=value=>value?.replace(/#([0-9a-f]{6})\b/gi,(_,hex)=>'rgb('+hex.match(/../g).map(pair=>parseInt(pair,16)).join(', ')+')');
const cover={stands:WORDS783.stands,waiting:[{text:WORDS783.wait,default:WORDS783.default}],payload:{text:WORDS783.payload,seq:2,message_id:'a',kind:'answer'},owner:'person'};
const rows=[{id:'r',topic_id:'t',seq:1,body:'Root',author_id:'person',acts:{cover}},{id:'a',topic_id:'t',seq:2,body:'Answer',author_id:'agent',reply_to:'r',acts:{}}];
const f=rendererFixture783(rows,'person',subject.arrangeStacks,subject.stackState,Reader);const drawn=checkRenderers783(f,'r',cover);
for(const theme of ['light','dark']) {
  const folderBackground=rgb(folders[theme==='light'?0:1]);
  const property=name=>rgb(properties.get(name)?.replace(/var\((--[\w-]+)\)/g, (raw,key)=>
    key==='--stack-folder'?folderBackground:properties.get(key)??raw));
  const at={...drawn,visible:true,background:property('background'),folderBackground,
    backgroundImage:property('background-image') ?? 'none',
    shadow:property('box-shadow'),borders:Array(4).fill(property('border')),
    cover:{top:60,bottom:150,left:8,right:300,width:292,height:90},tab:{bottom:60},folder:{left:0,right:310},faces:[{top:151}],overflow:0};
  console.log(JSON.stringify({phase,theme,model:'actual renderer DOM + source CSS declarations; geometry model only',at,comparison:assertBuild783(at,phase)}));
}
