import { fileKind, fileSize, paintFileTile } from './file-tile.mjs';
import { paintThumb, readInTurn } from './image-pick.mjs';
import { attachmentMenuItems, imageAddress } from './image-rail-menu.mjs';
import { isPictureAttachment } from './api.mjs';
import { placeLink } from './links.mjs';
import { menuDoor } from './menu-door.mjs';
import { openMessageMenu } from './message-menu.mjs';
import { messagePictures } from './image-window-links.mjs';

export function removedAttachmentText(attachment) {
  return `Removed: ${attachment.name} (${attachment.content_type}, ${attachment.size_bytes} bytes)`;
}

const model = new WeakMap();
let messageAttachmentActions = null, picturePins = null, menuRevision = 0;
export function configureAttachmentMenus(actions, pinItems) {
  messageAttachmentActions = actions;
  picturePins = pinItems;
}

export function bindAttachmentMenu(control, actions) {
  const bound = model.has(control);
  model.set(control, actions);
  if (bound) return;
  control.dataset.attachmentMenu = '';
  const doc = control.ownerDocument;
  menuDoor(control, () => model.get(control)?.current() ? control : null, async (_, at) => {
    const selected = model.get(control), revision = ++menuRevision;
    const current = () => revision === menuRevision && model.get(control) === selected && selected.current();
    if (!current()) return;
    const anchor = selected.anchor?.() ?? control;
    const cancel = event => {
      if (revision !== menuRevision) return;
      if (event.type === 'keydown' ? event.key === 'Escape' : !control.contains(event.target)) ++menuRevision;
    };
    doc.addEventListener('keydown', cancel, true);
    doc.addEventListener('pointerdown', cancel, true);
    let additional;
    try { additional = await selected.additional?.(anchor, current); }
    finally {
      doc.removeEventListener('keydown', cancel, true);
      doc.removeEventListener('pointerdown', cancel, true);
    }
    if (!current()) return;
    const items = [...(selected.pinItems?.() ?? []), ...attachmentMenuItems({ ...selected, doc, current }), ...(additional ?? [])];
    openMessageMenu({ anchor, at, label: selected.label, items, sheet: true,
      requirePress: true, doc, win: doc.defaultView });
  }, { clearSecondarySelection: true });
}

export function attachmentActions({ attachment, source, topicId, scope, api, instanceId, current, notice, inline = false }) {
  const pageScope = scope?.kind === 'workspace' ? { kind: 'workspace', id: scope.id }
    : topicId ? { kind: 'topic', id: topicId } : null;
  const address = inline && source?.kind === 'message' ? () => imageAddress({ attachment, source_ref: source })
    : source?.kind === 'message' && topicId ? () => placeLink({ kind: 'topic', id: topicId, message: source.id })
    : source?.kind === 'memory' && pageScope ? () => placeLink({ ...pageScope, page: source.id })
    : null;
  const read = () => readInTurn(async () => {
    if (!current()) throw Error('This attachment is no longer displayed.');
    const media = await api.media(instanceId, attachment, source, { messagePicture: inline });
    return { ...media, attachment };
  });
  const label = inline ? 'Image' : fileKind(attachment) === 'PDF' ? 'PDF' : 'File';
  const additional = source?.kind === 'message' && topicId && messageAttachmentActions
    ? (anchor, active) => messageAttachmentActions({ attachment, source_ref: source, topic_id: topicId }, anchor, active, notice) : null;
  const pinItems = source?.kind === 'message' && topicId
    ? () => picturePins?.({ attachment, source_ref: source, topic_id: topicId, inline }) : null;
  return { inline, label, current, notice, address, read, additional, pinItems };
}

export function fileOpenActions(control, options) {
  const { attachment, source, api, instanceId, current, notice, downloads } = options;
  const actions = attachmentActions(options), doc = control.ownerDocument;
  let observedDownloads;
  const open = () => {
    if (!current()) return;
    if (attachment.content_type === 'application/pdf' && source) {
      try { api.openPdfPreview(instanceId, attachment, source, doc); notice(''); }
      catch (error) { notice(error); }
      return;
    }
    observedDownloads ??= downloads ?? watchFileDownloads(control, current);
    return openAttachment(control, { name: attachment.name, size: attachment.size_bytes,
      read: async () => (await actions.read()).blob, current, notice, downloads: observedDownloads });
  };
  return { ...actions, open };
}

export function wireFileOpen(control, options) {
  const actions = fileOpenActions(control, options);
  control.onclick = event => { event.preventDefault(); event.stopPropagation(); return actions.open(); };
  return actions;
}

export function sentFileTile(control, options) {
  const { attachment } = options;
  const key = JSON.stringify([attachment.name, attachment.content_type]);
  if (control.dataset.fileTile !== key) {
    paintFileTile(control.ownerDocument, control, { name: attachment.name, kind: fileKind(attachment) });
    control.dataset.fileTile = key;
    control.classList.add('sent-file-tile');
    control.setAttribute('aria-label', `Open ${attachment.name} in a new tab`);
  }
  bindAttachmentMenu(control, wireFileOpen(control, options));
  return control;
}

