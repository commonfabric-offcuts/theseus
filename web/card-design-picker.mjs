import { cardDesignFamilies, isCardDesign, paintDesignedCard } from './designed-card.mjs';
import { cardImages, dropCardImages } from './card-images.mjs';
import { cardDesignCrops, DESIGN_FAMILY_WORDS, DESIGN_STEERS, isNewsDraft, photoCanCrop, rollCardDesigns } from './card-design-roll.mjs';

const cropWords = { whole: 'Whole image', photo: 'Photo crop', headline: 'Headline crop' };
const faceWords = face => face.split('-').map(word => word[0].toUpperCase() + word.slice(1)).join(' ');

function node(doc, tag, className, words) {
  const element = doc.createElement(tag);
  if (className) element.className = className;
  if (words) element.textContent = words;
  return element;
}

function button(doc, label, act) {
  const element = node(doc, 'button', '', label);
  element.type = 'button';
  element.addEventListener('click', act);
  return element;
}

export class CardDesignPicker {
  constructor({ toggle, panel, mobile, preview, sheet }) {
    Object.assign(this, { toggle, panel, mobile, preview });
    const doc = panel.ownerDocument;
    this.imageReads = new Map();
    this.wholeChoices = new WeakMap();
    try { this.local = doc.defaultView.localStorage; } catch {}
    this.wide = doc.defaultView.matchMedia('(min-width: 900px)');
    this.wide.addEventListener('change', this.placePreview);
    // The pencil's feed column can change when the Notebook docks.
    this.dockOwner = sheet?.ownerDocument.body;
    if (this.dockOwner) {
      this.dockObserver = new doc.defaultView.MutationObserver(() => {
        if (!this.panel.hidden) this.placePreview();
      });
      this.dockObserver.observe(this.dockOwner, { attributes: true, attributeFilter: ['class'] });
    }
    this.large = this.previewSlot(doc);
    this.large.addEventListener('load', event => {
      const attachment = event.target.parentElement?.cardAttachment;
      if (!attachment || attachment.id !== this.leadPicture?.id) return;
      const { naturalWidth: width, naturalHeight: height } = event.target;
      const allowed = photoCanCrop({ ...attachment, width, height });
      if (this.cropPhoto === allowed) return;
      this.cropPhoto = allowed;
      if (!this.panel.hidden) this.show();
    }, true);
    this.previewArt = node(doc, 'div', 'design-picker-current');
    this.previewArt.inert = true;
    this.previewArt.setAttribute('aria-hidden', 'true');
    this.previewArt.append(this.large);
    this.preview.setAttribute('aria-label', 'Selected card design');
    this.grid = node(doc, 'div', 'design-picker-grid');
    const fitPending = new Set();
    const win = doc.defaultView;
    this.thumbnails = new ResizeObserver(entries => {
      for (const { target } of entries) {
        fitPending.add(target.matches('.designed-card') ? target.parentElement : target);
      }
      if (this.fitFrame) return;
      this.fitFrame = win.requestAnimationFrame(() => {
        this.fitFrame = null;
        for (const host of fitPending) {
          if (!host?.isConnected || !this.grid.contains(host)) continue;
          const frame = host.querySelector(':scope > .designed-card');
          if (!frame?.offsetWidth) continue;
          const widthScale = host.clientWidth / frame.offsetWidth;
          const scale = String(frame.hasAttribute('data-design-whole') && frame.offsetHeight
            ? Math.min(widthScale, host.clientHeight / frame.offsetHeight) : widthScale);
          if (frame.style.getPropertyValue('--design-thumb-scale') !== scale) frame.style.setProperty('--design-thumb-scale', scale);
        }
        fitPending.clear();
      });
    });
    this.reason = node(doc, 'p', 'design-picker-reason');
    this.crop = node(doc, 'select');
    this.crop.setAttribute('aria-label', 'Picture crop');
    this.crop.addEventListener('change', () => {
      if (this.readOnly || !this.availableCrops.includes(this.crop.value)) return;
      this.state.customized = true;
      this.state.choices[this.state.index] = { ...this.selected, crop: this.crop.value };
      this.show();
    });
    this.recompute = () => {
      this.state.choices = rollCardDesigns(cardDesignFamilies(), {
        body: this.item.body,
        image: Boolean(this.leadPicture),
        cropPhoto: false,
        steer: this.state.steer,
        loudness: this.state.loudness,
        lockedFamily: this.state.lockFamily ? this.selected?.family : null,
        lockedPalette: this.state.lockPalette ? this.selected?.palette : null,
      });
      this.state.index = 0;
      this.show();
    };
    this.flip = () => {
      if (!this.current || this.readOnly) return;
      this.state.enabled = !this.state.enabled;
      this.show();
    };
    toggle?.addEventListener('click', this.flip);
    const controls = node(doc, 'div', 'design-picker-controls');
    this.reroll = button(doc, '⟳ Six more', () => {
      this.state.customized = true;
      this.recompute();
    });
    this.familyLock = button(doc, '🔒 This design', () => {
      this.state.customized = true;
      this.state.lockFamily = !this.state.lockFamily;
      this.show();
    });
    this.paletteLock = button(doc, '🔒 Colours', () => {
      this.state.customized = true;
      this.state.lockPalette = !this.state.lockPalette;
      this.show();
    });
    this.dial = node(doc, 'input');
    Object.assign(this.dial, { type: 'range', min: '0', max: '2', step: '1', ariaLabel: 'Design loudness' });
    this.dial.addEventListener('input', () => {
      this.state.customized = true;
      this.state.loudness = Number(this.dial.value);
      this.recompute();
    });
    const loudness = node(doc, 'label', 'design-picker-dial');
    loudness.append('Quiet', this.dial, 'Loud');
    controls.append(this.reroll, this.familyLock, this.paletteLock, this.crop, loudness);
    const steer = node(doc, 'div', 'design-picker-controls');
    steer.setAttribute('role', 'group');
    steer.setAttribute('aria-label', 'Steer the designs');
    this.steers = DESIGN_STEERS.map(option => {
      const control = button(doc, option.label, () => {
        this.state.customized = true;
        this.state.steer = this.state.steer === option.id ? null : option.id;
        if (this.state.steer && option.loudness !== undefined) this.state.loudness = option.loudness;
        this.recompute();
      });
      steer.append(control);
      return { ...option, control };
    });
    panel.append(this.grid, this.reason, controls, steer);
  }

