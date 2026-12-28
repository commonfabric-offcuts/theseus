import { NotebookWriting, notebookStore, notebookDeleted } from './notebook-writing.mjs';
import { showDossierUndo } from './dossier-undo-notice.mjs';
// Document ownership outlives in-place page runs; the journal outlives documents.
const documents=new WeakMap(),nativeAdd=globalThis.EventTarget?.prototype?.addEventListener;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const editing=event=>event.target?.closest?.('input,textarea,[contenteditable]');
export async function notebookDeleteUI({doc,shell,api,bootstrap,open,current}) {
  const key=JSON.stringify([bootstrap.instance_id,bootstrap.actor,bootstrap.authority]);
  let ui=documents.get(doc);
  if(!ui||ui.key!==key) {
    ui?.dispose();
    ui={key,rows:new Map(),pages:new Map(),flights:new Map(),retained:new Set(),departures:new Map(),listeners:[],error:null};documents.set(doc,ui);
    const on=(target,type,fn,options)=>{
      if(!target?.addEventListener)return;
      // This document owner survives the shell's page-run listener retirement.
      // Use the pre-wrap native method in browsers; adapters own their listeners.
      if(nativeAdd)nativeAdd.call(target,type,fn,options);else target.addEventListener(type,fn,options);
      ui.listeners.push([target,type,fn,options]);
    };
    ui.dispose=()=>{ui.prompt?.dismiss();if(ui.timer!==undefined)clearTimeout(ui.timer);for(const [t,k,f,o]of ui.listeners)t.removeEventListener?.(k,f,o);};
    ui.observe=w=>{
      if(w.journalPending||w.journalError)return;
      if(w.deleteUndo)ui.rows.set(w.item,{binding:w.binding,undo:structuredClone(w.deleteUndo),error:w.actionError});
      else ui.rows.delete(w.item);
      if(ui.prompt&&!ui.prompt.valid())ui.prompt.dismiss();
      ui.render();
    };
    ui.available=row=>!row.undo.undoRequested&&['pending','committed'].includes(row.undo.phase)&&
      (row.undo.phase!=='committed'||Date.now()<row.undo.expires)&&same(row.undo.authority,{authority_id:ui.owner.bootstrap.authority.authority_id,authority_epoch:ui.owner.bootstrap.authority.authority_epoch});
    ui.render=()=>{
      if(documents.get(doc)!==ui)return;
      let host=doc.getElementById('notebook-delete-notice');
      // The journal still owns keyboard Undo and its deadline. Only unresolved
      // work needs a notice; successful receipts never become feed furniture.
      const rows=[...ui.rows.values()].filter(r=>!['committed','undone'].includes(r.undo.phase)||
        r.undo.phase==='committed'&&r.undo.undoRequested||r.error).sort((a,b)=>b.undo.at-a.undo.at);
      if(!rows.length&&!ui.error&&!ui.cursor){host?.remove();return;}
      if(!host){host=doc.createElement('section');host.id='notebook-delete-notice';host.className='notice';host.setAttribute('aria-label','Notebook changes');host.setAttribute('role','status');const header=doc.querySelector('.topic-header');if(header)header.after(host);else doc.getElementById('main')?.prepend(host);}
      const nodes=[],button=(label,act)=>{const b=doc.createElement('button');b.type='button';b.textContent=label;b.onclick=()=>Promise.resolve().then(act).catch(e=>{ui.error=e.message;ui.render();});return b;};
      if(ui.error){const p=doc.createElement('p');p.textContent=ui.error;nodes.push(p);}
      for(const row of rows){const {undo:u,binding:{item_id:id}}=row,line=doc.createElement('p');line.dataset.notebookDelete=id;
        const act=u.kind==='memory.move'?'Move':u.kind==='memory.copy'?'Copy':'Delete';
        line.append(act==='Delete'?(u.phase==='undone'?`Restored “${u.title}”. `:u.phase==='rejected'?`Could not delete “${u.title}”. `:u.phase==='restore_rejected'?`Could not restore “${u.title}”. `:
          u.undoRequested?`Restoring “${u.title}”; confirmation is not known yet. `:u.phase==='committed'?`Deleted “${u.title}”. `:
          `Delete for “${u.title}” is kept; confirmation is not known yet. `):u.phase==='rejected'?`${act} for “${u.title}” was refused. `:u.phase==='restore_rejected'?`Undo for “${u.title}” was refused. `:
          u.undoRequested?`Undo for “${u.title}” is kept; confirmation is not known yet. `:
          `${act} for “${u.title}” is kept; confirmation is not known yet. `);
        if(row.error)line.append(row.error+' ');
        if(ui.available(row))line.append(button('Undo',()=>ui.drive(id,u)));
        if(!['committed','rejected','restore_rejected','undone'].includes(u.phase)||u.phase==='committed'&&u.undoRequested)line.append(' ',button('Retry',()=>ui.drive(id)));
        if(['rejected','restore_rejected','undone'].includes(u.phase))line.append(' ',button('Open page',()=>ui.owner.open(id,u.mode,u.scope)));
        nodes.push(line);
      }
      if(ui.cursor)nodes.push(button('Older Notebook changes',async()=>{await ui.loadMore();ui.render();}));
      host.replaceChildren(...nodes);
    };
    // Another tab can restore and delete this page again while this document
    // still shows the original Undo. Only the locked writer knows its target.
    ui.drive=(id,undo=null)=>{
      const matches=w=>w.deleteUndo && w.deleteUndo.operation===undo.operation;
      const existing=ui.flights.get(id);
      if(existing){
        if(undo){
          if(!existing.writer)existing.queued.add(undo.operation);
          else if(matches(existing.writer))return existing.writer.undoDelete().then(()=>existing.run);
        }
        return existing.run;
      }
      const flight={queued:new Set()};
      const run=(async()=>{
        let page=ui.pages.get(id),w=page?.writing,store,owned=false;
        if(!w||w.closed){store=await notebookStore({instance_id:ui.owner.bootstrap.instance_id,actor_id:ui.owner.bootstrap.actor,item_id:id});
          w=new NotebookWriting({item:id,bootstrap:ui.owner.bootstrap,api:{view:(...args)=>ui.owner.api.view(...args),command:(envelope,options)=>{if(documents.get(doc)!==ui||!ui.owner.current())throw Error('This page has moved. Retry on the current page.');return ui.owner.api.command(envelope,options);}},store,changed:writer=>ui.observe(writer)});owned=true;}
        try {
          if(owned)await w.open(async()=>{
            // The journal is loaded now. A request that joined before the
            // lock was acquired must also name this particular operation.
            flight.writer=w;
            if(w.deleteUndo&&flight.queued.has(w.deleteUndo.operation))await w.undoDelete();
            else if(undo&&!matches(w))return false;
          });
          else flight.writer=w;
          if(undo&&!matches(w)){ui.observe(w);return;}
          if(undo)await w.undoDelete();
          else {if(!owned&&w.actionPending)await w.retryAction();if(w.deleteUndo?.undoRequested)await w.finishDeleteUndo();}
          if(w.deleteUndo?.phase==='committed'&&!w.deleteUndo.undoRequested&&Date.now()>=w.deleteUndo.expires)await w.forgetDeleteUndo();
          ui.observe(w);
          if(w.deleteUndo?.phase==='undone')return structuredClone(w.deleteUndo);
        }finally{flight.writer=null;if(owned||page?.detached){await w.serial.catch(()=>{});w.close();(store??page.store).close();if(ui.pages.get(id)===page)ui.pages.delete(id);}}
      })();
      flight.run=run;
      ui.flights.set(id,flight);
      return run.finally(()=>{if(ui.flights.get(id)===flight)ui.flights.delete(id);}).then(target=>target?ui.owner.open(id,target.mode,target.scope):undefined);
    };
    const keyUndo=(event,transferOnly=false)=>{
      if(event.defaultPrevented||event.isComposing||editing(event)||event.key.toLowerCase()!=='z'||!(event.metaKey||event.ctrlKey)||event.shiftKey||event.altKey)return;
      const row=[...ui.rows.values()].filter(ui.available).sort((a,b)=>b.undo.at-a.undo.at)[0];
      if(transferOnly&&!['memory.move','memory.copy'].includes(row?.undo.kind))return;
      if(row){event.preventDefault();event.stopImmediatePropagation();ui.drive(row.binding.item_id,row.undo).catch(e=>{ui.error=e.message;ui.render();});}
    };
    // A drag can leave focus in either rail. Its tree must not consume the
    // newest transfer's Undo; native editing/composition still owns its field.
    on(doc,'keydown',event=>keyUndo(event,true),{capture:true});
    on(doc,'keydown',event=>keyUndo(event));
    on(doc,'beforeinput',event=>{
      if(event.defaultPrevented||event.inputType!=='historyUndo'||editing(event))return;
      const row=[...ui.rows.values()].filter(ui.available).sort((a,b)=>b.undo.at-a.undo.at)[0];
      if(row){event.preventDefault();ui.drive(row.binding.item_id,row.undo).catch(e=>{ui.error=e.message;ui.render();});}
    });
    on(doc.defaultView,'pagehide',event=>{if(event.isTrusted)for(const page of ui.pages.values()){page.writing?.close();page.writing?.serial.finally(()=>page.store?.close());}});
    ui.loadMore=async()=>{const result=await notebookDeleted(bootstrap,globalThis,ui.cursor);ui.cursor=result.cursor;for(const row of result.rows)if(!ui.rows.has(row.binding.item_id))ui.rows.set(row.binding.item_id,row);};
    ui.resume=opening=>{
      if(ui.resumed)return;ui.resumed=true;
      // An opening page reads and retries its own journal. Starting a second
      // writer between beforeOpen and register would race its Web Lock.
      for(const row of ui.rows.values())if(row.binding.item_id!==opening&&(
        row.undo.phase==='committed'&&!row.undo.undoRequested&&Date.now()>=row.undo.expires||row.undo.phase==='pending'||row.undo.undoRequested&&['committed','undone'].includes(row.undo.phase)))
        ui.drive(row.binding.item_id).catch(e=>{ui.error=e.message;ui.render();});
    };
    ui.loading=ui.loadMore().catch(e=>{ui.error='Saved Notebook changes could not be read: '+e.message;});
  }
  ui.owner={api,bootstrap,open,current};await ui.loading;ui.render();
  return {
    async beforeOpen(id){ui.resume(id);await ui.departures.get(id);await ui.flights.get(id)?.run;},
    async register(page){ui.pages.set(page.item,page);if(page.writing.deleteUndo?.phase==='undone')await page.writing.forgetDeleteUndo();ui.observe(page.writing);},
    changed(w){if(w.deleteUndo)ui.observe(w);},
    retains(w){return ui.retained.has(w);},
    release(page){if(!ui.retained.has(page.writing)&&ui.pages.get(page.item)===page)ui.pages.delete(page.item);},
    remove(page,close){return this.transfer(page,'memory.delete',{deleted:true},close);},
    // The Knowledge shelf needs a touch target after the writer closes.
    // Reuse the journal's exact deletion and keyboard Undo, even after a reopen.
    offerUndo(writer) {
      const id=writer.item, undo=writer.deleteUndo;
      if(undo?.kind!=='memory.delete'||undo.phase!=='committed')return;
      const valid=()=>{
        const row=ui.rows.get(id);
        return documents.get(doc)===ui&&current()&&row?.undo.operation===undo.operation&&
          row.undo.phase==='committed'&&ui.available(row);
      };
      if(!valid())return;
      ui.prompt?.dismiss();
      const prompt=ui.prompt={valid};
      prompt.dismiss=showDossierUndo(doc,`Deleted “${undo.title}”`,()=>{
        if(valid())ui.drive(id,undo).catch(e=>{ui.error=e.message;ui.render();});
      },undo.title,'Undo',{removed:()=>{if(ui.prompt===prompt)ui.prompt=null;}});
    },
    transfer(page,kind,args,close){
      if(ui.departures.has(page.item))return ui.departures.get(page.item);
      const run=(async()=>{const w=page.writing;if(!w||page.unavailable)return;
      ui.retained.add(w);
      let departed=false;w.actionKept=async()=>{if(close&&kind!=='memory.copy'&&!departed){departed=true;await close();}};
      try {
        await w.action(kind,args,{title:w.value.title,scope:w.pageState.owner_scope,mode:page.mode});
        if(w.deleteUndo?.undoRequested)await w.finishDeleteUndo();ui.observe(w);
      }finally{
        w.actionKept=null;ui.retained.delete(w);
        if((departed||page.detached)&&!ui.flights.has(page.item)){
          await w.serial.catch(()=>{});w.close();await page.store.close();
          if(ui.pages.get(page.item)===page)ui.pages.delete(page.item);
        }
      }})();ui.departures.set(page.item,run);return run.finally(()=>{if(ui.departures.get(page.item)===run)ui.departures.delete(page.item);});
    },
    start(){ui.render();ui.resume();},
  };
}
