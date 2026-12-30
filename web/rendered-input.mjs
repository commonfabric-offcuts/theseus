// The field is a projection of Markdown. Only source offsets and inserted
// plain text go back to WritingInput, never HTML or the rendered text.
import {
  atomicLinkSpan, caretPosition, caretRangeOf, drawnText, formatWords, literalTextAt,
  markSourceDecoration, sourceSpan,
} from './message-format.mjs';
import { continueList, indentList, toggleBlock, toggleTask } from './rendered-blocks.mjs';
import { afterMarks, inlineRuns, insertAfterMarks } from './inline-marks.mjs';
import { convertPipeHeader, insertEmptyTable, pasteTable, renderedTables } from './rendered-table.mjs';
import { RenderedHistory } from './rendered-history.mjs';
import { commandLetter, onMac, selectAllKey } from './writing-input.mjs';

const insertions = new Set(['insertText', 'insertReplacementText', 'insertFromDictation', 'insertFromPaste']);
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const words = new Intl.Segmenter(undefined, { granularity: 'word' });

// WebKit can include the previous grapheme when queried at the high
// surrogate of a pair. Both code units identify the same character.
function containing(parts, text, index) {
  return parts.containing(text.codePointAt(index) > 0xffff ? index + 1 : index);
}

// For a collapsed selection without a browser-supplied deletion extent.
// A line boundary consumes the adjacent newline, including an authored CRLF.
export function deletionRange(value, at, type) {
  const backward = type.endsWith('Backward');
  const index = backward ? at - 1 : at;
  const lineStart = value.slice(0, at).lastIndexOf('\n') + 1;
  const newline = value.indexOf('\n', at);
  const lineEnd = newline === -1 ? value.length : newline - Number(value[newline - 1] === '\r');
  if (type === 'deleteEntireSoftLine') return {start: lineStart, end: lineEnd};
  if (index < 0 || index >= value.length) return null;
  if (type.includes('Line') && (backward ? at > lineStart : at < lineEnd)) {
    return backward ? {start: lineStart, end: at} : {start: at, end: lineEnd};
  }
  const byWord = type.includes('Word');
  const parts = (byWord ? words : graphemes).segment(value);
  let part = containing(parts, value, index);
  if (byWord && /^[^\S\r\n]+$/.test(part.segment)) {
    const next = containing(parts, value, backward ? part.index - 1 : part.index + part.segment.length);
    if (next && !/[\r\n]/.test(next.segment)) part = next;
  }
  if (byWord) return backward ? {start: part.index, end: at} : {start: at, end: part.index + part.segment.length};
  return {start: part.index, end: part.index + part.segment.length};
}

// With no target range, segment the painted words. At a boundary there
// are two source offsets: the previous character may end before closing
// marks, while the next starts after opening marks. Keep both so that
// deleting one character never takes a neighbouring delimiter.
function visibleDeletion(field, at, type) {
  const value = field.value, text = [], starts = [], ends = [];
  let cursor = 0, from = 0;
  function append(words, position) {
    text.push(words);
    let left = position(0);
    for (let i = 1; i <= words.length; i++) {
      starts.push(left);
      left = position(i);
      ends.push(left);
      if (left <= at) cursor = ends.length;
    }
    from = left;
  }
  // Breaks between blocks have no text node of their own.
  function breaks(until) {
    const gap = value.slice(from, until), base = from;
    for (const match of gap.matchAll(/\r?\n/g)) {
      const start = base + match.index;
      append('\n', i => start + i * match[0].length);
    }
  }
  function visit(node) {
    const span = sourceSpan(node);
    if (span?.decoration || span?.speech) return;
    if (span?.link) {
      breaks(span.start);
      if (atomicLinkSpan(node)) append('\uFFFC', i => i ? span.end : span.start);
      else append(value.slice(span.start, span.end), i => span.start + i);
    } else if (node.nodeType === 3) {
      if (!span || !node.data.length) return;
      breaks(caretPosition(node, 0));
      append(node.data, i => caretPosition(node, i));
    } else {
      for (const child of node.childNodes) visit(child);
    }
  }
  visit(field);
  breaks(value.length);
  const range = deletionRange(text.join(''), cursor, type);
  if (!range || range.start === range.end) return null;
  return {start: starts[range.start], end: ends[range.end - 1]};
}

