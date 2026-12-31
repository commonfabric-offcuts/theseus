import { isPictureAttachment } from '../../web/api.mjs';
import { fileOpenActions } from '../../web/attachment-open.mjs';
import { fileGlyph, fileKind, fileSize } from '../../web/file-tile.mjs';
import { paintAnswerLinks } from '../../web/message-card-content.mjs';
import { routeHref, topicTarget, topicWikiTarget } from '../../web/topic-navigation.mjs';

// Keep the timestamp and its link separate from the change control. Core
// only supplies a comparison when this reader actually saw an older text.
export function editMark(after, item, redraw) {
  if (!after || !(item.edited_ms || item.struck || item.revision > 1)) return;
  const mark = after.ownerDocument.createElement(item.struck ? 'button' : 'span');
  mark.className = 'message-edited';
  mark.textContent = 'Edited';
  if (item.struck) {
    mark.type = 'button';
    const label = shown => {
      mark.setAttribute('aria-label', shown ? 'Edited, hide changes' : 'Edited, show changes');
      mark.setAttribute('aria-expanded', String(shown));
    };
    label(false);
    mark.onclick = event => {
      event.stopPropagation();
      const show = mark.getAttribute('aria-expanded') !== 'true';
      label(show);
      redraw(show);
    };
  }
  after.after(mark);
  return mark;
}

function fileRow(host, item, attachment, { api, bootstrap }) {
  const doc = host.ownerDocument;
  const missing = attachment.removal || item.unavailable_file_ids?.includes(attachment.id);
  const row = doc.createElement(missing ? 'span' : 'button');
  row.className = 'message-file';
  const name = doc.createElement('span'), details = doc.createElement('small');
  name.textContent = attachment.name || 'File';
  const ext = name.textContent.match(/\.([a-z0-9]{1,8})$/i)?.[1].toUpperCase();
  const kind = fileKind(attachment) === 'PDF' ? 'PDF' : ext || 'File';
  details.textContent = [kind, fileSize(attachment.size_bytes)].filter(Boolean).join(', ');
  row.append(fileGlyph(doc), name, details);
  host.append(row);
  if (missing) {
    details.append(attachment.removal ? ' · Removed' : ' · Unavailable');
    return;
  }
  row.type = 'button';
  const status = doc.createElement('span');
  status.setAttribute('role', 'status');
  row.append(status);
  const { open } = fileOpenActions(row, {
    attachment, source: { kind: 'message', id: item.id }, topicId: item.topic_id,
    api, instanceId: bootstrap.instance_id,
    current: () => row.isConnected && !api.peopleChecking && !row.closest('[hidden], dialog:not([open])'),
    notice(error) { status.textContent = error ? error.message || 'File unavailable' : ''; },
  });
  row.onclick = event => { event.stopPropagation(); void open(); };
}

// Reuse Today's labels and timestamp. In Clew only the thread name links.
// Do not copy the shared strip's serialized metadata into the visible DOM.
function answers(host, item) {
  const doc = host.ownerDocument;
  const holder = doc.createElement('div');
  const links = item.answered_in.map(answer => answer.withheld || !answer.topic_id ||
    !answer.message_id || !answer.dossier ? { withheld: true } : answer);
  paintAnswerLinks(holder, { answered_in: links });
  for (const [index, child] of [...holder.firstChild.children].entries()) {
    const answer = links[index], line = doc.createElement('span');
    line.className = 'message-answered-in';
    if (answer.withheld) line.textContent = 'Answered in another thread';
    else {
      const author = child.querySelector('.answer-link-author'), time = child.querySelector('time');
      child.href = '/clew/' + routeHref(topicTarget(answer.topic_id, answer.message_id));
      child.replaceChildren(child.querySelector('.answer-link-dossier'));
      line.append(author, ' ', child);
      if (time) line.append(' · ', time);
    }
    host.append(line);
  }
}

export function subjectLinks(host, item) {
  if (!item || item.removal || item.withheld || item.withdrawal) return;
  function link(route, label, kind) {
    const anchor = host.ownerDocument.createElement('a');
    anchor.className = 'message-subject ' + kind;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.href = '/' + routeHref(route);
    anchor.textContent = label;
    host.append(anchor);
  }
  const wiki = item.wiki_done;
  if (wiki?.wiki_id && wiki.topic_id) {
    link(topicWikiTarget(wiki.topic_id, wiki.wiki_id),
      'Open ' + (wiki.name || 'wiki'), 'wiki-done');
  }
  for (const subject of item.subjects ?? []) {
    if (!['file', 'fact'].includes(subject.kind) || !subject.ref) continue;
    link({ ...topicTarget(item.topic_id, item.id), act: 'discussion-answer', choice: subject.kind + ':' + subject.ref },
      ['About', subject.page, subject.field || subject.title || subject.kind].filter(Boolean).join(' · '), 'about-' + subject.kind);
  }
}

export function messageDetails(host, item, session) {
  if (item.withheld || item.removal) return;
  for (const file of item.attachments ?? []) {
    if (!isPictureAttachment(file)) fileRow(host, item, file, session);
  }
  if (item.answered_in?.length) answers(host, item);
  subjectLinks(host, item);
}
