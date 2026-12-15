import { afterPaint } from './after-paint.mjs';
import { holdInteraction } from './interaction-anchor.mjs';
import { followPlainLink, routeHref, topicWikiTarget } from './topic-navigation.mjs';

const previewLimit = 4;
const phoneWidth = '(max-width: 760px)';
function moreLabel(kind, rows, total, questions) {
  if (kind === 'chart') return total > rows ? 'Open the chart ›' : '';
  const rest = total > rows;
  if (kind !== 'timeline') return rest ? 'All ' + total.toLocaleString() + ' ›' : '';
  const parts = [];
  if (rest) parts.push('All ' + total.toLocaleString() + ' dates');
  if (questions) parts.push(questions.toLocaleString() + (questions === 1 ? ' open question' : ' open questions'));
  return parts.length ? parts.join(' · ') + ' ›' : '';
}

export class WikiFirstTabPreviews {
  constructor(frame, renderers) {
    this.frame = frame;
    this.renderers = renderers;
    this.blocks = new Map();
  }

  clear() {
    this.reads?.abort();
    this.root?.remove();
    this.root = null;
    this.blocks.clear();
  }

  isFirstTab(section) {
    const frame = this.frame;
    const first = frame.sections.find(name => name !== 'Notes' && !(frame.homeAsPage && name === 'Open questions'))
      ?? frame.sections.find(name => name !== 'Notes');
    return section === first;
  }

  mount(reading, section) {
    const frame = this.frame;
    if (!this.isFirstTab(section)) return;
    const sections = frame.sectionDetails ?? [];
    const selected = sections.find(item => item.name === section);
    if (selected?.kind && selected.kind !== 'sentences') return;
    const details = sections.filter(item => item.name !== section && item.name !== 'Notes' && Object.hasOwn(this.renderers, item.kind))
      .slice(0, previewLimit);
    if (this.root?.parentElement !== reading) {
      this.clear();
      this.root = frame.node('div', 'wiki-first-tab-previews');
      reading.querySelector('.wiki-section-prose').before(this.root);
    }
    for (const [name, block] of this.blocks) {
      if (details.some(detail => detail.name === name && detail.kind === block.kind)) continue;
      block.root.remove();
      this.blocks.delete(name);
    }
    for (const [index, detail] of details.entries()) {
      let block = this.blocks.get(detail.name);
      if (!block) {
        block = this.makeBlock(detail);
        this.blocks.set(detail.name, block);
      }
      if (this.root.children[index] !== block.root) {
        this.root.insertBefore(block.root, this.root.children[index] ?? null);
      }
    }
  }

  makeBlock({ name, kind, row_count }) {
    const frame = this.frame;
    const root = frame.node('section', 'wiki-first-tab-preview');
    root.dataset.previewKind = kind;
    const heading = frame.node('h3', 'knowledge-small-caps');
    heading.append(this.sectionLink(name));
    const body = frame.node('div', 'wiki-first-tab-preview-body wiki-view-body');
    body.setAttribute('aria-busy', 'true');
    if (Number.isSafeInteger(row_count) && row_count >= 0) {
      body.style.setProperty('--wiki-preview-row-count', String(row_count));
    }
    const more = this.sectionLink(name, '');
    more.classList.add('wiki-first-tab-more');
    more.hidden = true;
    root.append(heading, body, more);
    return { name, kind, root, body, more };
  }

  sectionLink(name, words = name) {
    const frame = this.frame;
    const link = frame.node('a', 'wiki-first-tab-section-link', words);
    link.href = routeHref(topicWikiTarget(frame.wiki.topic_id, frame.wiki.id, frame.page.id, name));
    link.onclick = event => followPlainLink(event, () => frame.chooseSection(name, true));
    return link;
  }

  async load(section, read) {
    const frame = this.frame;
    if (frame.fieldMode || !this.root?.isConnected || !this.blocks.size) return;
    if (!this.isFirstTab(section)) return;
    this.reads?.abort();
    const reads = this.reads = new AbortController();
    const { pageAbort, page } = frame;
    const current = () => frame.active() && !pageAbort.signal.aborted && !reads.signal.aborted &&
      frame.section === section && this.root?.isConnected && !frame.fieldMode;
    const phone = frame.doc.defaultView.matchMedia(phoneWidth);
    phone.addEventListener('change', () => {
      for (const block of this.blocks.values()) {
        block.height = 0;
        block.root.style.removeProperty('min-block-size');
        void block.paint?.();
      }
    }, { signal: reads.signal });
    await new Promise(resolve => afterPaint(frame.doc.defaultView, resolve));
    if (!current()) return;
    await Promise.all([...this.blocks.values()].map(block => this.loadBlock(block, page, current, reads.signal, read)));
  }

