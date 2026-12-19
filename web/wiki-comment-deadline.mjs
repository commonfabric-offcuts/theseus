import { linkWords } from './links.mjs';

const calendarDate = new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric', timeZone: 'UTC' });
const maxDelay = 2 ** 31 - 1;

export function commentDeadline(fact, now = Date.now()) {
  if (!fact) return null;
  if (fact.date_ms == null) return { title: 'No date to comment yet', expires: null };
  const date = new Date(fact.date_ms);
  if (!Number.isFinite(date.getTime())) return null;
  // Wiki dates are UTC calendar labels. The day ends at midnight for the reader.
  const expires = new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1).getTime();
  return now < expires ? { title: 'You can comment until ' + calendarDate.format(date), expires } : null;
}

export async function readCommentFact(scope, first, read, current) {
  let response = first ?? await read({ ...scope, limit: 100 });
  const seen = new Set();
  while (current()) {
    if (response.page.id !== scope.page_id) throw Error('The comment fact belongs to a different page.');
    const fact = response.items.find(item => item.kind !== 'question' && item.state === 'current' &&
      item.field?.toLowerCase() === 'you can');
    if (fact || !response.next_cursor) return fact ?? null;
    const cursor = JSON.stringify(response.next_cursor);
    if (seen.has(cursor)) throw Error('The next comment facts could not be read.');
    seen.add(cursor);
    response = await read({ ...scope, limit: 100, cursor: response.next_cursor });
  }
  return null;
}

export class WikiCommentDeadline {
  constructor(frame, { home = false, current, pressHost, fallback }) {
    Object.assign(this, { frame, current, pressHost, fallback });
    this.root = frame.node('aside', 'wiki-comment-deadline');
    this.root.hidden = true;
    this.title = frame.button('', () => {
      if (this.fact && this.current()) frame.card.showCard(this.fact.fact_id, this.title);
    }, 'wiki-comment-deadline-title');
    if (home) this.root.append(frame.node('h4', 'knowledge-small-caps', 'Your say'));
    this.details = frame.node('p', 'wiki-comment-deadline-details');
    this.root.append(this.title, this.details);
  }

  async load(scope, first = null) {
    const key = JSON.stringify(scope);
    if (key !== this.key) this.clear();
    else this.reading?.abort();
    this.key = key;
    const reading = this.reading = new AbortController();
    const current = () => this.current() && !reading.signal.aborted;
    try {
      // A table can append rows before its sentences arrive. Only a new
      // deadline load or leaving the section should supersede that result.
      const initial = await first;
      if (!current()) return;
      const fact = await readCommentFact(scope, initial, args =>
        this.frame.view('knowledge_page', args, reading.signal, current, 'background'), current);
      if (!await this.frame.canPaintWikiList(this.pressHost(), current)) return;
      this.fact = fact;
      this.paint();
    } catch (error) {
      if (!current()) return;
      if (error.details?.error?.code === 'FORBIDDEN') this.clear();
      // A transient read failure leaves the existing box until another successful read.
    }
  }

  paint() {
    clearTimeout(this.timer);
    const deadline = commentDeadline(this.fact);
    if (!deadline) {
      this.hide();
      return;
    }
    const { title, expires } = deadline;
    const fact = this.fact;
    if (this.title.dataset.factId !== fact.fact_id) this.releaseOpener();
    this.title.dataset.factId = fact.fact_id;
    if (this.title.textContent !== title) this.title.textContent = title;
    if (this.words !== fact.words) {
      this.words = fact.words;
      linkWords(this.details, fact.words);
    }
    this.root.hidden = false;
    if (expires != null) {
      const current = () => this.current() && this.fact === fact;
      this.timer = setTimeout(async () => {
        if (await this.frame.canPaintWikiList(this.pressHost(), current)) this.paint();
      }, Math.min(maxDelay, Math.max(1, expires - Date.now())));
    }
  }

  hide() {
    if (this.root.hidden) return;
    const doc = this.root.ownerDocument;
    const focus = this.root.contains(doc.activeElement);
    this.releaseOpener();
    this.root.hidden = true;
    if (focus) this.fallback()?.focus({ preventScroll: true });
  }

  releaseOpener() {
    if (this.frame.card.cardOpener !== this.title) return;
    const id = CSS.escape(this.title.dataset.factId ?? '');
    const replacement = [...this.pressHost().querySelectorAll(`[data-fact-id="${id}"]`)]
      .find(node => !this.root.contains(node) && node.getClientRects().length);
    if (replacement) this.frame.card.reanchorWikiFact(this.title, replacement);
    else this.frame.card.closeCard(false);
  }

  clear() {
    this.reading?.abort();
    clearTimeout(this.timer);
    this.key = null;
    this.fact = null;
    this.hide();
  }
}
