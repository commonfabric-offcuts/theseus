const gutter = 8;
const gap = 6;

export class WikiFactCard {
  constructor(dialog, column, close) {
    this.dialog = dialog;
    this.column = column;
    this.window = dialog.ownerDocument.defaultView;
    this.phone = this.window.matchMedia('(max-width: 760px)');
    this.close = close;
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    dialog.addEventListener('click', event => {
      if (this.phone.matches && event.target === dialog) close();
    });
    dialog.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    });
  }

  show(anchor) {
    this.hide();
    this.anchor = anchor;
    const dialog = this.dialog;
    if (this.phone.matches) {
      dialog.showModal();
    } else {
      dialog.show();
      this.place();
    }
    if (!dialog.open) return;
    this.events = new AbortController();
    const { signal } = this.events;
    this.phone.addEventListener('change', () => this.close(), { signal });
    if (this.phone.matches) return;
    this.window.addEventListener('scroll', () => this.place(), { capture: true, passive: true, signal });
    this.window.addEventListener('resize', () => this.place(), { passive: true, signal });
    this.resize = new ResizeObserver(() => this.place());
    for (const node of [dialog, this.column, anchor]) this.resize.observe(node);
  }

  reanchor(anchor) {
    this.resize?.unobserve(this.anchor);
    this.anchor = anchor;
    this.resize?.observe(anchor);
    this.place();
  }

  place() {
    const { anchor, dialog, column, window } = this;
    if (!dialog.open || this.phone.matches) return;
    const bounds = column.getBoundingClientRect();
    const value = anchor.getBoundingClientRect();
    const left = Math.max(bounds.left, 0) + gutter;
    const right = Math.min(bounds.right, window.innerWidth) - gutter;
    const header = dialog.ownerDocument.querySelector('.topic-header-bar')?.getBoundingClientRect().bottom ?? 0;
    const top = Math.max(0, header) + gutter;
    const bottom = window.innerHeight - gutter;
    if (!anchor.isConnected || !anchor.getClientRects().length || value.bottom <= top - gutter ||
        value.top >= bottom + gutter || value.right <= left - gutter || value.left >= right + gutter ||
        right <= left || bottom <= top) {
      this.close(false);
      return;
    }
    // Measure natural height separately from the scrollable box, so a card
    // shrunk below one value can still flip above another.
    dialog.style.maxWidth = `${right - left}px`;
    const border = dialog.offsetHeight - dialog.clientHeight;
    const height = dialog.firstElementChild.getBoundingClientRect().height + border;
    const below = bottom - value.bottom - gap;
    const above = value.top - gap - top;
    const flip = height > below && (height <= above || above > below);
    const available = Math.max(0, flip ? above : below);
    dialog.style.maxHeight = `${available}px`;
    const box = dialog.getBoundingClientRect();
    const x = Math.min(Math.max(value.left, left), right - box.width);
    dialog.style.left = `${x}px`;
    dialog.style.top = `${flip ? value.top - gap - box.height : value.bottom + gap}px`;
  }

  hide() {
    this.events?.abort();
    this.resize?.disconnect();
    this.anchor = null;
    if (this.dialog.open) this.dialog.close();
    for (const property of ['top', 'left', 'max-height', 'max-width']) this.dialog.style.removeProperty(property);
  }
}
