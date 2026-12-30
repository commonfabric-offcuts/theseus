import { reloader } from './live.mjs';
import { withoutInlineEmphasis } from './message-format.mjs';

// Only the open drawer needs a preview. Read one page of newest waits, without
// notices or a workspace filter. The outline remains the authority for counts.
export class RailForYou {
  constructor(outline) {
    const { doc, host, handles, onlyWaiting } = outline;
    const rail = this.rail = host.closest('.rail');
    const row = this.row = doc.createElement('button');
    row.type = 'button';
    row.className = 'ol-for-you';
    row.setAttribute('aria-haspopup', 'dialog');
    row.setAttribute('aria-expanded', 'false');
    const part = (name, words = '') => {
      const span = doc.createElement('span');
      span.className = 'ol-for-you-' + name;
      span.textContent = words;
      row.append(span);
      return span;
    };
    part('mark', '?');
    part('label', 'For you');
    this.tally = part('count');
    this.preview = part('preview');
    row.onclick = () => handles.openRailForYou(row);
    onlyWaiting.parentElement.after(row);
    this.refresh = reloader(async () => {
      const current = () => outline.handles === handles && row.isConnected &&
        !outline.sessionFenced() && !outline.failed && this.waiting && rail.classList.contains('open');
      if (!current()) return;
      const version = this.version;
      let answer;
      const dismissed = handles.forYouDismissals();
      const args = { window: true, ...(dismissed.size ? { dismissed: Object.fromEntries(dismissed) } : {}) };
      const live = handles.live?.forYouVersion;
      const key = JSON.stringify(args);
      if (live && live === this.previewVersion && key === this.previewKey) return;
      this.previewVersion = null;
      try { answer = await handles.view('for_you', args, 'background', current); }
      catch { /* Keep the total and the door to the sheet when the preview is unavailable. */ }
      if (!current() || version !== this.version) return;
      if (Array.isArray(answer?.items)) {
        this.previewVersion = live;
        this.previewKey = key;
      }
      const wait = answer?.items?.[0]?.wait;
      const sender = wait && handles.displayPerson(wait.author_id);
      const words = wait?.text && withoutInlineEmphasis(wait.text).replace(/\s+/g, ' ').trim();
      this.paint(sender, words);
    });
    this.version = 0;
    this.count(0);
    this.stick = () => {
      const top = row.getBoundingClientRect().top - rail.getBoundingClientRect().top;
      row.toggleAttribute('data-clear-close', rail.scrollTop > 0 && top < this.padding + 44);
      row.toggleAttribute('data-stuck', rail.scrollTop > 0 && top <= this.padding + .5);
    };
    let height;
    this.sizes = new doc.defaultView.ResizeObserver(entries => {
      const size = entries?.find(entry => entry.target === row)?.borderBoxSize?.[0];
      if (size) height = Math.round(size.blockSize);
      else if (height === undefined || entries?.some(entry => entry.target === row)) height = row.offsetHeight;
      if (!height) return;
      this.padding = parseFloat(doc.defaultView.getComputedStyle(rail).paddingTop);
      this.stick();
      rail.style.setProperty('--ol-for-you-height', height + 'px');
    });
    this.sizes.observe(row);
    this.sizes.observe(rail);
    rail.addEventListener('scroll', this.stick, { passive: true });
  }

  count(waiting) {
    if (waiting === this.waiting) return;
    this.waiting = waiting;
    this.tally.textContent = waiting ? String(waiting) : '';
    this.row.toggleAttribute('data-empty', !waiting);
    this.clear();
    if (waiting) this.refresh();
  }

  paint(sender, words) {
    const preview = sender && words ? sender + ': ' + words : '';
    if (this.preview.textContent !== preview) this.preview.textContent = preview;
    const name = this.waiting ? 'For you, ' + this.waiting + (preview ? ': ' + sender + ', ' + words : '')
      : 'For you, nothing needs you';
    if (this.row.getAttribute('aria-label') !== name) this.row.setAttribute('aria-label', name);
  }

  clear() {
    this.version++;
    this.previewVersion = null;
    this.paint();
  }

  dispose() {
    this.sizes.disconnect();
    this.rail.removeEventListener('scroll', this.stick);
    this.rail.style.removeProperty('--ol-for-you-height');
    this.row.remove();
  }
}
