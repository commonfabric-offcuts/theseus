import { handOffLinks } from './full-app-links.mjs';
import { isPictureAttachment } from '../../web/api.mjs';
import { editMark, messageDetails } from './message-details.mjs';
import { checkedView } from '../../web/freshness.mjs';
import { lineImage } from '../../web/deck.mjs';
import { drawPassages, formatWords } from '../../web/message-format.mjs';
import { bindPicture, decodedPicture, showPicture, sizeFrame } from './picture.mjs';
import { markTableCells } from './tables.mjs';

// Preserve the formatter’s mapped text nodes. The original paragraph
// whitespace still participates in source selection and quote offsets.
function spacePassages(host) {
  // Previews and quotes can group different markers in one list. Size
  // each hanging indent on its own row without measuring layout.
  for (const marker of host.querySelectorAll('.md-marker')) {
    const glyph = marker.textContent;
    if (/^\d/.test(glyph)) marker.parentElement.style.setProperty('--marker-digits', glyph.length - 1);
  }
  let leading = true, table = false;
  for (const passage of host.children) {
    if (passage.classList.contains('md-quote')) {
      if (markTableCells(passage)) {
        passage.classList.add('with-table');
        table = true;
      }
      continue;
    }
    if (passage.classList.contains('reply-basis-mark')) continue;
    if (leading && passage.firstChild?.nodeName === 'STRONG') passage.firstChild.classList.add('message-lead');
    leading = false;
    if (passage.classList.contains('md-table-wrap')) {
      markTableCells(passage);
      table = true;
    }
    const tail = passage.lastChild;
    if (tail?.nodeType !== 3 || tail.data !== '\n\n') continue;
    const gap = host.ownerDocument.createElement('span');
    gap.className = 'paragraph-break';
    tail.replaceWith(gap);
    gap.append(tail);
  }
  host.closest('.message-card')?.classList.toggle('with-table', table);
}