  previewSlot(doc) {
    const host = node(doc, 'div', 'design-picker-art');
    const words = node(doc, 'div', 'message-preview');
    words.id = 'design-preview-' + crypto.randomUUID();
    host.inert = true;
    host.append(words);
    return host;
  }

  placePreview = () => {
    const inline = this.current?.inline === true;
    const beside = this.wide.matches && !inline && !this.dockOwner?.classList.contains('notebook-docked');
    const host = beside ? this.preview : this.mobile;
    if (this.previewArt.parentElement !== host) host.append(this.previewArt);
    this.preview.hidden = !beside || this.panel.hidden;
    this.mobile.hidden = beside || this.panel.hidden;
  };

  get selected() {
    return this.allowedDesign(this.state?.choices?.[this.state.index]);
  }

  allowedDesign(design) {
    if (!design || cardDesignCrops(design.family, this.cropPhoto).includes(design.crop)) return design;
    if (!this.wholeChoices.has(design)) this.wholeChoices.set(design, { ...design, crop: 'whole' });
    return this.wholeChoices.get(design);
  }

  value(editor, recipients) {
    const offeredTo = this.current?.recipients;
    if (this.panel.hidden || editor !== this.editor || editor.clientCycleId !== this.cycle ||
        !offeredTo || !recipients || recipients.length !== offeredTo.length ||
        recipients.some(id => !offeredTo.includes(id))) return undefined;
    return this.selected;
  }

