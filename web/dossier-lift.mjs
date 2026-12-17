import { attemptOf, Deadline } from './api.mjs';
import { moveEnvelope } from './dossier-move.mjs';
import { showDossierUndo } from './dossier-undo-notice.mjs';
import { showLine } from './lines.mjs';

const reasons = {
  follows: 'comes to keep reading it',
  person: 'always comes',
  wrote: 'wrote in it',
  asked: 'was asked',
  told: 'was told',
  unread: "hasn't read it yet",
};
const amount = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const pinned = reason => reason === 'follows' || reason === 'person';

// Keep the operation until Core confirms it, including if the sheet closes
// or the original card is replaced by a move marker while the answer is lost.
const attempts = new Map();

async function sendExact(send, request) {
  let receipt, failure;
  const deadline = new Deadline(8000, 'The move request timed out.');
  try { receipt = await deadline.bound(send(request, deadline.signal)); }
  catch (error) { failure = error; receipt = attemptOf(error)?.details; }
  if (receipt?.instance_id === request.instance_id && receipt.operation_id === request.operation_id &&
      receipt.kind === request.kind) return { receipt, failure };
  return { failure };
}

export function offerLiftUndo({ doc, oldTitle, binding, request, result, send, returned }) {
  const undoRequest = moveEnvelope({ ...binding, root: result.root_id, source: result.topic_id,
    revision: result.move_revision, operationId: doc.defaultView.crypto.randomUUID(),
    args: { undo: request.operation_id } });
  const undo = async () => {
    const { receipt, failure } = await sendExact(send, undoRequest);
    if (receipt?.status === 'committed') {
      returned(receipt.result);
    } else if (receipt?.recorded || failure?.code === 'LIFT_UNDO_UNAVAILABLE') {
      showDossierUndo(doc, receipt?.error?.message ?? failure.message, null, undefined, undefined, { tone: 'trouble' });
    } else {
      const words = failure?.code === 'LIFT_UNDO_WRITING' ? failure.message : 'Undo was not confirmed.';
      showDossierUndo(doc, words, undo, undefined, 'Retry Undo', { tone: 'trouble' });
    }
  };
  showDossierUndo(doc, `Moved from ${oldTitle}`, undo, undefined, 'Undo', { duration: 6000 });
}

