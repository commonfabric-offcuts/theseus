// The writer still owns the only submission. These rows are display copies,
// never inputs to a read cursor, quote, menu or publication.
export function sendPreview(host, { signal, messages, bootstrap, place, newThread }, files) {
  const doc = host.ownerDocument, thread = doc.getElementById('messages');
  let active, observer;
  const saved = new Map();

  function keep(render) {
    const dialog = host.closest('dialog');
    if (dialog) {
      // Reader and For you scroll independently of the thread.
      const box = host.querySelector('.reply-box'), before = box.getBoundingClientRect();
      render();
      if (before.bottom > 0 && before.top < doc.defaultView.innerHeight) {
        // Desktop Reader has a sticky, independently scrolling writer.
        // The dialog itself scrolls the article alongside it.
        const side = host.closest('.room-side');
        const pane = side && getComputedStyle(side).overflowY === 'auto' ? side : dialog;
        pane.scrollTop += box.getBoundingClientRect().top - before.top;
      }
    } else if (place && !newThread && host.id === 'reply') place.holdWriter(render);
    else render();
  }
  function reconcile() {
    for (const [id, row] of saved) {
      if (thread.querySelector('.message-card[data-id="' + CSS.escape(id) + '"]')) {
        keep(() => row.remove());
        saved.delete(id);
      }
    }
    // A live projection can beat the HTTP receipt. Collapse only the
    // repeating words and pictures, keeping Sending visible. A matching
    // body is never a receipt and cannot authorize a retry or clear a draft.
    if (active && !active.row.closest('dialog') && host.id === 'reply') {
      const { previous, body, attachments, target } = active;
      const arrived = [...messages().values()].some(item => !previous.has(item.id) &&
        item.author_id === bootstrap.actor && item.reply_to === target && item.body === body &&
        item.attachments?.length === attachments.length &&
        attachments.every((ref, i) => ref.id === item.attachments[i].id) &&
        thread.querySelector('.message-card[data-id="' + CSS.escape(item.id) + '"]'));
      if (active.content.hidden !== arrived) keep(() => { active.content.hidden = arrived; });
    }
    if (!saved.size && !active) {
      observer?.disconnect();
      observer = null;
    }
  }
  signal.addEventListener('abort', () => observer?.disconnect(), { once: true });

  function begin(draft, target) {
    const row = doc.createElement('article'), content = doc.createElement('div');
    // Reuse the outgoing bubble without creating a second navigable
    // message card or giving the preview a server ID.
    row.className = 'send-preview own';
    content.className = 'message-words';
    const words = doc.createElement('div'), label = doc.createElement('span');
    words.className = 'send-words';
    words.dir = 'auto';
    words.textContent = draft.body;
    label.setAttribute('aria-live', 'polite');
    label.textContent = 'Sending…';
    content.append(words);
    // Keep the existing preview URLs alive while preparation transfers
    // ownership of the selections to the submission.
    if (files.childElementCount) {
      // A restored picture can still be waiting for media. Even a
      // picture-only message needs a visible row during that read.
      for (const image of files.querySelectorAll('.reply-picture img:not([data-sized])')) {
        const hint = doc.createElement('span');
        hint.className = 'send-picture-wait';
        hint.textContent = 'Picture';
        image.after(hint);
      }
      files.inert = true;
      content.append(files);
    }
    row.append(content, label);
    host.querySelector('.reply-to').before(row);
    active = { row, label, content, body: draft.body, attachments: draft.attachments,
      target, previous: new Set(messages().keys()) };
    if (!observer) {
      observer = new MutationObserver(reconcile);
      observer.observe(thread, { childList: true });
    }
  }
  function finish(id) {
    if (!active) return;
    const { row, label, content } = active;
    active = null;
    if (content.contains(files)) {
      if (id) {
        const pictures = doc.createElement('div');
        pictures.className = 'sent-pictures';
        pictures.append(...files.childNodes);
        pictures.querySelectorAll('button, .reply-file-status').forEach(button => button.remove());
        content.append(pictures);
      }
      files.inert = false;
      host.querySelector('.reply-actions').before(files);
    }
    if (!id) row.remove();
    else {
      // A matching live card may already be on screen. Do not reinsert
      // the full preview for the instant before removing its status line.
      if (content.hidden && !thread.querySelector('.message-card[data-id="' + CSS.escape(id) + '"]')) {
        keep(() => { content.hidden = false; });
      }
      // The writer's status announces the receipt exactly once.
      label.removeAttribute('aria-live');
      label.textContent = '';
      row.dataset.sentId = id;
      saved.set(id, row);
    }
    reconcile();
  }
  return { begin, finish, keep, get sending() { return Boolean(active); } };
}

// The original draft must stay untouched while the cross-tab lock and the
// draft comparison run. Keep later typing in the *same* journal transaction
// as the operation, without giving it a second publication identity.
export function keepFollowing(editor, patch, submission) {
  editor.journalExtras ??= {};
  editor.journalExtras.clewFollowing = { ...patch, submission: submission?.id };
}

// A failed send owns the editor again. Retain the next thought in the
// existing local copies panel, including after a reload between receipts.
export function settleFollowing(editor, item) {
  const next = editor.journalExtras?.clewFollowing;
  if (!next) return;
  delete editor.journalExtras.clewFollowing;
  if (!next.body) return;
  if (item?.status === 'confirmed' && item.id === next.submission && !item.detached &&
      !editor.holdsReplyWriting && !editor.sendConflict && !editor.authorityRecovery) {
    editor.edit({ body: next.body, caret: next.caret });
  } else {
    const prior = editor.journalExtras.clewCopies ?? [];
    editor.journalExtras.clewCopies = [next.body, ...prior.filter(body => body !== next.body)];
  }
}
