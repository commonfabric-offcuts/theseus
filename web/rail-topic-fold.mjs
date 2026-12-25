// The outline's topic fold (item 828): seven visible rows chosen so nothing
// needing the reader folds, followed by an explicit "＋ N more topics" /
// "− Show fewer" button remembered per outcome on this device.
import { revealTopicGroup, topicFoldIndex } from './topic-navigation.mjs';

export const TOPICS_AT_REST = 7;
export const topicFoldStorageKey = (workspaceId, scope = null) =>
  workspaceId ? (scope ? `aim-next.topic-fold.${scope}:${workspaceId}` : `aim-next.topic-fold.${workspaceId}`) : null;
export const foldButtonWords = (foldedCount, expanded) =>
  expanded ? '− Show fewer' : foldedCount === 1 ? '＋ 1 more topic' : `＋ ${foldedCount} more topics`;
export const needsReader = row =>
  row.getAttribute('aria-current') === 'page' ||
  row.hasAttribute('data-cover-waiting') ||
  Boolean(row.querySelector?.('.rail-pip, .topic-state.mine, .unread-count'));

export function chooseVisibleTopics(rows, limit = TOPICS_AT_REST, kept = null) {
  const needed = new Set(rows.filter(row => needsReader(row) || kept?.has(row.dataset.topicId)));
  const quietSlots = Math.max(0, limit - needed.size);
  const quiet = rows.filter(row => !needed.has(row)).slice(0, quietSlots);
  const chosen = new Set([...needed, ...quiet]);
  return rows.filter(row => chosen.has(row));
}

const plainClick = event =>
  !event || (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && (event.button ?? 0) === 0);
const addListener = (target, type, fn, options) => target?.addEventListener?.(type, fn, options);