// A URL in the text never fetches an image. Only the message's own live
// attachment can be read, through the authenticated, verified media API.
function paint(host, item, session, showChanges) {
  const { api, bootstrap, place } = session;
  const doc = host.ownerDocument;
  const pictures = new Map((item.attachments ?? [])
    .filter(file => !file.removal && !item.unavailable_file_ids?.includes(file.id) && isPictureAttachment(file)).map(file => [file.id, file]));
  const used = new Set(), reads = new Map(), urls = new Set();
  const controller = pictures.size ? new AbortController() : null;
  const signal = controller?.signal;
  let observer;
  async function load(file) {
    const media = await api.media(bootstrap.instance_id, file, { kind: 'message', id: item.id },
      { signal, messagePicture: true, readClass: 'background' });
    if (signal.aborted || !media.inline) return null;
    const url = URL.createObjectURL(media.blob);
    urls.add(url);
    return decodedPicture(doc, url, media.blob);
  }
  function read(file) {
    if (!reads.has(file.id)) reads.set(file.id, load(file));
    return reads.get(file.id);
  }
  async function show(frame, file) {
    const picture = await read(file).catch(() => null);
    if (signal.aborted || !frame.isConnected) return;
    if (picture) showPicture(frame, file, picture, place);
    else {
      frame.disabled = true;
      frame.querySelector('.picture-slot').replaceChildren();
      const error = doc.createElement('span');
      error.className = 'picture-error';
      const name = doc.createElement('bdi'), notice = doc.createElement('span');
      name.textContent = file.name;
      notice.textContent = 'Picture unavailable';
      error.append(name, ' ', notice);
      frame.setAttribute('aria-label', file.name + ' · ' + notice.textContent);
      frame.append(error);
    }
  }
  function picture({ id, name }) {
    const file = pictures.get(id), frame = doc.createElement(file ? 'button' : 'span');
    frame.className = 'message-picture';
    if (!file) {
      frame.textContent = (name || 'Image') + ' · Picture unavailable';
      return frame;
    }
    if (signal?.aborted) return frame;
    used.add(id);
    const label = doc.createElement('span');
    label.className = 'picture-placeholder';
    label.textContent = file.name;
    const slot = doc.createElement('span');
    slot.className = 'picture-slot';
    slot.append(label);
    frame.append(slot);
    frame.dataset.picture = file.id;
    // Known dimensions reserve the final frame. For older media without
    // them, showPicture preserves the reader's position while sizing it.
    if (Number.isSafeInteger(file.width) && file.width > 0 && Number.isSafeInteger(file.height) && file.height > 0) {
      sizeFrame(frame, file.width, file.height);
    }
    bindPicture(frame, item, file, () => read(file), signal, bootstrap);
    observer ??= new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) if (isIntersecting && !signal?.aborted) {
        observer.unobserve(target);
        void show(target, pictures.get(target.dataset.picture));
      }
    }, { rootMargin: '300px' });
    observer.observe(frame);
    return frame;
  }
  const options = {
    replyBasis: item.reply_basis, agentReply: item.author_kind === 'agent', copyFences: true,
    struck: item.struck, showChanges, images: { of: lineImage, node: picture },
    afterDraw() {
      if (signal?.aborted) return;
      // Paint on the bubble itself. Its opaque background would hide
      // the shared painter’s default field on the enclosing card.
      host.toggleAttribute('data-designed-words', !item.preview);
      host.dataset.revision = item.revision;
      spacePassages(host);
      if (item.body?.includes('?')) handOffLinks(host);
      for (const file of pictures.values()) if (!used.has(file.id)) host.append(picture(file));
      messageDetails(host, item, session);
      if (item.withdrawal) host.append('\n', item.withdrawal.note || 'Question withdrawn');
    },
  };
  if (item.preview) {
    // Only the partial formatter knows that the final URL, ID, or
    // Markdown token may continue beyond the opening's byte boundary.
    formatWords(host, item.body, { ...options, partial: true });
    options.afterDraw();
  } else drawPassages(host, item.body, doc, options);
  return () => {
    controller?.abort();
    observer?.disconnect();
    for (const url of urls) URL.revokeObjectURL(url);
  };
}

export async function readMessageWords(item, { api, bootstrap }, signal, readClass) {
  const source = checkedView(await api.view('source', { kind: 'message', id: item.id },
    { signal, readClass }), bootstrap.instance_id);
  signal.throwIfAborted();
  if (source.source_ref?.kind !== 'message' || source.source_ref.id !== item.id ||
      source.topic_id !== item.topic_id || source.revision !== item.revision ||
      source.preview || source.removal || source.withheld || typeof source.body !== 'string') {
    throw Error('Message changed.');
  }
  return source;
}

// Opening records can end mid-block. Resolve only the chosen preview. A
// different revision belongs to the next live update, never this bubble.
export function drawWords(host, item, session, onExpanded, stamp, editCaption, onSource) {
  let more, shown = false;
  let retire = paint(host, item, session, shown);
  function redraw(next) {
    retire();
    shown = next;
    retire = paint(host, item, session, shown);
    if (item.preview) host.append(more);
    onExpanded?.();
  }
  const edited = editMark(stamp, item, redraw, editCaption);
  function dispose() {
    edited?.remove();
    retire();
  }
  if (!item.preview) return edited ? dispose : retire;
  more = host.ownerDocument.createElement('button');
  more.className = 'message-more';
  more.type = 'button';
  more.textContent = 'Read more';
  host.append(more);
  const controller = new AbortController();
  const { signal } = controller;
  more.addEventListener('click', async () => {
    more.disabled = true;
    try {
      const source = await readMessageWords(item, session, signal, 'foreground');
      if (!more.isConnected) return;
      onSource?.(source);
      item = { ...item, ...source, preview: false };
      redraw(shown);
    } catch {
      if (signal.aborted) return;
      more.disabled = false;
      more.textContent = 'Couldn’t load message. Try again';
    }
  }, { signal });
  return () => {
    controller.abort();
    dispose();
  };
}
