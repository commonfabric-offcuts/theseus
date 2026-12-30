// The writer remains the only owner of the page. A field exposes the same
// Markdown offsets as WritingInput, even though its DOM shows rendered runs.
import { edgeFades } from './message-format.mjs';
import { caretRect } from './notebook-caret.mjs';
import { cardTextValue } from './notebook-card-text.mjs';
import { renderedInput } from './rendered-input.mjs';
import { RenderedTools, paintRenderedTools } from './message-edit-marks.mjs';

export function notebookField(page, className, {cardTitle = false} = {}) {
  const doc = page.doc;
  const rendered = doc?.createRange && doc.getSelection && doc.defaultView?.AbortController;
  const field = page.node(rendered ? 'div' : 'textarea', className);
  if (!rendered) return field;
  field.classList.add('notebook-rendered');
  // A refused save turns off contenteditable. Keep focus in the editor so
  // Command-Return cannot fall through to the topic behind a docked sheet.
  field.tabIndex = 0;
  return renderedInput(field, {normalizePaste: cardTextValue, cardTitle});
}

export function notebookTools(page, field, finish) {
  const node = page.node.bind(page);
  const control = (text, act, className) => {
    const button = node('button', className, text);
    button.type = 'button';
    button.dataset.act = act;
    return button;
  };
  const tools = new RenderedTools({field, node, control, doc: page.doc, titles: false,
    errorId: page.text.id + (field === page.text ? '-link-error' : '-card-link-error')});
  const bar = node('div', 'notebook-editor-bar');
  const actions = node('div', 'notebook-editor-actions');
  const cancel = control('Cancel', 'cancel'), done = control('Done', 'done', 'primary');
  done.append(node('span', 'message-edit-shortcut', ' ⌘↵'));
  done.setAttribute('aria-label', 'Done');
  done.setAttribute('aria-keyshortcuts', 'Meta+Enter Control+Enter');
  cancel.setAttribute('aria-keyshortcuts', 'Escape');
  cancel.onmousedown = done.onmousedown = event => event.preventDefault();
  cancel.onclick = () => finish(true);
  done.onclick = () => finish(false);
  bar.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' || event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      finish(event.key === 'Escape');
    }
  });
  actions.append(cancel, done);
  bar.append(tools.toolbar, actions);
  function paint() {
    paintRenderedTools(field, tools);
    bar.hidden = field.readOnly || field === page.text && !page.textActive;
    cancel.disabled = done.disabled = field.composing || Boolean(page.writing?.conflict);
  }
  for (const type of ['input', 'compositionstart', 'compositionend']) field.addEventListener(type, paint);
  paint();
  let slot;
  function placeByList() {
    page.list.after(bar);
    // A click opens in place, even in the viewport's bottom line.
    const caret = caretRect(field) ?? field.getBoundingClientRect();
    const bounds = bar.getBoundingClientRect();
    if (caret.bottom > bounds.top && caret.top < bounds.bottom) {
      // Reuse the shortcut row on desktop or share New card's row
      // on phones. Both keep the first card and the save controls clear.
      slot = node('div', 'notebook-editor-slot');
      const dock = node('div', 'notebook-editor-dock');
      page.bar.before(slot);
      slot.append(page.bar, dock);
      bar.classList.add('above');
      dock.append(page.keys, bar);
      edgeFades(tools.tools);
    }
  }
  return {bar, paint, placeByList, dispose() {
    bar.remove();
    slot?.replaceWith(page.bar, page.keys);
    tools.marks.dispose(); field.dispose();
  }};
}
