import { pageAction } from './notebook_view_native.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// Real input and scratch Core readback. No direct product handler calls.
export async function notebookDraft827Checks({check,page,until,control,view,facts,shot,observations,engine='chrome'}) {
 for(const phone of [true,false])for(const theme of ['light','dark'])for(const surface of ['sheet','full'])for(const mode of ['text','cards']) {
  const label=`${phone?'phone':'laptop'}-${theme}-${surface}-${mode}`,name=`notebook item 827 ${label}: menu actions preserve both Draft states`;
  await check(name,async()=>{
   const id='nb827-'+label,body='## First\n\nExact private words — keep  two spaces.\n\n## Second\n\nLast line.\n';
   let title='Notebook '+label,p,phase='setup';
   const host=surface==='sheet'?'#notebook-sheet-dialog .notebook-sheet-page:not([hidden])':'#deck-page';
   const more=surface==='sheet'?'#notebook-sheet-dialog button.notebook-menu':'#deck-page button.notebook-menu';
   const current=()=>view('memory_current',{item_id:id});
   const fields=s=>({title:s.title,body:s.body,attachments:s.attachments,references:s.references,draft:s.draft});
   const press=async selector=>{
    await p.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center',behavior:'instant'})`);
    if(!phone)return p.point(selector);
    const at=await p.evaluate(`new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>{const e=document.querySelector(${JSON.stringify(selector)}),b=e.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2;done({x,y,width:b.width,height:b.height,hit:e.contains(document.elementFromPoint(x,y))})})))`);
    assert.ok(at.width>0&&at.height>0&&at.hit,'native touch target is visible and uncovered: '+selector);
    await p.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:at.x,y:at.y}]});
    await p.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
   };
   const openMenu=async (draft,initial=false)=>{
    await until(()=>p.evaluate(`(b=>b&&!b.disabled&&b.getClientRects().length)(document.querySelector(${JSON.stringify(more)}))`),'page menu available');
    await press(more);
    await until(()=>p.evaluate(`document.querySelector('${pageAction('draft')}')?.getClientRects().length`),'page menu opens');
    const [text,cards]=await p.evaluate(`['.notebook-text','.deck-card'].map(s=>Boolean(document.querySelector('${host} '+s)?.checkVisibility({visibilityProperty:true,opacityProperty:true})))`);
    assert.notEqual(text,cards,'exactly one Notebook view is visible');
    const selected=text?'text':'cards';
    if(!initial)assert.equal(selected,mode,'menu actions preserve the chosen view');
    const controls=await p.evaluate(`['draft','text','cards'].map(key=>{
      const b=document.querySelector('.message-menu-list.notebook-palette [data-notebook-action='+key+']');
      return [b.getAttribute('aria-label')??b.textContent.trim(),b.getAttribute(key==='draft'?'aria-pressed':'aria-checked'),b.disabled,b.checkVisibility({visibilityProperty:true,opacityProperty:true})];
    })`);
    assert.deepEqual(controls,[['Private draft',String(draft),false,true],['Text',String(selected==='text'),false,true],['Cards',String(selected==='cards'),false,true]],'menu matches the visible view and actual Draft state');
   };
   const closeMenu=async()=>{
    await p.key('Escape');
    await until(()=>p.evaluate("!document.querySelector('.message-menu-list.notebook-palette')"),'Escape closes the page menu');
   };
   const choose=async (key,label)=>{
    const selector=pageAction(key);
    assert.equal(await p.evaluate(`(b=>b&&!b.disabled&&(b.getAttribute('aria-label')??b.textContent.trim()))(document.querySelector(${JSON.stringify(selector)}))`),label,'menu offers '+label);
    await press(selector);
    await until(()=>p.evaluate("!document.querySelector('.message-menu-list.notebook-palette')"),'page menu closes');
   };
   const rename=async draft=>{
    // On sheets Rename moved to the heading (the title itself on a phone).
    if(surface==='sheet')await press(phone?'#notebook-sheet-dialog .notebook-title-edit':'#notebook-sheet-dialog .notebook-sheet-heading [aria-label="Rename"]');
    else {await openMenu(draft);await choose('rename','Rename');}
   };
   const exact=async draft=>{
    const s=await current();assert.deepEqual(fields(s),{title,body,attachments:[],references:[],draft},'exact page content and Draft survive menu action');
    observations.push({name,phase,draft,revision:s.source_ref.revision,starred:s.starred,contentSha256:createHash('sha256').update(JSON.stringify(fields(s))).digest('hex')});return s;
   };
   try {
    assert.equal((await control({method:'outcome_reference',operation_id:id,item_id:id,title,body})).status,'committed');
    const url=facts.origin+(surface==='sheet'?`/?topic=t1&page=${id}`:`/?cards=${id}&view=${mode}`);
    p=await page(id,null,true,{url,beforeNavigate:async q=>{
     await q.send('Emulation.setDeviceMetricsOverride',{width:phone?390:1280,height:900,deviceScaleFactor:1,mobile:phone});
     if(phone)await q.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
     await q.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
    }});
    await until(()=>p.evaluate(`document.body.dataset.ready==='true'&&document.querySelector(${JSON.stringify(more)})?.getClientRects().length`),'Notebook surface opens');
    await until(()=>p.evaluate(`document.querySelector(${JSON.stringify(host+' .notebook-text')})?.value.includes('Exact private words')`),'saved Notebook content finishes loading before the first menu tap');
    await openMenu(false,true);await choose(mode,mode==='text'?'Text':'Cards');
    await until(()=>p.evaluate(`document.querySelector(${JSON.stringify(host+(mode==='text'?' .notebook-text':' .deck-card'))})?.getClientRects().length`),'chosen view is visible');phase='initial-view';await exact(false);
    for(const draft of [false,true]) {
     phase='open-close-'+draft;await openMenu(draft);await closeMenu();await exact(draft);
     for(const starred of [true,false]) {
      phase=(starred?'star-':'unstar-')+draft;const before=await current();await openMenu(draft);await choose('star',starred?'Star':'Unstar');
      await until(async()=>(await current()).starred===starred,'native star commits');
      assert.equal((await exact(draft)).source_ref.revision,before.source_ref.revision,'personal star writes no content revision');
     }
     const field=(surface==='sheet'?'#notebook-sheet-dialog':'#topic-title')+' .notebook-rename:not([hidden])',before=await current();phase='rename-escape-save-'+draft;
     await rename(draft);await until(()=>p.evaluate(`Boolean(document.querySelector(${JSON.stringify(field)})?.getClientRects().length)`),'actual title field opens');
     const escaped=title+' saved by Escape';await press(field);await p.key('a',4);await p.send('Input.insertText',{text:escaped});await p.key('Escape');
     await until(async()=>(await current()).title===escaped,'Escape saves the page title');title=escaped;
     assert.equal((await exact(draft)).source_ref.revision,before.source_ref.revision+1,'Escape appends one complete title revision');
     phase='rename-save-'+draft;await rename(draft);
     await until(()=>p.evaluate(`Boolean(document.querySelector(${JSON.stringify(field)})?.getClientRects().length)`),'title field returns');
     const renamed=title+' renamed';await press(field);await p.key('a',4);await p.send('Input.insertText',{text:renamed});await p.key('Enter');
     await until(async()=>(await current()).title===renamed,'native rename commits');title=renamed;
     assert.equal((await exact(draft)).source_ref.revision,before.source_ref.revision+2,'Return appends the next complete revision');
     phase='explicit-draft-'+draft;await openMenu(draft);await choose('draft','Private draft');
     await until(async()=>(await current()).draft===!draft,'explicit Private Draft changes the flag');await exact(!draft);
    }
    phase='reload';await p.evaluate('window.nb827BeforeReload=true');await p.send('Page.reload');
    await until(async()=>{try{return await p.evaluate(`!window.nb827BeforeReload&&document.body.dataset.ready==='true'`);}catch(error){if(/navigated|Execution context|Cannot find context/.test(error.message))return false;throw error;}},'new document returns after real reload');
    // Topic page links are consumed on arrival (app.mjs pageAnchor). Reopen
    // that exact saved page through its real link after reloading the feed.
    if(surface==='sheet')await p.send('Page.navigate',{url});
    await until(()=>p.evaluate(`document.querySelector(${JSON.stringify(host+' .notebook-text')})?.value.includes('Exact private words')`),'saved content returns on its actual surface');
    await openMenu(false);await closeMenu();await exact(false);await shot(p,'notebook-827-'+label);assert.deepEqual(p.errors,[]);
    observations.push({name,engine,physicalPhone:false,input:phone?'native taps at390px and keyboard':'native pointer and keyboard',allPhases:'passed'});
   }catch(error){observations.push({name,phase,error:error.stack});if(p)await shot(p,'notebook-827-'+label+'-failure').catch(()=>{});throw error;}
   finally{if(p)await p.close();}
  });
 }
}
