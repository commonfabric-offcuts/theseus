// Actual-app1044 Send/recovery with explicitly seeded alternative journal rows; isolated CoreHTTP.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,writeFile,readFile,rm,access} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import net from 'node:net';
import {fixtureControl} from './fixture_control.mjs';
const api=await import(process.env.AIM_PLAYWRIGHT_CORE),engine=process.env.AIM_ENGINE??'chromium',out=process.argv[2],width=+(process.env.AIM_WIDTH??1280),look=process.env.AIM_LOOK??'bookends',baseline=process.argv.includes('--baseline');
await mkdir(out,{recursive:true});const producerBody=await readFile(new URL(import.meta.url));await writeFile(out+'/producer.mjs',producerBody);
const sha=b=>createHash('sha256').update(b).digest('hex'),producer=sha(producerBody),files=['api.mjs','app.mjs','app-session.mjs','editor.mjs','journal.mjs','upload-state.mjs','writing-helpers.mjs','inline-composer.mjs','compose-bar.mjs','pane-keys.mjs','session.mjs','reader.mjs','review-differences.mjs','writing-comparison.mjs','uploads.mjs','aim.css','index.html'];
const hashes=Object.fromEntries(await Promise.all(files.map(async p=>[p,sha(await readFile('web/'+p))])));
// The seed document imports raw files. The app requests the selected graph,
// where an owner's entire implementation may live in a startup chunk.
const { html, assets, owners } = JSON.parse(execFileSync('/usr/bin/python3', ['-B', '-c', String.raw`
import json, re, sys
from hashlib import sha256
from aim_next.web_build import load
sys.path.insert(0, "tests")
from served_modules import page_imports
build = load("web")
imports = page_imports(build.index, build.stamp)
assets, owners = {}, {}
def observe(name, path):
    body = build.asset(path)
    assets[path] = [name, sha256(body).hexdigest()]
    return body
for name in build.files:
    if name.endswith((".js", ".mjs")):
        observe(name, "/" + name)
for name in sys.argv[1:]:
    if name == "index.html":
        path = "/"
    elif name.endswith(".css"):
        path = imports["/"] + name
    else:
        path = imports["/" + name]
    body = observe(name, path)
    facade = re.fullmatch(rb"export \{[^{}]+\} from '\./(startup-[\w-]+\.mjs)';\s*", body)
    if facade and name in build.startup_modules:
        chunk = facade[1].decode()
        path = imports["/" + chunk]
        if path not in assets:
            observe(chunk, path)
    owners[name] = path
print(json.dumps(dict(html=build.index.decode(), assets=assets, owners=owners)))
`, ...files], { encoding: 'utf8' }));
const renderedHTML=Buffer.from(html),renderedHTMLHash=sha(renderedHTML);await writeFile(out+'/rendered-index.html',renderedHTML);
const buildInputs={renderer:sha(await readFile('aim_next/web_build.py')),boot:sha(await readFile('web/boot.js'))};await writeFile(out+'/web_build.py',await readFile('aim_next/web_build.py'));await writeFile(out+'/boot.js',await readFile('web/boot.js'));
const head=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),tree=execFileSync('git',['rev-parse','HEAD^{tree}'],{encoding:'utf8'}).trim();
const load=+execFileSync('/usr/bin/uptime',{encoding:'utf8'}).match(/load averages?:\s*([0-9.]+)/)[1];assert.ok(load<12);
const ps=()=>execFileSync('/bin/ps',['-axo','pid=,ppid=,command='],{encoding:'utf8'}).split('\n').flatMap(s=>{const m=s.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/);return m?[{pid:+m[1],ppid:+m[2],command:m[3]}]:[];});
const fixture=spawn('/usr/bin/python3',['-B','tests/fixtures/ui_http.py','--freshness']),{control,exit,errors}=fixtureControl(fixture);
const owned=new Set(),cleanup={},row={engine,width,look,served:{},servedURLs:{},events:[],chords:[],pageErrors:[]};let browser,profile,facts,failure,hashesAtEnd;
const observe=()=>{const rows=ps();for(const p of rows)if(profile&&p.command.includes(profile))owned.add(p.pid);for(let more=true;more;){more=false;for(const p of rows)if(owned.has(p.ppid)&&!owned.has(p.pid)){owned.add(p.pid);more=true;}}};
try{
 facts=await control({method:'ready'});await writeFile(out+'/fixture-facts.json',JSON.stringify({origin:facts.origin,pid:fixture.pid}));profile=await mkdtemp(out+'/'+engine+'-profile-');
 const persistent=await api[engine].launchPersistentContext(profile,{headless:true,executablePath:engine==='chromium'?process.env.AIM_CHROME:process.env.AIM_WEBKIT});browser=persistent.browser();observe();assert.ok(owned.size);await writeFile(out+'/owned-pids.json',JSON.stringify({profile,pids:[...owned],fixture:fixture.pid}));
 await mkdir(out+'/served',{recursive:true});row.executed=[];row.responseErrors=[];const responses=[];let responseId=0;
 const app=facts.origin+'/?topic=t1',unit=facts.origin+'/unit1044',words='1044 current visible writing',alternative='1044 alternate unsent writing';
 const imageBytes=[...Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSuoAAAAASUVORK5CYII=','base64')];
 const setup=async()=>{
  const context=await browser.newContext({viewport:{width,height:900},hasTouch:width<760,isMobile:width<760&&engine==='chromium'});
  await context.addInitScript(look=>{if(look==='paper')localStorage.setItem('theseus-look','paper');},look);
  await context.route('**/unit1044',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Isolated1044 seed</title>'}));
  const page=await context.newPage();page.setDefaultTimeout(8000);page.on('pageerror',e=>row.pageErrors.push({phase:row.phase,message:e.message,stack:e.stack}));
  const pending=new Set(),bootstrapPending=new Set(),waiters=[],network=[];row.network??=[];row.network.push(network);let starts=0,requestId=0,documentId=0,pendingNavigation=false;const requestIds=new Map();
  // A full navigation retires the old document. Routing can omit its terminal
  // request event; retain that observation rather than awaiting an old fetch
  // in the replacement document. Current-document requests still must settle.
  page.on('framenavigated',frame=>{if(frame!==page.mainFrame())return;if(!pendingNavigation){network.push({event:'same-document-navigation',documentId,url:frame.url()});return;}pendingNavigation=false;network.push({event:'document-retired',documentId,url:frame.url(),pending:[...pending,...bootstrapPending].map(q=>requestIds.get(q))});documentId++;pending.clear();bootstrapPending.clear();for(const resolve of waiters.splice(0))resolve();});
  page.on('request',q=>{if(q.isNavigationRequest()&&q.frame()===page.mainFrame())pendingNavigation=true;if(!/\/api\/(bootstrap|view)$/.test(q.url()))return;requestIds.set(q,++requestId);network.push({event:'request',id:requestId,url:q.url(),body:q.postData(),documentId,phase:row.phase});if(q.url().endsWith('/api/bootstrap'))bootstrapPending.add(q);if(q.url().endsWith('/api/view')){pending.add(q);starts++;}});
  const done=(q,event)=>{if(requestIds.has(q))network.push({event,id:requestIds.get(q),failure:q.failure(),phase:row.phase});const removed=pending.delete(q)|bootstrapPending.delete(q);if(removed)for(const resolve of waiters.splice(0))resolve();};page.on('requestfinished',q=>done(q,'finished'));page.on('requestfailed',q=>done(q,'failed'));
  page.on('response',r=>{if(requestIds.has(r.request()))network.push({event:'response',id:requestIds.get(r.request()),status:r.status(),headers:r.headers(),phase:row.phase});});
  page.on('response', response => {
    const { origin, pathname } = new URL(response.url());
    if (origin !== facts.origin || !Object.hasOwn(assets, pathname) || response.status() !== 200) return;
    const [module, expected] = assets[pathname], id = ++responseId;
    responses.push((async () => {
      const body = await response.body();
      const canonical = pathname === '/' ? Buffer.from(body.toString().replace(
        /(<meta name="aim-next-session" content=")[^"]+(">)/, '$1__AIM_SESSION_TOKEN__$2')) : body;
      const digest = sha(canonical);
      assert.equal(digest, expected, pathname);
      const file = module.replaceAll('/', '_') + '.response-' + id;
      await writeFile(out + '/served/' + file, body);
      row.executed.push({ module, url: response.url(), sha256: sha(body), canonical_sha256: digest, file });
    })().catch(error => row.responseErrors.push({ url: response.url(), error: String(error) })));
  });
  const settle=async()=>{let timer;try{await Promise.race([(async()=>{for(;;){while(pending.size)await new Promise(resolve=>waiters.push(resolve));const before=starts;await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));if(!pending.size&&starts===before){await Promise.all(responses);return;}}})(),new Promise((_,reject)=>{timer=setTimeout(()=>{row.pendingAtSettle=[...pending].map(q=>({url:q.url(),body:q.postData()}));reject(Error('Actual API-view reads did not settle'));},10000);})]);}finally{clearTimeout(timer);}};
  const open=async()=>{await page.goto(app);await page.locator('body[data-ready=true]').waitFor();if(!await page.locator('#inline-writing-body').isVisible())await page.locator('#new-message').click();await page.locator('#inline-writing-body').waitFor();};
  const finish=async()=>{let timer;try{await Promise.race([(async()=>{while(bootstrapPending.size)await new Promise(resolve=>waiters.push(resolve));await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));while(bootstrapPending.size)await new Promise(resolve=>waiters.push(resolve));})(),new Promise((_,reject)=>{timer=setTimeout(()=>{row.pendingBootstrap=[...bootstrapPending].map(q=>({id:requestIds.get(q),url:q.url(),failure:q.failure(),phase:row.phase}));reject(Error('Bootstrap request still pending before fixture navigation/close'));},10000);})]);await Promise.all(responses);}finally{clearTimeout(timer);}};await open();return{context,page,settle,open,finish};
 };
 const first=await setup(),{page,context,settle,open}=first,field=page.locator('#inline-writing-body'),link=page.locator('#inline-review-versions'),send=page.locator('#inline-send');
 const saved=page.waitForResponse(r=>{try{const q=r.request().postDataJSON();return q?.kind==='draft.save'&&q.args.body===words;}catch{return false;}});await field.fill(words);assert.equal((await(await saved).json()).status,'committed');await settle();
 row.phase='before-seeding-navigation';await first.finish();await page.goto(unit);
 row.seed=await page.evaluate(async({token,alternative,imageBytes})=>{
  const{Api}=await import('/api.mjs'),{openJournal}=await import('/journal.mjs'),{Editor}=await import('/editor.mjs');const api=new Api(token),b=await api.bootstrap(),ref={kind:'topic',id:'t1'},state=await api.view('editor_state',{source_ref:ref,topic_id:'t1'}),journal=await openJournal({instanceId:b.instance_id,actor:b.actor});
  try{const e=new Editor({instanceId:b.instance_id,actor:b.actor,kind:'reply',sourceRef:ref,topicId:'t1'},state.draft);e.edit({body:alternative});e.uploadState={format:2,revision:1,client_cycle_id:e.clientCycleId,entries:[],submission_links:{}};
   const entry={selection_id:crypto.randomUUID(),origin:'file',binding:{},owner:{kind:'cycle',id:e.clientCycleId},version:1,selected:true,file:{name:'alternate.png',size:imageBytes.length,type:'image/png',last_modified:0},bytes_ref:null,bytes_state:'capturing',choice:null,attempts:[],ready_descriptor:null,association:null};e.uploadState.entries.push(entry);const bytesId=JSON.stringify([e.key,'upload-bytes',entry.selection_id]);
   await journal.capture(e.key,()=>({...e.snapshot(),activeAuthority:b.authority,authorityRecovery:null,attempts:[]}),{id:bytesId,kind:'upload-bytes-v1',scope:JSON.stringify([b.instance_id,b.actor]),editorKey:e.key,selection_id:entry.selection_id,created_by_writer:journal.writerId,metadata:entry.file,blob:new Blob([new Uint8Array(imageBytes)],{type:'image/png'})},entry,()=>true);const r=await journal.own(e.key);return{id:r.id,key:e.key,stamp:r.stamp,snapshot:r.snapshot,bytesId};
  }finally{journal.close();}
 },{token:facts.token,alternative,imageBytes});
 await context.unrouteAll({behavior:'wait'});await open();await link.waitFor();assert.equal(await field.inputValue(),words);row.before={body:await field.inputValue(),sendEnabled:await send.isEnabled(),linkText:await link.textContent()};row.recoveryStyle=await link.evaluate(n=>({background:getComputedStyle(n).backgroundColor,decoration:getComputedStyle(n).textDecorationLine,width:n.getBoundingClientRect().width,height:n.getBoundingClientRect().height}));if(!baseline){assert.equal(row.recoveryStyle.background,'rgba(0, 0, 0, 0)');assert.ok(row.recoveryStyle.decoration.includes('underline'));}
 await link.click();await page.locator('#version-review').waitFor();row.keepCurrentButtons=await page.getByRole('button',{name:'Keep current writing',exact:true}).count();row.recoveryText=await page.locator('#review-content').innerText();assert.ok(row.recoveryText.includes(alternative));await page.locator('#review-close').click();
 await page.screenshot({path:out+'/alternative-before.png'});
 const retained=async()=>page.evaluate(async({id,bytesId})=>{const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('aim-next-pending',2);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});const read=id=>new Promise((resolve,reject)=>{const r=db.transaction('editors').objectStore('editors').get(id);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});try{const r=await read(id),bytes=await read(bytesId);return{snapshot:r?.snapshot,active:r?.active,superseded:r?.superseded_by??null,bytes:bytes?Array.from(new Uint8Array(bytes.data)):null};}finally{db.close();}},row.seed);
 row.retainedBefore=await retained();assert.deepEqual(row.retainedBefore.snapshot,row.seed.snapshot);assert.deepEqual(row.retainedBefore.bytes,imageBytes);
 if(!baseline){
  assert.equal(row.before.sendEnabled,true);assert.equal(row.before.linkText,'Check recovery');const sent=page.waitForResponse(r=>{try{return r.request().postDataJSON()?.kind==='message.send';}catch{return false;}});await field.focus();if(width<760)await send.tap();else await page.keyboard.press('Meta+Enter');row.sendReceipt=await(await sent).json();assert.equal(row.sendReceipt.status,'committed');row.sentSource=await control({method:'agent_view',actor:facts.actor,name:'source',args:{source_ref:{kind:'message',id:row.sendReceipt.result.message_id}}});assert.equal(row.sentSource.body,words);
  row.retainedAfter=await retained();assert.deepEqual(row.retainedAfter.snapshot,row.seed.snapshot);assert.deepEqual(row.retainedAfter.bytes,imageBytes);row.phase='after-send-navigation';await first.finish();await open();await link.waitFor();await link.click();await page.locator('#version-review').waitFor();assert.ok((await page.locator('#review-content').innerText()).includes(alternative));const recover=page.getByRole('button',{name:'Resume interrupted work',exact:true});row.recoverEnabled=await recover.isEnabled();assert.equal(row.recoverEnabled,true);await recover.click();await page.waitForFunction(body=>document.querySelector('#inline-writing-body').value===body,alternative);row.recoveredBody=await field.inputValue();assert.equal(row.recoveredBody,alternative);await page.screenshot({path:out+'/recovered-alternative.png'});
 }
 row.phase='main-context-close';await first.finish();await context.close();
 // A separate storage context observes the current-image guard from Tony's screenshot.
 {
 row.phase='current-image-control'; const current=await setup(),p=current.page,f=p.locator('#inline-writing-body');await f.fill('1044 current image must finish');await p.route('**/api/media/upload',route=>route.abort('failed'));const currentFile={name:'current.png',mimeType:'image/png',buffer:Buffer.from(imageBytes)};row.pickerActivation=width<760?'native Space on focused Add image (phone pointer interception retained)':'native pointer';const activate=locator=>width<760?locator.tap({timeout:3500}):locator.click({timeout:3500});await p.evaluate(()=>{globalThis.pickerEvents=[];for(const name of ['pointerdown','pointerup','click','keydown'])document.addEventListener(name,e=>pickerEvents.push({type:e.type,id:e.target.id,key:e.key,trusted:e.isTrusted,prevented:e.defaultPrevented}),true);});await activate(p.locator('#inline-plus-button'));row.pickerStateBefore=await p.locator('#inline-choose-image').evaluate(n=>({text:n.textContent,disabled:n.disabled,visible:!!n.getClientRects().length}));await p.screenshot({path:out+'/picker-before.png'});const [chooser]=await Promise.all([p.waitForEvent('filechooser'),(async()=>{if(width<760){await p.locator('#inline-choose-image').focus();await p.keyboard.press('Space');}else await activate(p.locator('#inline-choose-image'));row.pickerAfter=await p.evaluate(()=>({events:pickerEvents,status:document.querySelector('#inline-save-state').textContent,reservation:document.querySelector('#inline-cancel-image')?.hidden,file:document.querySelector('#inline-image-file')?.outerHTML}));await p.screenshot({path:out+'/picker-after.png'});})()]);await chooser.setFiles(currentFile);await p.waitForFunction(()=>document.querySelector('#inline-save-state').textContent.includes('Finish or remove the image current.png'));
 if(await p.locator('#inline-plus-panel').isVisible())await p.keyboard.press('Escape');row.currentImage={message:await p.locator('#inline-save-state').textContent(),sendEnabled:await p.locator('#inline-send').isEnabled()};assert.equal(row.currentImage.sendEnabled,false);await p.locator('#inline-review-versions').click();row.currentImage.keepCurrentButtons=await p.getByRole('button',{name:'Keep current writing',exact:true}).count();await p.locator('#review-close').click();await p.getByRole('button',{name:'Remove current.png',exact:true}).click();await p.waitForFunction(()=>!document.querySelector('#inline-send').disabled);row.currentImage.afterRemoveEnabled=await p.locator('#inline-send').isEnabled();await p.screenshot({path:out+'/current-image-removed.png'});await current.finish();await current.context.close();
 }
 await Promise.all(responses);assert.deepEqual(row.responseErrors,[]);
 row.owners = owners;
 const loaded = new Set(row.executed.map(r => new URL(r.url).pathname));
 for (const path of ['/api.mjs', '/editor.mjs', '/journal.mjs']) assert.ok(loaded.has(path), 'seed must load ' + path);
 for (const name of files) assert.ok(loaded.has(owners[name]), name + ' must load via ' + owners[name]);
 row.failedExpectations=[];if(!row.before.sendEnabled)row.failedExpectations.push('alternate saved image copy disables current Send');if(row.before.linkText!=='Check recovery')row.failedExpectations.push('saved difference still uses Review versions');assert.deepEqual(row.pageErrors,[]);
}catch(e){failure=e.stack;}
finally{
 if(browser){observe();await browser.close();cleanup.browserClosed=!browser.isConnected();}const rows=ps();cleanup.ownedPids=[...owned];cleanup.remainingOwned=rows.filter(p=>owned.has(p.pid));cleanup.profileProcesses=profile?rows.filter(p=>p.command.includes(profile)):[];
 if(profile&&cleanup.browserClosed&&!cleanup.remainingOwned.length&&!cleanup.profileProcesses.length){await rm(profile,{recursive:true});cleanup.profileRemoved=await access(profile).then(()=>false,()=>true);}
 fixture.stdin.end();cleanup.fixtureExit=await exit;cleanup.fixtureErrors=errors();cleanup.fixturePid=fixture.pid;cleanup.fixtureAbsent=!ps().some(p=>p.pid===fixture.pid);
 if(facts)cleanup.portClosed=await new Promise(resolve=>{const u=new URL(facts.origin),s=net.createConnection({host:u.hostname,port:+u.port});s.once('connect',()=>{s.destroy();resolve(false);});s.once('error',()=>resolve(true));});
 hashesAtEnd=Object.fromEntries(await Promise.all(files.map(async p=>[p,sha(await readFile('web/'+p))])));
 await writeFile(out+'/results.json',JSON.stringify({head,tree,source:process.cwd(),engine,version:browser?.version(),load,hashes,hashesAtEnd,renderedHTMLHash,buildInputs,producer,producerAtEnd:sha(await readFile(new URL(import.meta.url))),row,cleanup,failure},null,2));
}
assert.equal(cleanup.browserClosed,true);assert.deepEqual(cleanup.remainingOwned,[]);assert.deepEqual(cleanup.profileProcesses,[]);assert.equal(cleanup.profileRemoved,true);assert.deepEqual(cleanup.fixtureExit,{code:0,signal:null});assert.equal(cleanup.fixtureErrors,'');assert.equal(cleanup.fixtureAbsent,true);assert.equal(cleanup.portClosed,true);assert.equal(sha(await readFile(new URL(import.meta.url))),producer);assert.equal(failure,undefined);assert.deepEqual(hashesAtEnd,hashes);assert.equal(sha(execFileSync('/usr/bin/python3',['-B','-c',"import sys;from aim_next.web_build import load;sys.stdout.buffer.write(load('web').index)"])),renderedHTMLHash);
console.log(JSON.stringify({engine,width,look,before:row.before,currentImage:row.currentImage,failed:row.failedExpectations,cleanup}));
assert.deepEqual(row.failedExpectations,[]);
