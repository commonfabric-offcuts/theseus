import { keepWindowOverlayScroll } from './window-scroll.mjs';
import { followTeamCommits, loadTeamCardViews, teamStatus, topicAgentWaitSummary } from './team-page.mjs';
import { readFailure } from './freshness.mjs';
import { dismissPopoverOnPress } from './dismiss.mjs';
import { routeHref, topicTarget } from './topic-navigation.mjs';
import { timeNode } from './times.mjs';

const inset = 8;
const minimumWindowRoom = 220;
const detailViews = new Set(['workspace_team_cards', 'workspace_team_card_outputs']);
const detailMaxAge = 60_000;

// The grid still loads batches. A single-card reader can reuse the confirmed
// row for this document's current reading position without opening the grid.
export function teamCardReader(read, revision) {
  let generation;
  const groups = new Map();
  return async (name, args, { preferCached = false, signal } = {}) => {
    if (!detailViews.has(name)) return read(name, args, signal);
    const started = revision();
    if (generation !== started) {
      generation = started;
      groups.clear();
    }
    const key = JSON.stringify([name, args.workspace_id, args.time_zone]);
    const rows = groups.get(key) ?? new Map();
    groups.set(key, rows);
    const hit = args.actor_ids.length === 1 && rows.get(args.actor_ids[0]);
    if (preferCached && started !== null && hit && Date.now() - hit.at < detailMaxAge && !signal?.aborted) {
      return { items: [hit.item] };
    }
    const answer = await read(name, args, signal);
    const current = started === revision() && !signal?.aborted;
    if (preferCached && !current) return null;
    if (started !== null && current) {
      for (const item of answer.items ?? []) {
        if (args.actor_ids.includes(item.actor_id)) rows.set(item.actor_id, { at: Date.now(), item });
      }
    }
    return answer;
  };
}

function element(doc, tag, className, words = '') {
  const node = doc.createElement(tag);
  node.className = className;
  if (words) node.textContent = words;
  return node;
}

