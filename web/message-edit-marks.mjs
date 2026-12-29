import { rangeOf } from './message-format.mjs';
import { glyph } from './glyphs.mjs';
import { commandLetter, onMac } from './writing-input.mjs';
import { markSelection, toggleMark } from './inline-marks.mjs';

const commands = [
  {kind: 'strong', name: 'Bold', label: 'B', key: 'b', type: 'formatBold'},
  {kind: 'em', name: 'Italic', label: 'I', key: 'i', type: 'formatItalic'},
  {kind: 'link', name: 'Link', label: '', key: 'k', type: 'createLink'},
  {kind: 'code', name: 'Inline code', label: '</>', key: 'e', type: 'formatCode'},
];

export function markTools({field, tools, node, control, mac, errorId = 'card-link-error', titles = true}) {
  const selection = () => markSelection(field.value, field.inlineRuns, field.selectionStart, field.selectionEnd);
  const locked = () => field.readOnly || field.composing;
  const buttons = new Map();
  const form = node('form', 'message-edit-link');
  form.hidden = true;
  const address = node('input');
  address.setAttribute('aria-label', 'Link address');
  address.placeholder = 'https://…';
  address.inputMode = 'url';
  address.autocomplete = 'off';
  address.spellcheck = false;
  const apply = control('Apply', 'apply-link');
  apply.type = 'submit';
  const cancel = control('Cancel', 'cancel-link');
  cancel.setAttribute('aria-label', 'Cancel link');
  const error = node('span', 'message-edit-link-error');
  error.id = errorId;
  address.setAttribute('aria-describedby', error.id);
  error.setAttribute('role', 'alert');
  // Keep focus on the address until the click submits. WebKit also
  // dispatches this mouse event for a tap on the link bar.
  apply.onmousedown = cancel.onmousedown = event => event.preventDefault();
  const input = node('div', 'message-edit-link-field');
  input.append(address, error);
  form.append(input, apply, cancel);
  function clearError() {
    error.textContent = '';
    address.removeAttribute('aria-invalid');
  }
  address.oninput = clearError;

  // The browser selection leaves the drawing while entering the URL.
  // Retain only the original source selection, and abandon it on a new draft.
  const view = field.ownerDocument.defaultView;
  const highlights = view?.CSS?.highlights;
  const label = 'edit-link-label';
  let pending, jump;
  function watchJump(dialog) {
    // A second jump can open before the first dialog's queued close event.
    jump?.removeEventListener('close', jumpClosed);
    jump = dialog;
    jump?.addEventListener('close', jumpClosed, {once:true});
  }
  function jumpClosed() {
    watchJump(null);
    if (!form.contains(field.ownerDocument.activeElement)) close(false);
  }
  function close(refocus) {
    if (!pending) return;
    watchJump(null);
    if (pending.highlight && highlights.get(label) === pending.highlight) highlights.delete(label);
    pending = null;
    clearError();
    buttons.get('link').setAttribute('aria-expanded', 'false');
    form.hidden = true;
    if (refocus) field.focus({preventScroll: true});
  }
  cancel.onclick = () => close(true);
  form.onkeydown = event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' || commandLetter(event, 'k', mac)) {
      event.preventDefault();
      close(true);
    } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      form.requestSubmit();
    }
    event.stopPropagation();
  };
  form.addEventListener('focusout', event => {
    if (!pending || form.contains(event.relatedTarget)) return;
    // The jump sheet returns focus here on Escape. showModal can blur the
    // address before the browser has chosen a relatedTarget.
    const dialog = field.ownerDocument.querySelector('dialog.desktop-jump[open]');
    if (dialog) return watchJump(dialog);
    close(false);
    // A press on the card background can focus the card itself. Wait for
    // that focus change to finish and leave other controls alone.
    const doc = field.ownerDocument, card = field.closest('.message-card');
    if (!event.relatedTarget || event.relatedTarget === card) {
      view.requestAnimationFrame(() => {
        if (field.isConnected && !locked() && (doc.activeElement === card || doc.activeElement === doc.body)) {
          field.focus({preventScroll: true});
        }
      });
    }
  });
  form.onsubmit = event => {
    event.preventDefault();
    if (!pending || locked() || field.value !== pending.body) return close(false);
    const edit = toggleMark(pending.body, pending.range, 'link', address.value);
    if (!edit) {
      address.setAttribute('aria-invalid', 'true');
      error.textContent = 'Enter a valid URL.';
      address.focus();
      return;
    }
    close(true);
    field.applySourceEdit(edit, 'createLink');
  };

  function run({kind, type}) {
    if (locked()) return;
    if (kind === 'link' && pending) return close(true);
    const range = selection();
    if (!range.can(kind)) return;
    if (kind === 'link' && !range.active.has('link')) {
      pending = {body: field.value, range};
      // Keep the selected words visible when focus leaves the drawing.
      // A CSS highlight leaves the renderer's mapped text nodes intact.
      if (highlights) {
        const words = rangeOf(field, range.start, range.end, {includeDelimiters: false});
        if (words) {
          pending.highlight = new view.Highlight(words);
          highlights.set(label, pending.highlight);
        }
      }
      address.value = '';
      buttons.get('link').setAttribute('aria-expanded', 'true');
      form.hidden = false;
      address.focus();
      return;
    }
    const edit = toggleMark(field.value, range, kind);
    field.focus({preventScroll: true});
    if (edit) field.applySourceEdit(edit, type);
  }
  for (const command of commands) {
    const {kind, name, label, key} = command;
    const button = control(label, kind, 'stack-tool');
    if (kind === 'link') {
      button.append(glyph('link', field.ownerDocument));
      button.setAttribute('aria-expanded', 'false');
    }
    button.setAttribute('aria-label', name);
    button.setAttribute('aria-keyshortcuts', (mac ? 'Meta+' : 'Control+') + key.toUpperCase());
    button.onmousedown = event => event.preventDefault();
    button.onclick = () => run(command);
    tools.append(button);
    buttons.set(kind, button);
  }
  let selectedLink;
  function paint() {
    if (pending && (locked() || pending.body !== field.value)) close(false);
    const range = selection();
    // WebKit can shade the preceding text instead of a noneditable label.
    // Paint the unit itself without changing line breaks or caret positions.
    const link = range.active.get('link')?.node;
    if (selectedLink !== link) {
      selectedLink?.classList.remove('edit-link-selected');
      link?.classList.add('edit-link-selected');
      selectedLink = link;
    }
    for (const {kind, name, key} of commands) {
      const button = buttons.get(kind);
      button.setAttribute('aria-pressed', String(range.active.has(kind)));
      button.disabled = locked() || !range.can(kind);
      if (titles) button.title = button.disabled ? 'Select words first' : name + (mac ? ' ⌘' : ' Ctrl+') + key.toUpperCase();
    }
  }
  field.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || locked()) return;
    const command = commands.find(({key}) => commandLetter(event, key, mac));
    if (!command) return;
    event.preventDefault();
    run(command);
  });
  field.addEventListener('beforeinput', event => {
    if (event.isComposing || !event.cancelable || locked()) return;
    const command = commands.find(({type}) => type === event.inputType);
    if (command) run(command);
  });
  for (const type of ['select', 'compositionstart', 'compositionend']) field.addEventListener(type, paint);
  return {form, paint, dispose: () => close(false)};
}

