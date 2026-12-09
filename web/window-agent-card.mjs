import { followTeamCommits, loadTeamCardViews, teamStatus, topicAgentWaitSummary } from './team-page.mjs';

const inset = 8;

export class WindowAgentCard {
  constructor({ anchor, agent, name, valid, shell, live, read, waiting, topicAgents, onClose }) {
    Object.assign(this, { anchor, agent, valid, waiting, topicAgents, onClose });
    const doc = this.doc = anchor().ownerDocument;
    const win = this.win = doc.defaultView;
    const panel = this.panel = doc.createElement('section');
    panel.className = 'window-agent-card';
    panel.dataset.windowAgentCard = '';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', name);
    panel.tabIndex = -1;

    const title = doc.createElement('h2');
    title.className = 'agent-card-name';
    title.textContent = name;
    const status = doc.createElement('p');
    status.className = 'agent-card-status';
    status.setAttribute('role', 'status');
    status.textContent = 'Opening agent card…';
    const waitHost = doc.createElement('section');
    waitHost.className = 'agent-card-waits';
    waitHost.hidden = true;
    const link = doc.createElement('button');
    link.type = 'button';
    link.className = 'agent-card-wait-link';
    link.textContent = 'Agent view ›';
    link.hidden = true;
    link.onclick = () => this.openAgent(this.row);
    panel.append(title, status, waitHost, link);
    this.entry = { waitHost, waitFallback: link };

    this.listeners = new AbortController();
    const options = { signal: this.listeners.signal, capture: true };
    doc.addEventListener('click', event => {
      if (!panel.contains(event.target) && !anchor()?.contains(event.target)) {
        this.close(false);
      }
    }, options);
    doc.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing ||
          doc.querySelector('dialog[open], .message-menu-list')) return;
      const composer = event.target.closest?.('.card-reply-composer');
      if (composer && panel.contains(composer)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      this.close(true);
    }, options);
    doc.addEventListener('scroll', () => this.place(), { ...options, passive: true });
    win.addEventListener('resize', () => this.place(), options);
    this.size = new win.ResizeObserver(() => this.place());
    this.size.observe(panel);

    doc.body.append(panel);
    this.place();
    panel.focus({ preventScroll: true });
    const failed = () => {
      if (this.current()) status.textContent = 'The agent card could not be read.';
    };
    this.refresh = followTeamCommits({ live, doc, load: async () => {
      const [answer, { AgentCardWaits, mountAgentCardStyle }] = await Promise.all([
        read(!this.row), loadTeamCardViews(shell, () => this.current()),
      ]);
      if (!this.current()) return false;
      const row = answer.items.find(row => row.actor_id === agent &&
        row.kind !== 'person' && !row.retired && row.seat_state !== 'ended');
      if (!row) { this.close(true); return false; }
      this.row = row;
      this.detail = answer.waiting_on_you?.[agent];
      if (!this.waits) {
        this.waits = new AgentCardWaits(doc, topicAgents.reader, () => this.entry);
        this.style = mountAgentCardStyle(doc);
      }
      const state = teamStatus(row);
      status.textContent = state.main;
      status.dataset.tone = state.tone;
      status.removeAttribute('role');
      link.hidden = false;
      this.paint();
      return true;
    }, onError: failed });
    void this.refresh.refresh().catch(failed);
  }

  current() {
    const anchor = this.anchor();
    return !this.closed && this.valid() && anchor?.isConnected && Boolean(anchor.getClientRects().length);
  }

  openAgent(row, options = {}) {
    if (!this.current()) return;
    const anchor = this.anchor();
    this.close(false);
    this.topicAgents.openAgent(row, { ...options, opener: anchor });
  }

  paint() {
    if (!this.current()) { this.close(false); return; }
    this.anchor().setAttribute('aria-expanded', 'true');
    if (!this.waits) return;
    this.waits.paint({
      current: () => this.current(),
      waitSummary: agent => topicAgentWaitSummary(this.detail, this.waiting(agent)),
      paint: () => this.paint(),
      reload: () => this.refresh.afterAction(),
      topicAgents: { ...this.topicAgents, externalAgentLink: true, openAgent: (row, options) => this.openAgent(row, options) },
    }, this.row, this.entry);
  }

  place() {
    if (!this.current()) { this.close(false); return; }
    const { left, top, bottom } = this.anchor().getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = this.panel;
    const below = bottom + 4;
    const y = below + height + inset <= this.win.innerHeight ? below : top - height - 4;
    this.panel.style.left = Math.max(inset, Math.min(left, this.win.innerWidth - width - inset)) + 'px';
    this.panel.style.top = Math.max(inset, y) + 'px';
  }

  close(focus) {
    if (this.closed) return;
    this.closed = true;
    const anchor = this.anchor();
    anchor?.setAttribute('aria-expanded', 'false');
    this.listeners.abort();
    this.size.disconnect();
    this.refresh?.dispose();
    this.waits?.dispose();
    this.style?.remove();
    this.panel.remove();
    if (focus) anchor?.focus({ preventScroll: true });
    this.onClose();
  }
}
