import { NOT_TAKEN, notTaken } from './api.mjs';
import { linkNode } from './links.mjs';

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const fileKey = item => JSON.stringify([item.source_ref.id, item.media_id]);
const available = item => Boolean(item?.media_id && item.source_ref?.kind === 'message');
const hitSize = 44;
const halfHitSize = hitSize / 2;
const decisionWords = { keep: 'kept', drop: 'dropped', remove: 'removed' };
const highlightTimers = new WeakMap();

export function wikiPictureRowKey(words) {
  return [...words.trim().replace(/\s+/gu, ' ').toLowerCase()].map(letter =>
    letter === 'ı' ? letter : letter.toUpperCase().toLowerCase()).join('').normalize('NFC');
}

const hitStart = (position, span) => Math.max(0, Math.min(position - halfHitSize, span - hitSize));

export function nearestWikiPicturePin(pins, box, x, y) {
  let nearest, smallest = Infinity;
  for (const pin of pins) {
    const pinX = box.width * pin.x / 100;
    const pinY = box.height * pin.y / 100;
    const startX = hitStart(pinX, box.width) + box.left;
    const startY = hitStart(pinY, box.height) + box.top;
    if (x < startX || x > startX + hitSize || y < startY || y > startY + hitSize) continue;
    const radius = pin.main ? 16 : 11.5;
    const centreX = Math.max(radius, Math.min(pinX, box.width - radius)) + box.left;
    const centreY = Math.max(radius, Math.min(pinY, box.height - radius)) + box.top;
    const distance = (x - centreX) ** 2 + (y - centreY) ** 2;
    if (distance < smallest) {
      nearest = pin;
      smallest = distance;
    }
  }
  return nearest;
}

export function findWikiPictureRow(host, words) {
  const key = wikiPictureRowKey(words);
  return [...(host?.querySelectorAll('[data-wiki-picture-row]') ?? [])].find(node =>
    node.getClientRects().length && wikiPictureRowKey(node.dataset.wikiPictureRow) === key);
}

export function markWikiPictureDestination(node) {
  node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (!node.matches('button, a, [tabindex]')) node.tabIndex = -1;
  node.focus({ preventScroll: true });
  clearTimeout(highlightTimers.get(node));
  node.classList.add('wiki-picture-target');
  highlightTimers.set(node, setTimeout(() => {
    node.classList.remove('wiki-picture-target');
    highlightTimers.delete(node);
  }, 2000));
}

export class WikiPicture {
  constructor(frame, { current, fallback, refresh, visit }) {
    Object.assign(this, { frame, current, fallback, refresh, visit });
    this.doc = frame.doc;
    this.files = new Map();
    this.pageLabels = new Map();
    this.labelReads = new AbortController();
    this.root = frame.node('div', 'wiki-picture');
    this.accepted = frame.node('div');
    this.offer = frame.node('div');
    this.notice = frame.node('div', 'wiki-picture-notice');
    this.status = frame.node('span');
    this.status.setAttribute('role', 'status');
    this.undo = frame.button('Undo', () => this.change('undo'));
    this.retry = frame.button('Retry', () => this.run());
    this.remove = frame.button('Remove', () => this.change('remove'));
    this.notice.append(this.status, this.undo, this.retry);
    this.root.append(this.accepted, this.offer, this.notice);
    this.accepted.hidden = this.offer.hidden = this.root.hidden = this.undo.hidden = this.retry.hidden = true;
    if (frame.proposals) {
      const binding = frame.proposals.envelope({ expected: {} });
      this.scope = [binding.instance_id, binding.expected.authority, frame.wiki.id, 'wiki-picture'];
    }
  }

  node(...args) { return this.frame.node(...args); }

  get pending() { return this.frame.proposals?.pendingActions; }