// The card and Notebook use the same commands and selection semantics.
// Saving and cancelling belong to the surface that owns the writing.
export class RenderedTools {
  constructor({field, node, control, doc, errorId, titles = true}) {
    this.tools = node('div', 'message-edit-tools');
    this.tools.setAttribute('role', 'group');
    this.tools.setAttribute('aria-label', 'Edit tools');
    const tool = (group, act, name, icon, action, shortcut = '') => {
      const button = control('', act, 'stack-tool');
      button.append(icon);
      if (titles) button.title = shortcut ? name + ' ' + shortcut : name;
      button.setAttribute('aria-label', name);
      button.onmousedown = event => event.preventDefault();
      button.onclick = () => {
        field.focus({ preventScroll: true });
        action();
      };
      group.append(button);
      return button;
    };
    const mac = onMac();
    const textTools = node('div', 'message-edit-text-tools');
    const marks = node('div', 'message-edit-tool-group');
    const history = node('div', 'message-edit-tool-group');
    const blocks = node('div', 'message-edit-tool-group');
    textTools.append(marks, history);
    this.tools.append(textTools, blocks);
    this.marks = markTools({field, tools: marks, node, control, mac, errorId, titles});
    this.toolbar = node('div', 'message-edit-toolbar');
    this.toolbar.append(this.tools, this.marks.form);
    this.undo = tool(history, 'undo', 'Undo', glyph('undo', doc), field.undo, mac ? '⌘Z' : 'Ctrl+Z');
    this.redo = tool(history, 'redo', 'Redo', glyph('undo', doc), field.redo, mac ? '⇧⌘Z' : 'Ctrl+Shift+Z');
    this.blockTools = [
      ['bullet', 'Bulleted list', '•'], ['numbered', 'Numbered list', '1.'],
      ['checklist', 'Checklist', '☐'], ['quote', 'Quote', '❝'],
    ].map(([act, name, mark]) => tool(blocks, act, name, node('span', 'message-edit-block-mark', mark),
      () => field.toggleBlock(act)));
    this.blockTools.push(tool(blocks, 'table', 'Table', node('span', 'message-edit-block-mark', '▦'), field.insertTable));
  }
}

export function paintRenderedTools(field, tools) {
  const editable = String(!field.readOnly);
  if (field.contentEditable !== editable) field.contentEditable = editable;
  for (const button of tools.blockTools) button.disabled = field.readOnly;
  for (const button of field.querySelectorAll('.md-task-toggle')) button.disabled = field.readOnly;
  tools.marks.paint();
  tools.undo.disabled = field.readOnly || !field.canUndo;
  tools.redo.disabled = field.readOnly || !field.canRedo;
}
