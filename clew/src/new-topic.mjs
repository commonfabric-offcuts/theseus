import { pieceFailed } from './recovery.mjs';
import { newButton } from './new-tab.mjs';
// The form belongs to the selected outcome, which can differ from the
// conversation in the reader. Only a confirmed topic goes through navigate.
export function mountNewTopic(session, signal, openTopic, refresh) {
  const button = document.getElementById('new-topic'), form = document.getElementById('topic-form');
  const field = document.getElementById('topic-name'), choices = form.elements.kind;
  const submit = form.querySelector('button'), note = form.querySelector('[role=status]');
  const pending = new Map();
  let workspace, active;

  function dismiss(restore = false) {
    active = null;
    form.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    form.reset();
    if (restore) button.focus({ preventScroll: true });
  }
  function paint() {
    field.placeholder = choices.value === 'topic' ? 'Topic name' : 'Folder name';
    field.setAttribute('aria-label', field.placeholder);
    // An uncertain request may have committed. Confirm it before accepting
    // a different name, even after switching outcomes and coming back.
    field.readOnly = Boolean(active?.busy || active?.send);
    for (const radio of choices) radio.disabled = field.readOnly;
    submit.disabled = Boolean(active?.busy) || !field.value.trim();
    submit.textContent = active?.busy ? 'Creating…' : active?.error ? 'Retry' : 'Create';
    note.textContent = active?.error || '';
  }
  newButton(button, signal, () => ({ outcome: workspace }), () => {
    if (!form.hidden) return dismiss(true);
    active = pending.get(workspace);
    field.value = active?.name ?? '';
    choices.value = active?.folder ? 'folder' : 'topic';
    paint();
    form.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    field.focus({ preventScroll: true });
  });
  form.addEventListener('input', () => {
    if (!field.readOnly) active = null;
    paint();
  }, { signal });
  form.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      dismiss(true);
    } else if (event.key === 'Enter' && event.repeat) event.preventDefault();
  }, { signal });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const name = field.value.trim();
    if (!workspace || form.hidden || active?.busy || !name) return;
    const attempt = active ??= { workspace, name, folder: choices.value === 'folder' };
    pending.set(workspace, attempt);
    attempt.busy = true;
    attempt.error = '';
    paint();
    let id;
    try {
      if (!attempt.send) {
        const { creation } = await import('./create.mjs');
        attempt.send = creation(session, signal, attempt);
      }
      id = await attempt.send();
    } catch (error) {
      if (signal.aborted) return;
      attempt.busy = false;
      if (!attempt.send && active === attempt) pieceFailed('New topic', signal, {
        workspace, folder: attempt.folder, nameDraft: attempt.name,
      });
      if (error.refused || !attempt.send) {
        pending.delete(attempt.workspace);
        attempt.send = null;
        attempt.error = 'Couldn’t create it. Check the name and try again.';
      } else attempt.error = 'Creation not confirmed. Retry to check.';
      if (active === attempt) paint();
      return;
    }
    pending.delete(attempt.workspace);
    if (signal.aborted || workspace !== attempt.workspace) return;
    void refresh();
    if (active !== attempt) return;
    dismiss(attempt.folder);
    if (!attempt.folder) openTopic(id);
  }, { signal });
  return {
    dismiss,
    workspace(id) {
      if (id === workspace) return;
      dismiss();
      workspace = id;
      button.hidden = !id;
    },
    restore(piece) {
      if (!workspace || workspace !== piece.workspace || !form.hidden) return;
      if (matchMedia('(max-width: 1199px)').matches) document.querySelector('#phone-nav [aria-controls=topic-panel]').click();
      button.click();
      field.value = piece.nameDraft;
      choices.value = piece.folder ? 'folder' : 'topic';
      paint();
    },
  };
}
