import { emptyReply, replyDraft } from './reply-draft.mjs';
import { pendingReply } from './writer.mjs';

export function draftNotice(session, { signal, live }, find, changed, failed, schedule) {
  const e = session.editor, panel = find('.reply-alternate'), label = find('[data-other-label]');
  const show = find('[data-show-other]'), card = find('[data-other-card]'), copy = find('[data-copy-other]');
  const again = find('[data-check-draft]'), recover = find('[data-recover-draft]'), own = find('[data-copy-own]');
  const body = find('[data-other-text]'), count = find('[data-next-copy]');
  let issue, checking = false, index = 0, nextRead = 0, retry;
  const guard = replyDraft(session, signal, next => {
    if (next?.body !== issue?.body) index = 0;
    clearTimeout(retry);
    retry = null;
    nextRead = next ? performance.now() + 4000 : 0;
    issue = next && { ...next, notSent: next.notSent || issue?.notSent && next.reason !== 'sent' };
    changed();
  }, () => window.confirm('Couldn’t keep the other draft on this device. Sending will erase it. Send anyway?'));

  function paint(busy) {
    // Ordinary typing needs no notice and no changes to the controls.
    const locked = Boolean(session.recovery || e.sendConflict);
    if (!issue && !locked && !e.journalExtras?.clewCopies?.length &&
        panel.hidden && recover.hidden && own.hidden) return;
    const stored = e.journalExtras?.clewCopies ?? [];
    const other = issue?.reason === 'occupied';
    // An unavailable peer draft must not hide the user's own next words.
    const texts = other && issue.body ? [issue.body, ...stored.filter(item => item !== issue.body)] : stored;
    const showText = other && !issue.body && stored.length ? 'Show local copy' : 'Show it';
    if (show.textContent !== showText) show.textContent = showText;
    const message = {
      occupied: issue?.body ? 'You have another draft here.' : 'You have another draft here that can’t be shown.',
      limit: 'Too many messages to check. Copy your words into a new tab.',
      read: 'Couldn’t check the saved draft.',
      sending: 'Another send is still being checked.',
      sent: 'These words were already sent. Edit them to send something new.',
    }[issue?.reason];
    const kept = e.journalError ? '' : ' Yours is saved on this device.';
    const prefix = issue?.notSent && !busy ? 'Not sent yet. ' : '';
    const line = locked ? '' : message ? prefix + message + (e.dirty ? kept : '') :
      texts.length ? 'You have another draft here, on this device.' : '';
    panel.hidden = !line;
    if (label.textContent !== line) label.textContent = line;
    if (index >= texts.length) index = 0;
    const text = locked ? '' : texts[index] ?? '';
    if (body.textContent !== text) {
      body.textContent = text;
      copy.textContent = 'Copy';
    }
    if (!text) card.hidden = true;
    show.hidden = !text || !card.hidden;
    count.hidden = texts.length < 2;
    again.hidden = !issue || issue.reason === 'sent';
    again.disabled = busy || checking;
    recover.hidden = !session.recovery;
    recover.disabled = checking || session.recovery?.phase === 'loading';
    recover.textContent = !pendingReply(e) && session.recovery?.phase === 'ready' && emptyReply(session.recovery.remote)
      ? 'Resume writing' : 'Check session';
    own.hidden = !locked && issue?.reason !== 'limit' || !find('textarea').value;
    if (session.recovery) {
      if (pendingReply(e)) return 'Your session changed while sending. Your words are kept. Check the send in the full editor.';
      if (session.recovery.phase === 'ready' && !emptyReply(session.recovery.remote)) {
        return 'Your session changed. Another draft is saved. Copy your words before opening the full editor.';
      }
      return 'Your session changed. Your writing is kept. ' +
        (recover.textContent === 'Resume writing' && !recover.hidden ? 'Resume writing to save it.' : 'Check your session before continuing.');
    }
  }

  function toggle(open) {
    card.hidden = !open;
    show.hidden = open;
    (open ? copy : show).focus();
  }
  show.onclick = () => toggle(true);
  find('[data-close-other]').onclick = () => toggle(false);
  count.onclick = () => { index++; changed(); };
  async function copyText(button, text) {
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = 'Copied';
    } catch { failed(Error('Couldn’t copy. Select the words and copy them manually.')); }
  }
  copy.onclick = () => copyText(copy, body.textContent);
  own.onclick = () => copyText(own, find('textarea').value);
  async function check(action) {
    if (checking || signal.aborted) return;
    checking = true;
    changed();
    try { await action(); } catch (error) { failed(error); }
    finally { checking = false; changed(); }
  }
  again.onclick = () => check(() => guard.save(true));
  recover.onclick = () => check(guard.recover);
  // Only a paused writer needs a follow-up read. Coalesce live updates
  // and always recheck on returning to this tab.
  function recheck() {
    if (issue && !document.hidden && !checking && !['sent', 'limit'].includes(issue.reason) && !retry) {
      retry = setTimeout(() => {
        retry = null;
        if (issue && !document.hidden) schedule();
      }, Math.max(0, nextRead - performance.now()));
    }
  }
  signal.addEventListener('abort', () => clearTimeout(retry), { once: true });
  const off = live?.listen(event => {
    if (event.kind === 'commit' || event.state === 'live') recheck();
  });
  if (off) signal.addEventListener('abort', off, { once: true });
  document.addEventListener('visibilitychange', recheck, { signal });
  window.addEventListener('online', recheck, { signal });
  async function save() {
    if (issue && issue.reason !== 'sent' && performance.now() < nextRead) return recheck();
    return guard.save();
  }
  return { ...guard, paint, save };
}
