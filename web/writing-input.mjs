import { lineMove } from './line-move.mjs';
import { MentionPick } from './mention-pick.mjs';
import { paintValue } from './repaint.mjs';

// Whether the page runs on a Mac, where ⌘ is the command key and Ctrl-A moves
// to the start of a line; elsewhere Ctrl is the command key.
export const onMac = (nav = globalThis.navigator) => /mac|iphone|ipad|ipod/i.test(nav?.userAgentData?.platform || nav?.platform || '');
// The command key with a letter and no other modifier: ⌘ on a Mac, Ctrl
// elsewhere. The letter is the key the layout names so; on a layout with no
// Latin letters, it is the key in its place, as the browser's own shortcut takes it.
const latinLetter = key => /^[a-z]$/i.test(key ?? '');
export const commandLetter = (event, letter, mac) => (latinLetter(event.key) ? event.key.toLowerCase() === letter : event.code === 'Key' + letter.toUpperCase()) &&
  !event.altKey && !event.shiftKey && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);
// Select All: ⌘A on a Mac, Ctrl-A elsewhere. Copy: ⌘C on a Mac, Ctrl-C elsewhere.
export const selectAllKey = (event, mac) => commandLetter(event, 'a', mac);
export const copyKey = (event, mac) => commandLetter(event, 'c', mac);

// A field the person types words into: a textarea, an editable element, or an
// input that takes typed text. A checkbox, radio, button, range, colour or
// file control is not, nor is a select: those are pressed, not typed in.
const TYPED_INPUTS = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date', 'datetime-local', 'month', 'time', 'week']);
export const typingField = node => Boolean(node && (node.tagName === 'TEXTAREA' || node.isContentEditable || node.tagName === 'INPUT' && TYPED_INPUTS.has(node.type)));

// A textarea normalizes CRLF to LF. A Markdown-backed field keeps both
// characters, so an edit of the line itself stops before the pair.
function lineEndAt(value, at) {
  const lf = value.indexOf('\n', at);
  return lf < 0 ? value.length : lf - Number(value[lf - 1] === '\r');
}

