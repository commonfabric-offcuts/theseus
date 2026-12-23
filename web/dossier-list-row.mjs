import { waitWords } from './dossier-waits.mjs';
import { glyph } from './glyphs.mjs';
import { dossierKind } from './dossier-kind.mjs';
import { appendOutside, outsideName } from './outside-agent.mjs';
import { clock, dayStart } from './times.mjs';

function wakeTime(ms) {
  const when = new Date(ms), now = new Date(clock.now());
  const time = when.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (dayStart(ms) === dayStart(now)) return { short: time, spoken: time };
  const week = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7);
  const date = options => when.toLocaleDateString('en-US', options);
  if (when < week) return {
    short: date({ weekday: 'short' }) + ' ' + time,
    spoken: date({ weekday: 'long' }) + ' ' + time,
  };
  return {
    short: date({ month: 'short', day: 'numeric' }),
    spoken: date({ month: 'long', day: 'numeric' }) + ' ' + time,
  };
}

function element(doc, tag, className) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  return node;
}

export function makeDossierListRow(doc, tag, { folder = false } = {}) {
  const button = element(doc, tag, 'open-dossier-row');
  const mark = element(doc, 'span', 'open-dossier-mark');
  if (folder) mark.classList.add('open-dossier-folder');
  const words = element(doc, 'span', 'open-dossier-words');
  const title = element(doc, 'span', 'open-dossier-title');
  const caption = element(doc, 'span', 'open-dossier-caption');
  const done = element(doc, 'span', 'shelf-done');
  done.textContent = '✓ Done'; done.hidden = true;
  caption.append(done, title);
  const detail = element(doc, 'small', 'open-dossier-detail');
  const unread = element(doc, 'span', 'open-dossier-unread');
  for (const decoration of [mark, detail, unread]) decoration.setAttribute('aria-hidden', 'true');
  words.append(caption, detail);
  button.append(mark, words, unread);
  return { button, mark, title, done, detail, unread, folder };
}

export function paintDossierListRow(controls, row, current = false, {
  pinned = row.pinned, starInTitle = false, inWindow = false, singleDossier = false,
} = {}) {
  const { button, mark, title, done, detail, unread, folder } = controls;
  const kind = row.stage?.startsWith('Live · Release ') ? null : dossierKind(row.kind);
  const closed = row.kept === true;
  const snoozed = row.stage === 'Snoozed';
  const wake = snoozed && Number.isSafeInteger(row.snoozed_until_ms) ? wakeTime(row.snoozed_until_ms) : null;
  const coverWords = [kind, row.stage, wake?.short].filter(Boolean).join(' · ');
  const spoken = wake ? [kind, 'Snoozed until ' + wake.spoken].filter(Boolean).join(' · ') : coverWords;
  const feedState = inWindow ? 'in a window' : closed ? 'closed' : 'in the feed';
  const words = folder
    ? [(inWindow || closed) && feedState, coverWords].filter(Boolean).join(' · ')
    : [coverWords, closed && 'not in the feed'].filter(Boolean).join(' · ');
  const provenance = row.outside === true && row.author_name;
  const label = [row.title, provenance && outsideName(provenance, row), row.done && 'Done', row.waits && 'waits on you', row.unread && `${row.unread} new`,
    folder && pinned && 'pinned', row.starred && 'starred', row.reply_draft && 'unsent reply',
    folder ? spoken : [spoken, closed && 'not in the feed'].filter(Boolean).join(' · '),
    waitWords(row.wait_counts), folder && feedState].filter(Boolean).join(', ');
  if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
  if (current) {
    if (button.getAttribute('aria-current') !== 'true') button.setAttribute('aria-current', 'true');
  } else button.removeAttribute('aria-current');
  if (starInTitle) button.toggleAttribute('data-title-star', Boolean(row.starred));
  if (done && done.hidden !== (row.done !== true)) done.hidden = row.done !== true;
  if (title.textContent !== row.title) title.textContent = row.title;
  if (row.reply_draft && !controls.replyDraft) {
    const pencil = controls.replyDraft = element(button.ownerDocument, 'span', 'open-dossier-reply-draft');
    pencil.textContent = '✎';
    pencil.setAttribute('aria-hidden', 'true');
    title.after(pencil);
  } else if (!row.reply_draft && controls.replyDraft) {
    controls.replyDraft.remove();
    delete controls.replyDraft;
  }
  const description = JSON.stringify([provenance, row.outside_owner, words]);
  if (detail.description !== description) {
    detail.description = description;
    detail.textContent = provenance || words;
    if (provenance) {
      appendOutside(detail, row);
      if (words) detail.append(' · ', words);
    }
  }
  const hideDetail = !provenance && !words;
  if (detail.hidden !== hideDetail) detail.hidden = hideDetail;
  const waiting = (row.wait_counts?.questions ?? 0) + (row.wait_counts?.to_accept ?? 0);
  // A read dossier can still be waiting. Older rows may carry only the waits flag.
  const badge = row.waits ? Math.max(1, waiting) : row.unread;
  const count = badge ? String(badge) : '';
  const signal = !count ? '' : row.waits ? 'waiting' : 'new';
  if (unread.dataset.signal !== signal) unread.dataset.signal = signal;
  const visibleCount = signal === 'waiting' ? count : '';
  if (unread.textContent !== visibleCount) unread.textContent = visibleCount;
  if (folder) {
    button.toggleAttribute('data-in-window', inWindow);
    const folderOpen = singleDossier ? current : !closed || inWindow;
    const icon = pinned ? 'pin' : folderOpen ? 'dossier-open' : 'dossier-closed';
    if (mark.firstElementChild?.dataset.glyph !== icon) mark.replaceChildren(glyph(icon, mark.ownerDocument, 14));
    mark.toggleAttribute('data-snoozed', snoozed);
    const state = row.waits ? 'waiting' : row.unread ? 'new' : 'read';
    if (mark.dataset.state !== state) mark.dataset.state = state;
    return;
  }
  const state = row.waits ? 'waiting' : row.unread ? 'new' : row.starred && !starInTitle ? 'starred' : '';
  if (mark.dataset.state !== state) {
    mark.dataset.state = state;
    mark.classList.toggle('outcome-light', state === 'waiting');
    if (state === 'waiting') mark.dataset.light = 'waiting';
    else delete mark.dataset.light;
    mark.textContent = state === 'starred' ? '★' : '';
  }
}