export function openDossierLift({ anchor, messageId, rootId, topicId, oldTitle, read, send, binding, current,
  keepWriting, actorName, moved, doc = document }) {
  const { instanceId, authority, actorId } = binding;
  const key = JSON.stringify([instanceId, actorId, authority.authority_id, authority.authority_epoch, topicId, rootId]);
  const el = (tag, props) => Object.assign(doc.createElement(tag), props);
  const caption = 'Move dossier to a new topic';
  const dialog = el('dialog', { className: 'dossier-move dossier-lift' });
  dialog.setAttribute('aria-label', caption);
  const heading = el('h2', { textContent: caption });
  const form = el('form', { noValidate: true });
  const title = el('input', { type: 'text', placeholder: 'Name the new topic', required: true, disabled: true });
  const titleLabel = el('label', { className: 'dossier-lift-title', textContent: 'Topic title' });
  titleLabel.append(title);
  const summary = el('p', { className: 'dossier-lift-summary', hidden: true });
  const followers = el('fieldset', { className: 'dossier-lift-followers', hidden: true });
  const legend = el('legend');
  const count = el('span', { className: 'dossier-lift-count', ariaHidden: 'true' });
  legend.append('Who follows it', count);
  const all = el('p', { className: 'dossier-lift-summary', hidden: true, textContent: 'No agent has written or been addressed yet, so everyone is selected.' });
  const rows = el('div', { className: 'dossier-lift-followers-list' });
  followers.append(legend, rows, all);
  const status = el('p', { className: 'dossier-move-status', textContent: 'Reading the dossier…' });
  status.setAttribute('role', 'status');
  const actions = el('div', { className: 'dossier-lift-actions' });
  const cancel = el('button', { type: 'button', textContent: 'Cancel' });
  const retry = el('button', { type: 'button', textContent: 'Retry', hidden: true });
  const move = el('button', { type: 'submit', textContent: 'Move', disabled: true });
  move.setAttribute('aria-keyshortcuts', 'Meta+Enter Control+Enter');
  const shortcut = el('kbd', { textContent: '⌘↵', ariaHidden: 'true' });
  move.append(shortcut);
  actions.append(cancel, move);
  form.append(summary, titleLabel, followers, status, actions);
  dialog.append(heading, form);

  let info, busy = false, terminal = false;
  const choices = new Map();
  const active = () => dialog.open && current();
  const retryWith = message => {
    retry.hidden = false;
    showLine(status, [message, retry]);
  };
  const close = () => {
    if (!dialog.open) return;
    dialog.close();
    showLine(status, '');
    dialog.remove();
    if (anchor?.isConnected && current()) anchor.focus({ preventScroll: true });
  };
  const showCount = () => {
    const selected = [...choices.values()].filter(box => box === null || box.checked).length;
    count.textContent = `${selected} of ${choices.size}`;
  };
  followers.addEventListener('change', showCount);
  const controls = () => {
    const locked = busy || terminal || attempts.has(key);
    title.disabled = !info || locked;
    followers.disabled = locked;
    move.disabled = title.disabled || !title.value.trim();
  };
  cancel.onclick = close;
  dialog.addEventListener('cancel', event => { event.preventDefault(); if (!cancel.disabled) close(); });
  title.addEventListener('input', controls);

  const paint = (newTopic, saved) => {
    title.value = saved?.title ?? newTopic.title ?? '';
    const contents = [newTopic.messages === 1 ? 'The message' : `All ${amount(newTopic.messages, 'message')}`, 'the cover'];
    if (newTopic.files) contents.push(amount(newTopic.files, 'file'));
    summary.textContent = `${new Intl.ListFormat('en').format(contents)} move. A marker stays in ${oldTitle}.`;
    summary.hidden = false;
    followers.hidden = newTopic.followers.length === 0;
    all.hidden = !newTopic.everyone;
    for (const { actor_id: id, reason } of newTopic.followers) {
      const locked = pinned(reason);
      const row = el(locked ? 'div' : 'label', { className: 'dossier-lift-follower' });
      const name = el('span', { textContent: actorName(id) });
      const why = el('span', { className: 'dossier-lift-reason', textContent: reasons[reason] ?? '' });
      if (!locked) {
        const checked = saved ? saved.followers.includes(id) : newTopic.everyone || Boolean(reason);
        const check = el('input', { type: 'checkbox', checked });
        if (why.textContent) {
          why.id = `dossier-lift-reason-${choices.size}`;
          check.setAttribute('aria-describedby', why.id);
        }
        name.id = `dossier-lift-person-${choices.size}`;
        check.setAttribute('aria-labelledby', name.id);
        row.append(check);
        choices.set(id, check);
      } else {
        choices.set(id, null);
      }
      row.append(name, why);
      rows.append(row);
    }
    showCount();
  };
  const load = async () => {
    busy = true;
    retry.hidden = true;
    try {
      const saved = attempts.get(key);
      const deadline = new Deadline(8000, 'Reading the dossier timed out.');
      const answer = saved?.info ?? await deadline.bound(read('dossier_move_targets',
        { message_id: messageId, limit: 1 }, { whileBusy: active, signal: deadline.signal }));
      if (!active()) return;
      if (answer.topic_id !== topicId || answer.root_id !== rootId || !Number.isSafeInteger(answer.move_revision) || !answer.new_topic) {
        terminal = true;
        showLine(status, 'This dossier is no longer available to move to a new topic.');
        return;
      }
      info = answer;
      paint(info.new_topic, saved?.request.args.new_topic);
      if (saved) {
        retryWith('The move was not confirmed.');
      } else {
        showLine(status, '');
      }
    } catch (error) {
      if (active()) retryWith(error);
    } finally {
      busy = false;
      if (active()) {
        controls();
        if (doc.activeElement === cancel) (title.disabled ? (retry.hidden ? cancel : retry) : title).focus();
      }
    }
  };

  const save = async (attempt = null) => {
    if (busy || !active() || terminal || (!attempt && move.disabled)) return;
    busy = true;
    retry.hidden = true;
    showLine(status, 'Moving dossier…');
    controls();
    try {
      await keepWriting();
      if (!active()) return;
      if (!attempt) {
        const selected = [...choices].filter(([, box]) => box === null || box.checked).map(([id]) => id);
        const newTopic = { title: title.value.trim(), followers: selected };
        const request = moveEnvelope({ ...binding, root: info.root_id, source: info.topic_id,
          revision: info.move_revision, operationId: doc.defaultView.crypto.randomUUID(), args: { new_topic: newTopic } });
        attempt = { info, request };
        attempts.set(key, attempt);
      }
      cancel.disabled = true;
      attempt.flight ??= sendExact(send, attempt.request).finally(() => { attempt.flight = null; });
      const { receipt, failure } = await attempt.flight;
      if (receipt?.status === 'committed' || receipt?.recorded) {
        if (attempts.get(key) !== attempt) { close(); return; }
        attempts.delete(key);
      }
      if (!current()) return;
      if (receipt?.status === 'committed') {
        close();
        moved(attempt.request, receipt.result);
      } else if (active() && receipt?.recorded) {
        terminal = true;
        showLine(status, receipt.error ?? 'This dossier could not be moved.');
      } else if (active()) {
        retryWith(Error('The move was not confirmed.', { cause: failure }));
      }
    } catch (error) {
      if (active()) {
        if (attempts.has(key)) retryWith(error);
        else showLine(status, error);
      }
    } finally {
      busy = false;
      cancel.disabled = false;
      if (active()) {
        controls();
        if (!retry.hidden) retry.focus();
      }
    }
  };
  retry.onclick = () => info ? save(attempts.get(key)) : load();
  form.onsubmit = event => { event.preventDefault(); save(); };
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) {
      event.preventDefault();
      if (!retry.hidden) retry.click(); else form.requestSubmit();
    }
  });
  doc.body.append(dialog);
  dialog.showModal();
  cancel.focus();
  load();
  return { close, get open() { return dialog.open; } };
}