  async update(result, pageId, current = this.current) {
    const picture = available(result.picture) ? result.picture : null;
    const person = this.frame.writing?.bootstrap.actor_kind === 'human' && this.pending;
    const writable = Boolean(person && Number.isSafeInteger(result.picture_revision) && pageId);
    const offer = writable && available(result.picture_offer) ? result.picture_offer : null;
    const revision = result.picture_revision;
    const undo = writable && result.can_undo_picture === true;
    const signature = JSON.stringify([pageId, picture, offer, revision, writable, undo]);
    if (signature === this.signature) {
      for (const button of this.root.querySelectorAll('[data-wiki-pin-page]')) this.labelPinPage(button);
      return;
    }
    if ((!this.root.hidden || picture || offer || undo) &&
        !await this.frame.canPaintWikiList(this.root, current)) return;
    if (!current() || !this.current()) return;
    if (this.pageId !== pageId) {
      this.pageId = pageId;
      this.pendingKey = this.scope && JSON.stringify([...this.scope, pageId]);
      this.status.textContent = '';
      this.noticeRevision = null;
      this.observed = null;
    }
    this.signature = signature;
    this.revision = revision;
    this.canUndo = undo;
    this.writable = writable;
    const displayed = new Set([picture, offer].filter(Boolean).map(fileKey));
    this.paintAccepted(picture);
    this.paintOffer(offer, Boolean(picture));
    const removeLabel = 'Remove this ' + (picture?.noun ?? 'picture') + (offer ? ' and the suggestion' : '');
    if (this.remove.textContent !== removeLabel) this.remove.textContent = removeLabel;
    if (this.preview) {
      const { opener, stage } = this.preview;
      if (!opener.isConnected) this.closePreview();
      else {
        const entry = opener.parentElement.picture;
        if (JSON.stringify(stage.picture) !== JSON.stringify(entry)) this.paintStage(stage, entry, { modal: true });
      }
    }
    this.pruneFiles(displayed);
    if (this.noticeRevision != null && (revision == null || revision > this.noticeRevision)) {
      this.status.textContent = '';
      this.noticeRevision = null;
    }
    this.paintActions();
    this.observe();
  }

  paintAccepted(item) {
    const signature = JSON.stringify([item, this.writable]);
    if (signature === this.acceptedSignature) return;
    this.acceptedSignature = signature;
    this.acceptedItem = item;
    this.accepted.hidden = !item;
    if (!item) { this.accepted.replaceChildren(); return; }
    this.paintFigure(this.accepted, item);
  }

  paintOffer(item, newer) {
    const signature = JSON.stringify([item, newer]);
    if (signature === this.offerSignature) return;
    this.offerSignature = signature;
    this.offerItem = item;
    this.offer.hidden = !item;
    if (!item) { this.offer.replaceChildren(); return; }
    this.offer.className = 'wiki-picture-offer';
    this.offer.toggleAttribute('data-newer', newer);
    this.paintFigure(this.offer, item, newer);
    const keeper = this.frame.wiki.keeper;
    const agent = keeper?.id === item.by ? keeper.name : this.frame.card.actorName(item.by);
    const line = this.node('div', 'wiki-picture-review');
    const summary = this.node('div', 'wiki-picture-words');
    const detail = this.node('p', '', newer ? 'replaces the one above' : 'It shows on the page once someone keeps it.');
    if (newer && item.at_ms != null) detail.prepend(this.time(item.at_ms), ' · ');
    summary.append(this.node('p', 'wiki-picture-title',
      agent + (newer ? ' suggests a newer ' : ' suggests this ') + item.noun), detail);
    const actions = this.node('div', 'wiki-picture-actions');
    this.drop = this.frame.button('Drop', () => this.change('drop'));
    this.keep = this.frame.button('Keep', () => this.change('keep'));
    actions.append(this.drop, this.keep);
    line.append(summary, actions);
    if (newer) this.offer.append(line);
    else this.offer.prepend(line);
  }

  time(ms) {
    const time = this.node('time', '', date.format(ms));
    time.dateTime = new Date(ms).toISOString();
    return time;
  }

