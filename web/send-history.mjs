const limit = 20;
const hasWords = value => typeof value === 'string' && Boolean(value.trim());

export class SendHistory {
  constructor({ instanceId, actor, epoch, storage }) {
    Object.assign(this, { instanceId, actor, epoch, storage });
    this.receipts = new WeakSet();
  }

  key(scope, epoch = this.epoch()) {
    if (!this.instanceId || !this.actor || !epoch || epoch !== this.epoch() ||
        !Array.isArray(scope) || !scope.length || !scope.every(part => typeof part === 'string' && part)) return null;
    return 'theseus-send-history:' + JSON.stringify([this.instanceId, this.actor, epoch, scope]);
  }

  read(key) {
    if (!key) return [];
    try {
      const value = JSON.parse(this.storage().getItem(key));
      return Array.isArray(value) ? value.filter(hasWords).slice(0, limit) : [];
    } catch { return []; }
  }

  record(key, words) {
    if (!key || !hasWords(words)) return;
    // Keep confirmation and the device write in the same turn. A recalled
    // send is available immediately, even when the composer is about to close.
    const previous = this.read(key);
    if (previous[0] === words) return;
    try {
      this.storage().setItem(key, JSON.stringify([words, ...previous.filter(value => value !== words)].slice(0, limit)));
    } catch { /* Storage may be unavailable or full. Sending has already succeeded. */ }
  }

  confirmed(item) {
    const source = item.sendHistory, epoch = item.authority?.authority_epoch;
    if (!Array.isArray(source?.scope) || !epoch || !hasWords(item.snapshot?.body) ||
        item.status !== 'confirmed' || item.detached || this.receipts.has(item)) return;
    this.receipts.add(item);
    this.record(this.key(source.scope, epoch), item.snapshot.body.slice(source.bodyStart ?? 0));
  }
}

const plain = event => !(event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey ||
  event.shiftKey || event.isComposing || event.keyCode === 229);

// Recall uses the same input event as an edit so each surface keeps its draft,
// sends, mentions and layout under its existing owner.
export class HistoryField {
  constructor({ field, host, history, key, blocked = () => false }) {
    Object.assign(this, { field, host, history, key, blocked });
    this.window = field.ownerDocument.defaultView;
    this.listeners = new AbortController();
    const options = { signal: this.listeners.signal };
    field.addEventListener('focus', () => this.offer(), options);
    field.addEventListener('blur', () => { this.composing = false; this.reset(); }, options);
    field.addEventListener('input', () => { if (!this.replacing) this.reset(); }, options);
    field.addEventListener('compositionstart', () => { this.composing = true; this.reset(); }, options);
    field.addEventListener('compositionend', () => { this.composing = false; }, options);
  }

  activeKey() {
    return this.field.disabled || this.field.readOnly || this.composing ? null : this.key();
  }

  reset() {
    this.browse = null;
    this.suggestion = null;
    if (this.button && !this.button.hidden) {
      this.button.hidden = true;
      this.button.textContent = '';
    }
  }

  sync() {
    if (this.replacing) return;
    const browse = this.browse;
    if (browse && (browse.key !== this.activeKey() || browse.entries[browse.index] !== this.field.value) ||
        this.suggestion && (this.field.value || this.suggestion.key !== this.activeKey())) this.reset();
  }

  dispose() {
    this.listeners.abort();
    this.button?.remove();
  }

  refreshOffer() {
    if (this.replacing || this.field.value || this.field.ownerDocument.activeElement !== this.field) return;
    const key = this.activeKey();
    if (key !== this.offeredKey) this.offer(key);
  }

  offer(key = this.activeKey()) {
    this.reset();
    this.offeredKey = key;
    if (!key || this.field.value || this.blocked() ||
        !this.window?.matchMedia?.('(max-width: 760px), (pointer: coarse)').matches) return;
    const [words] = this.history.read(key);
    if (!words) return;
    this.suggestion = { key, words };
    if (!this.button) {
      const button = this.button = this.field.ownerDocument.createElement('button');
      button.type = 'button';
      button.tabIndex = -1;
      button.className = 'send-history-recall';
      button.setAttribute('aria-label', 'Recall last sent message');
      // Keep touch pointerdown native so WebKit still generates the click.
      button.addEventListener('mousedown', event => event.preventDefault());
      button.onclick = () => {
        const suggestion = this.suggestion;
        if (!suggestion || this.field.value || this.blocked() || suggestion.key !== this.activeKey() ||
            this.field.ownerDocument.activeElement !== this.field) return;
        this.reset();
        this.replace(suggestion.words, 0, 0);
      };
      this.host.append(button);
    }
    this.button.textContent = '↑ ' + words;
    this.button.hidden = false;
  }

  replace(words, start, end, direction = 'none') {
    this.replacing = true;
    try {
      this.field.value = words;
      this.field.setSelectionRange(start, end, direction);
      this.field.dispatchEvent(new this.window.Event('input', { bubbles: true }));
    } finally { this.replacing = false; }
  }

  keydown(event) {
    const { field } = this;
    const { key } = event;
    if (!['ArrowUp', 'ArrowDown', 'Escape'].includes(key) || !plain(event)) return false;
    const scope = this.activeKey();
    if (!scope || this.blocked()) return false;
    if (this.browse?.key !== scope) this.reset();
    if (key === 'ArrowUp') {
      if (field.value && (!this.browse || field.selectionStart !== 0 || field.selectionEnd !== 0)) return false;
      if (!this.browse) {
        const entries = this.history.read(scope);
        if (!entries.length) return false;
        this.browse = { key: scope, entries, index: -1, words: field.value,
          start: field.selectionStart, end: field.selectionEnd, direction: field.selectionDirection };
      }
      const browse = this.browse;
      browse.index = Math.min(browse.index + 1, browse.entries.length - 1);
      this.replace(browse.entries[browse.index], 0, 0);
    } else {
      const browse = this.browse;
      if (!browse) return false;
      if (key === 'ArrowDown' && field.value && (field.selectionStart !== 0 || field.selectionEnd !== 0)) {
        this.reset();
        return false;
      }
      if (key === 'Escape' || browse.index === 0) {
        this.reset();
        this.replace(browse.words, browse.start, browse.end, browse.direction);
      } else this.replace(browse.entries[--browse.index], 0, 0);
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
}