  update(current) {
    this.current = current;
    this.readOnly = current?.readOnly ?? true;
    if (!current) { this.show(); return; }
    const { editor, recipients, item, context } = current;
    this.item = item;
    const newDraft = this.editor !== editor || this.cycle !== editor?.clientCycleId;
    const cleared = !newDraft && this.hasWriting && !current.hasWriting;
    const freshSurface = !current.hasWriting && this.inline !== current.inline;
    if (!this.state || newDraft || cleared || freshSurface) {
      this.editor = editor;
      this.cycle = editor?.clientCycleId;
      this.imageReads.clear();
      this.state = { index: 0, loudness: item.design?.loudness ?? 1,
        steer: null, lockFamily: false, lockPalette: false, choices: null, writtenAt: item.sent_ms ?? Date.now(),
        enabled: !this.toggle, ...(editor && current.hasWriting && this.recoveredDesign(editor, recipients)) };
      if (cleared) this.rememberDesign();
    }
    this.hasWriting = current.hasWriting;
    this.inline = current.inline;
    const leadPicture = cardImages(item)[0];
    if (newDraft || this.leadPicture?.id !== leadPicture?.id) this.cropPhoto = false;
    this.leadPicture = leadPicture;
    if (leadPicture?.width && leadPicture?.height) this.cropPhoto = photoCanCrop(leadPicture);
    const subject = [isNewsDraft(item.body), Boolean(leadPicture)].join(':');
    if (!this.state.customized && this.state.subject !== subject) this.state.choices = null;
    this.state.subject = subject;
    const ids = new Set(item.attachments.map(file => file.id));
    for (const id of this.imageReads.keys()) if (!ids.has(id)) this.imageReads.delete(id);
    const cycle = this.cycle;
    this.context = { ...context, loadImage: file => {
      if (!this.current || editor !== this.editor || cycle !== this.cycle ||
          !this.item.attachments.some(currentFile => currentFile.id === file.id)) return null;
      // Every variant has the same draft image, including the large preview.
      if (!this.imageReads.has(file.id)) {
        const pending = Promise.resolve().then(() => context.loadImage(file));
        this.imageReads.set(file.id, pending);
        const forget = () => {
          if (this.imageReads.get(file.id) === pending) this.imageReads.delete(file.id);
        };
        pending.then(bytes => { if (!bytes) forget(); }, forget);
      }
      return this.imageReads.get(file.id);
    } };
    this.show();
  }

  enabled() {
    return this.state.enabled;
  }

  show() {
    const active = Boolean(this.current);
    const enabled = active && this.enabled();
    if (this.toggle) {
      this.toggle.hidden = !active;
      this.toggle.disabled = this.readOnly;
      this.toggle.setAttribute('aria-pressed', String(enabled));
      const inline = this.current?.inline === true;
      const words = inline ? '✦' : (enabled ? '✦ Design: on' : '✦ Design: off');
      if (this.toggle.textContent !== words) this.toggle.textContent = words;
      if (inline) {
        this.toggle.title = 'Design this message';
        this.toggle.setAttribute('aria-label', this.toggle.title);
      } else {
        this.toggle.removeAttribute('title');
        this.toggle.removeAttribute('aria-label');
      }
    }
    this.panel.hidden = !enabled;
    this.large.hidden = !enabled;
    this.placePreview();
    if (!enabled) {
      if (this.last != null) {
        this.thumbnails.disconnect();
        for (const option of this.grid.children) this.clear(option.firstElementChild);
        this.clear(this.large);
      }
      this.last = null;
      this.imageReads.clear();
      if (this.current?.hasWriting) this.rememberDesign();
      return;
    }
    if (!this.state.choices) { this.recompute(); return; }
    const { choices, index, lockFamily, lockPalette, loudness, steer } = this.state;
    const allowed = cardDesignCrops(this.selected.family, this.cropPhoto);
    if (this.availableCrops?.join() !== allowed.join()) {
      this.availableCrops = allowed;
      this.crop.replaceChildren(...allowed.map(value => {
        const option = node(this.panel.ownerDocument, 'option', '', cropWords[value]);
        option.value = value;
        return option;
      }));
    }
    this.crop.hidden = allowed.length === 1;
    this.crop.disabled = this.readOnly;
    this.crop.value = this.selected.crop;
    const doc = this.panel.ownerDocument;
    if (this.drawnChoices !== choices) {
      this.thumbnails.disconnect();
      dropCardImages(this.grid);
      this.grid.replaceChildren(...choices.map((design, slot) => {
        const layout = node(doc, 'div', 'design-picker-option');
        const preview = this.previewSlot(doc);
        preview.setAttribute('aria-hidden', 'true');
        const select = button(doc, DESIGN_FAMILY_WORDS[design.family].name, () => {
          this.state.customized = true;
          this.state.index = slot;
          this.show();
        });
        layout.append(preview, select);
        return layout;
      }));
      this.drawnChoices = choices;
    }
    const inputs = [this.item.body, this.item.attachments, this.context.title, this.context.author];
    const key = JSON.stringify(inputs);
    for (const [slot, option] of [...this.grid.children].entries()) {
      const [render, select] = option.children;
      select.disabled = this.readOnly;
      select.setAttribute('aria-pressed', String(slot === index));
      const design = this.allowedDesign(choices[slot]);
      if (render.design !== design || render.key !== key || this.last === null) {
        this.paint(render, design, key);
        this.thumbnails.observe(render);
        if (render.firstElementChild?.matches('.designed-card')) this.thumbnails.observe(render.firstElementChild);
      }
    }
    if (this.large.design !== this.selected || this.large.key !== key || this.last === null) {
      this.paint(this.large, this.selected, key);
    }
    this.last = key;
    const { name, why } = DESIGN_FAMILY_WORDS[this.selected.family];
    const { face, crop } = this.selected;
    this.reason.textContent = `Why ${name}? ${why} ${faceWords(face)} · ${cropWords[crop]}`;
    this.familyLock.setAttribute('aria-pressed', String(lockFamily));
    this.paletteLock.setAttribute('aria-pressed', String(lockPalette));
    this.dial.value = String(loudness);
    this.dial.setAttribute('aria-valuetext', ['Quiet', 'Balanced', 'Loud'][loudness]);
    this.reroll.textContent = choices.length === 6 ? '⟳ Six more' : '⟳ Roll again';
    this.reroll.disabled = this.readOnly;
    for (const control of [this.familyLock, this.paletteLock, this.dial, ...this.steers.map(option => option.control)]) {
      control.disabled = this.readOnly;
    }
    for (const option of this.steers) option.control.setAttribute('aria-pressed', String(option.id === steer));
    if (this.current.hasWriting) this.rememberDesign();
  }

