import { cardDesignFamilies, paintDesignedCard } from './designed-card.mjs';
import { dropCardImages } from './card-images.mjs';
import { DESIGN_FAMILY_WORDS, DESIGN_STEERS, rollCardDesigns } from './card-design-roll.mjs';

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
  constructor({ toggle, panel, preview }) {
    Object.assign(this, { toggle, panel, preview });
    const doc = panel.ownerDocument;
    this.storage = new Map();
    try {
      const storage = doc.defaultView.localStorage;
      this.readPreference = key => storage.getItem(key);
      this.writePreference = (key, enabled) => storage.setItem(key, String(enabled));
    } catch {}
    this.wide = doc.defaultView.matchMedia('(min-width: 900px)');
    this.wide.addEventListener('change', this.placePreview);
    this.mobile = node(doc, 'div', 'design-picker-mobile');
    this.large = this.previewSlot(doc);
    this.large.setAttribute('aria-hidden', 'true');
    this.grid = node(doc, 'div', 'design-picker-grid');
    this.thumbnails = new ResizeObserver(entries => {
      for (const { target } of entries) {
        const host = target.matches('.design-picker-art') ? target : target.parentElement;
        const frame = host?.querySelector(':scope > .designed-card');
        if (!frame?.offsetWidth || !frame.offsetHeight) continue;
        const scale = Math.min(host.clientWidth / frame.offsetWidth, host.clientHeight / frame.offsetHeight);
        frame.style.setProperty('--design-thumb-scale', scale);
      }
    });
    this.reason = node(doc, 'p', 'design-picker-reason');
    this.recompute = () => {
      this.state.choices = rollCardDesigns(cardDesignFamilies(), {
        body: this.item.body,
        image: this.item.attachments.length > 0,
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
      const enabled = this.toggle.getAttribute('aria-pressed') !== 'true';
      for (const key of this.current.preferenceKeys) {
        this.storage.set(key, enabled);
        try { this.writePreference?.(key, enabled); } catch {}
      }
      this.show();
    };
    toggle.addEventListener('click', this.flip);
    const controls = node(doc, 'div', 'design-picker-controls');
    this.reroll = button(doc, '⟳ Six more', () => this.recompute());
    this.familyLock = button(doc, '🔒 This design', () => {
      this.state.lockFamily = !this.state.lockFamily;
      this.show();
    });
    this.paletteLock = button(doc, '🔒 Colours', () => {
      this.state.lockPalette = !this.state.lockPalette;
      this.show();
    });
    this.dial = node(doc, 'input');
    Object.assign(this.dial, { type: 'range', min: '0', max: '2', step: '1', ariaLabel: 'Design loudness' });
    this.dial.addEventListener('input', () => {
      this.state.loudness = Number(this.dial.value);
      this.recompute();
    });
    const loudness = node(doc, 'label', 'design-picker-dial');
    loudness.append('Quiet', this.dial, 'Loud');
    controls.append(this.reroll, this.familyLock, this.paletteLock, loudness);
    const steer = node(doc, 'div', 'design-picker-controls');
    steer.setAttribute('role', 'group');
    steer.setAttribute('aria-label', 'Steer the designs');
    this.steers = DESIGN_STEERS.map(option => {
      const control = button(doc, option.label, () => {
        this.state.steer = this.state.steer === option.id ? null : option.id;
        if (this.state.steer && option.loudness !== undefined) this.state.loudness = option.loudness;
        this.recompute();
      });
      steer.append(control);
      return { ...option, control };
    });
    panel.append(this.mobile, this.grid, this.reason, controls, steer);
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
    const host = this.wide.matches ? this.preview : this.mobile;
    if (this.large.parentElement !== host) host.append(this.large);
    this.preview.hidden = !this.wide.matches || this.panel.hidden;
  };

  get selected() { return this.state?.choices?.[this.state.index]; }

  value(editor, recipients) {
    const offeredTo = this.current?.recipients;
    if (this.panel.hidden || editor !== this.editor || editor.clientCycleId !== this.cycle ||
        !offeredTo || !recipients.length || recipients.length !== offeredTo.length ||
        recipients.some(id => !offeredTo.includes(id))) return undefined;
    return this.selected;
  }

  update(current) {
    this.current = current;
    this.readOnly = current?.readOnly ?? true;
    if (!current) { this.show(); return; }
    const { editor, recipients, item, context } = current;
    current.preferenceKeys = recipients.map(id => 'theseus-design-preference:' +
      JSON.stringify([editor.context.instanceId, editor.context.actor, id]));
    this.item = item;
    this.context = context;
    if (this.editor !== editor || this.cycle !== editor.clientCycleId) {
      this.editor = editor;
      this.cycle = editor.clientCycleId;
      this.state = { index: 0, loudness: 1, steer: null, lockFamily: false, lockPalette: false,
        choices: null, writtenAt: Date.now() };
    }
    this.show();
  }

  enabled() {
    return this.current.preferenceKeys.every(key => {
      if (this.storage.has(key)) return this.storage.get(key);
      try { return this.readPreference?.(key) !== 'false'; }
      catch { return true; }
    });
  }

  show() {
    const active = Boolean(this.current);
    const enabled = active && this.enabled();
    this.toggle.hidden = !active;
    this.toggle.disabled = this.readOnly;
    this.toggle.setAttribute('aria-pressed', String(enabled));
    this.panel.hidden = !enabled;
    this.placePreview();
    if (!enabled) {
      if (this.last != null) {
        this.thumbnails.disconnect();
        for (const option of this.grid.children) this.clear(option.firstElementChild);
        this.clear(this.large);
      }
      this.last = null;
      return;
    }
    if (!this.state.choices) { this.recompute(); return; }
    const { choices, index, lockFamily, lockPalette, loudness, steer } = this.state;
    const doc = this.panel.ownerDocument;
    if (this.drawnChoices !== choices) {
      this.thumbnails.disconnect();
      dropCardImages(this.grid);
      this.grid.replaceChildren(...choices.map((design, slot) => {
        const layout = node(doc, 'div', 'design-picker-option');
        const preview = this.previewSlot(doc);
        preview.setAttribute('aria-hidden', 'true');
        const select = button(doc, DESIGN_FAMILY_WORDS[design.family].name, () => {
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
      if (render.design !== choices[slot] || render.key !== key || this.last === null) {
        this.paint(render, choices[slot], key);
        this.thumbnails.observe(render);
        this.thumbnails.observe(render.querySelector(':scope > .designed-card'));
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
    for (const control of [this.reroll, this.familyLock, this.paletteLock, this.dial, ...this.steers.map(option => option.control)]) {
      control.disabled = this.readOnly;
    }
    for (const option of this.steers) option.control.setAttribute('aria-pressed', String(option.id === steer));
  }

  paint(host, design, key) {
    host.design = design;
    host.key = key;
    paintDesignedCard(host, { ...this.item, sent_ms: this.state.writtenAt, design }, this.context);
  }

  clear(host) {
    paintDesignedCard(host, { design: null }, {});
    host.design = null;
  }

  dispose() {
    this.update(null);
    this.toggle.removeEventListener('click', this.flip);
    this.wide.removeEventListener('change', this.placePreview);
    this.preview.replaceChildren();
    this.panel.replaceChildren();
  }
}
