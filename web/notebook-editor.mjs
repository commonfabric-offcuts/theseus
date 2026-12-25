// The writer remains the only owner of the page. A field exposes the same
// Markdown offsets as WritingInput, even though its DOM shows rendered runs.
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
  let rail;
  function placeByList() {
    rail = node('div', 'notebook-card-tools');
    rail.append(bar);
    page.list.after(rail);
    // A click near the bottom opens in place. Keep the line under the
    // pointer visible without scrolling it up behind the toolbar.
    const caret = caretRect(field) ?? field.getBoundingClientRect();
    const tools = bar.getBoundingClientRect();
    if (caret.bottom > tools.top && caret.top < tools.bottom) {
      rail.classList.add('above');
      page.list.before(rail);
    }
  }
  return {bar, paint, placeByList, dispose() { rail?.remove(); tools.marks.dispose(); field.dispose(); }};
}
