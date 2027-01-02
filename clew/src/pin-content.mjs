import { handOffLinks } from './full-app-links.mjs';
import { mayAskForUpdate } from '../../web/cover-refresh.mjs';
import { literalHTMLNodes } from '../../web/interactive-html.mjs';
import { showEditWords } from './edit-words.mjs';
import { editMark, messageDetails } from './message-details.mjs';
import { editCaption } from './cards.mjs';
import { timeNode } from '../../web/times.mjs';
import { formatNodes, formatWords, sliceFormattedText } from '../../web/message-format.mjs';
import { releaseChart } from '../../web/release-chart.mjs';
import { markTableCells } from './tables.mjs';

export const attachmentPin = kind => kind === 'picture' || kind === 'file';

export function pinTarget(topic_id, pin) {
  switch (pin.kind) {
    case 'link': return { topic_id, link_seq: Number(pin.id) };
    case 'wiki_page': return { topic_id, page_id: pin.id };
    case 'page': return { topic_id, item_id: pin.id };
    default: return { topic_id, message_id: pin.id, ...(attachmentPin(pin.kind) && { attachment_id: pin.attachment_id }) };
  }
}

const visibleMessage = (item, topic) => item?.topic_id === topic && !item.withheld && !item.whisper &&
  !item.removal && !item.withdrawal && !item.acts?.trashed;

