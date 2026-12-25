import { wikiInitials } from './wiki-page-name.mjs';

export const photosSection = 'Photos';

const photoPageSize = 12;
const concurrentThumbnails = 2;

function samePhotoSource(left, right) {
  return left?.kind === right?.kind && left?.id === right?.id && left?.revision === right?.revision;
}

export class WikiPagePhotos {
  constructor(frame, current, signal) {
    Object.assign(this, { frame, current, signal });
    this.entries = new Map();
    this.waiting = new Set();
    this.loading = 0;
    this.pages = 1;
    this.available = false;
    this.banner = frame.node('div', 'wiki-page-photo-banner');
    this.banner.hidden = true;
    this.heroButton = frame.button('', () => frame.card.openSource(
      { kind: 'page', ref: this.hero.source_ref.id, label: this.hero.caption }, this.heroButton), 'wiki-hero-photo');
    this.heroImage = frame.node('img');
    this.heroImage.alt = '';
    this.heroButton.append(this.heroImage);
    this.initials = frame.node('span');
    this.initials.setAttribute('aria-hidden', 'true');
    this.root = frame.node('section', 'wiki-page-photos');
    this.root.id = 'wiki-page-photos';
    this.root.hidden = true;
    this.grid = frame.node('div', 'wiki-photo-grid');
    this.status = frame.node('p', 'knowledge-status');
    this.status.setAttribute('role', 'status');
    this.more = frame.button('More photos', () => {
      this.pages += 1;
      void this.read();
    }, 'knowledge-link wiki-more-photos');
    this.more.hidden = true;
    this.root.append(this.grid, this.more, this.status);
    frame.attachments?.mount('photo', this.grid, this.root);
    const Observer = frame.doc.defaultView?.IntersectionObserver;
    if (Observer) {
      this.observer = new Observer(records => {
        for (const { target, isIntersecting } of records) {
          const entry = this.entries.get(target.dataset.mediaId);
          if (entry?.button !== target) continue;
          entry.visible = isIntersecting;
          if (isIntersecting) this.queueThumbnail(entry);
          else this.waiting.delete(entry);
        }
        this.loadThumbnails();
      });
    }
  }

  mountHero(page, avatar, asBanner) {
    this.heroSlot = asBanner ? this.banner : avatar;
    this.banner.hidden = !asBanner;
    avatar.hidden = asBanner;
    avatar.removeAttribute('aria-hidden');
    this.heroSlot.replaceChildren(this.initials, this.heroButton);
    this.paintHero();
  }

  paintHero() {
    const { page } = this.frame;
    const url = this.hero?.attachment.id === page.photo_ref ? this.heroUrl : null;
    const initials = wikiInitials(page.name);
    if (this.initials.textContent !== initials) this.initials.textContent = initials;
    this.initials.hidden = Boolean(url);
    this.heroButton.hidden = !url;
    this.heroButton.setAttribute('aria-label', 'Open photo of ' + page.name);
    if (url && this.heroImage.getAttribute('src') !== url) this.heroImage.src = url;
    if (!url) this.heroImage.removeAttribute('src');
  }

  async updateHero(hero, current) {
    let url = hero?.attachment.id === this.hero?.attachment.id ? this.heroUrl : null;
    if (hero && !url) {
      try {
        const { blob, inline } = await this.media(hero.attachment, hero.source_ref);
        if (!current()) return;
        if (inline) url = URL.createObjectURL(blob);
      } catch {
        // A source that changes before the byte read leaves the initials visible.
      }
    }
    if (!current()) return;
    if (!await this.frame.canPaintWikiList(this.frame.pageBody, current)) {
      if (url && url !== this.heroUrl) URL.revokeObjectURL(url);
      return;
    }
    if (this.heroUrl && this.heroUrl !== url) URL.revokeObjectURL(this.heroUrl);
    this.heroUrl = url;
    this.hero = hero;
    const focused = this.heroButton === this.frame.doc.activeElement;
    this.paintHero();
    if (focused && !url) this.frame.pageBody.querySelector('h2')?.focus({ preventScroll: true });
  }

  media(attachment, sourceRef) {
    const { api, bootstrap } = this.frame.writing;
    return api.media(bootstrap.instance_id, attachment, sourceRef, {
      signal: this.signal, messagePicture: sourceRef?.kind === 'message',
    });
  }

  sync() {
    if (!this.current()) return;
    const { frame } = this;
    const synthetic = this.available && !frame.sections.includes(photosSection);
    const selected = frame.section === photosSection;
    this.root.hidden = !this.available || !selected;
    frame.sectionList.hidden = synthetic && selected;
    if (synthetic) this.root.setAttribute('role', 'tabpanel');
    else this.root.removeAttribute('role');
    this.loadThumbnails();
  }

