import { isPictureAttachment } from '../../web/api.mjs';
import { fileOpenActions } from '../../web/attachment-open.mjs';
import { attachmentMenu } from './pin-targets.mjs';
import { fileGlyph, fileKind, fileSize } from '../../web/file-tile.mjs';

// Keep the timestamp and its link separate from the change control. Core
// only supplies a comparison when this reader actually saw an older text.
export function editMark(after, item, redraw, caption = 'Edited') {
  if (!after || !(item.edited_ms || item.struck || item.revision > 1)) return;
  const mark = after.ownerDocument.createElement(item.struck ? 'button' : 'span');
  mark.className = 'message-edited';
  mark.textContent = caption;
  if (item.struck) {
    mark.type = 'button';
    const label = shown => {
      mark.setAttribute('aria-label', caption + (shown ? ', hide changes' : ', show changes'));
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
  const menu = !missing && attachmentMenu(doc, item, attachment);
  if (menu) {
    const wrapper = doc.createElement('span');
    wrapper.className = 'message-file-piece';
    wrapper.append(row, menu);
    host.append(wrapper);
  } else host.append(row);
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

export function messageDetails(host, item, session) {
  if (item.withheld || item.removal) return;
  for (const file of item.attachments ?? []) {
    if (!isPictureAttachment(file)) fileRow(host, item, file, session);
  }
}