function webLink(doc, href, words) {
  const url = new URL(href);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error('This link is unavailable.');
  const link = doc.createElement('a');
  link.textContent = words;
  link.href = url.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

async function attachmentContent(doc, pin, api, instance, alive, signal) {
  const source = pin.source_ref;
  const attachment = pin.kind === 'picture' && pin.latest_attachment || pin.attachment;
  if (source?.kind !== 'message' || source.id !== pin.id || !attachment?.id || attachment.removal) {
    throw Error('The pinned attachment is unavailable.');
  }
  const fetch = async () => {
    const loaded = await api.media(instance, attachment, source, { messagePicture: pin.kind === 'picture', signal });
    return alive() ? loaded : null;
  };
  if (pin.kind === 'picture') {
    const loaded = await fetch();
    if (!loaded) return null;
    if (!loaded.inline) throw Error('This attachment is unavailable as a picture.');
    const url = URL.createObjectURL(loaded.blob);
    const image = doc.createElement('img');
    image.alt = attachment.name;
    image.src = url;
    return { nodes: [image], dispose: () => URL.revokeObjectURL(url) };
  }
  if (attachment.content_type === 'application/pdf') {
    const host = doc.createElement('div');
    messageDetails(host, { id: source.id, attachments: [attachment] }, { api, bootstrap: { instance_id: instance } });
    return { nodes: [host] };
  }
  const button = doc.createElement('button'), status = doc.createElement('span');
  button.type = 'button';
  button.textContent = 'Download ' + attachment.name;
  status.setAttribute('role', 'status');
  button.onclick = async () => {
    if (!alive() || button.disabled) return;
    button.disabled = true;
    try {
      const loaded = await fetch();
      if (!loaded) return;
      const url = URL.createObjectURL(loaded.blob);
      const link = doc.createElement('a');
      link.href = url;
      link.download = loaded.descriptor.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      if (alive()) status.textContent = 'Couldn’t download this file. Try again.';
    } finally { button.disabled = false; }
  };
  return { nodes: [button, status] };
}

// A quoted message can itself be the whole pin. Only omit a preface
// when another passage supplies the text, including in Show changes.
const hasPreface = nodes => nodes[0]?.classList?.contains('md-quote') &&
  nodes.slice(1).some(node => node.textContent.trim());

// Core takes a 512-character excerpt before dropping the quote, so
// even a short summary can be clipped or just the fallback “Message”.
// Only the opening line can complete it, never a later correction.
function messageTitle(content, summary) {
  const quoted = hasPreface(content);
  if (quoted) content.shift();
  const first = content[0];
  if (!first?.matches?.('.md-p, .md-heading')) return;
  const text = first.textContent.trim();
  const line = text.split('\n', 1)[0].trim().replace(/\s+/g, ' ');
  // Core strips Markdown marks before truncating, even a literal tilde
  // in an ETA. Compare that form but show the original rendered line.
  if (!line || !summary) return;
  // A quote can leave only part of a Markdown heading marker in the
  // excerpt. The first rendered heading is already an explicit title.
  const clipped = quoted && (summary === 'Message' || first.classList.contains('md-heading'));
  if (!clipped && !line.startsWith(summary)) {
    const plain = line.replace(/[`*~]/g, '')
      .replace(/(?<![\p{L}\p{N}_])_+|(?<!_)_+(?![\p{L}\p{N}_])/gu, '');
    if (!plain.trim().replace(/\s+/g, ' ').startsWith(summary)) return;
  }
  // A plain title cannot replace a working link. If the paragraph
  // continues, cut only at a literal newline and keep the source offsets.
  if (!first.querySelector('a')) {
    if (!text.includes('\n')) content.shift();
    else {
      const end = [...first.childNodes].find(node => node.textContent.includes('\n'));
      const tail = end?.nodeType === 3 && sliceFormattedText(first.ownerDocument, end, end.data.indexOf('\n') + 1);
      if (tail) {
        while (first.firstChild !== end) first.firstChild.remove();
        end.replaceWith(tail);
      }
    }
  }
  return line;
}

const prose = (doc, words) => formatNodes(words, { doc, interactiveHTML: true });
function coverChart(source, doc, asks) {
  // Use the original chart styles without applying today's page stylesheet to Clew.
  const host = doc.createElement('div');
  host.className = 'pin-chart';
  const frame = host.attachShadow({ mode: 'open' });
  const style = doc.createElement('link');
  style.rel = 'stylesheet';
  style.href = '/aim.css';
  frame.append(style, releaseChart(source, doc, null, asks));
  return host;
}

const coverWords = (doc, words, cover) => literalHTMLNodes(words, doc,
  (source, owner) => coverChart(source, owner, cover.chart_asks)).flatMap(node =>
  node.nodeType === 3 ? prose(doc, node.textContent) : [node]);

export async function pinContent({ doc, pin, topicId, workspaceId, session, read, alive, signal }) {
  const { api, bootstrap } = session;
  if (pin.gone || pin.moved) return { nodes: [doc.createTextNode(pin.destination ? 'Moved to ' + pin.destination.title : 'Unavailable')] };
  if (pin.kind === 'link') return { nodes: [webLink(doc, pin.url, pin.title)] };
  if (attachmentPin(pin.kind)) {
    const piece = await attachmentContent(doc, pin, api, bootstrap.instance_id, alive, signal);
    if (piece && pin.kind === 'picture' && mayAskForUpdate(pin.update_message, bootstrap.actor)) {
      piece.update = pin.update_message;
    }
    return piece;
  }
  if (pin.kind === 'page') {
    const result = await read('memory_current', { item_id: pin.id });
    if (result.source_ref?.id !== pin.id || result.source_ref.kind !== 'memory' ||
        result.source_ref.revision !== pin.revision || result.owner_scope?.kind !== pin.scope_kind ||
        result.owner_scope.id !== pin.scope_id || result.withheld || result.deleted || typeof result.body !== 'string') {
      throw Error('This pinned page has changed. Reopen the pin to read the current version.');
    }
    return { nodes: prose(doc, result.body) };
  }
  if (pin.kind === 'wiki_page') {
    const { page, items, next_cursor } = await read('knowledge_page', { page_id: pin.id, limit: 12 });
    if (page?.id !== pin.id || page.workspace_id !== workspaceId || page.topic_id !== pin.page_topic_id ||
        page.state !== 'current' || !Array.isArray(items)) throw Error('This wiki page is unavailable.');
    const list = doc.createElement('ul');
    for (const fact of items) {
      const row = doc.createElement('li');
      row.textContent = fact.words || fact.value || fact.subject || '';
      if (row.textContent) list.append(row);
    }
    return { version: JSON.stringify([items.map(f => f.words || f.value || f.subject), Boolean(next_cursor)]),
      nodes: list.childNodes.length ? [list] : [doc.createTextNode(next_cursor ? 'Open wiki for facts.' : 'No facts yet.')] };
  }

  const single = pin.kind !== 'dossier', id = pin.kind === 'cover' ? pin.root_id : pin.id;
  const view = await read('topic_messages', { topic_id: topicId, window_snapshot: true,
    ...(single ? { message_ids: [id] } : { dossier_id: pin.root_id, limit: 20 }) });
  if (!Array.isArray(view.items) || view.topic_id != null && view.topic_id !== topicId) throw Error('This thread is unavailable.');
  const items = view.items.filter(item => visibleMessage(item, topicId) &&
    item.stack_position?.root_id === pin.root_id && (!single || item.id === id));
  // A confirmed empty view retires the old words. A failed request
  // still throws above and leaves the previous, usable body in place.
  const unavailable = () => ({ nodes: [doc.createTextNode('This pin is no longer readable.')], version: 'unavailable' });
  if (!items.length) return unavailable();
  const head = items.find(item => item.id === id);
  if (pin.kind === 'cover') {
    const position = head?.stack_position;
    const cover = position?.cover ?? head?.acts?.cover;
    const revision = position?.cover_revision ?? head?.acts?.cover_revision;
    if (!cover) return unavailable();
    const nodes = coverWords(doc, cover.stands ?? '', cover);
    for (const section of cover.sections ?? []) nodes.push(...coverWords(doc, section.text ?? '', cover));
    const writer = cover.writer ?? cover.by;
    const update = pin.agent_writer === writer && writer !== bootstrap.actor ? { ...cover, root_id: id, revision } : null;
    return { nodes, update, version: revision };
  }
  const nodes = [], versions = [];
  let hasFiles = false, fullTitle;
  for (const item of items) {
    const source = item.preview ? await read('source', { kind: 'message', id: item.id }) : item;
    if (!alive()) return null;
    if (item.preview && (source.source_ref?.id !== item.id || source.source_ref.kind !== 'message' || source.revision !== item.revision ||
        !visibleMessage(source, topicId))) throw Error('This message has changed. Reopen the pin to read it.');
    const words = doc.createElement('div');
    words.className = 'pin-words';
    const content = prose(doc, source.body ?? '');
    if (pin.kind === 'message') fullTitle = messageTitle(content, pin.title);
    const message = { ...item, ...source, id: item.id };
    const body = doc.createElement('div');
    body.append(...content);
    if (message.edited_ms || message.struck || message.revision > 1) {
      // A message pin already shows the latest edit on the title line.
      // Thread pins can contain multiple messages, each with its own time.
      const caption = pin.kind === 'message' && pin.edited_ms != null
        ? editCaption(message, { at_ms: pin.edited_ms }) : undefined;
      const stamp = timeNode(item.sent_ms, doc);
      words.append(stamp);
      editMark(stamp, message, show => {
        if (show) {
          formatWords(body, message.body);
          showEditWords(body, message);
          markTableCells(body);
          if (pin.kind === 'message' && hasPreface([...body.childNodes])) body.firstChild.remove();
          handOffLinks(body);
        } else body.replaceChildren(...content);
      }, caption);
      if (caption) stamp.remove();
    }
    words.append(body);
    messageDetails(words, message, session);
    if (message.attachments?.length) hasFiles = true;
    versions.push([item.id, item.revision, item.edited_ms, item.struck, message.attachments, message.unavailable_file_ids]);
    nodes.push(words);
  }
  return { nodes, version: JSON.stringify(versions), hasFiles, fullTitle,
    update: pin.kind === 'message' && mayAskForUpdate(head, bootstrap.actor) ? head : null };
}
