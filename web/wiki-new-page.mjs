import { imageLine } from './deck.mjs';
import { listenForFileDrop } from './file-picker.mjs';
import { notebookStore } from './notebook-writing.mjs';
import { openWikiDraft, closeWikiDraft, sendWikiDraft } from './wiki-draft-requests.mjs';
import { imageTypes } from './upload-state.mjs';
import { fileDigest } from './uploads.mjs';
import { namedPastedImage, pasteImages } from './writing-helpers.mjs';
import { routeHref } from './topic-navigation.mjs';
import { offerWikiDraftUndo } from './wiki-draft-undo.mjs';
import { wikiInitials, wikiPersonTitle } from './wiki-page-name.mjs';
import { wikiReceipt } from './wiki-receipt.mjs';

const basicKinds = ['Person', 'Pet', 'Place', 'Thing', 'Project', 'Organization', 'Money'];
const clean = words => words.trim().replace(/\s+/gu, ' ');
const kindRules = [
  [wikiPersonTitle, 'Person'],
  [/\b(?:dental|clinic|bank|insurance|school|builders|inc|llc|company|hospital)\b/iu, 'Organization'],
  [/\b(?:house|lane|street|cabin|cottage|apartment)\b/iu, 'Place'],
  [/\b(?:car|subaru|honda|toyota|bike|boat)\b/iu, 'Thing'],
  [/\b(?:remodel|project|renovation|trip)\b/iu, 'Project'],
  [/\b(?:dog|cat|puppy|kitten)\b/iu, 'Pet'],
  [/^\p{Lu}[\p{L}\p{M}'’-]* \p{Lu}[\p{L}\p{M}'’-]*$/u, 'Person'],
];
const suggestKind = name => kindRules.find(([pattern]) => pattern.test(name))?.[1] ?? null;
const initials = words => wikiInitials(words) || '＋';
const styles = new WeakMap();

export function loadWikiNewPageStyle(doc) {
  if (styles.has(doc)) return styles.get(doc);
  const link = Object.assign(doc.createElement('link'), {
    rel: 'stylesheet', href: new URL('./wiki-new-page.css', import.meta.url).href,
  });
  const ready = new Promise((resolve, reject) => {
    link.onload = resolve;
    link.onerror = () => {
      link.remove();
      styles.delete(doc);
      reject(Error('Couldn’t load the New page sheet.'));
    };
  });
  styles.set(doc, ready);
  doc.head.append(link);
  return ready;
}