// formatWords omits blank lines between blocks and at either edge. Give
// each such line its own caret position, including Return after a heading.
function draw(field, value) {
  formatWords(field, value, {showChanges: false, cardTitleLine: field.classList.contains('deck-measured-title')});
  const doc = field.ownerDocument;
  let from = 0;
  function blanks(until, before) {
    while (from < until) {
      const newline = value.indexOf('\n', from);
      const to = newline < 0 ? value.length : newline;
      const lineEnd = newline > from && value[newline - 1] === '\r' ? newline - 1 : to;
      const line = doc.createElement('span');
      line.className = 'md-block md-p';
      if (lineEnd > from) line.append(literalTextAt(doc, value.slice(from, lineEnd), from));
      line.append(markSourceDecoration(doc.createElement('br'), lineEnd));
      field.insertBefore(line, before);
      from = to + 1;
    }
  }
  if (!value.trim()) field.replaceChildren();
  for (const block of [...field.children]) {
    const {start, end} = sourceSpan(block);
    blanks(start, block);
    from = end + (value.startsWith('\r\n', end) ? 2 : 1);
  }
  blanks(value.length + 1, null);
  for (const words of field.querySelectorAll('.md-item-words:empty, .md-quote:empty')) {
    words.append(markSourceDecoration(doc.createElement('br'), sourceSpan(words).end));
  }
  for (const marker of field.querySelectorAll('.md-task > .md-marker')) {
    const button = doc.createElement('button');
    const checked = marker.parentElement.classList.contains('md-done');
    button.type = 'button';
    button.className = 'md-marker md-task-toggle';
    button.contentEditable = 'false';
    button.setAttribute('role', 'checkbox');
    button.setAttribute('aria-label', 'Complete checklist item');
    button.setAttribute('aria-checked', String(checked));
    button.textContent = marker.textContent;
    button.disabled = Boolean(field.readOnly);
    marker.replaceWith(markSourceDecoration(button, sourceSpan(marker).start));
  }
  for (const link of field.querySelectorAll('.words-link')) {
    link.removeAttribute('href');
    link.draggable = false;
    if (atomicLinkSpan(link)) link.contentEditable = 'false';
  }
  const runs = inlineRuns(field);
  return {runs, units: runs.filter(run => run.kind === 'link' || run.kind === 'unit')};
}

// A caret in a named link snaps before it. A selection cutting through
// any part of the label takes the whole Markdown link.
function bounds(value, units, start, end) {
  end = Math.max(0, Math.min(end, value.length));
  start = Math.max(0, Math.min(start, end));
  // Restored draft offsets can fall between CR and LF even though the
  // browser only shows one break. Keep a caret before it or select it whole.
  if (value[end] === '\n' && value[end - 1] === '\r') end += start === end ? -1 : 1;
  if (value[start] === '\n' && value[start - 1] === '\r') start--;
  for (const unit of units) {
    if (end <= unit.start) break;
    if (start >= unit.end) continue;
    if (start === end) return {start: unit.start, end: unit.start};
    start = Math.min(start, unit.start);
    end = Math.max(end, unit.end);
  }
  return {start, end};
}

// Keep the matching delimiters on the unselected side of a crossing.
// Removing the last word of a marked run must remove its empty marks too
// (otherwise deleting **x** leaves a horizontal rule).
function inlineEdit(field, {start, end}, text, continuing) {
  let close = '', open = '';
  if (start === end) {
    if (text && !continuing) return insertAfterMarks(field.value, field.inlineRuns, start, text);
  } else {
    const value = field.value;
    // Expand an emptied inner run before testing its parent. At a
    // crossing, close inside out and reopen outside in.
    for (let i = field.inlineRuns.length - 1; i >= 0; i--) {
      const span = field.inlineRuns[i], {left, right} = span;
      if (left === undefined || span.end <= start || span.start >= end) continue;
      if (start <= left && end >= right && (!text || start < left || end > right)) {
        start = Math.min(start, span.start);
        end = Math.max(end, span.end);
      } else if (start > left && start <= right && end >= span.end) {
        close += value.slice(right, span.end);
      } else if (start <= span.start && end >= left && end < right) {
        open = value.slice(span.start, left) + open;
      }
    }
  }
  return {start, end, text: text + (close === open ? '' : close + open), caret: start + text.length};
}