  paintFigure(host, item, thumbnail = false) {
    const key = fileKey(item);
    const shown = host.querySelector(':scope > figure');
    const figure = shown?.dataset.pictureFile === key ? shown : this.node('figure');
    figure.dataset.pictureFile = key;
    figure.className = 'wiki-picture-figure';
    const stage = figure.firstElementChild ?? this.node('div', 'wiki-picture-stage');
    stage.toggleAttribute('data-removable', this.writable && host === this.accepted);
    this.paintStage(stage, item, { thumbnail });
    const caption = this.node('figcaption', 'wiki-picture-caption');
    for (const { colour, words } of thumbnail ? [] : item.legend ?? []) {
      const label = this.node('span', 'wiki-picture-legend', words);
      const swatch = this.node('span', 'wiki-picture-swatch');
      swatch.style.backgroundColor = colour;
      label.prepend(swatch);
      caption.append(label);
    }
    if (!thumbnail && item.source) {
      const { name, date_ms, url } = item.source;
      const source = this.node('span', 'wiki-picture-source', name);
      if (date_ms != null) source.append(' · ', this.time(date_ms));
      if (url) {
        const link = linkNode(this.doc, 'Open the ' + item.noun + ' ↗', { href: url });
        link.classList.add('wiki-picture-source-link');
        source.append(' ', link);
      }
      caption.append(source);
    }
    if (!stage.parentElement) figure.append(stage, caption);
    else figure.lastElementChild.replaceWith(caption);
    if (figure.parentElement !== host) host.replaceChildren(figure);
    else for (const node of [...host.children]) if (node !== figure) node.remove();
  }

  paintStage(stage, item, { thumbnail = false, modal = false } = {}) {
    const key = fileKey(item);
    const img = stage.querySelector('img') ?? this.node('img');
    img.alt = item.alt;
    if (!img.parentElement) stage.prepend(img);
    this.attachImage(key, item, img);
    for (const pin of stage.querySelectorAll('.wiki-picture-pin, .wiki-picture-pin-number')) pin.remove();
    if (!thumbnail) {
      const pins = item.pins ?? [];
      for (const pin of pins) {
        const button = this.frame.button('', event => {
          const hit = event.detail ? nearestWikiPicturePin(pins, stage.getBoundingClientRect(), event.clientX, event.clientY) : pin;
          if (!hit) return;
          if (modal) this.closePreview();
          void this.navigate(hit.target);
        }, 'wiki-picture-pin');
        button.type = 'button';
        button.style.setProperty('--pin-x', pin.x + '%');
        button.style.setProperty('--pin-y', pin.y + '%');
        const text = this.node('span', 'wiki-picture-pin-number');
        text.append(this.node('span', '', pin.number));
        text.style.setProperty('--pin-x', pin.x + '%');
        text.style.setProperty('--pin-y', pin.y + '%');
        text.toggleAttribute('data-main', pin.main);
        text.setAttribute('aria-hidden', 'true');
        button.dataset.number = pin.number;
        if (pin.target.page_id) {
          button.dataset.wikiPinPage = pin.target.page_id;
          this.labelPinPage(button);
        } else button.setAttribute('aria-label', pin.number + ', ' + pin.target.row);
        stage.append(button, text);
      }
    }
    let opener = stage.querySelector('.wiki-picture-open');
    if (!modal) {
      opener ??= this.frame.button('', () => this.openPreview(stage, opener), 'wiki-picture-open');
      opener.type = 'button';
      const label = 'Open the ' + item.noun + ' full size';
      opener.setAttribute('aria-label', label);
      opener.dataset.label = label;
      stage.append(opener);
    }
    stage.picture = item;
  }

  labelPinPage(button) {
    const id = button.dataset.wikiPinPage;
    const apply = name => button.setAttribute('aria-label', button.dataset.number + ', ' + name);
    const known = this.frame.contents.get(id)?.name ??
      (id === this.pageId ? this.frame.page?.name ?? this.frame.wiki.name : null);
    if (known) { apply(known); return; }
    apply('Wiki page');
    const signal = this.labelReads.signal;
    const current = () => this.current() && !signal.aborted;
    if (!this.pageLabels.has(id)) {
      const read = this.frame.view('knowledge_wiki_sections',
        { wiki_id: this.frame.wiki.id, page_id: id, limit: 1 }, signal, current)
        .then(answer => answer.page?.id === id ? answer.page.name : null)
        .catch(() => {
          this.pageLabels.delete(id);
          return null;
        });
      this.pageLabels.set(id, read);
    }
    void this.pageLabels.get(id).then(name => {
      if (name && current() && this.root.contains(button)) apply(this.frame.contents.get(id)?.name ?? name);
    });
  }