// Text field interaction only. Editor and EditorSession own writing and its acts;
// the surface keeps context-level send, quote, note and focus routing. A
// surface without an Editor, as the cards page's box is, gives none, and its
// field alone holds what is written.
export class WritingInput {
  constructor({field,editor=null,admits=()=>true,readOnly=()=>false,beforeEdit=()=>{},changed=()=>{},members=null,mentions=()=>true,broadcast=null,mac=onMac(),
    fieldWords=current=>current.draft.body, draftBody=(_current,words)=>words}) {
    Object.assign(this,{field,currentEditor:editor??(()=>null),editorless:!editor,admits,surfaceReadOnly:readOnly,beforeEdit,changed,mac});
    field.setReadOnlyCheck?.(() => this.readOnly());
    // Each line move as the field's Undo has it: Undo of a move puts the
    // cursor back where it was (the browser would select both blocks), Redo
    // where the move left it. Any other edit ends what Redo could bring back.
    this.moves={done:[],at:0};
    field.addEventListener('input',event=>{
      const moves=this.moves,back=event.inputType==='historyUndo'&&moves.done[moves.at-1],again=event.inputType==='historyRedo'&&moves.done[moves.at];
      if(back&&field.value===back.before){moves.at--;field.setSelectionRange(back.start,back.end);}
      else if(again&&field.value===again.after){moves.at++;field.setSelectionRange(again.movedStart,again.movedEnd);}
      else if(!this.moving&&!['historyUndo','historyRedo'].includes(event.inputType))moves.done.length=moves.at;
    });
    if(!editor)return;
    field.addEventListener('input',event=>{
      const current=this.currentEditor();
      if(this.readOnly()) { if(current)field.value=fieldWords(current);this.mentions?.close();return; }
      this.beforeEdit();current.edit({body:draftBody(current,field.value),caret:this.caret()});
      if(!event?.isComposing)this.mentions?.update();
      this.changed(current);
    });
    field.addEventListener('select',()=>{
      const current=this.currentEditor();
      if(current&&this.admits())current.draft.caret=this.caret();
      if(this.mentions?.open)this.mentions.update();
    });
    if (members) this.mentions = new MentionPick({ field, members, broadcast,
      admits: () => !this.readOnly() && mentions(), insert: text => this.insertText(text),
      onQueryChange: () => {
        if (this.mentionProblem?.kind === 'unmatched') paintValue(this.mentionStatus, 'hidden', this.editingMention());
      } });
  }
  // Use the picker's actual results, including late roster changes and dismissal.
  editingMention() {
    return this.mentions?.open && this.mentions.query.start === this.mentionStart;
  }
  paintMentionProblem(problem, openChoices, start) {
    this.mentionProblem = problem;
    this.mentionStart = start;
    const editor = this.currentEditor(), choice = this.mentionChoice;
    if (problem?.kind === 'ambiguous' && !problem.leading && editor && choice?.editor === editor &&
        choice.token === problem.token.toLowerCase() && problem.matches.includes(choice.name)) {
      const named = editor.draft.addressees.filter(name => problem.matches.includes(name) &&
        (name !== choice.kept || name === choice.name));
      if (named.length === 1 && named[0] === choice.name) problem = null;
    }
    let status = this.mentionStatus;
    if (!status && !problem) return;
    if (!status) {
      const doc = this.field.ownerDocument;
      status = this.mentionStatus = doc.createElement('p');
      status.className = 'mention-issue';
      this.mentionWords = doc.createElement('span');
      this.mentionWords.setAttribute('role', 'status');
      this.mentionButton = doc.createElement('button');
      this.mentionButton.type = 'button';
      this.mentionButton.textContent = 'Choose…';
      status.append(this.mentionWords, ' ', this.mentionButton);
      this.field.after(status);
    }
    const words = !problem ? '' : problem.kind === 'ambiguous'
      ? `More than one person matches ${problem.token}.${problem.leading ? ' Remove the earlier leading names to choose a recipient.' : ''}`
      : `${problem.token} isn’t anyone in this topic.`;
    paintValue(status, 'hidden', !words || (problem.kind === 'unmatched' && this.editingMention()));
    if (this.mentionWords.textContent !== words) this.mentionWords.textContent = words;
    paintValue(this.mentionButton, 'hidden', !(problem?.kind === 'ambiguous' && !problem.leading && openChoices));
    this.mentionButton.onclick = () => {
      if (!this.readOnly() && !this.mentionButton.hidden) openChoices(problem.matches);
    };
  }
  chooseMention(name, kept) {
    const problem = this.mentionProblem;
    if (problem?.kind !== 'ambiguous' || problem.leading || !problem.matches.includes(name) || this.readOnly()) return false;
    const editor = this.currentEditor();
    editor.offerAddressees([]);
    editor.edit({ addressees: kept && kept !== name ? [kept, name] : [name] });
    this.mentionChoice = { editor, token: problem.token.toLowerCase(), name, kept };
    return true;
  }
  caret() { return {start:this.field.selectionStart,end:this.field.selectionEnd}; }
  readOnly() {
    const editor=this.currentEditor();
    if(this.editorless)return Boolean(!this.admits()||this.field.readOnly||this.surfaceReadOnly());
    return Boolean(!editor||!this.admits()||this.field.readOnly||editor.adopting||this.surfaceReadOnly());
  }
  insertText(text) {
    if(this.readOnly())return;
    // Native insertion keeps the browser's Undo history, including deletions.
    // A rendered field owns its Markdown range. execCommand could mutate
    // its DOM without a cancelable beforeinput, bypassing the source map.
    if(this.field.isContentEditable||!this.field.ownerDocument.execCommand('insertText',false,text)) {
      this.field.setRangeText(text,this.field.selectionStart,this.field.selectionEnd,'end');
      this.field.dispatchEvent(new Event('input',{bubbles:true}));
    }
  }
  terminalKey(event) {
    if(this.readOnly()||event.isComposing||event.keyCode===229)return false;
    if(!event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||!['w','u','k','a','e'].includes(event.key))return false;
    // Off a Mac, Ctrl-A is Select All, which the field does natively: its own text, nothing else.
    if(event.key==='a'&&!this.mac)return false;
    const value=this.field.value,start=this.field.selectionStart,end=this.field.selectionEnd;
    const lineStart=value.slice(0,start).lastIndexOf('\n')+1;
    const lineEnd=lineEndAt(value,end);
    event.preventDefault();
    if(event.key==='a'||event.key==='e') {
      const point=event.key==='a'?lineStart:lineEnd;this.field.setSelectionRange(point,point);return true;
    }
    const from=event.key==='u'?lineStart:event.key==='w'?start-(value.slice(lineStart,start).match(/\S+\s*$|\s+$/)?.[0].length??0):start;
    const to=event.key==='k'?lineEnd:end;
    if(this.field.applyRangeEdit)this.field.applyRangeEdit('',from,to);
    else {this.field.setSelectionRange(from,to);this.deleteSelection();}
    return true;
  }
  // ⌥↑ and ⌥↓ (Alt elsewhere): the line, list item or paragraph the cursor is
  // on, or those selected, moved past its neighbour (line-move.mjs), as one
  // edit the field's Undo takes back. Where nothing can move, the key is the
  // browser's. A phone's keyboard has no such key; a hardware keyboard on a
  // tablet sends it as any other does.
  moveKey(event) {
    if(!event.altKey||event.metaKey||event.ctrlKey||event.shiftKey||event.isComposing||event.keyCode===229||event.defaultPrevented)return false;
    if(!['ArrowUp','ArrowDown'].includes(event.key)||this.readOnly())return false;
    const field=this.field,value=field.value,start=field.selectionStart,end=field.selectionEnd;
    const move=lineMove(value,start,end,event.key==='ArrowDown'?1:-1);
    if(!move)return false;
    event.preventDefault();
    this.lineEdit(move);return true;
  }
  // A surface that keeps Tab in its writing box uses this shared line rule (cards, item 866).
  // Indent each touched line by two spaces; outdent by up to two spaces or one leading tab.
  // A selection ending at the next line's start does not include that line.
  indentKey(event) {
    if(event.key!=='Tab'||event.metaKey||event.ctrlKey||event.altKey||event.isComposing||event.keyCode===229||event.defaultPrevented||this.readOnly())return false;
    event.preventDefault();
    const field=this.field,value=field.value,start=field.selectionStart,end=field.selectionEnd;
    const from=value.slice(0,start).lastIndexOf('\n')+1, last=end>start?end-1:end, to=lineEndAt(value,last);
    let offset=from, movedStart=start, movedEnd=end;
    const text=value.slice(from,to).split('\n').map(line=>{
      const remove=event.shiftKey?(line.match(/^(?:\t| {1,2})/)?.[0].length??0):0, add=event.shiftKey?0:2;
      if(start>=offset)movedStart+=add-Math.min(remove,start-offset);
      if(end>=offset)movedEnd+=add-Math.min(remove,end-offset);
      offset+=line.length+1;
      return ' '.repeat(add)+line.slice(remove);
    }).join('\n');
    if(text!==value.slice(from,to))this.lineEdit({from,to,text,start:movedStart,end:movedEnd});
    return true;
  }
  // A line edit uses one insertion, the normal input/save path, and the field's existing Undo/Redo caret record.
  lineEdit(move) {
    const field=this.field,value=field.value,start=field.selectionStart,end=field.selectionEnd;
    if(field.applySourceEdit) {
      field.applySourceEdit({body:value.slice(0,move.from)+move.text+value.slice(move.to),
        caret:{start:move.start,end:move.end}});
      return true;
    }
    field.setSelectionRange(move.from,move.to);
    this.moving=true;
    try{this.insertText(move.text);}finally{this.moving=false;}
    if(field.value===value){field.setSelectionRange(start,end);return true;}
    field.setSelectionRange(move.start,move.end);
    const current=this.currentEditor();if(current&&this.admits())current.draft.caret=this.caret();
    const moves=this.moves;moves.done.length=moves.at;
    moves.done.push({before:value,after:field.value,start,end,movedStart:move.start,movedEnd:move.end});moves.at=moves.done.length;
    return true;
  }
  // Every key the writing itself answers before the surface's own keys.
  writingKey(event) { return this.terminalKey(event)||this.moveKey(event); }
  deleteSelection() {
    if(this.readOnly()||this.field.selectionStart===this.field.selectionEnd)return;
    // Chrome's delete command keeps native Undo without the stray line-break
    // placeholder that insertText('') leaves when the text then ends in a
    // newline; after Undo that placeholder shifts every later selection by one.
    if(this.field.isContentEditable||!this.field.ownerDocument.execCommand('delete'))this.insertText('');
  }
}
