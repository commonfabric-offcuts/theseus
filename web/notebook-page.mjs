import { keepOnEscape } from './keep-on-escape.mjs';
import { revealSelection } from './reveal.mjs';
import { CardTextProjection, cardTextValue } from './notebook-card-text.mjs';
import { cardDetails, stripDetails } from './card-details.mjs';
import { pageLink } from './links.mjs';
import { copyText, openMessageMenu, sayOn, unsay } from './message-menu.mjs';
import { showGlyph } from './glyphs.mjs';
import { openNotebookMenu } from './notebook-menu.mjs';
import { copyWordsChoice, hasClipboardWords, notebookClipboard } from './copy-words.mjs';
import { DeckPage, UNDO_LIMIT } from './deck-page.mjs';
import { applyAct, deckBody, parseDeck, cardText, cardImages, cardRegionShape, imageLine, textCard, findCard, groupEnd, DEEPEST } from './deck.mjs';
import { WritingInput, commandLetter } from './writing-input.mjs';
import { selectionCardSplit } from './notebook-card-split.mjs';
import { notebookField, notebookTools } from './notebook-editor.mjs';
import { NotebookEditHistory } from './notebook-edit-history.mjs';
import { NotebookWriting, notebookStore, mergeCardContent } from './notebook-writing.mjs';
import { NotebookImages } from './notebook-images.mjs';
import { ImagePick, openThumbnail, paintThumb, readInTurn } from './image-pick.mjs';
import { attachmentActions, bindAttachmentMenu, removedAttachmentText, sentFileTile } from './attachment-open.mjs';
import { attachmentMenuItems } from './image-rail-menu.mjs';
import { lineText } from './lines.mjs';
import { DRAFT_TIP } from './topic-navigation.mjs';
import { NotebookViews } from './notebook-view.mjs';
import { watchNotebookCaret } from './notebook-caret.mjs';
import { chooseNotebookDestination } from './notebook-transfer.mjs';
import { notebookCitation, citationRange } from './notebook-passages.mjs';
import { drawnText, drawnRevision, formatWords, literalWords, composeFormattedWords } from './message-format.mjs';
import { ActorStarChanges, supportsAdmission } from './freshness.mjs';

// A view choice for this tab's lifetime, shared by sheet, dock and full page.
const expandedImages = new Set();

// The draft mark's words (docs/notebook-pages.md, "A draft page").
const DRAFT = { off: 'Mark as a draft: agents see its title and that it is a draft, never its words',
  on: DRAFT_TIP + '. Press to clear it', note: DRAFT_TIP };

function refuseUnavailableWriting(page) {
  if (!page.unavailable) return false;
  page.say(page.unavailable, 'attention');
  return true;
}

export function notebookMenuItems(page,{rail=false,say=rail?null:page.more}={}) {
    const w=page.writing,state=w?.pageState;
    if(!state)return [];
    if(w.deleted)return state.reader_may_delete?[{key:'restore',label:'Undo delete',glyph:'undo',act:()=>page.pageAction('memory.delete',{deleted:false})}]:[];
    // Read the current writer again when a menu action runs: permission or recovery
    // may have changed since this list opened. The ordinary buttons use the same owners.
    const canWrite=()=>page.writing===w&&!page.readOnly&&!w.readOnly&&!w.reading&&!w.deleted&&!w.closed&&!w.actionPending&&!w.actionRunning;
    const canWriteCards=()=>canWrite()&&page.mode==='cards'&&page.menuCurrent?.()!==false;
    const extras=position=>page.menuExtras?.(position)??[];
    const drafted=page.drafted();
    const items=[
      ...(!rail && page.pagePinItems ? page.pagePinItems(page.item, page.ownerScope(), page.wikiPageId) : []),
      {key:'star',place:'mark',label:state.starred?'Unstar':'Star',glyph:state.starred?'starred':'star',checked:Boolean(state.starred),act:()=>page.pageAction('memory.star',{starred:!state.starred})},
      {key:'draft',place:'mark',label:'Private draft',glyph:'lock',checked:drafted,description:drafted?DRAFT.on:DRAFT.off,disabled:!canWrite(),act:()=>{if(canWrite())page.markDraft(!page.drafted());}},
      {key:'copy',place:'mark',label:'Copy link',glyph:'link',act:()=>page.copyLink()},
      ...(page.copyWordsItem?[page.copyWordsItem({say})]:[]),
      {key:'text',place:'view',label:'Text',glyph:'text',checked:page.mode==='text',act:()=>page.switchView('text')},
      {key:'cards',place:'view',label:'Cards',glyph:'stack',checked:page.mode==='cards',act:()=>page.switchView('cards')},
      ...['topic','dossier'].map(kind=>({key:'start-'+kind,place:'start',label:kind==='topic'?'Topic':'Dossier',ariaLabel:kind==='topic'?'Start a topic from this page':'Start a new dossier from this page',glyph:kind==='topic'?'topic':'pencil',act:()=>page.startNew(kind)})),
      {key:'image',label:'Add image…',glyph:'image',disabled:!canWrite(),act:()=>{if(canWrite())page.addImage.onclick();}},
      ...extras('afterImage').filter(item=>item.key==='fullpage'),
    ];
    // The sheet's pencil owns Rename; an unopened rail row still offers it.
    if(!page.readOnly&&(!page.inNotebookSheet||rail))items.push({key:'rename',label:'Rename',glyph:'pencil',disabled:!canWrite(),act:()=>{if(canWrite())page.rename();}});
    items.push({key:'move-page',label:'Move to…',glyph:'move',disabled:!canWrite(),act:()=>{if(canWrite())page.chooseTransfer('memory.move');}},
      {key:'copy-page',label:'Copy to…',glyph:'moveto',disabled:!canWrite(),act:()=>{if(canWrite())page.chooseTransfer('memory.copy');}});
    if(state.reader_may_delete)items.push({key:'delete',place:'danger',label:'Delete page',glyph:'drop',act:()=>page.pageAction('memory.delete',{deleted:true})});
    if(page.mode==='cards')items.push(
      {key:'edit',place:'key',label:page.editing?'Done':'Edit',glyph:'pencil',keys:'⌘↩',disabled:!canWriteCards(),act:()=>{if(canWriteCards()){if(page.editing)page.finish();else page.edit();}}},
      {key:'undo',place:'key',label:'Undo',glyph:'undo',keys:'⌘Z',disabled:!canWriteCards()||!page.undos?.length,act:()=>{if(canWriteCards())page.undo();}},
      {key:'new',place:'key',label:'New card',glyph:'pencil',keys:'↩',disabled:!canWriteCards(),act:()=>{if(canWriteCards())page.start();}}
    );
    return items;
  }