  attachImage(key, item, image) {
    let file = this.files.get(key);
    if (!file) {
      file = { controller: new AbortController(), images: new Set(), item };
      this.files.set(key, file);
      void this.loadFile(file);
    }
    file.images.add(image);
    if (file.url && image.src !== file.url) image.src = file.url;
    if (file.failed) this.imageError(file, image);
  }

  async loadFile(file) {
    const { writing } = this.frame;
    if (!writing) return;
    const signal = file.controller.signal;
    const current = () => this.current() && !signal.aborted;
    file.failed = false;
    const { source_ref, media_id, content_type } = file.item;
    try {
      const source = await this.frame.view('source', { source_ref }, signal, current);
      const attachment = source.attachments?.find(entry =>
        entry.id === media_id && entry.content_type === content_type && entry.inline && !entry.removal);
      if (!current()) return;
      if (!attachment || source.source_ref?.id !== source_ref.id) throw Error('Picture unavailable.');
      const { blob } = await writing.api.media(writing.bootstrap.instance_id, attachment, source_ref, { signal });
      if (!await this.frame.canPaintWikiList(this.root, current)) return;
      file.url = URL.createObjectURL(blob);
      for (const image of file.images) {
        image.parentElement?.querySelector('.wiki-picture-retry-image')?.remove();
        image.src = file.url;
        const figure = image.closest('figure');
        if (figure && this.accepted.contains(figure) && this.doc.activeElement === figure) this.focusDestination();
      }
    } catch {
      if (!await this.frame.canPaintWikiList(this.root, current)) return;
      file.failed = true;
      for (const image of file.images) this.imageError(file, image);
    }
  }

  imageError(file, image) {
    const stage = image.parentElement;
    if (!stage || stage.querySelector('.wiki-picture-retry-image')) return;
    const retry = this.frame.button('Retry loading ' + file.item.noun, () => {
      if (!file.failed) return;
      void this.loadFile(file);
    }, 'wiki-control wiki-picture-retry-image');
    stage.append(retry);
  }

  pruneFiles(displayed) {
    for (const [key, file] of this.files) {
      for (const image of file.images) if (!this.root.contains(image)) file.images.delete(image);
      if (displayed.has(key)) continue;
      file.controller.abort();
      if (file.url) URL.revokeObjectURL(file.url);
      this.files.delete(key);
    }
  }

  openPreview(stage, opener) {
    if (!this.current() || this.preview) return;
    const item = stage.picture;
    const dialog = this.node('dialog', 'wiki-picture-preview');
    dialog.setAttribute('aria-label', item.alt);
    const full = this.node('div', 'wiki-picture-stage');
    const close = this.frame.button('Close', () => this.closePreview());
    const actions = this.node('div', 'wiki-picture-preview-actions');
    // Removing is rare, so it waits here and the page stays quiet.
    if (this.writable && this.accepted.contains(stage)) actions.append(this.remove);
    actions.append(close);
    dialog.append(actions, full);
    this.root.append(dialog);
    this.preview = { key: fileKey(item), dialog, opener, stage: full };
    this.paintStage(full, item, { modal: true });
    this.paintActions();
    dialog.addEventListener('close', () => this.closePreview());
    dialog.showModal();
    close.focus();
  }

  closePreview() {
    const preview = this.preview;
    if (!preview) return;
    this.preview = null;
    const image = preview.stage.querySelector('img');
    this.files.get(preview.key)?.images.delete(image);
    preview.dialog.close();
    preview.dialog.remove();
    if (preview.opener.isConnected) preview.opener.focus({ preventScroll: true });
  }

  async navigate(target) {
    this.status.textContent = '';
    try {
      if (await this.visit(target)) return;
    } catch {
      // The target may have been removed or become unreadable since the last read.
    }
    if (this.current()) {
      this.status.textContent = 'Couldn’t open this pin’s destination.';
      this.paintActions();
    }
  }

  focusDestination() {
    const button = this.accepted.querySelector('.wiki-picture-open');
    const figure = this.accepted.querySelector('figure');
    if (figure) figure.tabIndex = -1;
    const destination = button?.getClientRects().length ? button : figure ?? this.fallback();
    destination?.focus({ preventScroll: true });
  }