const sameRange = (a, b) => a && b && a.startContainer === b.startContainer &&
  a.startOffset === b.startOffset && a.endContainer === b.endContainer && a.endOffset === b.endOffset;

export function renderedInput(field, {body = '', caret, normalizePaste, cardTitle = false} = {}) {
  const doc = field.ownerDocument, view = doc.defaultView;
  const controller = new view.AbortController(), signal = controller.signal;
  field.contentEditable = 'true';
  field.setAttribute('role', 'textbox');
  field.setAttribute('aria-multiline', 'true');
  const history = new RenderedHistory();
  // WritingInput may lock the draft without changing the host element.
  // Refuse the edit before moving the history cursor or painting anything.
  let surfaceReadOnly = () => false;
  const locked = () => field.readOnly || field.disabled || signal.aborted || surfaceReadOnly();
  let {runs, units} = draw(field, body);
  let saved = bounds(body, units, caret?.start ?? body.length, caret?.end ?? body.length);
  let restored = null;
  let composing = null, pending = null;
  const tables = renderedTables(field, () => locked() || pending || composing, signal);

  function redraw(body) {
    const offsets = tables.offsets();
    ({runs, units} = draw(field, body));
    tables.draw(offsets);
  }

  function selection() {
    // The live DOM can contain unmapped text until the keyboard finishes.
    if (composing || pending) return null;
    const selection = doc.getSelection();
    if (!selection?.rangeCount || !field.contains(selection.anchorNode) ||
        !field.contains(selection.focusNode)) return null;
    return selection.getRangeAt(0);
  }

  function read(range = selection()) {
    // Hidden delimiters can share a painted point. Retain the precise
    // Markdown offset until the user actually moves the selection.
    if (!range || sameRange(range, restored)) return saved;
    const {startContainer: a, startOffset: i, endContainer: b, endOffset: j} = range;
    if (!field.contains(a) || !field.contains(b)) return null;
    const start = caretPosition(a, i);
    const end = a === b && i === j ? start : caretPosition(b, j, true);
    return start === null || end === null ? null : tables.caret(bounds(field.value, units, start, end));
  }

  function restore() {
    if (composing || pending || doc.activeElement !== field) return;
    saved = tables.caret(saved);
    const {start, end} = saved;
    const range = tables.range(start, saved.implicit) ?? caretRangeOf(field, start);
    if (start !== end) {
      const last = tables.range(end) ?? caretRangeOf(field, end);
      range.setEnd(last.startContainer, last.startOffset);
    }
    const selection = doc.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    restored = new view.StaticRange(range);
    tables.select(saved);
  }

  // Continuing a replacement at the inside edge is independent of Undo's
  // word grouping. A newly placed caret at that same edge types outside.
  let editing = null;
  function breakTyping() {
    editing = null;
    history.breakTyping();
  }

  function setSelectionRange(start, end) {
    breakTyping();
    saved = bounds(field.value, units, start, end);
    restore();
    field.dispatchEvent(new view.Event('select', {bubbles: true}));
  }

  const snapshot = () => ({body: field.value, caret: read() ?? saved});

  function paint({body, caret}) {
    editing = null;
    redraw(body);
    saved = bounds(body, units, caret.start, caret.end);
    if (caret.implicit) saved.implicit = true;
    restore();
  }

  function notify(inputType, data = null) {
    field.dispatchEvent(new view.InputEvent('input', {bubbles: true, inputType, data}));
  }

  // Formatting, tables and line moves supply the complete Markdown and
  // the final selection. Never record an intermediate replacement range.
  function applySourceEdit({body, caret}, type = 'insertReplacementText') {
    if (locked() || composing || body === field.value) return;
    const before = snapshot();
    paint({body, caret});
    history.record(before, {body, caret: saved});
    notify(type);
  }

  function replay(type) {
    if (locked() || composing) return;
    const state = type === 'historyUndo' ? history.undo() : history.redo();
    if (!state) return;
    paint(state);
    notify(type);
  }

  function replace(text, start, end, caret) {
    // A draft replacement invalidates any outstanding native edit.
    composing = pending = null;
    const value = field.value, range = bounds(value, units, start, end);
    const body = value.slice(0, range.start) + text + value.slice(range.end);
    const at = caret ?? range.start + text.length;
    paint({body, caret: {start: at, end: at}});
  }

  function editRange(text, range, current) {
    const {start, end} = bounds(field.value, units, range.start, range.end);
    const edge = start === end && start === editing?.at && !/[\r\n]/.test(text) ? editing.edge : null;
    // Markdown cannot close emphasis on whitespace. Keep spaces outside
    // until the next word, so the intermediate draft and Undo both render.
    const space = edge !== null && /^\s+$/.test(text);
    let edit;
    if (edge !== null && edge < start && text && !space) {
      const outside = afterMarks(runs, edge);
      const words = field.value.slice(outside, start) + text;
      edit = {text: words + field.value.slice(edge, outside), start: edge, end: start, caret: edge + words.length};
    } else {
      edit = inlineEdit(field, {start, end}, text, edge !== null && !space);
    }
    const change = tables.edit(current, { ...edit, insertedLength: text.length });
    if (!change) return false;
    replace(change.text, change.start, change.end, change.caret);
    if (space) editing = {edge, at: saved.end};
    else if ((start !== end || edge !== null) && afterMarks(runs, saved.end) !== saved.end) {
      editing = {edge: saved.end, at: saved.end};
    }
    return true;
  }

  // Notebook Cards stores the first line as its heading. The toolbar can
  // insert just below it. A typed or pasted heading keeps its own editing path.
  function tableRange(range, toolbar = false) {
    if (!tables.canCreate(range)) return null;
    if (!cardTitle) return range;
    const newline = field.value.indexOf('\n');
    const end = newline < 0 ? field.value.length : newline;
    if (range.start > end) return range;
    if (toolbar && range.end <= end && field.value.slice(0, end).trim()) return {start: end, end};
    return null;
  }

  Object.defineProperties(field, {
    value: {
      get: () => drawnText(field),
      set(value) {
        if (value === field.value) return;
        // Loading a different draft is not an edit of the old one.
        history.clear();
        replace(String(value), 0, field.value.length);
      },
    },
    inlineRuns: {get: () => runs},
    selectionStart: {get: () => (read() ?? saved).start},
    selectionEnd: {get: () => (read() ?? saved).end},
    setSelectionRange: {value: setSelectionRange},
    setReadOnlyCheck: {value: check => { surfaceReadOnly = check; }},
    composing: {get: () => Boolean(composing)},
    inTableCell: {get: () => tables.containsCell(read() ?? saved)},
    clearHistory: {value: () => history.clear()},
    canUndo: {get: () => history.position > 0},
    canRedo: {get: () => history.position < history.entries.length},
    undo: {value: () => replay('historyUndo')},
    redo: {value: () => replay('historyRedo')},
    applySourceEdit: {value: applySourceEdit},
    insertTable: {value: () => {
      if (locked() || composing || pending) return;
      const range = tableRange(read() ?? saved, true);
      if (!range) return;
      const edit = insertEmptyTable(field.value, range);
      if (edit) applySourceEdit(edit);
    }},
    toggleBlock: {value: kind => {
      if (locked() || composing) return;
      const edit = toggleBlock(field.value, read() ?? saved, kind);
      if (edit) applySourceEdit(edit);
    }},
    // The range a command replaces need not be the user's selection.
    applyRangeEdit: {value: (text, start, end) => {
      if (!composing && (text || start !== end)) apply('insertReplacementText', text, {start, end});
    }},
    // WritingInput dispatches its own input after setRangeText.
    setRangeText: {value: (text, start, end) => {
      const before = snapshot();
      if (text && start !== end && !tables.touches({start, end})) replace(text, start, end);
      else editRange(text, {start, end}, before.caret);
      history.record(before, {body: field.value, caret: saved});
    }},
    dispose: {value: () => { history.clear(); controller.abort(); }},
  });

  tables.draw([]);

  function apply(type, text, range) {
    if (!range || locked()) return;
    // Apply the field's newline convention before recording the undo step.
    if (type === 'insertFromPaste' && normalizePaste) text = normalizePaste(text);
    if (type === 'insertFromPaste' && text.includes('\t') && tableRange(range)) {
      const edit = pasteTable(field.value, range, text);
      if (edit) {
        applySourceEdit(edit, type);
        return;
      }
    }
    const before = snapshot();
    if (!editRange(text, range, before.caret)) return;
    history.record(before, {body: field.value, caret: saved}, type, text);
    notify(type, text || null);
  }

  const plainText = event => event.dataTransfer?.getData('text/plain') || event.data;

  // Chromium cannot finish a composition replacing a non-editable label.
  // Let it paint over selected labels. The source range still takes whole
  // links, and the final draw makes any surviving labels indivisible again.
  function allowLabelPreview({start, end}) {
    if (start === end) return;
    for (const link of field.querySelectorAll('.words-link[contenteditable=false]')) {
      const span = atomicLinkSpan(link);
      if (span && start < span.end && end > span.start) link.removeAttribute('contenteditable');
    }
  }

  field.addEventListener('beforeinput', event => {
    if (event.defaultPrevented) return;
    if (composing) {
      // A menu Undo must not touch the browser's provisional text either.
      if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
        event.preventDefault();
        return;
      }
      const target = event.getTargetRanges?.()[0];
      // A keyboard can reconvert a word behind the caret. Only the first
      // target still refers to our drawing. Later ones select provisional text.
      if (composing.first && composing.range.start === composing.range.end && target && !target.collapsed) {
        composing.range = read(target) ?? composing.range;
        allowLabelPreview(composing.range);
      }
      composing.first = false;
      if (event.inputType === 'insertFromComposition') composing.final = plainText(event);
      return;
    }
    pending = null;
    event.preventDefault();
    if (!event.cancelable && !insertions.has(event.inputType)) return;
    const type = event.inputType ?? '';
    if (type === 'historyUndo' || type === 'historyRedo') {
      if (!event.isComposing) replay(type);
      return;
    }
    const target = event.getTargetRanges?.()[0];
    // The final insertion can also arrive after compositionend.
    if (type === 'insertFromComposition' || type === 'deleteCompositionText') return;
    // Browsers can canonicalize a caret after **bold** to the end of
    // its text node, inside the marks. Only take an expanded target when
    // the operation itself selects words (e.g. word deletion or correction).
    const current = read();
    if (!current) return;
    const collapsed = current.start === current.end;
    // A space just typed at the edge of a cell is trimmed from the
    // drawing. Backspace removes that space before the preceding word.
    if (collapsed && type === 'deleteContentBackward' && tables.inPadding(current)) {
      apply(type, '', {start: current.start - 1, end: current.start});
      return;
    }
    // Chromium sends a collapsed delete target at the edge of the
    // drawing. There is no character there, even if Markdown marks remain.
    if (collapsed && target?.collapsed && type.startsWith('delete')) return;
    const range = target && !target.collapsed &&
      (collapsed || type === 'insertReplacementText' || type === 'insertFromDictation')
      ? read(target) : current;
    if (!range) return;
    if (insertions.has(type)) {
      const text = plainText(event);
      if (!event.cancelable) {
        saved = current;
        pending = {type, range, text};
      } else if (text) apply(type, text, range);
    } else if (type === 'insertParagraph' || type === 'insertLineBreak') {
      if (!tables.move(current, 'Enter')) {
        const edit = type === 'insertParagraph' && (continueList(field.value, range) ??
          (tableRange(range) ? convertPipeHeader(field.value, range) : null));
        if (edit) applySourceEdit(edit, type);
        else apply(type, '\n', range);
      }
    } else if (type.startsWith('delete')) {
      if (range.start !== range.end) {
        // Some keyboards target only the combining accent in a grapheme.
        if (collapsed && type.startsWith('deleteContent')) {
          const parts = graphemes.segment(field.value);
          const first = containing(parts, field.value, range.start);
          const last = containing(parts, field.value, range.end - 1);
          apply(type, '', {start: first.index, end: last.index + last.segment.length});
        } else apply(type, '', range);
      } else if (/^(delete(Content|Word|SoftLine|HardLine)(Backward|Forward)|deleteEntireSoftLine)$/.test(type)) {
        apply(type, '', visibleDeletion(field, range.start, type));
      }
    }
  }, {signal});

  // Native changes may have removed the marked nodes that inlineEdit
  // needs. Restore the original source spans and selection before applying
  // one edit. An empty compositionend cancels even after a nonempty preview.
  function finishNative(edit, text) {
    composing = pending = null;
    redraw(field.value);
    restore();
    if (edit && text) apply(edit.type, text, edit.range);
  }
  field.addEventListener('compositionstart', () => {
    if (composing) return;
    pending = null;
    // Chromium can select a word for reconversion before compositionstart.
    // Keep the draft's saved caret separate for cancellation and Undo.
    composing = {type:'insertFromComposition', range:read() ?? saved, first:true};
    allowLabelPreview(composing.range);
  }, {signal});
  field.addEventListener('compositionend', event => {
    if (composing) finishNative(composing, event.data || composing.final);
  }, {signal});
  field.addEventListener('input', event => {
    if (!composing && !pending && !event.isTrusted) return;
    event.stopImmediatePropagation();
    if (composing) return;
    finishNative(pending, pending?.text || plainText(event));
  }, {capture: true, signal});

  field.addEventListener('paste', event => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    const text = event.clipboardData?.getData('text/plain');
    if (text) apply('insertFromPaste', text, read());
  }, {signal});
  // Chrome can place a mouse caret inside even a non-editable label
  // before selectionchange runs. Select the whole unit without opening it.
  function placeLink(event) {
    const link = event.target.closest('.words-link');
    if (!link) return;
    const span = atomicLinkSpan(link);
    if (event.type === 'mousedown' && span && event.button === 0 && !event.shiftKey) {
      event.preventDefault();
      field.focus({preventScroll: true});
      setSelectionRange(span.start, span.end);
    } else if (event.type === 'click') {
      event.preventDefault();
      event.stopPropagation();
    }
  }
  const taskButton = event => event.target.closest('button.md-task-toggle');
  field.addEventListener('mousedown', event => {
    if (event.button === 0 && taskButton(event)) event.preventDefault();
  }, {signal});
  field.addEventListener('click', event => {
    const button = taskButton(event);
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    if (locked() || composing) return;
    const row = sourceSpan(button.parentElement);
    const edit = row && toggleTask(field.value, read() ?? saved, row.start);
    if (!edit) return;
    field.focus({preventScroll: true});
    applySourceEdit(edit);
  }, {signal});
  field.addEventListener('mousedown', placeLink, {capture: true, signal});
  field.addEventListener('click', placeLink, {capture: true, signal});
  field.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || composing) return;
    const {key, code, ctrlKey, metaKey, altKey, shiftKey} = event;
    if (event.target === field && !ctrlKey && !metaKey && !altKey && (key === 'Tab' || key === 'Enter') &&
        tables.move(read() ?? saved, key, shiftKey)) {
      event.preventDefault();
      return;
    }
    // A list claims Tab only with an item edit. Table cell keys and normal
    // focus navigation can use the events left outside list context.
    if (key === 'Tab' && !ctrlKey && !metaKey && !altKey && !locked() && event.target === field) {
      const edit = indentList(field.value, read() ?? saved, shiftKey);
      if (!edit) return;
      event.preventDefault();
      event.stopPropagation();
      applySourceEdit(edit);
      return;
    }
    if (/^(Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown)$/.test(key)) breakTyping();
    // Match either command modifier. Shift changes the direction for Z.
    const z = commandLetter({key, code, ctrlKey, metaKey, altKey}, 'z', metaKey);
    const y = commandLetter(event, 'y', false);
    if (z || y) {
      event.preventDefault();
      replay(y || shiftKey ? 'historyRedo' : 'historyUndo');
    } else if (selectAllKey(event, onMac(view.navigator))) {
      event.preventDefault();
      setSelectionRange(0, field.value.length);
    }
  }, {signal});
  field.addEventListener('blur', breakTyping, {signal});
  field.addEventListener('pointerdown', breakTyping, {signal});
  field.addEventListener('focus', restore, {signal});
  doc.addEventListener('selectionchange', () => {
    const range = selection();
    if (!range || sameRange(restored, range)) return;
    const next = read(range);
    if (!next) return;
    if (next.start !== saved.start || next.end !== saved.end) breakTyping();
    saved = next;
    if (doc.activeElement === field) tables.select(saved);
    restored = null;
    if ([range.startContainer, range.endContainer].some(node =>
      (node.nodeType === 3 ? node.parentElement : node).closest('[contenteditable=false]'))) restore();
    field.dispatchEvent(new view.Event('select', {bubbles: true}));
  }, {signal});
  return field;
}
