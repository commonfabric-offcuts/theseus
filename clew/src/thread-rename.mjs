export function mountThreadRename(page, signal, { api, bootstrap }, current, find, refresh, renamePlace) {
  const doc = page.ownerDocument;
  const title = doc.getElementById('thread-title');
  const heldTitle = doc.querySelector('#held .held-title span');
  const { instance_id } = bootstrap;
  const { authority_id, authority_epoch } = bootstrap.authority;
  let editor, committed;

  function visibleName(id) {
    const latest = find(id);
    if (!latest || committed?.id !== id) return latest;
    if (latest.revision >= committed.revision) {
      committed = null;
      return latest;
    }
    // The command receipt can arrive before the projection. Keep the
    // confirmed name until the reader has caught up.
    for (const heading of [title.firstElementChild, heldTitle]) {
      if (heading.textContent !== committed.name) heading.textContent = committed.name;
    }
    return committed;
  }

  function close(restore = false) {
    if (!editor) return;
    const { form, from, startY, returnFocus, resize, restorePlace } = editor;
    const draw = () => {
      resize?.disconnect();
      form.remove();
      delete page.dataset.threadRenaming;
    };
    editor = null;
    const win = doc.defaultView;
    // An inline edit can stay open while the reader scrolls. In that case
    // let the usual reading anchor follow them. A held title deliberately
    // jumped to the editor, so it always returns to the original line.
    const scrolled = !from && win.scrollY !== startY;
    if (restore && restorePlace && !scrolled) restorePlace(draw);
    else draw();
    if (restore) {
      if (from && !restorePlace) win.scrollTo({ ...from, behavior: 'instant' });
      const focus = () => {
        let target = returnFocus?.isConnected ? returnFocus : title;
        // Scrolling can replace the inline control with its held counterpart.
        if (scrolled && win.getComputedStyle(target).visibility === 'hidden') {
          if (target.id === 'thread-more') target = doc.getElementById(page.hasAttribute('data-thread-window') ? 'window-actions' : 'held-more');
          if (target === title) target = heldTitle.parentElement;
        }
        target.focus({ preventScroll: true });
      };
      if (from || scrolled) win.requestAnimationFrame(() => { if (current() && !editor) focus(); });
      else focus();
    }
  }

  function showAction(state, label, revision) {
    if (state.action?.label === label && state.action.revision === revision) return;
    state.action = { label, revision };
    state.save.textContent = label;
  }

  function update() {
    if (!editor && !committed) return;
    const latest = visibleName(editor?.id ?? committed?.id);
    if (!editor || editor.attempt) return;
    const { revision, requiredRevision, checking, form, save, notice } = editor;
    const stale = latest && latest.revision < requiredRevision;
    const conflict = latest && latest.revision !== revision;
    let words;
    if (!latest) {
      words = 'This thread is unavailable. Your typed title is still here.';
    } else if (stale) {
      words = checking ? 'Checking the current title…' : "Couldn't check the current title. Your title is still here.";
    } else if (conflict) {
      words = 'Someone else renamed this to “' + title.textContent + '”. Your title is still here.';
    }
    if (words && notice.textContent !== words) notice.textContent = words;
    save.disabled = !latest || Boolean(stale && checking);
    showAction(editor, stale ? 'Check again' : conflict ? 'Save mine' : 'Save', latest?.revision);
    form.dataset.conflict = String(Boolean(stale || conflict));
  }

  async function checkTitle(state) {
    if (state.checking) return;
    state.checking = true;
    update();
    try { await refresh(); }
    finally {
      state.checking = false;
      if (editor === state) update();
    }
  }

  async function submit(state, action) {
    if (!current() || editor !== state || state.saving || state.save.disabled || action !== state.action) return;
    const { id, input, notice, save, cancel } = state;
    const latest = visibleName(id);
    if (!state.attempt) {
      if (!latest) return;
      if (latest.revision !== action.revision) return update();
      if (latest.revision < state.requiredRevision) return checkTitle(state);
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
        committed = { id, revision: receipt.result.name_revision, name: receipt.result.name };
        visibleName(id);
        close(true);
        void refresh();
        return;
      }
      if (receipt.status !== 'rejected' || !receipt.error?.code) throw Error('Unconfirmed rename');
      state.attempt = null;
      if (receipt.error.code === 'REVISION_CONFLICT') {
        state.requiredRevision = request.expected.name_revision + 1;
        if (visibleName(id)?.revision < state.requiredRevision) void checkTitle(state);
      } else {
        notice.textContent = receipt.error.message || 'Couldn’t rename this thread. Your title is kept.';
      }
    } catch {
      if (editor !== state) return;
      notice.textContent = 'Save could not be confirmed. Check the save to try again.';
      showAction(state, 'Check save', request.expected.name_revision);
    } finally {
      if (editor === state) {
        state.saving = false;
        input.readOnly = Boolean(state.attempt);
        save.disabled = cancel.disabled = false;
        update();
      }
    }
  }

  function begin(id, returnFocus) {
    if (!current() || title.parentElement.hidden || page.hasAttribute('data-new-thread')) return;
    if (editor) return editor.input.focus();
    const latest = visibleName(id);
    if (!latest) return;
    const win = doc.defaultView;
    const startY = win.scrollY;
    const from = win.getComputedStyle(title).visibility === 'hidden' ? { left: win.scrollX, top: startY } : null;
    // Opening thread details moves the messages without a scroll event.
    // Capture their current position even when the inline title is visible.
    const restorePlace = renamePlace?.();
    const form = doc.createElement('form');
    form.className = 'thread-rename';
    const input = doc.createElement('textarea');
    input.rows = 1;
    input.value = title.textContent;
    input.enterKeyHint = 'done';
    input.setAttribute('aria-label', 'Thread title');
    input.setAttribute('aria-describedby', 'thread-rename-notice');
    const save = doc.createElement('button'), cancel = doc.createElement('button');
    save.className = 'thread-rename-save';
    save.type = 'button';
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    const notice = doc.createElement('div');
    notice.id = 'thread-rename-notice';
    notice.setAttribute('role', 'status');
    const buttons = doc.createElement('div');
    buttons.className = 'thread-rename-actions';
    buttons.append(save, cancel);
    form.append(input, notice, buttons);
    const state = editor = { id, revision: latest.revision, requiredRevision: latest.revision,
      form, input, save, cancel, notice, from, startY, returnFocus, restorePlace };
    update();
    form.addEventListener('submit', event => event.preventDefault());
    // A completed gesture belongs to the revision and label visible when
    // the press began. In particular, Save must not become Save mine mid-press.
    let pointerAction, keyPress;
    save.addEventListener('pointerdown', event => {
      if (event.isPrimary && event.button === 0) pointerAction = state.action;
    });
    save.addEventListener('pointercancel', () => { pointerAction = null; });
    save.addEventListener('click', event => {
      const action = event.detail > 0 ? pointerAction : state.action;
      pointerAction = null;
      void submit(state, action);
    });
    form.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape' && !state.saving) {
        event.preventDefault();
        close(true);
      } else if (event.target === save && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        if (!event.repeat) keyPress = { key: event.key, action: state.action };
      } else if (event.key === 'Enter' && event.target === input) {
        event.preventDefault();
        if (event.repeat) return;
        if (form.dataset.conflict === 'true') save.focus();
        else void submit(state, state.action);
      }
    });
    save.addEventListener('blur', () => { keyPress = null; });
    save.addEventListener('keyup', event => {
      if (event.isComposing || event.keyCode === 229 || (event.key !== 'Enter' && event.key !== ' ')) return;
      event.preventDefault();
      if (keyPress?.key !== event.key) return;
      const { action } = keyPress;
      keyPress = null;
      void submit(state, action);
    });
    cancel.addEventListener('click', () => close(true));
    title.parentElement.after(form);
    page.dataset.threadRenaming = '';
    if (from) win.scrollTo({ top: 0, behavior: 'instant' });
    if (!win.CSS.supports('field-sizing', 'content')) {
      const fit = () => {
        input.style.height = 'auto';
        input.style.height = input.scrollHeight + 'px';
      };
      let width;
      state.resize = new win.ResizeObserver(([entry]) => {
        if (width === entry.contentRect.width) return;
        width = entry.contentRect.width;
        fit();
      });
      state.resize.observe(form);
      input.addEventListener('input', fit);
      fit();
    }
    input.focus({ preventScroll: true });
    input.select();
  }
  signal.addEventListener('abort', () => close(), { once: true });
  return { begin, update };
}