  change(action) {
    if (!this.current() || !this.writable || this.pending.has(this.pendingKey)) return;
    const command = this.frame.proposals.envelope({
      operation_id: this.doc.defaultView.crypto.randomUUID(), kind: 'knowledge.page_picture_' +
        (action === 'keep' || action === 'drop' ? 'decide' : action),
      target: { wiki_id: this.frame.wiki.id, page_id: this.pageId },
      args: action === 'keep' || action === 'drop' ? { decision: action } : {},
      expected: { picture_revision: this.revision },
    });
    const noun = (action === 'remove' ? this.acceptedItem : this.offerItem)?.noun ?? 'picture';
    this.pending.set(this.pendingKey, {
      action, command, noun: noun[0].toUpperCase() + noun.slice(1),
      removesOffer: action === 'remove' && Boolean(this.offerItem),
    });
    this.run();
  }

  run() {
    const key = this.pendingKey;
    const attempt = this.pending?.get(key);
    if (!this.current() || !attempt || attempt.promise) return;
    attempt.promise = this.send(attempt);
    this.observe();
  }

  async send({ command }) {
    let receipt, error;
    try { receipt = await this.frame.proposals.send(command); }
    catch (failure) { error = failure; }
    if (receipt && (receipt.instance_id !== command.instance_id || receipt.kind !== command.kind ||
        receipt.operation_id !== command.operation_id)) receipt = null;
    if (receipt?.status === 'committed' && receipt.recorded === true &&
        Number.isSafeInteger(receipt.result?.picture_revision) &&
        receipt.result.page_id === command.target.page_id) {
      return { revision: receipt.result.picture_revision };
    }
    if (receipt && !['rejected', 'retryable'].includes(receipt.status)) receipt = null;
    const outcome = notTaken({ error, receipt });
    return {
      retry: ['unconfirmed', 'unreached', 'restarted', 'busy'].includes(outcome.kind),
      message: (outcome.why || NOT_TAKEN[outcome.kind] || 'Picture change could not be confirmed') + '.',
    };
  }

  paintActions() {
    const attempt = this.pending?.get(this.pendingKey);
    for (const button of [this.keep, this.drop, this.remove, this.undo]) if (button) button.disabled = Boolean(attempt);
    this.remove.hidden = !this.writable || !this.preview || !this.accepted.contains(this.preview.opener);
    this.undo.hidden = !this.canUndo || Boolean(attempt);
    this.retry.hidden = !attempt || Boolean(attempt.promise);
    this.root.hidden = this.accepted.hidden && this.offer.hidden && this.undo.hidden &&
      this.retry.hidden && !this.status.textContent;
  }

  async observe() {
    const key = this.pendingKey;
    const attempt = this.pending?.get(key);
    const promise = attempt?.promise;
    if (attempt && !promise) this.status.textContent = 'Picture change unconfirmed. Retry the same action.';
    if (!promise || promise === this.observed) { this.paintActions(); return; }
    this.observed = promise;
    attempt.observer = this;
    const before = this.doc.activeElement;
    this.status.textContent = 'Saving picture change…';
    this.paintActions();
    const result = await promise;
    const current = () => this.current() && this.pendingKey === key && this.observed === promise;
    try {
      if (!current()) return;
      // The result and any Retry are on the page beneath the viewer.
      if (attempt.action === 'remove') this.closePreview();
      if (result.revision == null) {
        this.status.textContent = result.message;
        if (!result.retry) await this.refresh().catch(() => {});
        return;
      }
      this.noticeRevision = result.revision;
      const words = attempt.action === 'undo' ? 'Picture decision undone.' : attempt.removesOffer
        ? attempt.noun + ' and suggestion removed.' : attempt.noun + ' ' + decisionWords[attempt.action] + '.';
      this.status.textContent = words;
      try { await this.refresh(); }
      catch {
        if (current()) this.status.textContent = words + ' The picture couldn’t be read again.';
      }
      if (current() && (this.doc.activeElement === before || this.doc.activeElement === this.doc.body)) {
        this.focusDestination();
      }
    } finally {
      if (attempt.observer === this) {
        attempt.promise = null;
        if (!result.retry) this.pending.delete(key);
      }
      if (current()) this.paintActions();
    }
  }

  dispose() {
    this.labelReads.abort();
    this.closePreview();
    this.pruneFiles(new Set());
  }
}