  async loadBlock(block, page, current, signal, read) {
    const frame = this.frame;
    const attached = () => current() && this.blocks.get(block.name) === block;
    block.paint = null;
    const now = new Date();
    const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    const { kind } = block;
    const args = {
      wiki_id: frame.wiki.id, page_id: page.id, section: block.name, preview: true,
      limit: kind === 'chart' ? 100 : 6,
      ...(kind === 'timeline' && { timeline_day_ms: today }),
    };
    const readView = read ?? ((name, input) => frame.view(name, input, signal, attached, 'background'));
    try {
      const [answer, rendering] = await Promise.all([readView('knowledge_page_view', args), this.renderers[kind]()]);
      if (!attached()) return;
      if (answer.page_id !== page.id || answer.section !== block.name || answer.view?.kind !== kind) {
        throw Error('The preview belongs to a different section.');
      }
      await (rendering.preparePreview ?? rendering.beforeViewPaint)?.(frame.doc);
      const paint = block.paint = async () => {
        if (!await this.canPaint(block, attached, signal)) return;
        this.paintBlock(block, page, answer, rendering, today, now);
      };
      await paint();
    } catch (error) {
      if (!await this.canPaint(block, attached, signal)) return;
      const restorePosition = this.holdPosition(block);
      this.keepRoom(block);
      block.root.hidden = false;
      block.snapshot = null;
      block.body.hidden = false;
      block.body.removeAttribute('aria-busy');
      const invalid = error.details?.error?.code === 'CHART_VALUE_INVALID';
      if (invalid) block.body.replaceChildren(frame.node('p', 'knowledge-status', error.message));
      else {
        const retry = frame.button('Couldn’t load. Try again', () => {
          retry.disabled = true;
          void this.loadBlock(block, page, current, signal);
        }, 'knowledge-link');
        block.body.replaceChildren(retry);
      }
      block.more.hidden = true;
      restorePosition?.();
    }
  }

  async canPaint(block, attached, signal) {
    const { doc, pageBody } = this.frame;
    while (await this.frame.canPaintWikiList(pageBody, attached)) {
      if (!attached()) return false;
      const selection = doc.getSelection();
      if (!selection?.rangeCount || selection.isCollapsed || !selection.getRangeAt(0).intersectsNode(block.body)) return true;
      await new Promise(resolve => {
        const finish = () => {
          doc.removeEventListener('selectionchange', finish);
          signal.removeEventListener('abort', finish);
          resolve();
        };
        doc.addEventListener('selectionchange', finish, { once: true });
        signal.addEventListener('abort', finish, { once: true });
      });
    }
    return false;
  }

  paintBlock(block, page, answer, rendering, today, now) {
    const frame = this.frame;
    const { kind } = block;
    if (kind === 'checklist' && !block.controls) {
      block.controls = rendering.createControls({
        host: frame.node('div'), page, section: block.name, actorName: frame.card.actorName,
        writing: frame.writing, ...frame.proposals,
        current: () => frame.active() && this.blocks.get(block.name) === block && block.root.isConnected,
        refresh: () => frame.refreshAfterProposalChange(),
      });
    }
    if (block.controls?.holding()) return;
    const { total, questions = 0 } = answer;
    const phone = frame.doc.defaultView.matchMedia(phoneWidth).matches;
    const items = phone && kind !== 'chart' ? answer.items.slice(0, 3) : answer.items;
    const snapshot = JSON.stringify([answer.view, items, total, questions, block.controls?.snapshot?.()]);
    if (snapshot === block.snapshot) return;
    const restorePosition = this.holdPosition(block);
    const focus = frame.doc.activeElement;
    const focused = block.body.contains(focus) ? focus : null;
    const opener = block.body.contains(frame.card.cardOpener) ? frame.card.cardOpener : null;
    block.snapshot = snapshot;
    this.keepRoom(block);
    block.body.removeAttribute('aria-busy');
    block.root.hidden = !items.length && !total && !questions;
    const showRows = Boolean(items.length) && (kind !== 'chart' || items.length === total);
    block.body.hidden = !showRows;
    if (showRows) {
      rendering.renderView({
        host: block.body, view: answer.view, items: kind === 'timeline' ? items.slice().reverse() : items,
        hasMore: total > items.length, today, now: now.getTime(), ...block.controls?.renderProps,
        pendingRows: undefined, preview: true,
        openFact: (id, opener, recordFields) => frame.card.showCard(id, opener, false, null, { recordFields }),
        openPage: id => frame.openPage(id, true),
        openSource: (source, opener) => frame.card.openSource(source, opener),
        addSources: (host, sources) => frame.card.addSources(host, sources),
      });
    }
    const label = moreLabel(kind, items.length, total, questions);
    block.more.hidden = !label;
    block.more.textContent = label;
    if (showRows) this.keepRoom(block);
    else {
      block.height = 0;
      block.root.style.removeProperty('min-block-size');
    }
    if (opener) frame.restoreFactOpener(block.body, opener);
    if (focused?.isConnected) focused.focus({ preventScroll: true });
    else if (focused?.dataset.factId) {
      block.body.querySelector(`[data-fact-id="${CSS.escape(focused.dataset.factId)}"]`)?.focus({ preventScroll: true });
    }
    restorePosition?.();
  }

  holdPosition(block) {
    const { doc, pageBody } = this.frame;
    const port = doc.scrollingElement;
    if (!port?.scrollTop) return null;
    const blocks = block.root.getBoundingClientRect();
    const below = node => node && pageBody.contains(node) && !block.root.contains(node)
      && node.getBoundingClientRect().top >= blocks.bottom - 1
      && node.getBoundingClientRect().bottom > 0 && node.getBoundingClientRect().top < doc.defaultView.innerHeight;
    const selection = doc.getSelection();
    const end = selection?.focusNode;
    const selected = end?.nodeType === 3 ? end.parentElement : end;
    if (!selection?.isCollapsed && below(selected)) return holdInteraction(port, { node: selected, selection });
    const focus = doc.activeElement;
    if (below(focus)) return holdInteraction(port, { node: focus });
    const candidates = pageBody.querySelectorAll('.wiki-first-tab-preview:not([hidden]), .wiki-prose-sentence, .wiki-prose-fact, .wiki-documents-list');
    const anchor = [...candidates].find(below);
    return anchor ? holdInteraction(port, { node: anchor }) : null;
  }

  keepRoom(block) {
    const height = block.root.getBoundingClientRect().height;
    if (height > (block.height ?? 0)) {
      block.height = height;
      block.root.style.minBlockSize = height + 'px';
    }
  }
}