export class RailTopicFold {
  constructor({ area, host, footer, button = null, workspaceId = null, scope = null, storage = null, doc = area.ownerDocument, listen = addListener, afterMeasure }) {
    Object.assign(this, { area, host, footer, doc, win: doc?.defaultView, afterMeasure });
    this.workspaceId = workspaceId ?? area.closest?.('.ol-outcome')?.dataset?.workspaceId ?? null;
    this.scopeSource = scope;
    this.storage = storage;
    this.frame = null; this.disposed = false; this.dirty = true;
    this.pointed = false; this.owed = false; this.visibleIds = null;
    this.foldedNodes = new Set();
    this.button = button ?? area.querySelector?.('.ol-topic-more') ?? null;
    if (!this.button && doc?.createElement) {
      const made = doc.createElement('button');
      made.type = 'button'; made.className = 'ol-topic-more'; made.hidden = true;
      made.dataset.foldToggle = 'true';
      if (footer?.parentNode === area && area.insertBefore) area.insertBefore(made, footer);
      else area.append?.(made);
      this.button = made;
    }
    this.lastScope = undefined;
    this.defaultExpanded = false;
    this.expanded = false;
    this.refreshScope();
    // Detached HTML documents have no browsing context. Leave their list
    // available; there is no viewport, pointer or animation frame to fold for.
    if (!this.win || !this.win.requestAnimationFrame) {
      if (this.button) this.button.hidden = true;
      return;
    }
    this.onToggle = event => {
      if (!plainClick(event)) return;
      if (event) { event.preventDefault?.(); event.stopPropagation?.(); }
      this.setExpanded(!this.expanded);
      if (this.button && this.doc.activeElement !== this.button) this.button.focus?.({ preventScroll: true });
    };
    if (this.button) this.button.onclick = this.onToggle;

    this.enter = event => { if (event?.pointerType !== 'touch') this.pointed = true; };
    this.leave = () => { this.pointed = false; this.flushOwed(); };
    this.blur = event => {
      // A focused link outside the usual slots gets its own exception.
      // Release it even when focus stays within this outcome.
      const id = event?.target?.dataset?.topicId;
      if (id && event.target.parentElement === this.host && !this.expanded &&
          this.visibleIds && !this.visibleIds.has(id)) this.invalidate();
      if (event?.relatedTarget) {
        if (!this.area.contains(event.relatedTarget)) this.flushOwed();
      } else {
        queueMicrotask(() => { if (!this.disposed && !this.focusInside()) this.flushOwed(); });
      }
    };
    this.localEvents = [
      ['pointerenter', this.enter], ['pointermove', this.enter, { passive: true }],
      ['pointerleave', this.leave], ['pointercancel', this.leave], ['focusout', this.blur],
    ];
    for (const args of this.localEvents) area.addEventListener?.(...args);

    this.invalidate = () => { if (!this.disposed) { this.dirty = true; this.soon(); } };
    this.changed = records => !records || records.some(record => {
      if (this.button && (record.target === this.button || this.button.contains?.(record.target))) return false;
      if (record.target === this.area && record.type === 'attributes' && record.attributeName === 'data-rail-folded') return false;
      return record.type !== 'attributes' || record.oldValue !== record.target.getAttribute(record.attributeName);
    });
    if (this.win.MutationObserver) {
      this.mutations = new this.win.MutationObserver(records => {
        if (this.disposed) return;
        this.syncDossiers();
        if (this.changed(records)) this.invalidate();
      });
      this.mutations.observe(area, { childList: true, subtree: true, attributes: true,
        characterData: true, attributeOldValue: true,
        attributeFilter: ['hidden', 'inert', 'open', 'aria-current', 'class', 'data-cover-waiting', 'src'] });
      for (let parent = area.parentElement; parent; parent = parent.parentElement) {
        this.mutations.observe(parent, { attributes: true, attributeOldValue: true,
          attributeFilter: ['hidden', 'inert', 'open', 'class', 'data-only', 'style'] });
      }
    }
    if (this.win.ResizeObserver) {
      this.sizes = new this.win.ResizeObserver(this.invalidate);
      this.sizes.observe(host); if (footer) this.sizes.observe(footer);
    }
    listen(this.win, 'resize', this.invalidate);
    area.addEventListener?.('load', this.invalidate, true);
    if (doc.fonts) listen(doc.fonts, 'loadingdone', this.invalidate);
    this.soon();
  }
  currentScope() {
    return typeof this.scopeSource === 'function' ? this.scopeSource() : this.scopeSource;
  }
  storageKey() {
    const scope = this.currentScope();
    // The strip and ordinary outline have opposite defaults. Keep a
    // person's explicit choices in each layout independent of the other.
    return topicFoldStorageKey(this.workspaceId, this.defaultExpanded ? 'monograms.' + scope : scope);
  }
  refreshScope() {
    const scope = this.currentScope();
    if (scope !== this.lastScope) {
      this.lastScope = scope;
      this.expanded = this.readStored();
    }
  }
  readStored() {
    const key = this.storageKey();
    if (!key || !this.storage) return this.defaultExpanded;
    try {
      const value = this.storage.getItem(key);
      return this.defaultExpanded ? value !== 'folded' : value === 'open';
    } catch { return this.defaultExpanded; }
  }
  writeStored(open) {
    const key = this.storageKey();
    if (!key || !this.storage) return;
    try {
      if (open === this.defaultExpanded) this.storage.removeItem(key);
      else this.storage.setItem(key, open ? 'open' : 'folded');
    } catch { /* choice still holds in this page */ }
  }
  setExpanded(open) {
    const next = Boolean(open);
    this.expanded = next;
    this.writeStored(next);
    if (this.frame !== null) { this.win?.cancelAnimationFrame?.(this.frame); this.frame = null; }
    this.measure(true);
  }
  syncInitial(defaultExpanded = false) {
    if (this.disposed || !this.win) return;
    const changed = this.defaultExpanded !== defaultExpanded;
    if (changed) {
      this.defaultExpanded = defaultExpanded;
      this.expanded = this.readStored();
    }
    if ((!changed && this.visibleIds !== null) || !this.host?.children?.length) return;
    if (this.frame !== null) { this.win?.cancelAnimationFrame?.(this.frame); this.frame = null; }
    this.measure(changed);
  }
  focusInside() {
    const active = this.doc?.activeElement;
    return Boolean(active && active !== this.doc.body && this.area.contains?.(active));
  }
  flushOwed() {
    if (this.disposed || !this.owed || this.pointed || this.focusInside()) return;
    if (this.frame !== null) { this.win?.cancelAnimationFrame?.(this.frame); this.frame = null; }
    this.measure(true);
  }
  foldNode(node) {
    if (node.dataset.railFold !== 'folded') node.dataset.railFold = 'folded';
    if (!node.hidden) node.hidden = true;
    this.foldedNodes.add(node);
  }
  unfoldNode(node) {
    if (node.dataset?.railFold === 'folded') {
      delete node.dataset.railFold;
      if (node.hidden) node.hidden = false;
    }
    this.foldedNodes.delete(node);
  }
  clearMovedRows() {
    for (const node of [...this.foldedNodes]) {
      if ((node.parentNode ?? node.parent) !== this.host) this.unfoldNode(node);
    }
    for (const node of this.area.querySelectorAll?.('[data-rail-fold=folded]') ?? []) {
      if ((node.parentNode ?? node.parent) !== this.host) this.unfoldNode(node);
    }
  }
  syncDossiers() {
    this.clearMovedRows();
    const children = [...(this.host?.children ?? [])];
    const parents = new Map();
    for (const node of children) if (node.matches?.('a[data-topic-id]')) parents.set(node.dataset.topicId, node);
    for (const node of children) {
      const parentId = node.dataset?.parentTopicId;
      if (!parentId) continue;
      const parent = parents.get(parentId);
      if (parent && (parent.dataset.railFold === 'folded' || parent.hidden)) {
        this.foldNode(node);
      } else if (node.dataset.railFold === 'folded') {
        this.unfoldNode(node);
      }
    }
  }
  soon() {
    const records = this.mutations?.takeRecords?.();
    this.syncDossiers();
    if (records?.length && this.changed(records)) this.dirty = true;
    if (!this.dirty) return;
    if (this.disposed || this.frame !== null || !this.win?.requestAnimationFrame) return;
    this.frame = this.win.requestAnimationFrame(() => { this.frame = null; this.measure(); });
  }
  positionButton() {
    const { host, button, doc } = this;
    const before = host.children[topicFoldIndex(host.children)] ?? null;
    // With no trailing folder the original slot after the list already works.
    const current = button.parentElement === host ? button.nextElementSibling : null;
    if (current === before) return;
    const focused = doc.activeElement === button;
    host.insertBefore(button, before);
    if (focused && doc.activeElement !== button) button.focus({ preventScroll: true });
  }
  measure(force = false) {
    if (this.disposed || !this.win) return;
    this.dirty = false;
    this.refreshScope();
    this.clearMovedRows();
    const current = this.area.querySelector?.('a[aria-current=page]');
    revealTopicGroup(current?.closest?.('details.topic-group'));
    const onlyNew = this.area.closest?.('.outline')?.dataset?.only === 'new';
    const all = [...(this.host?.children ?? [])].filter(node =>
      node.matches?.('a[data-topic-id]') && (!node.hidden || node.dataset.railFold === 'folded'));
    // The outcome pencil occupies a quiet slot until the link takes its
    // place. A folder pencil is nested and never uses a root-level slot.
    const limit = TOPICS_AT_REST - (this.editing?.isConnected ? 1 : 0);
    if (onlyNew || all.length <= limit) {
      for (const row of all) this.unfoldNode(row);
      this.syncDossiers();
      this.area.removeAttribute?.('data-rail-folded');
      if (this.button) {
        if (!this.button.hidden) this.button.hidden = true;
        this.button.setAttribute('aria-expanded', String(this.expanded));
      }
      this.visibleIds = null;
      this.owed = false;
      this.mutations?.takeRecords?.();
      this.afterMeasure?.();
      return;
    }
    const ideal = chooseVisibleTopics(all, limit, this.visitRows);
    const wantedIds = new Set(ideal.map(row => row.dataset.topicId));
    const presentIds = new Set(all.map(row => row.dataset.topicId));
    // Between publish and admission the new link replaces the title
    // field. Keep its slot even when all seven spots are spoken for.
    if (presentIds.has(this.arriving)) wantedIds.add(this.arriving);
    const currentInHost = all.find(row => row.getAttribute('aria-current') === 'page') ?? null;
    const mustRevealCurrent = Boolean(currentInHost && this.visibleIds && !this.visibleIds.has(currentInHost.dataset.topicId));
    const hold = !this.expanded && !force && !mustRevealCurrent && this.visibleIds !== null && (this.pointed || this.focusInside());
    let activeIds = wantedIds;
    if (hold) {
      const keptIds = new Set([...this.visibleIds].filter(id => presentIds.has(id)));
      const same = wantedIds.size === keptIds.size && [...wantedIds].every(id => keptIds.has(id));
      if (!same) {
        this.owed = true;
        activeIds = keptIds;
      } else {
        this.owed = false;
        this.visibleIds = wantedIds;
      }
    } else {
      this.owed = false;
      this.visibleIds = wantedIds;
    }

    // Keep focus separate from visibleIds so the normal pointer/focus
    // hold cannot retain this extra row after the keys have moved on.
    const focused = this.expanded ? null : this.doc.activeElement;
    let foldableCount = 0;
    for (const row of all) {
      const inFoldedSet = row !== focused && !activeIds.has(row.dataset.topicId);
      if (inFoldedSet) foldableCount++;
      const show = this.expanded || !inFoldedSet;
      if (show) this.unfoldNode(row);
      else this.foldNode(row);
    }
    this.syncDossiers();

    const activelyFolding = !this.expanded && foldableCount > 0;
    if (this.area.hasAttribute?.('data-rail-folded') !== activelyFolding) {
      this.area.toggleAttribute?.('data-rail-folded', activelyFolding);
    }

    if (this.button) {
      const showButton = foldableCount > 0;
      if (this.button.hidden !== !showButton) this.button.hidden = !showButton;
      const expandedText = String(this.expanded);
      if (this.button.getAttribute('aria-expanded') !== expandedText) {
        this.button.setAttribute('aria-expanded', expandedText);
      }
      if (showButton) {
        this.positionButton();
        const words = foldButtonWords(foldableCount, this.expanded);
        if (this.button.textContent !== words) this.button.textContent = words;
      }
    }
    this.mutations?.takeRecords?.();
    this.afterMeasure?.();
  }
  dispose() {
    this.disposed = true;
    this.mutations?.disconnect(); this.sizes?.disconnect();
    this.win?.removeEventListener?.('resize', this.invalidate);
    this.area.removeEventListener?.('load', this.invalidate, true);
    this.doc.fonts?.removeEventListener?.('loadingdone', this.invalidate);
    if (this.frame !== null) this.win?.cancelAnimationFrame?.(this.frame);
    this.frame = null;
    for (const args of this.localEvents ?? []) this.area.removeEventListener?.(...args);
    if (this.button && this.button.onclick === this.onToggle) this.button.onclick = null;
    this.foldedNodes.clear();
  }
}