export class WikiNewPage {
  constructor({ host, opener, fallbackOpener, wiki, keeperName, workspaceId, read, envelope, api, bootstrap, made, openExisting, reopen, closed, current = () => true }) {
    Object.assign(this, { host, opener, fallbackOpener, wiki, workspaceId, read, envelope, api, bootstrap, made, openExisting, reopen, closed, current });
    this.doc = host.ownerDocument;
    this.abort = new AbortController();
    this.images = [];
    this.removedImages = new Set();
    this.kind = null;
    const { authority_id, authority_epoch } = bootstrap.authority;
    this.authority = { authority_id, authority_epoch };
    this.savedAuthority = this.authority;
    this.binding = {
      instance_id: bootstrap.instance_id, actor_id: bootstrap.actor,
      kind: 'wiki-page-create', wiki_id: wiki.id,
    };
    this.writes = Promise.resolve();

    const dialog = this.dialog = this.node('dialog', 'wiki-new-page');
    const form = this.form = this.node('form', 'wiki-new-form');
    const body = this.node('div', 'wiki-new-body');
    const title = this.node('h2', 'wiki-new-title', 'New page');
    title.id = 'wiki-new-page-title';
    dialog.setAttribute('aria-labelledby', title.id);
    this.name = this.field('input', 'wiki-new-page-name', 'Name', body);
    this.name.autofocus = true;
    this.name.required = true;
    this.name.addEventListener('input', () => this.nameChanged());
    this.duplicates = this.node('div', 'wiki-new-duplicates');
    this.duplicates.setAttribute('aria-live', 'polite');

    this.kinds = this.node('div', 'wiki-new-kinds');
    this.kinds.setAttribute('role', 'group');
    const kindLabel = this.node('p', 'wiki-new-label', 'Kind');
    kindLabel.id = 'wiki-new-kind-label';
    this.kinds.setAttribute('aria-labelledby', kindLabel.id);
    this.used = this.node('div', 'wiki-new-used');
    this.used.hidden = true;
    this.other = this.field('input', 'wiki-new-other-kind', 'Other kind', this.used);
    this.other.addEventListener('input', () => {
      this.paintCreate();
      this.scheduleSave();
    });
    this.otherHint = this.node('p', 'wiki-new-help', 'New kinds become chips for everyone in this outcome.');
    this.used.append(this.otherHint);
    this.paintKinds();

    const composer = this.node('div', 'composer wiki-new-composer');
    this.instructions = this.field('textarea', 'wiki-new-instructions', 'Start with', composer);
    this.instructions.addEventListener('input', () => this.scheduleSave());
    this.form.addEventListener('change', () => this.scheduleSave());
    this.previews = this.node('div', 'wiki-new-previews');
    this.setKeeperName(keeperName);
    const pickImages = this.imagePicker(false);
    this.addPictures = this.button('＋', () => pickImages.click());
    this.addPictures.setAttribute('aria-label', 'Add pictures to instructions');
    const composerTools = this.node('div', 'wiki-new-composer-tools');
    composerTools.append(this.addPictures, pickImages, this.node('span', 'wiki-new-help', 'Paste or drop anywhere on this sheet'));
    composer.append(this.previews, composerTools);
    const noteHint = this.node('p', 'wiki-new-help', 'Leave empty for a blank page with just Notes');

    const photoArea = this.node('div', 'wiki-new-photo');
    const pick = this.imagePicker(true);
    this.photo = this.button('＋', () => pick.click());
    this.photo.className = 'wiki-new-photo-circle';
    this.photo.setAttribute('aria-label', 'Add photo');
    this.addPhoto = this.button('Add photo', () => pick.click());
    photoArea.append(this.photo, this.addPhoto, pick,
      this.node('span', 'wiki-new-help', 'Paste or drop a picture on the circle'));

    const visibility = this.node('p', 'wiki-new-help wiki-new-access');
    this.visibility = this.node('span', '', 'Visible to everyone in this outcome');
    const settings = this.node('a', '', '(change in topic settings)');
    settings.href = routeHref({ kind: 'topic', id: wiki.topic_id, act: 'topic-settings' });
    visibility.append(this.visibility, ' ', settings);
    this.status = this.node('p', 'wiki-new-status');
    this.status.setAttribute('role', 'status');
    const footer = this.node('footer', 'wiki-new-actions');
    this.cancel = this.button('Cancel', () => this.dismiss());
    this.setAside = this.button('Set aside saved Create', () => this.parkCreate());
    this.create = this.node('button', 'wiki-new-create', 'Create page');
    this.create.type = 'submit';
    this.create.setAttribute('aria-keyshortcuts', 'Meta+Enter Control+Enter');
    this.shortcut = this.node('kbd', '', '⌘↵');
    this.shortcut.setAttribute('aria-hidden', 'true');
    footer.append(this.cancel, this.setAside, this.create);

    body.prepend(title);
    body.append(this.duplicates, kindLabel, this.kinds, this.used, composer, noteHint,
      this.node('p', 'wiki-new-label', 'Picture'), photoArea, visibility, this.status);
    form.append(body, footer);
    dialog.append(form);
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      if (this.parked && !this.pending) {
        this.dispose();
        this.focusOpener();
      } else {
        this.dismiss();
      }
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      void this.submit();
    });
    dialog.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.isComposing || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      if (!this.create.disabled) form.requestSubmit(this.create);
    });
    dialog.addEventListener('paste', event =>
      pasteImages(event, files => this.addImages(files, this.photo.contains(event.target))));
    listenForFileDrop(this.photo, () => !this.busy && !this.pending && !this.parked, files => this.addImages(files, true));
    this.photo.addEventListener('drop', event => event.stopPropagation());
    listenForFileDrop(dialog, () => !this.busy && !this.pending && !this.parked, files => this.addImages(files, false));
    this.paintImages();
    this.paintCreate();
  }

  active() { return !this.abort.signal.aborted && !this.api.signedOut && this.current(); }

  node(tag, classes = '', words = '') {
    const node = this.doc.createElement(tag);
    node.className = classes;
    node.textContent = words;
    return node;
  }

  button(words, act) {
    return Object.assign(this.node('button', 'wiki-control', words), { type: 'button', onclick: act });
  }

  field(tag, id, words, host) {
    const label = this.node('label', 'wiki-new-label', words);
    const field = this.node(tag);
    field.id = id;
    label.htmlFor = id;
    host.append(label, field);
    return field;
  }

  async show(initialName = '') {
    const store = await openWikiDraft(this.binding, this.doc.defaultView);
    if (!this.active()) { await store.close(); return; }
    this.store = store;
    const saved = await store.get();
    if (!this.active()) return;
    this.restore(saved);
    if (!saved && initialName) {
      this.name.value = initialName;
      this.nameChanged();
    }
    this.host.append(this.dialog);
    this.dialog.showModal();
    (this.pending ? this.create : this.name).focus();
    void this.loadDetails().catch(error => {
      if (this.active()) this.status.textContent = error.message;
    });
  }

  async loadDetails() {
    const args = { workspace_id: this.workspaceId }, signal = this.abort.signal;
    const current = () => this.active();
    const loads = await Promise.allSettled([
      this.read('knowledge_page_kinds', args, signal, current),
      this.read('workspace', args, signal, current),
      this.read('workspace_members', { ...args, limit: 6 }, signal, current),
    ]);
    if (!current()) return;
    const [kinds, workspace, members] = loads.map(result => result.status === 'fulfilled' ? result.value : null);
    this.usedKinds = kinds?.items ?? [];
    this.paintKinds();
    this.paintCreate();
    const title = workspace?.workspace?.title;
    const names = members?.items?.filter(person => person.enabled).map(person => person.name);
    this.visibility.textContent = 'Visible to everyone in ' + (title || 'this outcome') +
      (names?.length ? ' (' + names.join(', ') + (members.next_cursor ? ', …' : '') + ')' : '');
    this.otherHint.textContent = 'New kinds become chips for everyone in ' + (title || 'this outcome') + '.';
  }

  imagePicker(photo) {
    const pick = this.node('input');
    pick.type = 'file';
    pick.accept = [...imageTypes].join(',');
    pick.multiple = !photo;
    pick.hidden = true;
    pick.onchange = () => {
      this.addImages([...pick.files], photo);
      pick.value = '';
    };
    return pick;
  }

  paintKinds() {
    const builtIn = [...basicKinds.map(kind => kind.toLowerCase()), 'other'];
    const used = (this.usedKinds ?? []).filter(kind => !builtIn.includes(kind.toLowerCase()));
    const make = kind => {
      const selected = !this.custom && kind.toLowerCase() === this.kind?.toLowerCase();
      const button = this.button(kind, () => {
        if (this.busy || this.pending || this.parked) return;
        this.kind = kind;
        this.picked = true;
        this.custom = false;
        this.used.hidden = true;
        this.paintKinds();
        this.paintCreate();
        this.scheduleSave();
        const next = [...this.kinds.querySelectorAll('button')].find(choice => choice.dataset.kind === kind);
        next?.focus();
      });
      button.dataset.kind = kind;
      button.setAttribute('aria-pressed', String(selected));
      if (selected && !this.picked) button.append(this.node('span', 'wiki-new-suggested', 'suggested'));
      return button;
    };
    this.kinds.replaceChildren(...basicKinds.map(make));
    const usedRow = this.node('div', 'wiki-new-used-kinds');
    if (used.length) usedRow.append(this.node('span', 'wiki-new-help', 'Used here:'), ...used.map(make));
    const other = this.otherChoice = this.button('Other…', () => {
      if (this.busy || this.pending || this.parked) return;
      this.picked = this.custom = !this.custom;
      this.used.hidden = !this.custom;
      if (!this.custom) this.kind = suggestKind(clean(this.name.value));
      this.paintKinds();
      this.paintCreate();
      this.scheduleSave();
      (this.custom ? this.other : this.otherChoice).focus();
    });
    other.setAttribute('aria-expanded', String(Boolean(this.custom)));
    other.setAttribute('aria-pressed', String(Boolean(this.custom)));
    usedRow.append(other);
    this.kinds.append(usedRow);
  }

  nameChanged() {
    const name = clean(this.name.value);
    if (!this.picked) {
      this.kind = suggestKind(name);
      this.paintKinds();
    }
    if (!this.photoEntry) this.photo.textContent = initials(name);
    this.allowDuplicate = false;
    this.lookup?.abort();
    clearTimeout(this.timer);
    this.dupes = null;
    this.duplicateChoice = null;
    this.duplicates.textContent = '';
    if (name) {
      this.duplicates.textContent = 'Checking for a matching page…';
      this.timer = setTimeout(() => this.findDuplicates(name), 200);
    }
    this.paintCreate();
    this.scheduleSave();
  }

  async findDuplicates(name) {
    const controller = this.lookup = new AbortController();
    const current = () => !controller.signal.aborted && !this.abort.signal.aborted && clean(this.name.value) === name;
    try {
      const result = await this.read('knowledge_page_duplicates',
        { workspace_id: this.workspaceId, wiki_id: this.wiki.id, name, prefix: true }, controller.signal, current);
      if (!current()) return;
      this.dupes = result.pages;
      const first = result.pages[0];
      if (first) {
        const open = this.button('Open ›', () => {
          if (this.busy || this.pending || this.parked) return;
          void this.dismiss(() => this.openExisting(first));
        });
        const allow = this.duplicateChoice = this.button('', () => {
          if (this.busy || this.pending || this.parked) return;
          this.allowDuplicate = !this.allowDuplicate;
          this.paintCreate();
          this.scheduleSave();
        });
        const actions = first.wiki_id || first.notes_page_id ? [' · ', open, ' ', allow] : [' · ', allow];
        this.duplicates.replaceChildren(this.node('span', '', first.name + ' already has a page'), ...actions);
      } else {
        const hits = result.facts.length;
        this.duplicates.textContent = hits ? name + ' already mentioned in ' +
          (result.partial ? 'at least ' : '') + hits + (hits === 1 ? ' fact' : ' facts') + ' · no page yet' : '';
      }
    } catch (error) {
      if (current()) this.duplicates.replaceChildren(this.node('span', '', error.message + ' '),
        this.button('Check again', () => this.findDuplicates(name)));
    } finally {
      if (current()) this.paintCreate();
    }
  }

  get awaitingReceipt() {
    return this.pending || this.images.some(image => image.begin && !image.published);
  }

  paintCreate() {
    const locked = this.busy || this.pending || this.parked;
    this.name.readOnly = this.instructions.readOnly = this.other.readOnly = Boolean(locked);
    this.photo.disabled = this.addPhoto.disabled = this.addPictures.disabled = Boolean(locked);
    for (const choice of this.kinds.querySelectorAll('button')) choice.disabled = Boolean(locked);
    if (this.duplicateChoice) {
      this.duplicateChoice.disabled = Boolean(locked);
      this.duplicateChoice.textContent = this.allowDuplicate ? '✓ Making another' : 'Make another anyway';
      this.duplicateChoice.setAttribute('aria-pressed', String(this.allowDuplicate));
    }
    this.cancel.textContent = this.awaitingReceipt || this.busy ? 'Close' : this.parked ? 'Discard saved draft' : 'Cancel';
    this.setAside.hidden = !this.unresolved;
    this.setAside.disabled = this.busy;
    this.create.disabled = Boolean(this.busy || (!this.pending && (!clean(this.name.value) ||
      this.parked || (this.custom && !clean(this.other.value)) || !this.dupes || (this.dupes.length && !this.allowDuplicate))));
    const label = this.pending && !this.busy ? 'Check Create page' : 'Create page';
    this.create.replaceChildren(label, this.shortcut);
  }

  restore(saved) {
    if (!saved) return;
    const { authority, pending, name, instructions, kind, picked, custom, other, images, photoId, allowDuplicate } = saved;
    if (saved.v !== 1 || ![name, instructions, other].every(value => typeof value === 'string') ||
        (kind !== null && typeof kind !== 'string') ||
        typeof authority?.authority_id !== 'string' || typeof authority?.authority_epoch !== 'string' ||
        !Array.isArray(images) || images.some(image => !image.removed &&
          (!(image.bytes instanceof ArrayBuffer) || typeof image.name !== 'string' || typeof image.type !== 'string')) ||
        pending && (pending.kind !== 'knowledge.wiki_page_create' || pending.instance_id !== this.binding.instance_id ||
          pending.target?.wiki_id !== this.wiki.id || !pending.operation_id ||
          pending.expected?.authority?.authority_id !== authority.authority_id ||
          pending.expected?.authority?.authority_epoch !== authority.authority_epoch)) {
      throw Error('This saved Wiki draft could not be read safely. The saved copy is kept.');
    }
    this.parked = authority.authority_id !== this.authority.authority_id || authority.authority_epoch !== this.authority.authority_epoch;
    Object.assign(this, { kind, picked, custom, pending, savedAuthority: authority });
    this.name.value = name;
    this.instructions.value = instructions;
    this.other.value = other;
    this.used.hidden = !custom;
    this.images = images.filter(image => !image.removed).map(({ bytes, name, type, ...image }) => {
      const file = new File([bytes], name, { type });
      return { ...image, bytes, file, url: URL.createObjectURL(file) };
    });
    this.photoEntry = this.images.find(image => image.id === photoId);
    this.nameChanged();
    this.allowDuplicate = allowDuplicate === true;
    this.paintKinds();
    this.paintImages();
    this.paintCreate();
    if (this.parked) this.status.textContent = 'Theseus changed while this draft was saved. The earlier writing is kept on this device.';
    else if (pending) this.status.textContent = 'The earlier Create is saved on this device. Check it to learn whether the page was made.';
    else if (this.awaitingReceipt) this.status.textContent = 'Create page will resume the saved image upload.';
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (this.abort.signal.aborted) return Promise.reject(Error('The New page sheet is closed.'));
    const removed = [...this.removedImages];
    const images = this.images.map(image => {
      const { file, id, begin, begun, publish, published } = image;
      return { record: { id, name: file.name, type: file.type, begin, begun, publish, published }, image };
    });
    const value = { v: 1, authority: this.savedAuthority, name: this.name.value, instructions: this.instructions.value, other: this.other.value,
      kind: this.kind, picked: Boolean(this.picked), custom: Boolean(this.custom),
      allowDuplicate: Boolean(this.allowDuplicate), pending: this.pending ?? null,
      photoId: this.photoEntry?.id ?? null,
    };
    this.writes = this.writes.catch(() => {}).then(async () => {
      const kept = await Promise.all(images.map(async ({ record, image }) => ({
        ...record, bytes: image.bytes ??= await image.file.arrayBuffer(),
      })));
      const draft = { ...value, images: [...kept, ...removed.map(id => ({ id, removed: true }))] };
      await this.store.put(draft);
      for (const id of removed) this.removedImages.delete(id);
      return { ...draft, images: kept };
    });
    return this.writes;
  }

  scheduleSave() {
    if (!this.store || this.pending || this.busy || this.parked) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save().catch(error => {
      if (!this.abort.signal.aborted) this.status.textContent = error.message;
    }), 120);
  }

  addImages(files, photo) {
    if (this.busy || this.pending || this.parked) return;
    const limits = this.bootstrap.limits;
    for (const original of (photo ? files.slice(0, 1) : files)) {
      if (!original || !imageTypes.has(original.type) || !original.size) {
        this.status.textContent = 'Use a PNG, JPEG, GIF or WebP image.';
        continue;
      }
      const file = namedPastedImage(original);
      const kept = photo ? this.images.filter(image => image !== this.photoEntry) : this.images;
      if (file.size > limits.image_bytes || new TextEncoder().encode(file.name).length > limits.media_name_utf8_bytes ||
          kept.length >= limits.attachment_count ||
          kept.reduce((bytes, image) => bytes + image.file.size, file.size) > limits.attachment_bytes) {
        this.status.textContent = 'This image exceeds the attachment limits.';
        continue;
      }
      if (photo && this.photoEntry) this.removeImage(this.photoEntry);
      const image = { file, url: URL.createObjectURL(file), id: crypto.randomUUID() };
      this.images.push(image);
      if (photo) this.photoEntry = image;
      this.paintImages();
      this.scheduleSave();
    }
  }

  removeImage(image) {
    URL.revokeObjectURL(image.url);
    this.removedImages.add(image.id);
    this.images = this.images.filter(entry => entry !== image);
    if (this.photoEntry === image) this.photoEntry = null;
    this.paintImages();
    this.scheduleSave();
  }

  get screenshotCaption() { return `Screenshot · ${this.keeperName} will read its text`; }

  setKeeperName(name) {
    const keeper = name || 'the agent';
    if (this.keeperName === keeper) return;
    this.keeperName = keeper;
    this.instructions.placeholder = `Tell ${keeper} how to build it (optional): paste notes, drop a screenshot, or describe what you want on this page`;
    for (const caption of this.previews.querySelectorAll('.wiki-new-screenshot-caption')) {
      caption.textContent = this.screenshotCaption;
    }
  }

  paintImages() {
    const picture = image => Object.assign(this.node('img'), { src: image.url, alt: '' });
    this.photo.replaceChildren(this.photoEntry ? picture(this.photoEntry) : initials(this.name.value));
    this.previews.replaceChildren(...this.images.filter(image => image !== this.photoEntry).map(image => {
      const tile = this.node('div', 'wiki-new-image');
      tile.append(picture(image), this.node('span', 'wiki-new-screenshot-caption', this.screenshotCaption),
        this.button('Remove ' + image.file.name, () => {
          if (!this.busy && !this.pending && !this.parked) this.removeImage(image);
        }));
      return tile;
    }));
  }

  request(kind, target, args, expected = {}, operation_id = crypto.randomUUID()) {
    return this.envelope({ kind, target, args, expected, operation_id });
  }

  receipt(request, send = command => this.api.command(command)) {
    return sendWikiDraft(this.bootstrap, request, command => wikiReceipt(send, command), () => this.active());
  }

  async upload(image) {
    const { file, id } = image;
    if (!image.begin) {
      const target = { media_id: id }, publishId = crypto.randomUUID();
      const sha256 = await fileDigest(file);
      if (!this.active()) return;
      image.begin = this.request('media.begin', target, {
        name: file.name, content_type: file.type, size_bytes: file.size,
        sha256, publish_operation_id: publishId,
      }, { media_revision: 0 });
      image.publish = this.request('media.publish', target, {}, { media_revision: 1 }, publishId);
      await this.save();
    }
    if (!this.active()) return;
    const begun = image.begun ?? await this.receipt(image.begin);
    if (begun?.media_id !== id || begun.media_revision !== 1 || begun.state !== 'pending') {
      throw Error('The prepared image did not match the selected file.');
    }
    if (!this.active()) return;
    // Closing during publish must not repeat media.begin on the next try.
    if (!image.begun) {
      image.begun = begun;
      await this.save();
      if (!this.active()) return;
    }
    const ready = image.published ??= await this.receipt(image.publish, command => this.api.upload(command, file));
    if (!this.active()) return;
    if (ready?.media_id !== id || ready.media_revision !== 2 || ready.state !== 'ready' ||
        ready.content_type !== file.type || ready.size_bytes !== file.size || ready.sha256 !== image.begin.args.sha256) {
      throw Error('The uploaded image did not match the selected file.');
    }
    await this.save();
  }

  async submit() {
    if (this.create.disabled || !this.active()) return;
    const form = { name: clean(this.name.value), kind: this.custom ? clean(this.other.value) : this.kind ?? 'Other',
      instructions: this.instructions.value, allow_duplicate: this.allowDuplicate, photo_ref: this.photoEntry?.id ?? null };
    const images = [...this.images];
    this.busy = true;
    this.paintCreate();
    this.status.textContent = this.pending ? 'Checking Create…' : 'Creating page…';
    try {
      if (!this.pending) {
        await this.save();
        for (const image of images) {
          if (!this.active()) return;
          await this.upload(image);
        }
        if (!this.active()) return;
        const screenshots = images.filter(image => image.id !== form.photo_ref)
          .map(image => imageLine(image.file.name, image.id));
        this.pending = this.request('knowledge.wiki_page_create', { wiki_id: this.wiki.id }, {
          ...form, instructions: [form.instructions, ...screenshots].filter(Boolean).join('\n\n'),
          attachments: images.map(image => ({ id: image.id })),
        });
      }
      await this.save();
      if (!this.active()) return;
      const request = this.pending;
      let result;
      if (this.parked) {
        const answer = await this.read('operation', { operation_id: request.operation_id },
          this.abort.signal, () => this.active());
        if (!this.active()) return;
        if (answer.instance_id === request.instance_id && answer.operation_id === request.operation_id &&
            answer.status === 'unknown' && answer.recorded === false) {
          this.unresolved = answer;
          this.status.textContent = 'Theseus cannot confirm the earlier Create. Set it aside to start a new page while keeping the saved draft.';
          return;
        }
        result = await wikiReceipt(() => answer, request);
      } else {
        result = await this.receipt(request);
      }
      if (result?.wiki_id !== this.wiki.id || typeof result.page_id !== 'string' || typeof result.notes_page_id !== 'string') {
        throw Error('The created page could not be verified. Retry to check the same request.');
      }
      if (this.active()) {
        await this.store.delete();
        if (!this.active()) return;
        this.pending = null;
        this.dispose();
        void this.made(result, request.operation_id);
      }
    } catch (error) {
      if (error.recorded) {
        this.pending = null;
        this.unresolved = null;
        if (this.active()) await this.save().catch(() => {});
      }
      if (!this.active()) return;
      this.status.textContent = error.message;
      if (error.code === 'DUPLICATE_PAGE' || (error.recorded && !this.dupes)) this.nameChanged();
    } finally {
      this.busy = false;
      if (this.active()) this.paintCreate();
    }
  }

  async parkCreate() {
    if (this.busy || !this.unresolved || !this.pending || !this.active()) return;
    this.busy = true;
    this.paintCreate();
    let archive;
    try {
      archive = await notebookStore({ ...this.binding, parked_operation_id: this.pending.operation_id }, this.doc.defaultView);
      if (!this.active()) return;
      const saved = await this.store.get();
      if (!this.active()) return;
      if (saved?.pending?.operation_id !== this.pending.operation_id) throw Error('The saved Create could not be verified.');
      await archive.put({ ...saved, readback: this.unresolved });
      if (!this.active()) return;
      await this.store.delete();
      if (!this.active()) return;
      this.dispose();
      this.focusOpener();
    } catch (error) {
      if (this.active()) this.status.textContent = error.message;
    } finally {
      await archive?.close();
      this.busy = false;
      if (this.active()) this.paintCreate();
    }
  }

  // A refresh can replace the words this sheet was opened from.
  focusOpener() {
    (this.opener.isConnected ? this.opener : this.fallbackOpener)?.focus();
  }

  async dismiss(openPage) {
    if (this.abort.signal.aborted) return;
    if (!this.active()) return this.dispose();
    if (this.busy || this.awaitingReceipt) {
      this.dispose();
      this.focusOpener();
      return;
    }
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.busy = true;
    this.paintCreate();
    let draft;
    try {
      const hasEdits = this.name.value || this.instructions.value || this.other.value ||
        this.images.length || this.picked || this.allowDuplicate;
      if (hasEdits) draft = await this.save();
      else await this.writes.catch(() => {});
      if (this.abort.signal.aborted) return;
      await this.store.delete();
      if (this.abort.signal.aborted) return;
    } catch (error) {
      this.status.textContent = error.message;
      this.busy = false;
      this.paintCreate();
      return;
    }
    this.dispose();
    this.focusOpener();
    const navigation = openPage?.();
    if (draft) offerWikiDraftUndo(this.doc, this.binding, draft, this.reopen, navigation);
    await navigation;
  }

  dispose() {
    if (this.abort.signal.aborted) return this.closedStore;
    if (this.saveTimer != null) void this.save().catch(() => {});
    this.lookup?.abort();
    this.abort.abort();
    clearTimeout(this.timer);
    clearTimeout(this.saveTimer);
    this.closedStore = closeWikiDraft(this.binding, this.writes, this.store);
    for (const image of this.images) URL.revokeObjectURL(image.url);
    this.dialog.close();
    this.dialog.remove();
    this.closed();
    return this.closedStore;
  }
}
