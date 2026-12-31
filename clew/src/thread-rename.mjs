export function mountThreadRename(page, signal, { api, bootstrap }, current, find, refresh) {
  const doc = page.ownerDocument;
  const title = doc.getElementById('thread-title');
  const { instance_id } = bootstrap;
  const { authority_id, authority_epoch } = bootstrap.authority;
  let editor;

  function close(restore = false) {
    if (!editor) return;
    editor.form.remove();
    editor = null;
    delete page.dataset.threadRenaming;
    title.classList.remove('renaming');
    title.tabIndex = 0;
    if (restore) title.focus({ preventScroll: true });
  }

  function update() {
    if (!editor || editor.attempt) return;
    const { id, revision, form, save, notice } = editor;
    const latest = find(id);
    if (!latest) {
      notice.textContent = 'This thread is unavailable. Your typed title is still here.';
    } else if (latest.revision !== revision) {
      notice.textContent = 'Someone renamed this thread. Your title is kept. The current title is “' + title.textContent + '”.';
    }
    save.disabled = !latest || latest.revision < editor.requiredRevision;
    save.textContent = latest && latest.revision !== revision ? 'Save my title' : 'Save';
    form.dataset.conflict = String(Boolean(latest && latest.revision !== revision));
  }

  async function submit(state) {
    if (!current() || editor !== state || state.saving) return;
    const { id, input, notice, save, cancel } = state;
    const latest = find(id);
    if (!state.attempt) {
      if (!latest || latest.revision < state.requiredRevision) return;
      const name = input.value.replace(/[\s\u0085\u001c-\u001f]+/gu, ' ').trim();
      if (!name || [...name].length > 200) {
        notice.textContent = name ? 'Use at most 200 characters.' : 'Enter a title before saving.';
        input.focus();
        return;
      }
      if (name === title.textContent) return close(true);
      state.attempt = { v: 1, instance_id, kind: 'stack.name', target: { message_id: id },
        args: { name }, operation_id: crypto.randomUUID(),
        expected: { name_revision: latest.revision, authority: { authority_id, authority_epoch } } };
    }

    const request = state.attempt;
    state.saving = true;
    input.readOnly = save.disabled = cancel.disabled = true;
    notice.textContent = 'Saving title…';
    try {
      const receipt = await api.command(request, { signal, whileBusy: current });
      if (editor !== state || signal.aborted) return;
      if (receipt?.operation_id !== request.operation_id || receipt.instance_id !== instance_id ||
          receipt.kind !== request.kind || receipt.recorded !== true) throw Error('Unconfirmed rename');
      if (receipt.status === 'committed' && receipt.result?.message_id === id &&
          receipt.result.topic_id === page.dataset.topic && receipt.result.name === request.args.name &&
          Number.isSafeInteger(receipt.result.name_revision) &&
          receipt.result.name_revision === request.expected.name_revision + (receipt.result.changed ? 1 : 0)) {
        close(true);
        void refresh();
        return;
      }
      if (receipt.status !== 'rejected' || !receipt.error?.code) throw Error('Unconfirmed rename');
      state.attempt = null;
      if (receipt.error.code === 'REVISION_CONFLICT') {
        state.requiredRevision = request.expected.name_revision + 1;
        notice.textContent = 'Someone renamed this thread. Your title is kept. Checking the current title…';
        void refresh();
      } else {
        notice.textContent = receipt.error.message || 'Couldn’t rename this thread. Your title is kept.';
      }
    } catch {
      if (editor !== state) return;
      notice.textContent = 'Save could not be confirmed. Check the save to try again.';
      save.textContent = 'Check save';
    } finally {
      if (editor === state) {
        state.saving = false;
        input.readOnly = Boolean(state.attempt);
        save.disabled = cancel.disabled = false;
        update();
      }
    }
  }

  function begin(id) {
    if (!current() || title.hidden || page.hasAttribute('data-new-thread')) return;
    if (editor) return editor.input.focus();
    const latest = find(id);
    if (!latest) return;
    if (doc.defaultView.getComputedStyle(title).visibility === 'hidden') doc.defaultView.scrollTo(0, 0);
    const form = doc.createElement('form');
    form.className = 'thread-rename';
    const input = doc.createElement('input');
    input.value = title.textContent;
    input.enterKeyHint = 'done';
    input.setAttribute('aria-label', 'Thread title');
    input.setAttribute('aria-describedby', 'thread-rename-notice');
    const save = doc.createElement('button'), cancel = doc.createElement('button');
    save.textContent = 'Save';
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    const notice = doc.createElement('div');
    notice.id = 'thread-rename-notice';
    notice.setAttribute('role', 'status');
    form.append(input, save, cancel, notice);
    const state = editor = { id, revision: latest.revision, requiredRevision: latest.revision, form, input, save, cancel, notice };
    form.addEventListener('submit', event => {
      event.preventDefault();
      void submit(state);
    });
    form.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape' && !state.saving) {
        event.preventDefault();
        close(true);
      } else if (event.key === 'Enter' && event.target === input && form.dataset.conflict === 'true') {
        event.preventDefault();
        save.focus();
      }
    });
    cancel.addEventListener('click', () => close(true));
    title.after(form);
    page.dataset.threadRenaming = '';
    title.classList.add('renaming');
    title.tabIndex = -1;
    input.focus();
    input.select();
  }
  signal.addEventListener('abort', () => close(), { once: true });
  return { begin, update };
}