  recoveredDesign(editor, recipients = []) {
    if (!editor.draft?.generation) return null;
    try {
      const saved = JSON.parse(this.local?.getItem('theseus-design-draft:' + editor.key) ?? 'null');
      if (saved?.id !== editor.draft.id || saved?.generation !== editor.draft.generation) return null;
      const { choices, index, loudness, steer, lockFamily, lockPalette, subject, customized, toggled, enabled } = saved.state;
      let switchedOn = enabled;
      if (typeof switchedOn !== 'boolean') {
        if (toggled === true) {
          // Older drafts recorded a switch press here but stored its direction with their recipients.
          const { instanceId, actor, topicId } = editor.context;
          const legacyKeys = recipients.length
            ? recipients.map(id => 'theseus-design-preference:' + JSON.stringify([instanceId, actor, id]))
            : ['theseus-design-topic-preference:' + JSON.stringify([instanceId, actor, topicId])];
          switchedOn = legacyKeys.every(key => this.local?.getItem(key) !== 'false');
        } else {
          // A selection made without pressing the switch was made with Design on.
          if (customized !== true) return { enabled: false };
          switchedOn = true;
        }
      }
      if (!Array.isArray(choices) || !choices.length || choices.length > 6 ||
          !choices.every(isCardDesign) || !Number.isInteger(index) || !choices[index] ||
          ![0, 1, 2].includes(loudness)) return { enabled: switchedOn };
      return { choices, index, loudness, steer: DESIGN_STEERS.some(option => option.id === steer) ? steer : null,
        lockFamily: lockFamily === true, lockPalette: lockPalette === true, writtenAt: Date.now(),
        subject, customized: customized === true, enabled: switchedOn };
    } catch { return null; }
  }

  rememberDesign() {
    const editor = this.editor;
    if (!editor?.draft?.generation) return;
    const key = 'theseus-design-draft:' + editor.key;
    const value = JSON.stringify({ id: editor.draft.id, generation: editor.draft.generation, state: this.state });
    if (this.savedDesign?.key === key && this.savedDesign.value === value) return;
    try {
      this.local?.setItem(key, value);
      this.savedDesign = { key, value };
    } catch {}
  }

  paint(host, design, key) {
    host.design = design;
    host.key = key;
    paintDesignedCard(host, { ...this.item, preview: false, sent_ms: this.state.writtenAt, design }, this.context);
  }

  clear(host) {
    paintDesignedCard(host, { design: null }, {});
    host.design = null;
  }

  dispose() {
    this.update(null);
    if (this.fitFrame) this.panel.ownerDocument.defaultView.cancelAnimationFrame(this.fitFrame);
    this.toggle?.removeEventListener('click', this.flip);
    this.wide.removeEventListener('change', this.placePreview);
    this.dockObserver?.disconnect();
    this.mobile.replaceChildren();
    this.preview.replaceChildren();
    this.panel.replaceChildren();
  }
}