// DeckPage supplies the existing card gestures and geometry. This surface
// supplies one body and one saving stream, shared with the Text view.
export class NotebookPage extends DeckPage {
  constructor(options) {
    super({ ...options, interactiveHTML: true });
    this.pagePinItems = options.pagePinItems;
    this.attachFiles = options.attachFiles === true;
    this.passages = options.passages;
    this.deleteUI=options.deleteUI;this.closeDeleted=options.closeDeleted;this.startNotebook=options.startNotebook;
    this.viewPreference = options.viewPreference ?? new NotebookViews(options.bootstrap ?? {});
    Object.assign(this, { api: options.api, bootstrap: options.bootstrap, mode: options.mode ?? this.viewPreference.get(options.item) });
    this.viewPreference.set(options.item, this.mode);
    // Told after each change to the writing, so a page in the composer reads a revision that reaches it (notebook-sheet.mjs).
    this.revisionShown = options.revisionShown ?? (() => {});
    this.views = this.node('div', 'notebook-views'); this.views.setAttribute('role', 'group'); this.views.setAttribute('aria-label', 'Notebook view');
    this.viewButtons = ['text', 'cards'].map(mode => {
      const b=this.node('button','',mode === 'text' ? 'Text' : 'Cards'); b.type='button'; b.onclick=()=>this.switchView(mode); this.views.append(b); return b;
    });
    this.textPanel=this.node('div','notebook-text-panel');
    // A page in the composer has its own ids, beside the full page's (notebook-sheet.mjs).
    const textId='notebook-text'+(options.idSuffix??'');
    const label=this.node('label','sr-only','Notebook writing'); label.htmlFor=textId;
    this.text=notebookField(this,'notebook-text'); this.text.id=textId; this.text.rows=18; this.text.setAttribute('autocomplete','off');
    this.textInput=new WritingInput({field:this.text});
    // A sheet can mount before its first revision and page actions arrive.
    this.text.readOnly=true;
    if (this.text.applySourceEdit) {
      this.text.setAttribute('aria-label', 'Notebook writing');
      this.textTools = notebookTools(this, this.text, discard => this.finishText(discard));
      this.keyLines[0].textContent = this.keyLines[0].textContent.replace('Escape done', 'Escape cancel');
      this.keyLines[1].textContent = this.keyLines[1].textContent.replace('Escape or ⌘Return done', 'Escape cancel · ⌘Return done');
      this.stopTextCaret = watchNotebookCaret(this.text, this.host);
    }
    this.textProjection=new CardTextProjection();
    this.text.addEventListener('beforeinput',event=>{
      if(event.inputType==='historyUndo'||event.inputType==='historyRedo') {
        if (this.textTools) return;
        event.preventDefault();this.textHistory(event.inputType==='historyUndo'?-1:1);return;
      }
      this.textChange={start:this.text.selectionStart,end:this.text.selectionEnd,inputType:event.inputType};
    }, {capture:true});
    this.text.addEventListener('input',event=>{
      this.textChange={...this.textChange,inputType:event.inputType,rendered:Boolean(this.textTools),
        selection:[this.text.selectionStart,this.text.selectionEnd]};
      this.textEdited();
    });
    // The system clipboard receives the visible selection. Only this
    // opening remembers its raw cut fragment, for one matching paste.
    this.text.addEventListener('cut',()=>{
      if(this.readOnly||!this.textSeen)return;
      this.textEdited();
      this.textProjection.rememberCut(this.text.selectionStart,this.text.selectionEnd);
    });
    this.text.addEventListener('focus',()=>{
      if(this.writing)this.writing.active=true;
      this.textActive = true;
      this.textTools?.paint();
    });
    this.text.addEventListener('blur',()=>{if(this.writing)this.writing.active=false;});
    this.textPanel.append(label,this.text);
    if (this.textTools) this.textPanel.append(this.textTools.bar);
    this.conflictPanel=this.node('section','notebook-conflict'); this.conflictPanel.hidden=true;
    this.setupPageImages();
    // The draft mark: a toggle beside Text / Cards for someone Core lets write the page, a quiet mark for someone
    // who reads it, shown while the page is a draft. The composer takes both with the views (notebook-sheet.mjs).
    this.draft=this.node('span','notebook-draft');
    this.draftButton=this.node('button','notebook-draft-toggle','Draft');this.draftButton.type='button';this.draftButton.hidden=true;
    this.draftButton.onclick=()=>{this.markDraft(!this.drafted());};
    this.draftNote=this.node('span','notebook-draft-note','Draft');this.draftNote.hidden=true;
    this.draftNote.setAttribute('aria-description', DRAFT.note);
    this.draft.append(this.draftButton,this.draftNote);
    this.more=this.node('button','notebook-menu quiet','⋯');this.more.type='button';this.more.disabled=true;
    this.more.dataset.notebookPageId=this.item;this.more.draggable=true;
    this.more.setAttribute('aria-label','This page');this.more.setAttribute('aria-haspopup','menu');
    this.more.onclick=()=>this.openPageMenu();
    // The sheet moves the title and ⋯ out of the host; their listeners travel
    // with this page and retire with it. Do not introduce a touch hold gesture.
    for(const surface of new Set([this.host,this.header.title,this.more])) {
      surface?.addEventListener('pointerdown',event=>{
        this.contextPointerType=event.pointerType;this.contextClick=false;
        // WebKit selects a word as the native secondary gesture proceeds.
        // Keep an existing selection native, not one invented by that gesture.
        this.contextSelection=event.button===2 || (event.button===0 && event.ctrlKey)
          ? this.doc.getSelection()?.isCollapsed===false : null;
      },{signal:this.listening.signal});
      surface?.addEventListener('contextmenu',event=>this.contextMenu(event),{signal:this.listening.signal});
      surface?.addEventListener('click',event=>{
        // WebKit follows Control-click's contextmenu with a primary click.
        // Do not let that same gesture select/edit the card behind its menu.
        if(this.contextClick && event.ctrlKey) {
          this.contextClick=false;event.preventDefault();event.stopImmediatePropagation();
        }
      },{capture:true,signal:this.listening.signal});
    }
    // One stable control inside the existing heading, also used by the sheet.
    this.titleControl=this.node('span','notebook-title-edit');this.titleControl.setAttribute('role','button');
    this.titleControl.tabIndex=-1;this.titleControl.setAttribute('aria-disabled','true');
    const titleClick=event=>{
      if(event.defaultPrevented||event.button>0||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey)return;
      if(this.rename()){event.preventDefault();event.stopPropagation();}
    };
    for(const kind of ['click','dblclick'])this.titleControl.addEventListener(kind,titleClick,{signal:this.listening.signal});
    this.titleControl.addEventListener('keydown',event=>{
      if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.target!==this.titleControl||
          event.metaKey||event.ctrlKey||event.altKey||event.shiftKey||!['Enter',' '].includes(event.key))return;
      if(this.rename()){event.preventDefault();event.stopPropagation();}
    },{signal:this.listening.signal});
    this.titleBox=this.node('input','notebook-rename');this.titleBox.setAttribute('aria-label','Page title');this.titleBox.hidden=true;
    this.titleBox.addEventListener('keydown',event=>{
      if(event.defaultPrevented||event.isComposing||event.keyCode===229)return;
      if(keepOnEscape(event,{empty:'save',save:()=>this.handleEscape(event.target)}))return;
      if(event.key==='Enter'){event.preventDefault();event.stopPropagation();return this.endRename(true);}
    });
    this.titleBox.addEventListener('blur',()=>{if(this.renameSeen)this.endRename(true);});
    this.pageNotice=this.node('div','notebook-page-notice');this.pageNotice.setAttribute('role','status');
    const tools=this.node('div','notebook-tools'); tools.append(this.views,this.draft,this.more);
    this.status.before(this.pageNotice);
    this.status.before(tools); this.status.after(this.conflictPanel,this.imagePanel,this.textPanel);
    // An image file dropped on the card being written goes into it, as one pasted there does (item 321); a drag of
    // anything but files is left to the box.
    const dropping=event=>Boolean(this.editing&&!this.readOnly&&this.images&&event.target.closest?.('.deck-writing')&&[...(event.dataTransfer?.types??[])].includes('Files'));
    const lit=on=>this.list.querySelector('.deck-writing')?.classList.toggle('deck-dropping',on);
    for(const kind of ['dragenter','dragover'])this.list.addEventListener(kind,event=>{if(!dropping(event))return;event.preventDefault();event.dataTransfer.dropEffect='copy';lit(true);});
    this.list.addEventListener('dragleave',event=>{if(!event.relatedTarget||!this.list.querySelector('.deck-writing')?.contains(event.relatedTarget))lit(false);});
    this.list.addEventListener('drop',event=>{if(!dropping(event))return;event.preventDefault();lit(false);this.addToCard([...event.dataTransfer.files],this.editing.field);});
    this.drawView();
  }
  openPageMenu(at=null) {
    const menu=openNotebookMenu({anchor:this.more,at,items:this.menuItems({say:at?null:this.more}),label:'This page',sheet:true,doc:this.doc});
    this.listening.signal.addEventListener('abort',()=>menu?.close(false),{once:true});
    return menu;
  }
  contextMenu(event) {
    const selected=this.contextSelection??this.doc.getSelection()?.isCollapsed===false;
    this.contextSelection=null;
    if(event.defaultPrevented || this.listening.signal.aborted ||
      (event.pointerType || this.contextPointerType)==='touch' ||
      selected ||
      event.target.closest?.('img, input, textarea, select, [contenteditable]'))return;
    const at={x:event.clientX,y:event.clientY},row=event.target.closest?.('.deck-card');
    const menu=row && this.list.contains(row)
      ? this.openCardMenu(Number(row.dataset.index),row.querySelector('.deck-menu')??row,at)
      : this.openPageMenu(at);
    if(menu){this.contextClick=Boolean(event.ctrlKey);event.preventDefault();}
  }
  load(initialSource = null) {
    if(this.detached)return Promise.resolve(false);
    if(this.openingLoad)return this.openingLoad;
    if(this.writing)return this.loadPage(false);
    // A refresh or second opener needs the same writer, device lock and first paint.
    this.openingLoad=this.loadPage(true, initialSource).finally(()=>{this.openingLoad=null;});
    return this.openingLoad;
  }
  ownerScope() {
    if (this.writing?.pageState?.owner_scope && (!this.source || this.source === this.writing.base?.source)) {
      return this.writing.pageState.owner_scope;
    }
    return this.source?.owner_scope ?? null;
  }
  async syncScopeHeader() {
    this.syncRoomScope();
    if (!this.images || this.writing?.deleted || this.detached || this.listening.signal.aborted) return;
    if (this.headerOutdated()) await this.paintHeader();
    else if (this.needsRoom()) await this.readRoom();
  }
  notePendingStarVersion(version) {
    if (version === null) {
      this.starUnconfirmed = true;
      this.starSignalSeq = (this.starSignalSeq ?? 0) + 1;
      return true;
    }
    const known = Math.max(this.writing?.pageState?.star_revision ?? 0, this.pendingStarVersion ?? 0);
    if (Number.isSafeInteger(version) && version > known) {
      this.pendingStarVersion = version;
      this.starSignalSeq = (this.starSignalSeq ?? 0) + 1;
      return true;
    }
    return Boolean(this.starUnconfirmed) || (this.pendingStarVersion ?? 0) > (this.writing?.pageState?.star_revision ?? 0);
  }
  hasPendingStarRefresh() {
    return Boolean(this.starRefreshing || this.starUnconfirmed ||
      (this.pendingStarVersion ?? 0) > (this.writing?.pageState?.star_revision ?? 0));
  }
  observeStarVersion(version) {
    if (!this.notePendingStarVersion(version)) {
      return Promise.resolve(false);
    }
    if (this.detached || this.listening.signal.aborted || this.host?.hidden || this.menuCurrent?.() === false || this.starReadDeferred?.()) {
      return Promise.resolve(false);
    }
    return this.refreshStar().catch(() => false);
  }
  async refreshStar() {
    if (this.openingLoad) await this.openingLoad.catch(() => {});
    const w = this.writing;
    if (!w || w.closed || this.detached || this.listening.signal.aborted) return false;
    if (!this.starRefreshing && !this.starUnconfirmed && (this.pendingStarVersion ?? 0) <= (w.pageState?.star_revision ?? 0)) {
      this.pendingStarVersion = 0;
      return false;
    }
    if (this.starRefreshing) return this.starRefreshing;
    let run;
    run = (async () => {
      try {
        let refreshed = false;
        for (let step = 0; step < 8; step += 1) {
          await w.running?.catch(() => {});
          await w.actionRunning?.catch(() => {});
          if (w.closed || this.detached || this.listening.signal.aborted) break;
          const current = w.pageState?.star_revision ?? 0;
          if (!this.starUnconfirmed && (this.pendingStarVersion ?? 0) <= current) {
            this.pendingStarVersion = 0;
            break;
          }
          if (this.host?.hidden || this.menuCurrent?.() === false || this.starReadDeferred?.() || w.actionPending) break;
          const signalBefore = this.starSignalSeq ?? 0;
          const unconfirmedBefore = Boolean(this.starUnconfirmed);
          const applied = (await w.readStatus({ force: true })) !== false;
          if (!applied) {
            if (w.actionRunning) continue;
            break;
          }
          refreshed = true;
          const after = w.pageState?.star_revision ?? 0;
          if (after >= (this.pendingStarVersion ?? 0)) this.pendingStarVersion = 0;
          if (unconfirmedBefore && (this.starSignalSeq ?? 0) === signalBefore && w.pageState) {
            this.starUnconfirmed = false;
          }
          if (!this.detached && !w.closed) this.writingChanged();
          const stillBehind = Boolean(this.starUnconfirmed) || (this.pendingStarVersion ?? 0) > after;
          const progressedOrNewSignal = after > current || (this.starSignalSeq ?? 0) > signalBefore;
          if (!stillBehind || !progressedOrNewSignal) break;
        }
        return refreshed;
      } finally {
        if (this.starRefreshing === run) this.starRefreshing = null;
      }
    })();
    this.starRefreshing = run;
    return run;
  }
  async loadPage(opening, prepared = null) {
    const observedNotebook = () =>
      this.writing?.pageState?.relevant_versions?.notebook ??
      this.writing?.base?.source?.relevant_versions?.notebook ??
      this.notebook;
    if (opening) {
      try {
        await this.deleteUI?.beforeOpen(this.item);
        if(this.detached)return false;
        this.store=await notebookStore({instance_id:this.bootstrap.instance_id,actor_id:this.bootstrap.actor,item_id:this.item});
      } catch(error) {
        // Another tab owns writing, or storage is unavailable: still let this
        // page be read, without pretending its writing could be saved safely.
        this.unavailable=error.message;
        this.store={get:async()=>null,put:async()=>{},close:()=>{}};
      }
      if(this.detached){await this.store.close();return false;}
      let preparing = Boolean(prepared), reused = false;
      this.writing=new NotebookWriting({item:this.item,bootstrap:this.bootstrap,api:this.api,store:this.store,changed:()=>{
        if(!this.detached && !preparing)this.writingChanged();
        // A direct link may have prepared an older source. Keep the local
        // preview in place until the writer has reconciled the save.
        else if(!this.detached && this.writing.pending && this.writing.running && !this.writing.error)
          this.say('Saving…','saving');
        this.deleteUI?.changed(this.writing);
      },
        reconcile:(base,mine,theirs)=>this.mergeIncoming(base,mine,theirs),localActive:()=>Boolean(this.editing&&this.boxChanged(this.editing))});
      if(this.unavailable)this.writing.readOnly=true;
      await this.writing.open(w => {
        if(this.detached || !w.pending || !w.base || !w.value || w.deleted || w.actionPending || w.deleteUndo?.undoRequested)return;
        // The most recent writing can be newer than the frozen request.
        // Draw both views before the receipt read, without enabling edits.
        this.recoveryPreview={};
        this.sync(true);
      }, prepared && (() => {
        reused = prepared.currentAt(prepared.confirmedThrough);
        return reused ? prepared.source : null;
      }));
      if(this.detached)return false;
      this.notebook = observedNotebook();
      if (typeof this.writing.pageState?.reader_may_write === 'boolean') {
        this.scopeMayWrite = this.writing.pageState.reader_may_write;
      }
      if (!this.inNotebookWindow && !this.inNotebookSheet && supportsAdmission(this.bootstrap)) {
        this.ownStarChanges = new ActorStarChanges({
          bootstrap: this.bootstrap,
          read: (name, args) => this.read(name, args),
          current: () => !this.detached && !this.listening.signal.aborted,
        });
        void this.ownStarChanges.baseline().catch(() => {});
      }
      await this.deleteUI?.register(this);
      if(this.detached)return false;
      globalThis.addEventListener('pagehide',()=>{this.writing.close();this.writing.serial.finally(()=>this.store.close());},{signal:this.listening.signal});
      globalThis.addEventListener('pageshow',event=>{if(event.persisted)globalThis.location.reload();},{signal:this.listening.signal});
      // Preparing the writer can wait for a device copy or persistence. Drain
      // changes heard during these waits before publishing the first revision.
      let readAt = Math.max(this.writing.readCommit ?? 0, reused ? prepared.confirmedThrough : 0);
      // A pending request fences refresh. Show its retained words and
      // recovery button instead of trying to replace them with a read.
      while (prepared && !this.writing.pending && (reused && !prepared.currentAt(readAt) || prepared.currentCommit() > readAt)) {
        reused = false;
        const beforeRead = prepared.currentCommit();
        const current = await this.writing.refresh();
        if (this.detached) return false;
        if (!current) {
          preparing = false;
          this.showReadRetry();
          return false;
        }
        this.notebook = observedNotebook();
        readAt = this.writing.readCommit ?? beforeRead;
      }
      preparing = false;
      if (prepared && !this.writing.base) this.writingChanged();
    } else {
      if(this.writing.running){
        if(!this.refreshOwed){this.refreshOwed=true;this.writing.running.finally(()=>{this.refreshOwed=false;if(!this.writing.closed)this.load().catch(error=>{this.writing.error=error.message;this.writingChanged();});});}
        return true;
      }
      if(this.writing.pending&&!this.writing.running)await this.writing.flush({automatic:true});
      const ownNotebook=this.writing.base?.own?this.writing.pageState?.relevant_versions?.notebook:null;
      if(Number.isSafeInteger(ownNotebook)&&(this.notebook===null||ownNotebook>this.notebook))this.notebook=ownNotebook;
      if(!this.writing.base){
        if(await this.writing.refresh())this.notebook=observedNotebook();
      } else {
        let ownStarBatch = null;
        if (!this.inNotebookWindow && !this.inNotebookSheet && this.ownStarChanges?.enabled) {
          try {
            ownStarBatch = await this.ownStarChanges.next();
            if (ownStarBatch.stars === null || ownStarBatch.stars?.statusAll) this.notePendingStarVersion(null);
            if (ownStarBatch.stars?.has?.(this.item)) this.notePendingStarVersion(ownStarBatch.stars.get(this.item));
          } catch { ownStarBatch = null; }
        }
        const scope=this.ownerScope()??this.writing.base.source.owner_scope;
        const probe=await this.read('memory_items',{owner_scope:{kind:scope.kind,id:scope.id},limit:1});
        const notebook=probe.relevant_versions.notebook;
        const starMoved=this.hasPendingStarRefresh?.() ?? (Boolean(this.starUnconfirmed)||(this.pendingStarVersion??0)>(this.writing.pageState?.star_revision??0));
        if(this.recoveryPreview || notebook!==this.notebook){
          const signalBefore=this.starSignalSeq??0;
          const previousError=this.writing.error;
          if(await this.writing.refresh()){
            // A successful read of the same revision also ends catch-up.
            if(this.recoveryPreview && this.writing.error===previousError)this.writing.error=this.writing.saveRefusal??null;
            this.notebook=this.writing.pageState?.relevant_versions?.notebook??notebook;
            if(typeof probe.reader_may_write==='boolean')this.scopeMayWrite=probe.reader_may_write;
            if((this.starSignalSeq??0)===signalBefore)this.starUnconfirmed=false;
            if((this.writing.pageState?.star_revision??0)>=(this.pendingStarVersion??0))this.pendingStarVersion=0;
            if(this.hasPendingStarRefresh?.()) await this.refreshStar();
            ownStarBatch?.accept();
          } else if(this.recoveryPreview){
            if(!this.detached)this.showReadRetry();
            return false;
          }
        } else if(starMoved){
          if(typeof probe.reader_may_write==='boolean')this.scopeMayWrite=probe.reader_may_write;
          await this.refreshStar();
          ownStarBatch?.accept();
        } else {
          const scopeChanged=typeof probe.reader_may_write==='boolean' &&
            (this.writing.deleted ? (this.scopeMayWrite!==undefined && this.scopeMayWrite!==probe.reader_may_write)
              : Boolean(this.writing.pageState?.reader_may_write)!==probe.reader_may_write);
          if(typeof probe.reader_may_write==='boolean')this.scopeMayWrite=probe.reader_may_write;
          if(scopeChanged){
            await this.writing.readStatus();
          }
          ownStarBatch?.accept();
        }
      }
      if(this.detached)return false;
      this.sync();
    }
    if(!this.writing.base)return false;
    // Try again can finish the first load with the existing writer.
    this.recoveryPreview=null;
    this.syncRoomScope();
    if(this.writing.deleted){this.writingChanged();return true;}
    if(!this.images){
      this.sync(true); await this.paintHeader();
      if(this.detached)return false;
      this.images=new NotebookImages(this.writing, {files:this.attachFiles});this.images.resume();
      this.textImages=this.imagePicker(this.text,this.textInput,this.textPanel);
    } else if(this.headerOutdated()){
      await this.paintHeader();
      if(this.detached)return false;
    } else if(this.needsRoom()) await this.readRoom();
    await this.loadTalks();
    if(this.detached)return false;
    this.writingChanged(); return Boolean(this.writing.base);
  }
  // Let go without a pagehide (an in-place move, another page in the composer, notebook-sheet.mjs): writing closes
  // as on pagehide, and the page's keys and listeners go with it.
  close() {
    this.stopCaret?.(); this.stopCaret = null;
    this.stopTextCaret?.();this.textTools?.dispose();this.editing?.tools?.dispose();
    this.detached=true;this.listening.abort();this.deleteUI?.release(this);
    this.editing?.history?.close();
    this.textProjection?.close();
    if(this.writing&&!this.writing.closed&&!this.deleteUI?.retains(this.writing)){
      this.writing.close();
      this.storeClosed=this.writing.serial.finally(()=>this.store.close());
    }
    return this.storeClosed ?? this.openingLoad;
  }
  async landOnPassage(anchor) {
    this.citation?.abort();
    if (anchor.ref && anchor.ref !== this.item || this.editing || this.asking || this.renameSeen || this.text.composing) return;
    const win = this.doc.defaultView, visit = this.citation = new win.AbortController();
    const { signal } = visit;
    const cancel = () => visit.abort();
    this.listening.signal.addEventListener('abort', cancel, { signal });
    for (const type of ['pointerdown', 'wheel', 'touchstart', 'keydown', 'input'])
      this.doc.addEventListener(type, cancel, { signal, capture: true, passive: true });
    const passage = typeof anchor.text === 'string' ? anchor :
      await notebookCitation(anchor, this.source, (name, args) => this.read(name, args));
    if (signal.aborted || !this.host.getClientRects().length) return cancel();
    if (this.mode !== 'text') this.switchView('text');
    const field = this.text;
    const revision = this.source && this.textProjection.body === this.source.body ? this.source.source_ref.revision : null;
    const range = citationRange(field, passage, revision);
    if (!range?.getClientRects().length) {
      this.host.scrollTop = field.scrollTop = 0;
      // Inline Notes grow with the text. Their beginning can be offscreen
      // even when both the editor and its sheet are at scrollTop zero.
      const { top } = field.getBoundingClientRect();
      revealSelection(field, { selectionRect: { top, bottom: top }, margin: .2 });
      return cancel();
    }
    // The editor and its container can scroll independently. Read the range
    // again after moving the field, without touching the user's selection.
    if (field.scrollHeight > field.clientHeight) {
      revealSelection(field, { onlyOffscreen: true });
      revealSelection(field, { scroller: field, selectionRect: range.getBoundingClientRect(), margin: .32 });
    }
    revealSelection(field, { selectionRect: range.getBoundingClientRect(), margin: .32 });
    const lights = win.CSS?.highlights;
    if (!lights || !win.Highlight) return cancel();
    const name = 'notebook-citation', light = new win.Highlight(range);
    lights.set(name, light);
    const timer = win.setTimeout(cancel, 1800);
    signal.addEventListener('abort', () => {
      win.clearTimeout(timer);
      if (lights.get(name) === light) lights.delete(name);
    }, { once: true });
  }
  readingPassages() {
    // A save receipt can confirm the rendered deck before the next view read.
    const source = this.writing?.base?.source, revision = source?.source_ref?.revision;
    if (!this.passages || !revision) return;
    if (deckBody(this.deck) !== source.body) return;
    const saved = parseDeck(source.body), starts = [];
    let offset = saved.opening.length;
    for (const card of saved.cards) { starts.push(offset); offset += card.raw.length; }
    const current = () => !this.writing.closed && !this.writing.deleted && !this.editing && !this.asking &&
      this.writing.base?.source === source && this.writing.value.body === source.body && this.mode === 'cards';
    const openingText = drawnText(this.opening);
    if (openingText !== undefined) {
      if (drawnRevision(this.opening) !== revision) formatWords(this.opening, openingText,
        { copyFences: true, editableCode: !this.readOnly, interactiveHTML: true, revision });
      this.passages.bind(this.opening, { source, current, bounds: { start: 0, end: saved.opening.length } });
    }
    for (const row of this.list.querySelectorAll('.deck-card:not(.deck-writing):not(.deck-asking)')) {
      const index = Number(row.dataset.index), card = saved.cards[index];
      if (!card) continue;
      const start = starts[index];
      const end = start + card.raw.length, headingEnd = source.body.indexOf('\n', start);
      const words = row.querySelector(':scope > .deck-words');
      const text = drawnText(words);
      if (text === undefined) continue;
      if (drawnRevision(words) !== revision) formatWords(words, text,
        { copyFences: true, editableCode: !this.readOnly, interactiveHTML: true, preservePlainBreaks: true, revision });
      const title = row.querySelector(':scope > .deck-title');
      const heading = `${'#'.repeat(card.depth + 2)}${card.title ? ' ' + card.title : ''}`;
      const whole = heading + (text ? '\n\n' + text : '');
      const parts = [{ node: words, offset: heading.length + 2, end: whole.length }];
      if (card.title && title) {
        let shown = title.querySelector('.notebook-title-words');
        if (!shown) {
          shown = this.node('span', 'notebook-title-words');
          // The title's own chevron keeps its place and control owner.
          if (title.lastChild?.nodeType === 3) title.lastChild.remove();
          title.append(shown);
        }
        if (drawnRevision(shown) !== revision) literalWords(shown, card.title, revision, { fences: true });
        parts.unshift({ node: shown, offset: card.depth + 3, start: 0, end: heading.length });
      }
      composeFormattedWords(row, whole, revision, parts);
      this.passages.bind(row, { source, current, bounds: { start, end } });
    }
  }
  mergeIncoming(base,mine,theirs) {
    if(this.mode!=='cards')return null;
    const e=this.editing;
    if(e&&!e.fresh&&this.boxChanged(e)) {
      const before=parseDeck(base.body),after=parseDeck(theirs.body);
      let at=findCard(before,e.text,e.near);
      if(at<0)at=findCard(before,cardText(textCard(this.boxText(e))),e.near);
      if(at<0)at=e.near;
      if(!before.cards[at]||findCard(after,cardText(before.cards[at]),at)<0)return null;
    }
    const merged=mergeCardContent(base,mine,theirs);
    if(merged&&e&&!mergeCardContent({...mine,body:this.previewBody()},{...mine,body:deckBody(this.deck)},merged))return null;
    return merged;
  }
  sync(force=false) {
    const w=this.writing;
    if(!w?.base)return;
    // Words already in a box whose input has not reached the writing yet go to it first: a read's answer can be
    // taken between one input listener and the next, and the page drawn from the writing then keeps them.
    if(this.editing)this.save();
    this.textEdited();
    this.source=w.base.source; this.base={revision:w.base.revision,body:w.base.content.body}; this.readOnly=w.readOnly||w.reading||w.deleted||Boolean(this.recoveryPreview||w.actionPending||w.actionRunning);
    if(this.titleControl)this.paintTitle();else if(!this.renameSeen)this.header.title.textContent=w.value.title;
    const drawKept=force || !this.cardsSeen || !this.textSeen;
    if((!w.conflict || drawKept) && (drawKept || deckBody(this.deck)!==w.value.body)) {
      const e=this.editing;
      const unpreview=e?mergeCardContent({...w.value,body:this.previewBody()},{...w.value,body:deckBody(this.deck)},w.value):null;
      const deck=parseDeck(unpreview?.body??w.value.body);
      if(e&&!e.fresh&&findCard(deck,e.text,e.near)<0&&!w.hasLocal)this.finish({discard:true});
      this.deck=deck; this.acts=[];
      this.picked=Math.min(this.picked,Math.max(0,this.deck.cards.length-1));
      this.paint();
    }
    const textBody=cardTextValue(stripDetails(w.value.body));
    if(this.text.value!==textBody&&(!w.conflict || drawKept)) {
      const focused=this.doc.activeElement===this.text,selection=[this.text.selectionStart,this.text.selectionEnd];
      // A remote body or another view starts a new undo and cancel boundary.
      if (this.textTools) { this.textOriginal = null; this.textProjection.close(); }
      this.text.value=textBody;
      if(focused)this.text.setSelectionRange(...selection.map(at=>Math.min(at,this.text.value.length)));
    }
    if(!w.conflict || drawKept) {
      (this.textProjection??=new CardTextProjection()).sync(w.value.body,w.base.content.body);
      this.textSeen={revision:w.base.revision,content:structuredClone(w.value)};
      this.cardsSeen={revision:w.base.revision,content:{...structuredClone(w.value),body:this.previewBody()}};
    }
    this.text.readOnly=this.readOnly;
    this.textTools?.paint();
  }
  // Include the unfinished card without altering its textarea or native undo
  // history. Done later applies this same edit to the visible deck once.
  previewCard() {
    const e=this.editing;
    // An unchanged box omits hidden image/stack lines. Keep its raw card;
    // rebuilding it with boxText would move those lines without an edit.
    const unchanged={deck:this.deck,at:e&&!e.fresh?findCard(this.deck,e.text,e.near):-1};
    if(!e || (!e.fresh && !this.boxChanged(e)))return unchanged;
    const to=this.boxText(e);
    const act=e.fresh?{kind:'add',after:e.after,text:to,depth:e.depth,near:e.near}:{kind:'edit',text:e.text,to,near:e.near};
    const done=applyAct(this.deck,act);
    return done??unchanged;
  }
  previewBody() { return deckBody(this.previewCard().deck); }
  textEdited() {
    if(!this.writing || !this.textSeen)return;
    const seen=this.textSeen;
    const projection=this.textProjection??=new CardTextProjection();
    if(projection.body===undefined)projection.show(seen.content.body,this.writing.base.content.body);
    projection.confirm(this.writing.base.content.body);
    const body=projection.edit(this.text.value,this.textChange);this.textChange=null;
    if(this.text.value!==projection.text) {
      this.text.value=projection.text;
      this.text.setSelectionRange(...projection.selection);
    }
    this.applyTextBody(body,seen);
  }
  endTextSession() {
    this.textActive = false;
    this.textOriginal = null;
    this.textChange = null;
    this.text?.clearHistory?.();
    this.textProjection?.close();
    this.textTools?.paint();
  }
  finishText(discard) {
    if (this.text.composing || this.readOnly || this.writing?.conflict) return;
    this.textEdited();
    // An autosave may already have landed. Restore only the body against
    // the version actually shown, through the same revision-fenced writer.
    if (discard && this.textOriginal != null) {
      const body = this.textProjection.restore(this.textOriginal);
      this.text.value = this.textProjection.show(body, this.writing.base.content.body);
      this.applyTextBody(body,this.textSeen);
    }
    this.textImages?.close();
    this.endTextSession();
    this.text.blur();
    this.writing.flush({automatic:true});
  }
  textHistory(direction) {
    if(this.readOnly||!this.writing||!this.textSeen)return;
    this.textEdited();
    const state=this.textProjection.undo(direction);this.textChange=null;
    if(!state)return;
    this.text.value=this.textProjection.text;
    this.text.setSelectionRange(...state.selection);
    this.applyTextBody(state.body,this.textSeen);
  }
  applyTextBody(body,seen) {
    if(this.textTools && body!==seen.content.body)this.textOriginal ??= seen.content.body;
    this.textSeen={revision:seen.revision,content:{...seen.content,body}};
    const mode=this.textProjection.conflicted?'text-conflict':'text';
    const edited=this.writing.edit({body},seen,mode);
    if(edited)this.keepNamed(body);
  }
  save() {
    if(!this.writing || !this.cardsSeen)return;
    const acts=this.acts;this.acts=[];
    const body=this.previewBody(),seen=this.cardsSeen;
    this.updateSelectionUndo(body);
    const edited=this.writing.edit({body},seen,'cards',acts);
    this.cardsSeen={revision:seen.revision,content:{...seen.content,body}};
    if(edited)this.keepNamed(body);
  }
  updateSelectionUndo(body = this.previewBody()) {
    const split = this.editing?.selectionSplit;
    if (!split || deckBody(this.deck) !== split.display || !body.startsWith(split.prefix) || !body.endsWith(split.suffix)) return;
    split.undo.from = body.slice(split.prefix.length, body.length - split.suffix.length);
    split.undo.shape = cardRegionShape(parseDeck(body));
  }
  writeNext() {
    const e = this.editing, field = e?.field;
    if (!field || !/\S/.test(field.value.slice(field.selectionStart, field.selectionEnd))) {
      if (refuseUnavailableWriting(this)) return;
      return e?.tools ? this.finishCard(false) : super.writeNext();
    }
    if (!this.cardWritable() || e.input.readOnly() || refuseUnavailableWriting(this)) return;
    this.save();
    const preview = this.previewCard();
    const split = selectionCardSplit(preview.deck, { ...e, value: field.value, start: field.selectionStart, end: field.selectionEnd }, preview.at);
    if (!split || split.before !== this.previewBody()) {
      this.say('That card changed while you wrote. Your writing and selection are kept.', 'attention'); return;
    }
    // Check the ordinary fresh-editor preview before retiring the source field.
    const drawn = parseDeck(split.display), added = applyAct(drawn, { kind: 'add', ...split.fresh, text: split.fresh.shown });
    if (!added || deckBody(added.deck) !== split.after) {
      this.say('Finish this card before moving that selection. Your writing is kept.', 'attention'); return;
    }
    this.finish({ discard: true });
    this.deck = parseDeck(split.before);
    this.open(split.fresh);
    this.act(split.act, false, done => {
      // The new card stays the existing fresh editor until Done. Its preview
      // supplies the insertion in the same single NotebookWriting edit.
      done.deck = drawn;
      this.editing.selectionSplit = { ...split, undo: done.undo };
    });
  }
  // A card line naming an image × took off the page this visit, back in the page's words (Undo, or the line written
  // again), puts the image back on the page (NotebookImages.restore), so no card names an image the page lost. Only
  // words the person changed count: a view's words not yet redrawn are no edit and bring nothing back.
  keepNamed(body) {
    if(!this.images?.released.size)return;
    for(const id of this.namedImages(body))if(this.images.released.has(id))
      this.images.restore(id).catch(error=>{this.imageError=error.message;this.writingChanged();});
  }
  editorField() { return notebookField(this, 'deck-editor', {cardTitle: true}); }
  finishCard(discard) {
    if (this.editing?.field.composing || this.readOnly || this.writing?.conflict) return;
    const split = this.editing?.selectionSplit;
    if (discard && split && this.undos.at(-1) === split.undo) {
      // The source no longer contains the moved selection. Undo the split
      // as a single act instead of throwing away the new card's words.
      this.finish();
      this.undo();
    } else {
      this.finish({discard});
      if (discard) this.save();
    }
    this.writing.flush({automatic:true});
  }
  open(editing) {
    this.stopCaret?.(); this.stopCaret = null;
    this.cardImages?.close();this.cardImages?.list?.remove();
    // A refusal said for the card before goes as another opens.
    if(this.imageError){this.imageError=null;this.writingChanged();}
    super.open(editing);
    if(!this.editing)return;
    this.writing.active=true;
    if (this.editing.field.applySourceEdit) {
      const e = this.editing;
      e.tools = notebookTools(this, e.field, discard => this.finishCard(discard));
      // Keep the full-page tools in the deck, outside the measured card.
      // Sheets and pop-outs keep their inline controls beside the editor.
      if (this.inNotebookSheet || this.inNotebookWindow) {
        e.bar = e.tools.bar;
        e.field.after(e.bar);
      } else e.tools.placeByList();
      // The split precedes the new field's own history. Let the deck
      // reverse it when the user has undone all typing in the fresh card.
      e.field.addEventListener('keydown', event => {
        if (!e.selectionSplit || e.field.canUndo || e.field.composing || event.defaultPrevented ||
            event.isComposing || event.keyCode === 229 || event.shiftKey || this.editing !== e ||
            !commandLetter(event, 'z', event.metaKey) || this.undos.at(-1) !== e.selectionSplit.undo) return;
        event.preventDefault();
        this.undo();
      }, {capture:true});
    } else this.editing.history=new NotebookEditHistory({field:this.editing.field,
      readOnly:()=>this.readOnly||this.editing?.input.readOnly()||this.writing?.closed});
    this.editing.field.addEventListener('input',()=>this.save());
    this.stopCaret = watchNotebookCaret(this.editing.field, this.host, this.editing.tools?.bar);
    this.cardImages=this.imagePicker(this.editing.field,this.editing.input,this.list);
  }
  finish({discard=false,target=null} = {}) {
    const selection = this.editing?.selectionSplit;
    this.editing?.tools?.dispose();
    if (selection && !discard) this.updateSelectionUndo();
    this.stopCaret?.(); this.stopCaret = null;
    this.editing?.history?.close();
    this.cardImages?.close();this.cardImages?.list?.remove();this.cardImages=null;
    if(this.imageError&&this.editing){this.imageError=null;this.writingChanged();}
    let at=-1;
    if(discard){this.editing=null;this.paint();this.show(true);}
    else {
      this.finishingSelection = selection;
      try { at=super.finish({target}); }
      finally { this.finishingSelection = null; }
    }
    if(this.writing)this.writing.active=false;
    return at;
  }
  moveWriting(act) {
    // A move, including Tab at a card boundary, owns its keyboard reveal
    // even if the last input's animation frame hasn't run yet.
    this.stopCaret?.cancel?.();
    super.moveWriting(act);
    this.stopCaret?.afterMove?.();
    this.save();
  }
  drafted() { return this.writing?.value?.draft === true; }
  // Marking the page a draft, or clearing the mark, is an act of its own: saved as a revision as the words are,
  // and taken back by Undo (or, in the Text view, by the toggle itself).
  markDraft(on, undoing=false) {
    const w=this.writing, seen=this.mode==='text'?this.textSeen:this.cardsSeen;
    if(!w||!seen||this.readOnly||this.drafted()===on)return false;
    if(this.asking){if(this.asking.sending)return false;this.endAsk(true);}
    if(!w.edit({draft:on},seen,this.mode))return false;
    for(const shown of [this.textSeen,this.cardsSeen])if(shown)shown.content={...shown.content,draft:on};
    if(!undoing)this.undos=[...this.undos,{kind:'draft',draft:!on}].slice(-UNDO_LIMIT);
    return true;
  }
  // Keys and clicks share these card editing entry points. A page held in another
  // tab stays readable, but an attempted edit repeats the opening's explanation.
  act(act, undoing = false, applied = null) {
    if (refuseUnavailableWriting(this)) return false;
    return super.act(act, undoing || Boolean(this.finishingSelection && act.kind === 'add'), applied);
  }
  edit(...args) { if (!refuseUnavailableWriting(this)) return super.edit(...args); }
  start(...args) { if (!refuseUnavailableWriting(this)) return super.start(...args); }
  // The composer's Note uses the Cards + act and the same revision/journal
  // stream. Remember which save belongs to this act. Only NotebookWriting
  // holds the envelope, including when the sheet is hidden behind the composer.
  async appendNote(job) {
    const w = this.writing;
    const hasCard = body => job.card && body && parseDeck(body).cards.some(card => cardDetails(card.words).id === job.card);
    const saveNote = () => {
      if (w.running || w.pending || !hasCard(w.value.body)) return;
      // flush freezes the envelope synchronously. Never adopt whichever
      // operation happens to be pending after waiting for the network.
      const saving = w.flush();
      if (hasCard(w.pending?.args.body)) job.saveOperation = w.pending.operation_id;
      return saving;
    };
    if (!job.applied) {
      if (!w || this.unavailable || !await w.refresh()) throw Error(this.unavailable || w?.error || 'This Notebook page is no longer available.');
      // A save may have started during the read. A previous read error
      // alone cannot block this successful refresh at the same revision.
      if (w.running || w.pending || w.saveRefusal || w.journalError) {
        throw Error(w.saveRefusal || w.journalError || w.error || 'Finish saving the page before adding a Note.');
      }
      const scope = w.pageState?.owner_scope ?? w.base?.source.owner_scope;
      if (!this.cardWritable() || scope?.kind !== job.scope.kind || scope?.id !== job.scope.id) throw Error('This Notebook page is no longer available for writing.');
      if (this.asking?.sending) throw Error('Finish sending the card’s question before adding a Note.');
      if (this.editing) this.finish();
      this.switchView('cards'); this.sync();
      const attachments = [...new Map([...w.value.attachments, ...job.attachments].map(ref => [ref.id, { id: ref.id }])).values()];
      w.edit({ attachments }, w.capture(), 'cards');
      const last = this.deck.cards.length - 1;
      if (!this.act({ kind: 'add', after: last < 0 ? null : cardText(this.deck.cards[last]), text: job.cardWords, depth: 0, near: last })) throw Error('The card could not be added. Your writing is kept.');
      job.applied = true;
      job.card = this.ensureCardId(this.cardRef(this.picked));
      await saveNote();
    } else if (job.saveOperation && job.saveOperation === w.refusalOperation) {
      if (w.restoreState) throw Error(w.saveRefusal);
      await w.retry(saveNote);
    } else if (job.saveOperation && job.saveOperation === w.pending?.operation_id && hasCard(w.pending.args.body)) {
      // Retry adding card is explicit. An open page may still need the
      // receipt lookup that a hidden sheet performed during load().
      if (w.checkRequired) await w.flush();
      if (!w.checkRequired && job.saveOperation === w.pending?.operation_id) await w.flush();
      if (!w.error && w.dirty) await this.saveCardChange();
    } else {
      await this.saveCardChange();
    }
    if (!hasCard(w.base?.content.body) || w.pending || w.dirty || w.conflict || w.error || w.journalError || w.deleted || w.closed) throw Error(w.error || w.journalError || 'The added card is not confirmed yet. Your writing is kept.');
  }
  undo() {
    if (refuseUnavailableWriting(this)) return;
    if (this.editing?.selectionSplit && !this.editing.history?.position && !this.editing.field.canUndo && this.cardWritable() && !this.editing.input.readOnly() &&
        this.undos.at(-1) === this.editing.selectionSplit.undo) this.finish();
    const last=this.undos.at(-1);
    if(last?.kind!=='draft'||this.editing||this.asking||this.readOnly)return super.undo();
    this.undos=this.undos.slice(0,-1);
    if(!this.markDraft(last.draft,true))this.say('Nothing taken back: the draft mark changed since.','attention');
  }
  paintDraft() {
    const on=this.drafted(), writer=Boolean(this.writing?.base)&&!this.readOnly;
    this.draftButton.hidden=!writer; this.draftNote.hidden=writer||!on||!this.writing?.base;
    this.draftButton.setAttribute('aria-pressed',String(on));
    this.draftButton.setAttribute('aria-description', on ? DRAFT.on : DRAFT.off);
    this.host.classList.toggle('notebook-drafted',on);
    // The cards' asks come and go with the mark.
    if(this.paintedDraft!==undefined&&this.paintedDraft!==on)this.paint();
    this.paintedDraft=on;
  }
  bubbles(index, stacks) {
    return this.cardActions(super.bubbles(index, stacks), index);
  }
  editingControls(index) {
    return this.cardActions(super.editingControls(index), index);
  }
  cardActions(controls, index) {
    const ref = this.cardRef(index);
    if(this.mode==='text'||!ref)return controls;
    controls.classList.add('notebook-card-actions');
    const button=(className,label)=>{
      const node=this.node('button','deck-bubble notebook-card-action '+className);
      node.type='button';node.setAttribute('aria-label',label);
      node.addEventListener('pointerdown',event=>event.stopPropagation());
      node.addEventListener('mousedown',event=>event.preventDefault());
      for(const name of ['keydown','keyup'])node.addEventListener(name,event=>{
        if(!['Enter',' '].includes(event.key)||event.metaKey||event.ctrlKey||event.altKey)return;
        event.stopPropagation();if(event.repeat)event.preventDefault();
      });
      return node;
    };
    const copy=button('notebook-card-copy','Copy card text');
    showGlyph(copy,'copy',this.doc);
    const receipt = this.node('span', 'notebook-card-copy-receipt');
    receipt.setAttribute('aria-hidden', 'true');
    copy.append(receipt);
    let copying = false;
    copy.onclick = async event => {
      event.preventDefault();
      event.stopPropagation();
      if (copying) return;
      copying = true;
      const status = this.cardCopyLiveStatus();
      const attempt = this.cardCopyAttempt = (this.cardCopyAttempt ?? 0) + 1;
      let copied = false;
      try {
        copied = await this.copyCard(ref);
      } catch { /* A failed copy uses the same short receipt as a refused write. */ }
      finally { copying = false; }
      if (this.listening.signal.aborted || this.mode === 'text' || attempt !== this.cardCopyAttempt || this.cardAt(ref) < 0) return;
      const words = copied ? 'Text copied' : 'Could not copy';
      let onButton = copy.isConnected && this.cardCopyAnchorVisible(copy);
      if (onButton) {
        receipt.classList.remove('below');
        sayOn(receipt, words, this.doc, { dismissOnResize: true });
        const sheet = copy.closest('.notebook-sheet-page')?.getBoundingClientRect();
        const win = this.doc.defaultView;
        const viewport = win?.visualViewport;
        const viewportTop = viewport?.offsetTop ?? 0;
        const viewportLeft = viewport?.offsetLeft ?? 0;
        const top = Math.max(viewportTop, sheet?.top ?? viewportTop);
        const bottom = Math.min(viewport ? viewportTop + viewport.height : win?.innerHeight ?? Infinity, sheet?.bottom ?? Infinity);
        const left = Math.max(viewportLeft, sheet?.left ?? viewportLeft);
        const right = Math.min(viewport ? viewportLeft + viewport.width : win?.innerWidth ?? Infinity, sheet?.right ?? Infinity);
        // Keep the label beside the button when the sheet clips the space above it.
        if (receipt.getBoundingClientRect().top < top) receipt.classList.add('below');
        const box = receipt.getBoundingClientRect();
        if (box.top < top || box.bottom > bottom || box.left < left || box.right > right) {
          unsay(receipt);
          onButton = false;
        }
      }
      status.classList.toggle('sr-only', onButton);
      status.textContent = words + '.';
    };
    const add=button('notebook-card-add','Add child card');
    add.dataset.text='+';
    const deepest=this.deck.cards[index].depth>=DEEPEST;
    add.disabled=!this.cardWritable()||Boolean(this.asking)||deepest||Boolean(this.unavailable);
    if (deepest) add.setAttribute('aria-label', 'Cannot add a child: this card is at the deepest level');
    add.onclick=event=>{event.preventDefault();event.stopPropagation();if(!add.disabled)return this.addChildCard(ref);return false;};
    controls.append(copy,add);
    return controls;
  }
  addChildCard(ref) {
    if(this.mode==='text'||!this.cardWritable()||this.asking||refuseUnavailableWriting(this))return false;
    let at = this.cardAt(ref);
    if (this.editing) {
      if (this.isEditingCard(at)) {
        at = this.finish({ target: this.deck.cards[at] });
      } else {
        this.finish();
        at = this.cardAt(ref);
      }
    }
    if(this.editing||!this.cardWritable())return false;
    const card=this.deck.cards[at];
    if(!card||card.depth>=DEEPEST)return false;
    const last=groupEnd(this.deck.cards,at)-1;
    if(this.folded.delete(card.title))this.keepFolds();
    this.picked=at;
    this.open({text:'',after:cardText(this.deck.cards[last]),depth:card.depth+1,near:last,fresh:true,at:0,
      revealAboveKeyboard:this.inNotebookSheet});
    const opened=Boolean(this.editing?.fresh);
    // open() has restored pointer scrolling; now show the newly created editor.
    if(opened)revealSelection(this.editing.field?.closest('li'));
    return opened;
  }
  cardTitle(card) {
    const title=super.cardTitle(card);
    if(card.title) {
      const shown=this.node('span','notebook-title-words');
      literalWords(shown,card.title,undefined,{fences:true});
      title.replaceChildren(shown);
    }
    return title;
  }
  paint() {
    if(this.mode!=='text') { super.paint(); this.readingPassages(); }
    this.surfaceChanged?.();
  }
  say(words, state = null, again = null) {
    if (this.presentStatus) this.presentStatus(words, state, again);
    else super.say(words, state, again);
  }
  quoteEditorSelection() {
    const editing=this.editing, field=editing.field, writing=this.writing;
    const value=field.value, start=field.selectionStart, end=field.selectionEnd,
      direction=field.selectionDirection;
    const previous=this.editorQuote;
    if(previous?.editing===editing && previous.value===value && previous.start===start &&
        previous.end===end && previous.direction===direction)return previous.promise;
    const job={editing,value,start,end,direction};this.editorQuote=job;
    const active=()=>this.editorQuote===job && this.editing===editing && this.writing===writing &&
      this.mode==='cards' && !this.detached && !this.host.hidden && field.isConnected &&
      !field.closest?.('[hidden],[inert]') && this.doc.activeElement===field;
    const current=()=>active() && field.value===value && field.selectionStart===start && field.selectionEnd===end &&
      field.selectionDirection===direction;
    const refuse=words=>{if(current())this.say(words,'attention');};
    job.promise=(async()=>{
      try {
        if(!current())return;
        if(!writing || !this.passages?.openEditor || this.unavailable) {
          refuse(this.unavailable || 'The page is not available to quote. Your writing is kept.');return;
        }
        if(writing.closed || writing.deleted || writing.conflict || writing.journalError || writing.actionPending || writing.actionRunning) {
          refuse('The page is not ready to confirm this selection. Your writing and selection are kept.');return;
        }
        // Use the same preview as save(), retaining its position so a duplicate
        // phrase on another card can never supply the quoted source.
        const preview=this.previewCard(), index=preview.at, body=deckBody(preview.deck);
        const saved=parseDeck(body), card=saved.cards[index];
        if(!card) {refuse('The selected writing could not be matched to its card. Your writing is kept.');return;}
        const from=saved.opening.length+saved.cards.slice(0,index).reduce((n,c)=>n+c.raw.length,0);
        const bounds={start:from,end:from+card.raw.length};
        this.save();await this.saveCardChange();
        if(!current()) {
          if(active())this.say('The writing or selection changed while saving. Select the passage again to quote it.','attention');
          return;
        }
        const source=writing.base?.source, ref=source?.source_ref;
        if(writing.closed || writing.deleted || writing.conflict || writing.pending || writing.dirty ||
            writing.error || writing.journalError || writing.actionPending || writing.actionRunning ||
            ref?.kind!=='memory' || ref.id!==this.item || ref.revision!==writing.base?.revision ||
            source.body!==body || writing.base.content.body!==body) {
          refuse('The selected writing is not confirmed in the saved page yet. Your writing and selection are kept.');return;
        }
        const shown=cardText({title:card.title,words:this.written(card).words});
        const opened=await this.passages.openEditor(field,{source,text:value,shown,
          excerpt:{start,end,text:value.slice(start,end)},bounds});
        if(!opened)refuse('The exact selection could not be matched to the saved page. Your writing and selection are kept.');
      } catch(error) {
        refuse(`The selected writing could not be quoted: ${error.message ?? error}. Your writing and selection are kept.`);
      }
    })().finally(()=>{if(this.editorQuote===job)this.editorQuote=null;});
    return job.promise;
  }
  escapeAction(target, acceptPicker = true) {
    if (this.host.hidden || (this.keyScope && !this.keyScope(target))) return null;
    if (target === this.titleBox && this.renameSeen) {
      return () => this.endRename(Boolean(this.titleBox.value.trim()));
    }
    // The input method owns Escape until composition ends.
    if (this.editing && target === this.editing.field && this.editing.history?.composing) return () => {};
    const picker = this.mode === 'text' ? this.textImages : this.cardImages;
    if (acceptPicker && picker?.open && target === picker.field) return () => picker.close();
    if (this.mode === 'text' && this.textTools && target === this.text && this.textActive)
      return () => this.finishText(true);
    if (this.editing?.tools && target === this.editing.field) return () => this.finishCard(true);
    return this.mode === 'text' ? null : super.escapeAction(target);
  }
  key(event) {
    if (this.keyScope && !this.keyScope(event.target)) return;
    const cardEditor = event.target === this.editing?.field;
    const quoteKey = cardEditor && event.key === 'Enter' &&
      !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
    // Even an empty Notebook editor owns its caret arrows. Keep an unused
    // key from reaching the window's spatial fallback; leave its native
    // text action and the editor's own key handling intact.
    if (cardEditor || this.mode === 'text' && event.target === this.text) {
      if (event.key.startsWith('Arrow')) event.stopPropagation?.();
      // Leave Tab to the browser while paused. Escape and quoting confirmed
      // card text with plain Return still work without write permission.
      if (this.readOnly && event.key !== 'Escape' && !quoteKey) return;
    }
    const picker=this.mode==='text'?this.textImages:this.cardImages;
    if(event.target===picker?.field&&picker.key(event))return;
    if(this.mode==='text') {
      if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.target!==this.text)return;
      if (this.textTools && !event.altKey && (event.key === 'Escape' ||
          event.key === 'Enter' && (event.metaKey || event.ctrlKey))) {
        event.preventDefault();
        this.finishText(event.key === 'Escape');
        return;
      }
      const letter=event.key.toLowerCase();
      if(!event.altKey&&(event.metaKey||event.ctrlKey)&&
          (letter==='z'||(letter==='y'&&event.ctrlKey&&!event.shiftKey))) {
        event.preventDefault();this.textHistory(letter==='y'||event.shiftKey?1:-1);return;
      }
      const selection=[this.text.selectionStart,this.text.selectionEnd],position=this.textProjection?.position;
      if(this.textInput.writingKey(event)) {
        // WritingInput sets a moved line's final caret after its input event.
        // The Text snapshot owns that actual caret, as it owns the raw body.
        if(this.textProjection?.position===position+1) {
          const entry=this.textProjection.history[position];
          entry.before.selection=selection;entry.after.selection=[this.text.selectionStart,this.text.selectionEnd];
        }
        return;
      }
      if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='s'){event.preventDefault();this.writing?.flush({automatic:true});}
      return;
    }
    if(!this.host.hidden && !event.defaultPrevented && !event.isComposing && event.keyCode!==229 &&
        !this.editing?.history?.composing && !this.editing?.history?.composition && !this.editing?.history?.closed &&
        quoteKey &&
        event.target.value.slice(event.target.selectionStart,event.target.selectionEnd).trim()) {
      event.preventDefault();this.editing.history?.breakTyping();return this.quoteEditorSelection();
    }
    if (!this.host.hidden && event.target === this.editing?.field && this.editing.history) {
      const history=this.editing.history;
      if (this.editing.selectionSplit && !history.position && !history.composing && !history.composition && !history.closed &&
          this.cardWritable() && !this.editing.input.readOnly() && !event.shiftKey &&
          !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 && commandLetter(event, 'z', history.mac) &&
          this.undos.at(-1) === this.editing.selectionSplit.undo) {
        event.preventDefault(); this.undo(); return;
      }
      if(history.key(event))return;
      return history.aroundKey(event,()=>super.key(event));
    }
    super.key(event);
  }
  switchView(mode) {
    if(mode===this.mode)return;
    if(this.mode==='text')this.textEdited();
    if(this.editing)this.finish();
    this.textImages?.close();this.cardImages?.close();
    this.endTextSession();
    if(this.textInput)this.textInput.moves={done:[],at:0};
    this.mode=mode; this.sync(true); this.drawView();
    this.viewPreference.set(this.item, mode);
    this.viewChanged?.();
    if(mode==='text')this.text.focus(); else this.paint();
  }
  drawView() {
    const text=this.mode==='text';
    this.textPanel.hidden=!text;
    for(const node of [this.list,this.bar,this.keys,this.opening])node.hidden=text || (node===this.opening&&!/\S/.test(this.deck.opening));
    this.viewButtons.forEach((b,i)=>b.setAttribute('aria-pressed',String((i===0)===text)));
    this.surfaceChanged?.();
  }
  showReadRetry(words=this.writing.error ?? 'The current page could not be confirmed.') {
    if(this.recoveryPreview)this.recoveryPreview.readError=words;
    this.say(words,'attention',()=>this.load());
  }
  writingChanged() {
    const w=this.writing;
    if(!w)return;
    const putBack = this.holdPage();
    // A permission refusal can remove the writing controls above a card. Keep
    // the page's extent while those controls are away, so its bottom cannot
    // pull the person up as they finish the retained writing.
    if (this.editing && !this.readOnly && (w.readOnly || w.reading) && !this.host.closest('dialog[open]')) this.host.style.minHeight = `${this.host.getBoundingClientRect().height}px`;
    if (!w.readOnly && !w.reading) this.host.style.removeProperty('min-height');
    // A person Core does not let write the page reads it: no writing controls, and nothing to pause.
    this.readOnly=w.readOnly||w.reading||w.deleted||Boolean(this.recoveryPreview||w.actionPending||w.actionRunning);
    this.text.readOnly=this.readOnly||!this.textSeen;
    if(this.titleControl)this.paintTitle();
    this.paintPageState();
    if(this.passages)this.readingPassages();
    if(this.editing)this.editing.field.readOnly=this.readOnly;
    this.textTools?.paint();this.editing?.tools?.paint();
    this.host.classList.toggle('deck-read-only',this.readOnly);
    this.paintDraft();
    const changed=w.pending ? null : w.conflict;
    this.conflictPanel.hidden=!changed;
    if(changed && this.conflictRevision!==changed.revision) {
      this.conflictRevision=changed.revision;
      const title=this.node('h2','','This page changed elsewhere');
      const words=this.node('p','','Your writing is kept. Review the saved version before choosing which to continue with.');
      const latest=this.node('pre','notebook-latest',changed.content.title+'\n\n'+stripDetails(changed.content.body));
      const mine=this.node('button','','Save my version'), saved=this.node('button','','Use saved version');
      mine.type=saved.type='button';
      mine.onclick=async()=>{this.endTextSession();await w.resolve(true);this.sync();await this.syncScopeHeader();};
      saved.onclick=async()=>{this.endTextSession();this.finish({discard:true});this.textImages?.close();await w.resolve(false);this.sync(true);await this.syncScopeHeader();};
      mine.hidden=!w.hasLocal;
      this.conflictPanel.replaceChildren(title,words,latest,mine,saved);
    }
    if(!changed)this.conflictRevision=null;
    this.paintImages();
    // A card's image as it now stands: shown from this device while it uploads, then from Core.
    for(const figure of this.list.querySelectorAll('.deck-image'))this.picture(figure,cardImages(figure.dataset.cardImage).images[0]);
    if(this.unavailable)this.say(this.unavailable,'attention');
    else if(w.journalError)this.say('Device copy unavailable: '+w.journalError+'. Keep this page open.','attention',
      w.checkRequired ? {label:'Check again',act:()=>w.flush()} : ()=>w.restoreState ? w.retry() : w.flush());
    else if(this.imageError)this.say(this.imageError,'attention');
    // A star update can redraw this status between failed reads. The save
    // already has a receipt, so Try again must still read the current page.
    else if(this.recoveryPreview?.readError)this.showReadRetry(this.recoveryPreview.readError);
    else if(w.readOnly)this.say(w.error??'Writing is paused. Your words are kept on this device.','attention',()=>w.retry());
    else if(w.error && w.pending && w.conflict)this.say(w.checkRequired
      ? 'Your writing conflicts with a save that hasn’t been confirmed.'
      : 'Your writing conflicts with an unsaved change. Retry that change first.',
      'attention',{label:w.checkRequired ? 'Check again' : 'Try again',act:()=>w.flush()});
    else if(w.error && w.checkRequired)this.say('Save unconfirmed. Your writing is kept on this device.',
      'attention',{label:'Check again',act:()=>w.flush()});
    else if(w.restoreState && !changed)this.say(w.error ?? w.saveRefusal,'attention',()=>w.retry());
    else if(w.error && !changed)this.say(w.error,'attention',()=>w.flush());
    else if(changed)this.say('Your writing is kept on this device. Review the changed page.','attention');
    else if(w.images.some(i=>!i.removed&&i.error))this.say('An image needs attention. Your words are kept.','attention');
    else if(w.images.some(i=>!i.removed&&!i.associated))this.say('Uploading image…','saving');
    // Someone who may not write the page, with none of their writing on its way, reads it: the device keeps nothing for them.
    else if(w.reading&&!w.dirty&&!w.busy)this.say('To read');
    else if(w.journalPending)this.say('Keeping your writing on this device…','saving');
    else if(w.busy)this.say('Saving…','saving');
    else if(w.dirty)this.say('Saved on this device · saving to Theseus…','saving');
    else if(w.base)this.say('Saved to Theseus','saved');
    if(w.readOnly&&!this.unavailable) {
      const discard=this.node('button','','Discard my writing');discard.type='button';
      discard.onclick=async()=>{if(await w.discard()){this.finish({discard:true});this.sync(true);await this.syncScopeHeader();}};
      this.status.append(discard);
    }
    this.paintPageState();
    this.revisionShown();
    putBack();
  }
  copyWordsItem({say, selected = this.selected, notice = words => this.say(words)} = {}) {
    const w = this.writing, mode = this.mode;
    const body = mode === 'cards' ? this.previewBody() : w?.value?.body ?? '';
    const cards = mode === 'cards' && Boolean(selected?.size);
    const picks = cards ? new Set(selected) : null;
    const current = () => this.writing === w && !w?.closed && !w?.deleted && !this.unavailable && !this.detached &&
      !this.listening.signal.aborted && this.menuCurrent?.() !== false;
    const choice = copyWordsChoice({ cards, empty: !hasClipboardWords(body), contents: () => notebookClipboard(body, mode, picks, this.doc),
      say, current, doc: this.doc, status: notice });
    return { ...choice, key: 'copy-text' };
  }
  menuItems(options) { return notebookMenuItems(this,options); }

  async copyLink() {
    const w=this.writing,source=w?.base?.source;
    if(!source||w.closed)return;
    const serial=this.copySerial=(this.copySerial??0)+1;
    const link=pageLink(this.ownerScope?.()??w.pageState?.owner_scope??source.owner_scope,source.source_ref.id);
    const copied=await copyText(link);
    if(this.writing!==w||w.closed||this.copySerial!==serial)return;
    this.copyNotice?.remove();
    this.copyNotice=this.node('p','',copied?'Link copied.':`Could not copy. Select this link and use Copy: ${link}`);
    // Do not replace a deletion, failed action or recovery control with this receipt.
    this.pageNotice.append(this.copyNotice);
  }
  titleWritable() {
    return Boolean(this.writing?.value&&this.cardWritable()&&!this.unavailable&&!this.detached&&
      !this.host.hidden&&this.menuCurrent?.()!==false&&!this.asking);
  }
  paintTitle() {
    const writable=this.titleWritable();
    this.titleControl.tabIndex=writable?0:-1;
    this.titleControl.setAttribute('aria-disabled',String(!writable));
    this.titleBox.readOnly=!writable;
    if(this.renameSeen||!this.writing?.value)return;
    this.titleControl.textContent=this.writing.value.title;
    this.titleControl.setAttribute('aria-label','Edit page title: '+this.writing.value.title);
    if(!this.header.title.contains(this.titleControl))this.header.title.replaceChildren(this.titleControl);
  }
  rename() {
    if(!this.titleWritable())return false;
    // A double click follows the click which opened the input. Keep its draft
    // and selection, and do not replace its displayed snapshot on later entry.
    if(this.renameSeen){this.titleBox.focus({preventScroll:true});return true;}
    if(this.editing)this.save();this.textEdited();
    if(!this.titleWritable())return false;
    this.renameWriter=this.writing;this.renameSeen=this.writing.capture();
    this.titleBox.value=this.renameSeen.content.title;
    this.header.title.replaceChildren(this.titleBox);this.titleBox.hidden=false;
    this.titleBox.focus({preventScroll:true});this.titleBox.select();return true;
  }
  focusAfterRename() {
    if(!this.titleWritable())return;
    if(this.mode==='text') {
      // Parse the actual displayed Text, whose hidden metadata and newlines
      // have already been projected. Prefix removal only locates offset0 of
      // the first card's title; it never rewrites Markdown or opening words.
      const deck=parseDeck(this.text.value),first=deck.cards[0];
      const prefix=first?.raw.match(/^ {0,3}#{2,6}[ \t]*/)?.[0].length??0;
      const at=first?deck.opening.length+prefix:0;
      this.text.focus({preventScroll:true});this.text.setSelectionRange(at,at);return;
    }
    if(this.editing)this.finish();
    if(this.editing||!this.titleWritable())return;
    this.pick(0);
    if(this.deck.cards.length)this.edit(0);else this.start();
  }
  get hasPendingRename() {
    return Boolean(this.renameSeen && this.titleBox.value.trim() && this.titleBox.value !== this.renameSeen.content.title);
  }
  async endRename(save=true, { focus = true } = {}) {
    const w=this.writing,seen=this.renameSeen;
    if(!seen||w!==this.renameWriter||!this.titleWritable())return false;
    // All UI completion keys save. Retain the old programmatic cancel option
    // for callers without giving Escape a separate rollback meaning.
    if(save&&this.hasPendingRename&&
        !w.edit({title:this.titleBox.value},seen,this.mode))return false;
    if(w.conflict)return false;
    this.renameSeen=null;this.renameWriter=null;this.titleBox.hidden=true;this.sync();
    if(focus) {
      if(save)this.focusAfterRename();else this.more.focus({preventScroll:true});
    }
    if(save){
      // Blur and window close also finish an unchanged title. Neither is a retry.
      await w.flush({automatic:true});
      // A completed save may update this page, but never focus a page which
      // the person left or displace a newly opened title input.
      if(this.writing===w&&!w.closed&&!this.detached&&!this.listening.signal.aborted&&!this.renameSeen)this.sync();
    }
    return true;
  }
  async pageAction(kind,args) {
    if(!kind&&!this.writing?.actionPending)return;
    // Capture the actual visible writing before settling the same writer stream.
    if(this.editing)this.save();this.textEdited();
    if(kind==='memory.delete'&&args.deleted&&this.deleteUI) {
      return this.deleteUI.remove(this,this.closeDeleted?()=>this.closeDeleted(this):null);
    }
    const receipt=this.writing?.actionPending?await this.writing.retryAction():await this.writing?.action(kind,args);
    if(!this.writing?.actionPending){
      if(receipt?.status==='rejected'){
        await this.writing?.running?.catch(()=>{});
        await this.writing?.readStatus({force:true});
      }
      await this.load();
    }
    this.writingChanged();
  }
  chooseTransfer(kind) {return chooseNotebookDestination(this,kind);}
  async transferPage(kind,scope) {
    if(!['memory.move','memory.copy'].includes(kind)||!this.deleteUI||!this.writing||this.writing.closed)return;
    if(this.editing)this.save();this.textEdited();
    const args={owner_scope:structuredClone(scope),...(kind==='memory.copy'?{copy_id:'n-'+crypto.randomUUID()}:{})};
    await this.deleteUI.transfer(this,kind,args,()=>this.closeDeleted?.(this));
    // The writer already reads Core's exact linked body after its receipt and
    // keeps read failures in its recovery state. A second unowned read could
    // reject as the person reloads, after the transfer was already confirmed.
    if(!this.detached&&!this.writing.closed){this.sync();this.syncRoomScope?.();this.writingChanged();}
  }
  paintPageState() {
    const w=this.writing;if(!w)return;
    this.more.disabled=Boolean(!w.pageState||w.actionRunning||w.actionPending);this.more.hidden=!w.pageState;
    this.pageNotice.replaceChildren();
    if(w.deleted) {
      this.pageNotice.append(this.node('p','','This Notebook page was deleted. Its history and your unfinished writing are kept.'));
      if(w.pageState.reader_may_delete){const undo=this.node('button','','Undo delete');undo.type='button';undo.onclick=()=>this.pageAction('memory.delete',{deleted:false});this.pageNotice.append(undo);}
    }
    if(w.actionError){this.pageNotice.append(this.node('p','',w.actionError));if(w.actionPending){const retry=this.node('button','','Retry page action');retry.type='button';retry.onclick=()=>this.pageAction();this.pageNotice.append(retry);}}
    if(w.actionRunning)this.pageNotice.append(this.node('p','','Saving page action…'));
    for(const node of [this.textPanel,this.list,this.bar,this.keys,this.opening,this.imagePanel,this.views,this.draft,this.conflictPanel]) {
      if(w.deleted)node.hidden=true;
    }
    if(!w.deleted){this.views.hidden=false;this.draft.hidden=false;this.drawView();this.imagePanel.hidden=false;this.paintDraft();}
    if(w.deleted)this.titleBox.hidden=true;
  }
  async startNew(kind,ref=null) {
    try {
      if(!this.startNotebook||this.listening.signal.aborted||this.writing?.closed)return;
      const link=ref?await this.savedCardLink(ref):pageLink(this.ownerScope?.()??this.source.owner_scope,this.item);
      if(this.listening.signal.aborted||this.writing?.closed||ref&&this.cardAt(ref)<0)return;
      return this.startNotebook({kind,source:this.source,link,host:this.pageNotice,anchor:this.more,current:()=>!this.listening.signal.aborted&&!this.writing?.closed});
    }catch(error){this.cardNotice(error.message);}
  }
  pickCardImage(ref) {
    if(!this.cardWritable()||this.cardAt(ref)<0)return;
    this.imageCardRef={...ref};this.cardImageFile.value='';this.cardImageFile.click();
  }
  imageIntoCard(ref,file) {
    const at=this.cardAt(ref);if(at<0||!this.cardWritable()){this.cardNotice('This card can no longer be changed.');return;}
    // Reuse editing's admission, local-byte queue and existing save path.
    if(this.editing)this.finish();if(this.editing)return;
    const current=this.cardAt(ref);if(current<0||!this.cardWritable())return;
    this.pick(current);this.edit();if(!this.editing||this.editing.fresh||this.cardAt(ref)!==current)return;
    this.addToCard([file],this.editing.field);
  }
  async captureImage(file) {
    try {this.imageError=null;await this.images.capture(file);}
    catch(error){this.imageError=error.message;this.writingChanged();}
  }
  imagePicker(field,input,host) {
    field.id ||= 'notebook-card-writing';
    const picker=new ImagePick({field,host,admits:()=>Boolean(this.room?.topicId&&!this.readOnly),
      load:()=>this.read('topic_images',{topic_id:this.room.topicId,limit:24}),
      thumb:async item=>(await this.api.media(this.bootstrap.instance_id,item.attachment,item.source_ref)).blob,
      choose:async item=>{
        input.deleteSelection();
        try {
          const media=await readInTurn(()=>this.api.media(this.bootstrap.instance_id,item.attachment,item.source_ref),{first:true});
          const file=new File([media.blob],item.attachment.name,{type:item.attachment.content_type});
          // Picked while writing a card, the image goes into that card.
          if(field!==this.text&&this.editing?.field===field)this.addToCard([file],field);
          else await this.captureImage(file);
        } catch(error){this.imageError=error.message;this.writingChanged();}
      }});
    field.addEventListener('input',()=>picker.update());
    // A file clipboard may also carry its filename as plain text. Claim
    // the file before the rendered editor handles a plain-text paste.
    field.addEventListener('paste',event=>{
      const files=[...(event.clipboardData?.files??[])];
      if(!files.length||this.readOnly||field.readOnly)return;
      // Into a card being written, every file pasted is taken or refused with a line saying why (item 321).
      if(field!==this.text){event.preventDefault();this.addToCard(files,field);return;}
      const file=files.find(file=>file.type.startsWith('image/'));
      if(file){event.preventDefault();this.captureImage(file);}
    }, {capture:true});
    return picker;
  }
  // Files pasted, dropped or picked into the card being written (item 321): each is taken or refused at once, before
  // its bytes are read, the first refusal saying what was not added and why. One taken is named in the card at once,
  // under its words, and shows from this device's copy while it uploads to the page as one of its attachments.
  addToCard(files, field) {
    const e=this.editing;
    if(!e||e.field!==field||this.readOnly||!this.images)return;
    this.imageError=null;
    const added=[];
    for(const file of files) {
      let admitted;
      try {admitted=this.images.admit(file);} catch(error) {this.imageError=error.message;break;}
      added.push(imageLine(admitted.name,admitted.media));
      this.images.capture(file,admitted).catch(error=>{this.imageError=error.message;this.writingChanged();});
    }
    if(added.length){e.images=[...(e.images??[]),...added];this.paint();this.save();}
    this.writingChanged();
  }
  // A card's image: from this device while it is the person's own and not yet in Core, else read through the page
  // as it stands, so only someone who may read the page sees it (docs/decks.md, "Images in a card"). Its name stays
  // with it, for screen readers, and shows while nothing else does: before it loads, while it uploads or fails, or
  // when the page holds no such image.
  picture(figure, image) {
    const w=this.writing, name=image.name||'Image';
    if(!w?.base)return super.picture(figure,image);
    const own=this.images?.held(image.id), attached=w.base.source.attachments.find(a=>a.id===image.id);
    const local=own?.bytes?new Blob([own.bytes],{type:own.type}):own?.file??null;
    let state='',kind='';
    if(own&&!own.ready)[state,kind]=own.error?[` · ${own.error}`,'failed']:[' · Uploading…','uploading'];
    else if(!own&&!attached)[state,kind]=[' · not on this page','missing'];
    if(kind)figure.dataset.state=kind;else delete figure.dataset.state;
    let caption=figure.querySelector(':scope > .deck-image-name');
    if(!caption){caption=this.node('figcaption','deck-image-name');figure.prepend(caption);}
    caption.textContent=name+state;
    if(local||own?.ready?.inline||(!own&&attached?.inline))paintThumb(figure,'card:'+image.id,async()=>local??(own?.ready
      ?(await this.api.media(this.bootstrap.instance_id,{...own.ready,id:own.ready.media_id})).blob
      :(await this.api.media(this.bootstrap.instance_id,attached,w.base.source.source_ref)).blob),img=>caption.before(img),
      local || own ? { inlineName: name } : { alt: name, cardControl: true });
    if (attached?.inline && !attached.removal && !local) this.attachmentMenu(figure, attached, w, true);
  }
  attachmentOptions(host, attachment, writing, inline = false) {
    const { source_ref: source, owner_scope: scope } = writing.base.source;
    const current = () => host.isConnected && !host.closest('[hidden], dialog:not([open])') && !this.detached &&
      this.writing === writing && !writing.closed && !writing.deleted &&
      writing.base?.source.source_ref.revision === source.revision && writing.base.source.attachments.some(file =>
        file.id === attachment.id && file.sha256 === attachment.sha256 && !file.removal);
    return { attachment, source, scope, topicId: scope?.kind === 'topic' ? scope.id : null,
      api: this.api, instanceId: this.bootstrap.instance_id, current, inline, notice: failure => {
        this.imageError = failure ? lineText([`${attachment.name}:`, failure]) : '';
        this.writingChanged();
      } };
  }
  attachmentMenu(host, attachment, writing, inline) {
    bindAttachmentMenu(host, { ...attachmentActions(this.attachmentOptions(host, attachment, writing, inline)),
      anchor: () => host.querySelector('img') });
  }
  // × on an image in a card box: it leaves the card, and the page, unless another card still shows it; Undo, or its
  // line written again, puts it back (keepNamed).
  unpicture(editing, image) {
    super.unpicture(editing,image);
    if(this.editing!==editing||this.readOnly)return;
    this.save();
    if(!this.namedImages(this.previewBody()).has(image.id))this.images.remove(image.id,{keep:true}).catch(error=>{this.imageError=error.message;this.writingChanged();});
  }
  // The images the page's cards show, by id.
  namedImages(body) {
    const ids=new Set();
    for(const card of parseDeck(body).cards)for(const image of cardImages(card.words).images)ids.add(image.id);
    return ids;
  }
  setupPageImages() {
    this.imagePanel=this.node('div','notebook-images'); this.imageRows=this.node('div','notebook-image-rows'); this.imageNodes=new Map();
    this.imageKey=JSON.stringify([this.bootstrap?.instance_id,this.bootstrap?.actor,this.item]);
    this.narrowImages=this.doc.defaultView?.matchMedia?.('(max-width: 760px)');
    this.narrowImages?.addEventListener('change',()=>this.paintImages(),{signal:this.listening.signal});
    this.imageFold=this.node('button','notebook-image-fold');
    this.imageFold.type='button';
    this.imageLabel=this.node('span');
    this.imageFold.append(this.imageLabel);
    this.imageFold.onclick=()=>{
      if(expandedImages.has(this.imageKey))expandedImages.delete(this.imageKey);
      else expandedImages.add(this.imageKey);
      this.paintImages();
    };
    this.addImage=this.node('button','',this.attachFiles?'Attach file':'Add image');this.addImage.type='button';
    this.imageFile=this.node('input');this.imageFile.type='file';
    if(!this.attachFiles)this.imageFile.accept='image/png,image/jpeg,image/gif,image/webp';
    this.imageFile.hidden=true;
    this.addImage.onclick=()=>{if(this.readOnly||this.writing?.reading)return;this.imageFile.value='';this.imageFile.click();};
    // A sheet removes the page-level picker button whenever it adopts a
    // window. The strip's button travels with it, even without a repaint.
    this.stripAdd=this.node('button','',this.addImage.textContent);
    this.stripAdd.type='button';this.stripAdd.hidden=true;
    this.stripAdd.onclick=this.addImage.onclick;
    this.imageFile.onchange=()=>{if(this.imageFile.files?.[0])this.captureImage(this.imageFile.files[0]);};
    this.cardImageFile=this.node('input');this.cardImageFile.type='file';this.cardImageFile.accept=this.imageFile.accept;this.cardImageFile.hidden=true;
    this.cardImageFile.onchange=()=>{const ref=this.imageCardRef,file=this.cardImageFile.files?.[0];this.imageCardRef=null;if(file&&ref)this.imageIntoCard(ref,file);};
    this.imagePanel.append(this.imageRows,this.stripAdd,this.addImage,this.imageFile,this.cardImageFile);
  }
  paintImageTile(item,folded,previews) {
    const w=this.writing;
    let row=this.imageNodes.get(item.id);
    if(!row?.words){
      row=this.node('div','notebook-image');this.imageNodes.set(item.id,row);
      row.thumb=this.node('span','notebook-image-thumb');
      row.words=this.node('span','notebook-image-name');
      row.picture=this.node('button','notebook-image-picture');
      row.picture.type='button';row.picture.append(row.thumb,row.words);
      row.state=this.node('span','notebook-image-state');
      row.removeButton=this.node('button','notebook-image-remove');
      row.removeButton.append(this.node('span','','×'));
      row.retryButton=this.node('button','notebook-image-retry','Retry image');
      row.openButton=this.node('button','notebook-file-open');row.openButton.type='button';
      row.removeButton.type=row.retryButton.type='button';
      row.removeButton.onclick=()=>this.images.remove(row.item.id).catch(error=>{this.imageError=error.message;this.writingChanged();});
      row.retryButton.onclick=()=>this.images.run(row.item.own);
      row.append(row.picture,row.openButton,row.removeButton,row.state,row.retryButton);
    }
    row.item=item;
    const descriptor=item.descriptor;
    row.title=item.name;
    row.words.textContent=item.name.replace(/\.[^.]+$/,'')||item.name;
    row.failure=item.own?.error;
    row.state.textContent=row.failure??(item.own&&!item.own.ready?'Uploading…':'');
    row.removeButton.setAttribute('aria-label','Remove '+item.name);
    row.removeButton.disabled=row.retryButton.disabled=this.readOnly||w.readOnly;
    row.removeButton.hidden=w.reading;
    row.retryButton.hidden=!row.failure||w.reading;
    const published = descriptor && w.base?.source.attachments.some(file => file.id === descriptor.id && !file.removal);
    row.openButton.hidden = !published || descriptor.inline !== false;
    row.picture.hidden=!row.openButton.hidden;
    if (!row.openButton.hidden) sentFileTile(row.openButton, this.attachmentOptions(row, descriptor, w));
    const inline=(item.own?.bytes && item.own.type.startsWith('image/')) || descriptor?.inline;
    // Move the same decorative thumbnail between two buttons. Never fetch
    // a second copy for a preview or nest an interactive link in the fold.
    const preview=folded&&!this.narrowImages?.matches&&inline&&previews.length<5;
    if(preview)previews.push(row.thumb);
    else if(row.thumb.parentNode!==row.picture)row.picture.prepend(row.thumb);
    if(inline&&(!folded||preview))paintThumb(row.thumb,item.id,async()=>
      item.own?.bytes?new Blob([item.own.bytes],{type:item.own.type}):
        (await this.api.media(this.bootstrap.instance_id,descriptor,item.own?undefined:w.base.source.source_ref)).blob,
      undefined,{decorative:true});
    row.picture.disabled=!inline;
    row.picture.setAttribute('aria-label',item.name);
    if(published&&descriptor.inline){
      const actions=attachmentActions(this.attachmentOptions(row.picture,descriptor,w,true));
      bindAttachmentMenu(row.picture,actions);
      row.picture.setAttribute('aria-haspopup','menu');
      row.picture.onclick=event=>{
        if(event.defaultPrevented||!actions.current())return;
        const doc=this.doc, image=row.thumb.querySelector('img');
        const items=attachmentMenuItems({...actions,doc});
        if(image?.src)items.unshift({label:'Open in new tab',glyph:'openpage',act:()=>{
          if(actions.current())openThumbnail(image);
        }});
        openMessageMenu({anchor:row.picture,items,label:actions.label,sheet:true,requirePress:true,doc,win:doc.defaultView});
      };
    } else {
      row.picture.removeAttribute('aria-haspopup');
      row.picture.onclick=event=>openThumbnail(row.thumb.querySelector('img'),event);
    }
    return row;
  }
  paintImages() {
    const w=this.writing;if(!w?.value||!this.imageRows)return;
    // An image a card shows is the card's: it is listed here only while it needs the person (Retry).
    const named=this.namedImages(w.value.body);
    const attached=w.value.attachments.map(ref=>{
      const own=w.images.find(i=>i.ready?.media_id===ref.id),d=own?.ready;
      const saved=w.base?.source.attachments.find(a=>a.id===ref.id);
      const descriptor=d&&!saved?.removal?{...d,id:d.media_id}:saved;
      return {id:own?.id??ref.id,mediaId:ref.id,name:descriptor?.name??'Image',descriptor,own};
    }).filter(item=>!named.has(item.mediaId)||item.descriptor?.inline===false);
    const removed=attached.filter(item=>item.descriptor?.removal);
    const pending=w.images.filter(i=>!i.removed&&!i.associated&&(i.error||!named.has(i.media))).map(own=>({id:own.id,name:own.name,own}));
    const tiles=[...attached.filter(item=>!item.descriptor?.removal),...pending];
    // Open once on arrival or failure. An unrelated autosave must not undo a
    // deliberate fold while a slow upload or retry is outstanding.
    const attention=pending.find(item=>{
      const previous=this.imageNodes.get(item.id);
      return !previous || previous.failure!==item.own.error;
    }) ?? (this.imagesPainted && tiles.find(item=>!this.imageNodes.has(item.id)));
    this.imagesPainted=true;
    if(attention)expandedImages.add(this.imageKey);
    const folded=tiles.length>0&&!expandedImages.has(this.imageKey);
    if(tiles.length){
      if(!this.imageFold.parentNode)this.imagePanel.prepend(this.imageFold);
      const files=this.attachFiles||tiles.some(({descriptor,own})=>
        descriptor ? !descriptor.inline : !own?.type?.startsWith('image/'));
      this.imageLabel.textContent=(folded?'▶ ':'▼ ')+(files?'FILES':'IMAGES')+' · '+tiles.length;
      this.imageFold.setAttribute('aria-expanded',String(!folded));
    } else this.imageFold.remove();
    this.imageRows.hidden=folded;
    this.stripAdd.disabled=this.addImage.disabled=this.readOnly||w.readOnly;
    this.stripAdd.hidden=w.reading||!tiles.length||folded;
    this.addImage.hidden=w.reading||tiles.length>0;
    const rows=[], previews=[];
    for(const item of tiles) {
      rows.push(this.paintImageTile(item,folded,previews));
    }
    previews.forEach((thumb,i)=>{
      if(this.imageFold.children[i+1]!==thumb)this.imageFold.insertBefore(thumb,this.imageFold.children[i+1]??null);
    });
    while(this.imageFold.children.length>previews.length+1)this.imageFold.lastElementChild.remove();
    for(const {id,descriptor} of removed){
      let caption=this.imageNodes.get(id);
      if(!caption||caption.words){
        caption=this.node('span','attachment-label attachment-removal');
        this.imageNodes.set(id,caption);
      }
      caption.textContent=removedAttachmentText(descriptor);
      rows.push(caption);
    }
    // Keep existing controls mounted while a press is in flight. Autosaves
    // and thumbnail completion must not swallow the corresponding click.
    rows.forEach((row,i)=>{if(this.imageRows.children[i]!==row)this.imageRows.insertBefore(row,this.imageRows.children[i]??null);});
    for(const row of [...this.imageRows.children])if(!rows.includes(row))row.remove();
    if(attention){
      const tile=this.imageNodes.get(attention.id);
      this.imageRows.scrollLeft=tile.offsetLeft+tile.offsetWidth-this.imageRows.clientWidth;
    }
    for(const [id]of this.imageNodes)if(!rows.includes(this.imageNodes.get(id)))this.imageNodes.delete(id);
  }
}
