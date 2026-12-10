// Native HTML drag owns the page identity only. Core and NotebookWriting keep
// the destination, current writing, exact operation and refusal/Undo result.
const owners=new WeakMap(),TYPE='application/x-theseus-notebook-page';
export function notebookTransferDrag({doc,bootstrap,rail,current,perform,refused,panel,locate,float}) {
  owners.get(doc)?.();
  const listeners=[];let held=null,target=null,preview=null;
  const on=(type,fn)=>{doc.addEventListener(type,fn);listeners.push([type,fn]);};
  const clear=()=>{target?.classList.remove('notebook-drop-target');target=null;preview?.remove();preview=null;};
  const valid=event=>held&&current()&&event.dataTransfer?.types?.includes(TYPE);
  const destination=node=>{
    const row=node?.closest?.('a[data-topic-id],a.ol-name[data-workspace-id]');
    if(!row||!rail()?.contains(row)||row.closest('[inert]'))return null;
    return {row,scope:row.dataset.topicId?{kind:'topic',id:row.dataset.topicId}:{kind:'workspace',id:row.dataset.workspaceId}};
  };
  const point=event=>({x:event.clientX,y:event.clientY});
  const floating=event=>panel?.()?.contains(event.target)&&!event.target.closest?.('[inert]')&&locate?.(held.id,point(event));
  on('dragstart',event=>{
    if(event.defaultPrevented||!current()||doc.getSelection?.()?.isCollapsed===false||event.target?.closest?.('input,textarea,[contenteditable]'))return;
    const source=event.target?.closest?.('a.ol-page[data-page-id],[data-notebook-page-id],#outcome-references-list .reference[data-id]');
    if(!source||!event.dataTransfer)return;
    const id=source.dataset.notebookPageId??source.dataset.pageId??source.dataset.id;if(!id)return;
    held={id,instance:bootstrap.instance_id,actor:bootstrap.actor,opener:source};
    event.dataTransfer.setData(TYPE,JSON.stringify({id,instance:held.instance,actor:held.actor}));
    event.dataTransfer.effectAllowed='copyMove';
  });
  on('dragover',event=>{
    if(!valid(event))return;
    const to=destination(event.target);
    if(!to){
      const box=floating(event);
      if(!box){clear();return;}
      event.preventDefault();event.dataTransfer.dropEffect='move';
      if(!preview?.classList.contains('notebook-float-outline')){
        clear();preview=doc.createElement('div');preview.className='notebook-float-outline';
        preview.setAttribute('aria-hidden','true');doc.body.append(preview);
      }
      Object.assign(preview.style,{left:box.x+'px',top:box.y+'px',width:box.width+'px',height:box.height+'px'});
      return;
    }
    event.preventDefault();event.dataTransfer.dropEffect=event.altKey?'copy':'move';
    if(target!==to.row){clear();target=to.row;target.classList.add('notebook-drop-target');preview=doc.createElement('p');preview.className='notebook-drop-preview';preview.setAttribute('role','status');rail().append(preview);}
    preview.textContent=(event.altKey?'Copy':'Move')+' page to “'+(to.row.title||to.row.textContent.trim())+'”';
  });
  on('drop',event=>{
    if(!valid(event))return;
    const to=destination(event.target);
    if(!to&&!floating(event))return;
    event.preventDefault();event.stopPropagation();
    let payload;try{payload=JSON.parse(event.dataTransfer.getData(TYPE));}catch{return;}
    if(payload.id!==held.id||payload.instance!==held.instance||payload.actor!==held.actor)return;
    const {id,opener}=held,kind=event.altKey?'memory.copy':'memory.move',at=point(event);held=null;clear();
    Promise.resolve().then(()=>current()&&(to?perform(id,kind,to.scope):float(id,at,opener))).catch(error=>refused(error.message));
  });
  on('dragend',()=>{held=null;clear();});
  const dispose=()=>{held=null;clear();for(const [type,fn]of listeners)doc.removeEventListener(type,fn);};owners.set(doc,dispose);return dispose;
}