function pendingRow(node) {
  node.setAttribute('data-pending', '');
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function linkTo(doc, words, href) {
  const link = element(doc, 'a', 'window-agent-link', words);
  link.href = href;
  return link;
}

function replaceDetail(node, key, children, fallback) {
  if (node.detailKey === key) return;
  node.detailKey = key;
  const active = node.ownerDocument.activeElement;
  const href = node.contains(active) ? active.getAttribute('href') : null;
  node.removeAttribute('data-pending');
  node.removeAttribute('aria-hidden');
  node.replaceChildren(...children);
  if (href) {
    const link = [...node.querySelectorAll('a')].find(candidate => candidate.getAttribute('href') === href);
    (link ?? fallback).focus({ preventScroll: true });
  }
}

const refused = error => ['authority', 'forbidden', 'reconnect'].includes(readFailure(error).kind);

export class WindowAgentCard {
  constructor({ anchor, agent, name, color, valid, shell, live, read, readSingle, waiting, waitingAt, topicAgents, onClose }) {
    Object.assign(this, { anchor, agent, valid, readSingle, waiting, waitingAt, topicAgents, onClose });
    const doc = this.doc = anchor().ownerDocument;
    const win = this.win = doc.defaultView;
    const panel = this.panel = doc.createElement('section');
    panel.className = 'window-agent-card';
    if (color) panel.classList.add(`agent-${color}`);
    panel.dataset.windowAgentCard = '';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', name);
    panel.tabIndex = -1;

    const title = element(doc, 'h2', 'agent-card-name', name);
    const status = this.status = element(doc, 'p', 'agent-card-status', 'Opening agent card…');
    status.setAttribute('role', 'status');
    const waitHost = element(doc, 'section', 'agent-card-waits');
    const count = waiting(agent)?.count;
    waitHost.hidden = !count;
    if (count) waitHost.append(element(doc, 'h3', 'agent-card-label agent-card-waits-title', `For you · ${count}`));
    const queue = element(doc, 'section', 'window-agent-queue');
    this.queue = pendingRow(element(doc, 'p', 'window-agent-queue-line'));
    queue.append(element(doc, 'h3', 'window-agent-label', 'Its queue'), this.queue);
    const outputs = element(doc, 'section', 'window-agent-outputs');
    this.outputs = element(doc, 'ul', 'window-agent-output-list');
    this.outputs.append(...[0, 1].map(() => pendingRow(element(doc, 'li', 'window-agent-output-row'))));
    outputs.append(element(doc, 'h3', 'window-agent-label', 'Latest outputs'), this.outputs);
    const link = this.link = element(doc, 'button', 'agent-card-wait-link', 'Agent view ›');
    link.type = 'button';
    link.disabled = true;
    link.onclick = () => this.openAgent(this.row);
    const message = this.message = element(doc, 'button', 'agent-card-wait-link window-agent-message', 'Message…');
    message.type = 'button';
    message.disabled = true;
    message.onclick = () => this.openAgent(this.row, { focusComposer: true });
    const action = this.action = element(doc, 'footer', 'window-agent-action');
    action.append(link, message);
    panel.append(title, status, waitHost, queue, outputs, action);
    this.entry = { waitHost, waitFallback: link };

    this.listeners = new AbortController();
    const options = { signal: this.listeners.signal, capture: true };
    this.dismissal = dismissPopoverOnPress(doc, panel, target => panel.contains(target) || anchor()?.contains(target),
      restore => this.close(restore), event => {
        const composer = event.target.closest?.('.card-reply-composer');
        return !doc.querySelector('dialog[open]') && !(composer && panel.contains(composer));
      });
    doc.addEventListener('scroll', () => this.place(), { ...options, passive: true });
    win.addEventListener('resize', () => this.place(), options);
    this.placeFrame = 0;
    this.size = new win.ResizeObserver(() => this.schedulePlacement());
    this.size.observe(panel);
    const surface = anchor().closest('.message-window');
    if (surface) this.size.observe(surface);

    keepWindowOverlayScroll(panel);
    doc.body.append(panel);
    this.place();
    panel.focus({ preventScroll: true });
    const failed = error => {
      if (!this.current()) return;
      if (refused(error)) { this.close(true); return; }
      if (!this.row) status.textContent = 'The agent card could not be read.';
    };
    this.refresh = followTeamCommits({ live, doc, load: async () => {
      const answer = await read(!this.row, this.listeners.signal);
      if (!this.current()) return false;
      const row = answer.items.find(row => row.actor_id === agent &&
        row.kind !== 'person' && !row.retired && row.seat_state !== 'ended');
      if (!row) { this.close(true); return false; }
      if (row.now?.since_ms !== this.row?.now?.since_ms || row.now?.state !== this.row?.now?.state) this.working = null;
      this.row = row;
      this.detail = answer.waiting_on_you?.[agent];
      this.detailAt = answer.commit_seq;
      this.paintStatus();
      this.paintQueue();
      this.link.disabled = false;
      this.message.disabled = !row.enabled;
      status.removeAttribute('role');
      const cardViews = this.cardViews ??= await loadTeamCardViews(shell, () => this.current());
      if (!this.current()) return false;
      if (!this.waits) {
        this.waits = new cardViews.AgentCardWaits(doc, topicAgents.reader, () => this.entry);
        this.style = cardViews.mountAgentCardStyle(doc);
      }
      this.paint();
      this.loadDetails(cardViews);
      return true;
    }, onError: failed });
    this.stopLive = live?.listen(event => {
      if (event.kind === 'state' && event.state === 'live' && !event.initial) {
        void this.refresh.refresh().catch(failed);
      }
    });
    void this.refresh.refresh().catch(failed);
  }

  current() {
    const anchor = this.anchor();
    return !this.closed && this.valid() && anchor?.isConnected && Boolean(anchor.getClientRects().length);
  }

  paintStatus() {
    const { doc, row, status } = this;
    const turn = row.now;
    const state = teamStatus(row);
    const where = this.working;
    let words = [state.main];
    if (turn?.state === 'working') {
      words = where ? ['Working in ', linkTo(doc, where.title, routeHref(topicTarget(where.topic_id)))] : ['Working'];
      if (Number.isFinite(turn.since_ms)) words.push(' · since ', timeNode(turn.since_ms, doc));
    } else if (turn?.state === 'idle' && state.detail) {
      words = ['Idle · ', state.detail[0].toLowerCase() + state.detail.slice(1)];
    }
    status.dataset.tone = state.tone;
    replaceDetail(status, JSON.stringify([words.map(word => word.textContent ?? word), where?.topic_id]), words, this.entry.waitLink ?? this.link);
  }

  paintQueue() {
    const { doc, queue, row } = this;
    const { deliveries, asks, pieces } = row.holds ?? {};
    const parts = [];
    if (deliveries?.count) parts.push(`${deliveries.count} message${deliveries.count === 1 ? '' : 's'} to handle`);
    if (asks?.count) parts.push(`${asks.count} ask${asks.count === 1 ? '' : 's'}`);
    const words = parts.length ? [parts.join(' · ')] : [];
    if (pieces?.count) {
      if (words.length) words.push(' · ');
      const [piece] = pieces.targets ?? [];
      if (piece) {
        words.push('Build item ', linkTo(doc, String(piece.item_number),
          routeHref({ kind: 'item', id: piece.workspace_id, item: String(piece.item_number) })));
        if (pieces.count > 1) words.push(` +${pieces.count - 1}`);
      } else words.push(`${pieces.count} Build item${pieces.count === 1 ? '' : 's'}`);
    }
    replaceDetail(queue, JSON.stringify([parts, pieces?.count, pieces?.targets]), words.length ? words : ['Nothing waiting'], this.entry.waitLink ?? this.link);
  }

  loadDetails({ outputHref, outputLabel }) {
    const { agent } = this;
    this.detailRead?.abort();
    const controller = this.detailRead = new AbortController();
    const current = () => this.current() && !controller.signal.aborted;
    const read = (name, args) => this.readSingle(name, args, { preferCached: true, signal: controller.signal })
      .then(answer => {
        if (!current() || !answer) return null;
        const item = answer.items.find(item => item.actor_id === agent);
        if (!item) this.close(true);
        return item;
      });
    const failed = error => {
      if (!current()) return;
      if (refused(error)) { this.close(true); return; }
      if (this.outputs.detailKey === undefined) this.paintOutputs(null, outputHref, outputLabel);
    };
    void read('workspace_team_cards', {}).then(item => {
      if (!current() || !item) return;
      this.working = item.working_in;
      this.paintStatus();
    }).catch(error => { if (current() && refused(error)) this.close(true); });
    void read('workspace_team_card_outputs', { time_zone: new Intl.DateTimeFormat().resolvedOptions().timeZone }).then(item => {
      if (current() && item) this.paintOutputs(item.outputs, outputHref, outputLabel);
    }).catch(failed);
  }

  paintOutputs(items, outputHref, outputLabel) {
    const { doc } = this;
    const latest = items?.slice(0, 2);
    const rows = latest?.map(row => {
      const line = element(doc, 'li', 'window-agent-output-row');
      const kind = element(doc, 'span', 'window-agent-output-kind', outputLabel(row));
      const href = outputHref(row, doc.baseURI);
      const title = element(doc, 'span', 'window-agent-output-title', row.title);
      if (href) {
        const link = linkTo(doc, '', href);
        const arrow = element(doc, 'span', '', '↗');
        arrow.setAttribute('aria-hidden', 'true');
        link.append(title, arrow);
        link.title = row.title;
        if (/^https?:\/\//i.test(href)) { link.target = '_blank'; link.rel = 'noopener'; }
        line.append(kind, link);
      } else line.append(kind, title);
      if (Number.isFinite(row.recorded_ms)) line.append(timeNode(row.recorded_ms, doc));
      return line;
    }) ?? [];
    if (!rows.length) rows.push(element(doc, 'li', 'window-agent-output-row', items ? 'No recent outputs' : 'Outputs unavailable'));
    if (rows.length === 1) {
      const space = element(doc, 'li', 'window-agent-output-row');
      space.setAttribute('aria-hidden', 'true');
      rows.push(space);
    }
    replaceDetail(this.outputs, JSON.stringify(latest ?? null), rows, this.entry.waitLink ?? this.link);
    this.schedulePlacement();
  }

  openAgent(row, options = {}) {
    if (!this.current() || !row) return;
    const anchor = this.anchor();
    this.close(false);
    this.topicAgents.openAgent(row, { ...options, opener: anchor });
  }

  paint() {
    if (!this.current()) { this.close(false); return; }
    this.anchor().setAttribute('aria-expanded', 'true');
    if (!this.waits) return;
    const messageFocused = this.doc.activeElement === this.message;
    this.waits.paint({
      current: () => this.current(),
      waitSummary: agent => topicAgentWaitSummary(this.detail, this.waiting(agent), this.detailAt, this.waitingAt?.()),
      paint: () => this.paint(),
      reload: () => this.refresh.afterAction(),
      topicAgents: { ...this.topicAgents, openAgent: (row, options) => this.openAgent(row, options) },
    }, this.row, this.entry);
    const actions = this.entry.waitLink?.parentElement ?? this.action;
    if (this.message.parentElement !== actions) actions.append(this.message);
    if (messageFocused && this.doc.activeElement !== this.message) this.message.focus({ preventScroll: true });
    this.schedulePlacement();
  }

  schedulePlacement() {
    if (this.placeFrame) return;
    this.placeFrame = this.win.requestAnimationFrame(() => {
      this.placeFrame = 0;
      this.place();
    });
  }

  place() {
    if (!this.current()) { this.close(false); return; }
    const anchor = this.anchor();
    const { left, top, bottom } = anchor.getBoundingClientRect();
    const below = bottom + 4;
    const viewportBottom = this.win.innerHeight - inset;
    const { style } = this.panel;
    const surface = anchor.closest('.message-window');
    let panelLeft = left, belowRoom = 0, aboveRoom = 0;
    if (surface) {
      const box = surface.getBoundingClientRect();
      panelLeft = box.left + surface.clientLeft;
      const windowTop = box.top + surface.clientTop;
      const windowBottom = windowTop + surface.clientHeight;
      belowRoom = Math.min(viewportBottom, windowBottom) - Math.max(inset, below);
      aboveRoom = top - 4 - Math.max(inset, windowTop);
      style.width = Math.min(surface.clientWidth, this.win.innerWidth - 2 * inset) + 'px';
    } else {
      style.width = '';
    }
    const { offsetWidth: width, offsetHeight, scrollHeight, clientHeight } = this.panel;
    // Measure content without clearing the existing cap and losing its scroll position.
    const contentHeight = scrollHeight + offsetHeight - clientHeight;
    const viewportHeight = viewportBottom - inset;
    const height = Math.min(contentHeight, viewportHeight);
    let y = below + height <= viewportBottom ? below : top - height - 4;
    let cap = 0;
    if (height <= belowRoom) y = below;
    else if (height <= aboveRoom) y = top - height - 4;
    else if (Math.max(belowRoom, aboveRoom) >= minimumWindowRoom) {
      const useAbove = aboveRoom > belowRoom;
      cap = useAbove ? aboveRoom : belowRoom;
      y = useAbove ? top - cap - 4 : below;
    }
    const capped = Boolean(cap) || Boolean(surface && contentHeight > viewportHeight);
    style.maxHeight = cap ? cap + 'px' : '';
    style.scrollPaddingBlockEnd = capped ? 'calc(' + this.action.offsetHeight + 'px + 1.2rem)' : '';
    this.panel.toggleAttribute('data-window-agent-capped', capped);
    style.left = Math.max(inset, Math.min(panelLeft, this.win.innerWidth - width - inset)) + 'px';
    style.top = Math.max(inset, y) + 'px';
  }

  close(focus) {
    if (this.closed) return;
    this.closed = true;
    const anchor = this.anchor();
    anchor?.setAttribute('aria-expanded', 'false');
    this.dismissal();
    this.listeners.abort();
    this.detailRead?.abort();
    this.size.disconnect();
    this.win.cancelAnimationFrame(this.placeFrame);
    this.stopLive?.();
    this.refresh?.dispose();
    this.waits?.dispose();
    this.style?.remove();
    this.panel.remove();
    if (focus) anchor?.focus({ preventScroll: true });
    this.onClose();
  }
}