  async read(read = null, parentCurrent = this.current) {
    const { frame, signal } = this;
    if (!this.current() || !frame.writing) return;
    const page = frame.page;
    const selected = frame.section === photosSection;
    const request = this.indexRead = {};
    const current = () => this.current() && parentCurrent() && this.indexRead === request;
    const args = { wiki_id: frame.wiki.id, page_id: page.id, ...(selected ? { limit: photoPageSize } : { overview: true }) };
    const items = [];
    let cursor = null;
    let hero = null, hasPhotos = false;
    try {
      for (let index = 0; index < (selected ? this.pages : 1); index += 1) {
        const input = { ...args, ...(cursor ? { cursor } : {}) };
        const answer = await (read ? read('knowledge_page_photos', input)
          : frame.view('knowledge_page_photos', input, signal, current));
        if (!current()) return;
        if (answer.wiki_id !== args.wiki_id || answer.page_id !== page.id)
          throw Error('The photos belong to a different page.');
        if (index === 0) hero = answer.hero;
        if (selected) items.push(...answer.items);
        else hasPhotos = answer.has_photos;
        cursor = answer.next_cursor;
        if (!cursor) break;
      }
      if (!await frame.canPaintWikiList(frame.pageBody, current)) return;
      const available = Boolean(frame.attachments?.enabled || (selected ? items.length > 0 : hasPhotos));
      const changed = this.available !== available;
      this.available = available;
      void this.updateHero(hero, current);
      const card = frame.card;
      const opener = card.cardOpener;
      const openPhoto = opener && this.entries.get(opener.dataset.mediaId);
      const nextPhoto = openPhoto && items.find(item => item.attachment.id === openPhoto.item.attachment.id);
      if (selected && openPhoto && nextPhoto?.fact_id !== openPhoto.item.fact_id) card.closeCard();
      if (selected || !available) this.paint(items, cursor);
      if (changed) {
        const focused = frame.tabs.contains(frame.doc.activeElement);
        if (!available && frame.section === photosSection && !frame.sections.includes(photosSection)) {
          // The last citation went away, so return to the page's first real section.
          frame.paintTabs();
          await frame.chooseSection(frame.defaultSection(), focused || frame.doc.activeElement === frame.doc.body);
        } else frame.paintTabs(focused);
      }
      this.sync();
      if (read && nextPhoto && card.cardOpener === opener && card.cardSnapshot) await card.rereadCard(read);
    } catch {
      if (current() && frame.section === photosSection) {
        const retry = frame.button('Retry photos', () => this.read(), 'knowledge-link');
        this.status.replaceChildren(retry);
      }
    }
  }

  paint(items, cursor) {
    const { frame } = this;
    const focused = frame.doc.activeElement;
    const hadFocus = this.grid.contains(focused);
    const kept = new Set(items.map(item => item.attachment.id));
    for (const [id, entry] of this.entries) {
      if (!kept.has(id)) {
        this.remove(entry);
        this.entries.delete(id);
      }
    }
    items.forEach((item, index) => {
      const id = item.attachment.id;
      let entry = this.entries.get(id);
      const sourceChanged = !entry || !samePhotoSource(entry.item.source_ref, item.source_ref);
      if (!entry) {
        entry = this.tile(item);
        this.entries.set(id, entry);
        this.observer?.observe(entry.button);
      }
      entry.item = item;
      if (entry.caption.textContent !== item.caption) entry.caption.textContent = item.caption;
      const recent = item.added_ms && Date.now() - item.added_ms < 60000;
      const from = item.fact_id ? 'from Files' : (item.from_you ? 'from you' : 'from Notes') + (recent ? ' · just now' : '');
      if (entry.from.textContent !== from) entry.from.textContent = from;
      if (this.grid.children[index] !== entry.button)
        this.grid.insertBefore(entry.button, this.grid.children[index] ?? null);
      if (sourceChanged) {
        entry.sourceGeneration += 1;
        this.queueThumbnail(entry);
      }
    });
    if (hadFocus && frame.doc.activeElement === frame.doc.body) {
      const fallback = this.grid.firstElementChild ?? frame.tabs.querySelector('[aria-selected=true]');
      (focused.isConnected ? focused : fallback)?.focus({ preventScroll: true });
    }
    this.more.hidden = !cursor;
    if (this.status.textContent) this.status.textContent = '';
    this.loadThumbnails();
  }

  tile(item) {
    const { frame } = this;
    const image = frame.node('img');
    image.alt = '';
    const crop = frame.node('span', 'wiki-photo-crop');
    crop.append(image);
    const caption = frame.node('span', 'wiki-photo-caption', item.caption);
    const from = frame.node('span', 'wiki-photo-from');
    const button = frame.button('', () => {
      const photo = entry.item;
      if (photo.fact_id) return frame.card.showCard(photo.fact_id, button);
      return frame.card.openSource({ kind: 'file', ref: photo.attachment.id, label: photo.caption,
        source_ref: photo.source_ref }, button);
    }, 'wiki-photo');
    button.dataset.mediaId = item.attachment.id;
    button.append(crop, caption, from);
    const entry = { button, image, caption, from, item, url: null, loading: false, visible: !this.observer, sourceGeneration: 0 };
    return entry;
  }

  queueThumbnail(entry) {
    if (entry.visible && !entry.url && !entry.loading) this.waiting.add(entry);
  }

  loadThumbnails() {
    if (!this.current() || this.root.hidden) return;
    for (const entry of this.waiting) {
      if (this.loading >= concurrentThumbnails) break;
      this.waiting.delete(entry);
      void this.thumbnail(entry);
    }
  }

  async thumbnail(entry) {
    this.loading += 1;
    entry.loading = true;
    const { attachment, source_ref } = entry.item;
    const generation = entry.sourceGeneration;
    try {
      const { blob, inline } = await this.media(attachment, source_ref);
      if (!inline || !this.current() || this.entries.get(attachment.id) !== entry) return;
      entry.url = URL.createObjectURL(blob);
      entry.image.src = entry.url;
      this.observer?.unobserve(entry.button);
    } catch {
      // The source can change between its index read and the thumbnail read.
    } finally {
      entry.loading = false;
      this.loading -= 1;
      if (this.entries.get(attachment.id) === entry && generation !== entry.sourceGeneration)
        this.queueThumbnail(entry);
      this.loadThumbnails();
    }
  }

  remove(entry) {
    this.observer?.unobserve(entry.button);
    this.waiting.delete(entry);
    if (entry.url) URL.revokeObjectURL(entry.url);
    entry.button.remove();
  }

  dispose() {
    this.observer?.disconnect();
    for (const entry of this.entries.values()) this.remove(entry);
    this.entries.clear();
    if (this.heroUrl) URL.revokeObjectURL(this.heroUrl);
  }
}
