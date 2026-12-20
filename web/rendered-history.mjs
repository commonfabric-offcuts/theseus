// A step has two selections. Moving the caret between edits must not
// change where redo of the first edit or undo of the second one lands.
const word = /^[\p{L}\p{N}\p{M}_]+$/u;
const space = /^[^\S\r\n]+$/u;
const limit = 50;

export class RenderedHistory {
  entries = [];
  position = 0;
  typing = false;

  breakTyping() { this.typing = false; }

  // A word replacing selected text can continue just inside its closing
  // delimiter. A move, a new edit or a word boundary ends that affinity.
  continuesWord(at, text) {
    return this.typing && word.test(text) && at === this.entries[this.position - 1].after.caret.end;
  }

  clear() {
    this.entries.length = this.position = 0;
    this.breakTyping();
  }

  record(before, after, type, text) {
    if (before.body === after.body) return this.breakTyping();
    const last = this.entries[this.position - 1];
    const {start, end} = before.caret;
    // As in Notebook, a word takes its trailing space with it. A change
    // targeting a selection always starts a step, even inside a word.
    const insertion = type === 'insertText' && typeof text === 'string';
    const typing = insertion && word.test(text);
    // Some browser corrections target a range despite a collapsed caret.
    const join = this.typing && insertion && (typing || space.test(text)) &&
      start === end && start === last.after.caret.end && before.body === last.after.body &&
      after.body.length === before.body.length + text.length && after.caret.start === start + text.length;
    this.entries.length = this.position;
    if (join) last.after = after;
    else this.entries.push({before, after});
    if (this.entries.length > limit) this.entries.shift();
    this.position = this.entries.length;
    this.typing = typing;
  }

  undo() {
    this.breakTyping();
    if (this.position) return this.entries[--this.position].before;
  }

  redo() {
    this.breakTyping();
    if (this.position < this.entries.length) return this.entries[this.position++].after;
  }
}