export function paintSentAttachmentTiles(strip, attachments, options) {
  const doc = strip.ownerDocument;
  const { source, api, instanceId, current } = options;
  const pictures = messagePictures(options.pictureAttachments ?? attachments, source, options.topicId);
  for (const attachment of attachments) {
    if (attachment.removal) {
      const removed = doc.createElement('span');
      removed.className = 'attachment-removal';
      removed.textContent = removedAttachmentText(attachment);
      strip.append(removed);
    } else if (isPictureAttachment(attachment)) {
      const host = doc.createElement('span');
      strip.append(host);
      paintThumb(host, JSON.stringify([source, attachment.id, attachment.sha256]), async () => {
        if (!current()) return null;
        const media = await api.media(instanceId, attachment, source, { messagePicture: true });
        return current() && media.inline ? media.blob : null;
      }, undefined, { alt: attachment.name, later: options.later,
        imageSource: { attachment, source_ref: source, topic_id: options.topicId, pictures } });
      bindAttachmentMenu(host, { ...attachmentActions({ ...options, attachment, inline: true }),
        anchor: () => host.querySelector('img') });
    } else {
      const tile = doc.createElement('button');
      tile.type = 'button';
      strip.append(sentFileTile(tile, { ...options, attachment }));
    }
  }
}

// Some surfaces retire with their row or a containing panel. Watch for those
// changes only while the source has an open file download.
function watchFileDownloads(host, current) {
  const releases = new Set();
  const doc = host.ownerDocument, win = doc.defaultView;
  const retire = () => { for (const release of releases) release(); };
  let observer;
  return {
    add(release) {
      if (!releases.size) {
        observer ??= new win.MutationObserver(() => { if (!current()) retire(); });
        observer.observe(doc.documentElement, { subtree: true, childList: true,
          attributes: true, attributeFilter: ['hidden', 'open'] });
        win.addEventListener('pagehide', retire);
      }
      releases.add(release);
    },
    delete(release) {
      releases.delete(release);
      if (releases.size) return;
      observer.disconnect();
      win.removeEventListener('pagehide', retire);
    },
  };
}

// A file page shows verified metadata, with a picture when its source allows it.
// The separate Download URL carries opaque bytes.
export async function openAttachment(control, { name, size, read, current, notice, downloads }) {
  if (control.getAttribute('aria-busy') === 'true' || !current()) return;
  downloads ??= watchFileDownloads(control, current);
  control.setAttribute('aria-busy', 'true');
  let tab, releaseDownload;
  try {
    tab = control.ownerDocument.defaultView.open('about:blank', '_blank');
    if (!tab) throw Error('Allow pop-ups to open the file.');
    tab.opener = null;
    const doc = tab.document;
    doc.title = name;
    doc.body.textContent = 'Opening file…';
    const result = await read();
    if (result.preview) {
      if (tab.closed) return;
      if (!current()) { tab.close(); return; }
      result.preview(tab);
      notice('');
      return;
    }
    const bytes = result.blob ?? result;
    const filename = result.blob ? result.name ?? name : name;
    if (tab.closed) return;
    if (!current()) { tab.close(); return; }
    const main = doc.createElement('main'), title = doc.createElement('h1'), details = doc.createElement('p');
    const download = doc.createElement('a');
    doc.title = title.textContent = filename;
    details.textContent = fileSize(size ?? bytes.size);
    const urls = tab.URL;
    const url = urls.createObjectURL(bytes.slice(0, bytes.size, 'application/octet-stream'));
    let picture;
    if (result.picture) {
      picture = doc.createElement('img');
      picture.className = 'attachment-file-picture';
      picture.alt = filename;
      picture.src = urls.createObjectURL(bytes);
    }
    releaseDownload = () => {
      // A closed tab has already released the URLs it created.
      if (!tab.closed && download.href === url) {
        urls.revokeObjectURL(url);
        download.removeAttribute('href');
        // The picture stays, as a PDF's tab does: its URL belongs to this tab and goes when the tab closes.
        download.textContent = picture ? 'To download, open this file again' : 'File no longer available';
      }
      downloads?.delete(releaseDownload);
    };
    download.href = url;
    downloads?.add(releaseDownload);
    tab.addEventListener('pagehide', releaseDownload, { once: true });
    download.download = filename;
    download.textContent = 'Download';
    main.className = 'attachment-file-page';
    main.toggleAttribute('data-picture', Boolean(picture));
    main.append(...(picture ? [picture] : []), title, details, download);
    // A new tab has no width of its own, so a phone would draw it at desktop scale.
    const viewport = doc.createElement('meta');
    viewport.name = 'viewport';
    viewport.content = 'width=device-width, initial-scale=1';
    doc.head.append(viewport);
    const styles = doc.createElement('link');
    styles.rel = 'stylesheet';
    styles.href = new URL('/aim.css', control.ownerDocument.location.href).href;
    doc.head.append(styles);
    doc.body.replaceChildren(main);
    notice('');
  } catch (error) {
    releaseDownload?.();
    tab?.close();
    if (current()) notice(error);
  } finally {
    control.removeAttribute('aria-busy');
  }
}
