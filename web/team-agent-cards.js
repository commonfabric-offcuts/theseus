import { mixedWaitWords, waitWords } from './dossier-waits.mjs';
import { actorName, paintActorChoice } from './actor-names.mjs';
import { waitingAnswered, watchAnswerFeedback } from './answer-feedback.mjs';
import { TeamInlineSetup } from './team-inline-setup.js';
import { arrangeCardFocusRows, cardFocusRow, matchingCardControl } from './team-card-focus.js';
import { TeamCardCalendar } from './team-agent-calendar.js';
import { ROLE_LABELS, roleChips } from './role-chips.mjs';
import { timeNode, shownTime } from './times.mjs';
import { cardDisclosure } from './team-agent-disclosure.js';
import { glyph } from './glyphs.mjs';
import { routeHref, topicTarget } from './topic-navigation.mjs';
import { paintWork } from './topic-state.mjs';
import { TeamCardOutputs } from './team-agent-outputs.js';
import { TeamCardMessages } from './team-agent-messages.js';
import { choiceControls } from './ask-choice-controls.mjs';
import { coverAnswers } from './cover-answers.mjs';
import { forYouRow } from './for-you-row.mjs';

export { outputHref, outputLabel } from './team-agent-outputs.js';

const MINUTE = 60_000;
const MAX_BATCH = 8;
const WAIT_RECEIPT_MS = 3000;
const TOPIC_UNDO_MS = 6000;
const seatStates = {
  pending: 'Setting up seat', preparing: 'Setting up seat', refused: 'Setup needs attention',
  ending: 'Ending seat', ended: 'Seat ended',
};
const holdWords = { deliveries: 'message', asks: 'ask', pieces: 'Build item', teams: 'outcome' };
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

function element(doc, tag, className, words = '') {
  const node = doc.createElement(tag);
  node.className = className;
  if (words) node.textContent = words;
  return node;
}

export function cardActivity(row) {
  const wrote = row.last_recorded_act?.recorded_ms;
  if (row.kind === 'person' || row.kind === 'mac') return { label: 'Last wrote', since: wrote };
  if (Object.hasOwn(seatStates, row.seat_state)) return { label: seatStates[row.seat_state] };
  if (row.now?.state === 'working') return { label: 'Busy', since: row.now.since_ms, busy: true };
  if (row.now?.state === 'idle') return { label: 'Idle', since: row.now.since_ms };
  return { label: 'Last wrote', since: wrote };
}

export function cardDuration(from, now) {
  const minutes = Math.max(0, Math.floor((now - from) / MINUTE));
  if (minutes >= 1440) {
    const days = Math.floor(minutes / 1440);
    return days === 1 ? '1 day' : `${days} days`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${rest} min`;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

function initials(name) {
  const words = name.trim().split(/\s+/u);
  return words.slice(0, 2).map(word => Array.from(word)[0]).join('').toLocaleUpperCase();
}

function topicLink(doc, { topic_id, title }, className, at = null) {
  const link = element(doc, 'a', className, title);
  link.href = routeHref(topicTarget(topic_id, null, at));
  return link;
}

function topicsSummary(value, count = value?.topics?.length) {
  const newest = value?.topics?.[0];
  if (!newest) return value ? 'No recent topics' : 'Reading topics…';
  const time = newest.post?.sent_ms;
  return `${count} · newest ${newest.title}${Number.isFinite(time) ? ', ' + shownTime(time) : ''}`;
}

function topicRow(doc, item, viewer, openPost = false) {
  const row = element(doc, 'li', 'agent-card-topic');
  const link = topicLink(doc, item, 'agent-card-topic-link', openPost ? null : 'latest');
  if (openPost && item.post?.id) link.href = routeHref(topicTarget(item.topic_id, item.post.id));
  const words = element(doc, 'span', 'agent-card-topic-title', item.title);
  link.replaceChildren(words);
  paintWork(link, item, viewer);
  const { post } = item;
  const preview = element(doc, 'span', 'agent-card-topic-preview');
  if (post && !post.withheld) {
    if (post.opening) {
      const words = post.opening.replace(/\b([0-9a-f]{8})[0-9a-f]{32}\b/gi, '$1');
      const opening = element(doc, 'span', 'agent-card-opening', words);
      preview.append(opening);
    }
    if (Number.isFinite(post.sent_ms)) preview.append(timeNode(post.sent_ms, doc));
  }
  link.append(preview);
  row.append(link);
  return cardFocusRow(row, 'topic:' + item.topic_id, item, link);
}

export function makeAgentSetup(page, row, doc) {
  const panel = element(doc, 'section', 'agent-card-setup');
  const roles = element(doc, 'div', 'team-roles');
  if (row.actor_id === page.answer.coordinator_id) roles.append(element(doc, 'span', 'team-role coordinator', 'Coordinator'));
  if (row.roles?.length) roles.append(roleChips(doc, row.roles));
  if (roles.childElementCount) panel.append(roles);
  if (row.prompt?.state === 'saved') {
    const when = Number.isFinite(row.prompt.recorded_ms) ? ` · ${date.format(row.prompt.recorded_ms)}` : '';
    panel.append(element(doc, 'p', 'agent-card-prompt', `Prompt v${row.prompt.version}${when}`));
  } else if (row.prompt?.state === 'missing') {
    panel.append(element(doc, 'p', 'agent-card-prompt', 'No prompt yet'));
  }
  if (row.kind !== 'person') {
    const status = seatStates[row.seat_state] ?? (row.kind === 'hosted' ? 'Hosted seat' : "On Tony's Mac");
    panel.append(element(doc, 'p', 'agent-card-seat', status));
  }
  if (page.canEdit(row)) {
    const edit = page.button(row, 'prompt', 'Edit role and prompt…', () => page.openEditor(row, 'prompt'));
    panel.append(edit);
  }
  if (row.kind !== 'person' && page.changeAgentTopic) {
    const topics = page.button(row, 'setup-topics', 'Topics…', event =>
      void page.cards.openTopics(row.actor_id, page.identityName(row), event.currentTarget, page));
    topics.setAttribute('aria-haspopup', 'dialog');
    panel.append(topics);
  }
  if (row.can_retire && page.management) {
    const retire = page.button(row, 'retire', 'Retire…', () =>
      void page.management.openRetire(row, page.buttons.get(row.actor_id)?.get('retire') ?? page.back));
    panel.append(retire);
  }
  return panel;
}

export function openInlineAgentSetup(host, page, row, options) {
  const setup = new TeamInlineSetup({ host, page, row, colors: page.agentColors, ...options });
  setup.loading = setup.load();
  return setup;
}

function cardSignature(row, page, name) {
  const { holds, ...member } = row;
  const counts = Object.values(holds ?? {}).map(entry => [entry.count, entry.opening, entry.preview, entry.targets]);
  return JSON.stringify([member, counts, name, page.answer.owner_id, page.answer.coordinator_id,
    !page.topicAgents?.topicId && page.waitSummary?.(row.actor_id)]);
}

export function mountAgentCardStyle(doc) {
  const style = element(doc, 'link', '');
  style.rel = 'stylesheet';
  style.href = new URL('./team-agent-cards.css', import.meta.url).href;
  doc.head.append(style);
  return style;
}

export class TeamCardViews {
  constructor({ host, workspace, reader, read, openPdf, readImage, messageActions }) {
    this.host = host;
    this.workspace = workspace;
    this.reader = reader;
    this.read = read;
    this.doc = host.ownerDocument;
    this.win = this.doc.defaultView;
    this.outputs = new TeamCardOutputs({host, workspace, read, openPdf, readImage});
    this.nodes = new Map();
    this.mounts = new Map();
    this.observed = new Set();
    this.visible = new Set();
    this.messages = messageActions && new TeamCardMessages({
      doc: this.doc, host, workspace, reader, read, visible: this.visible, options: messageActions,
    });
    this.cache = new Map();
    this.topicCounts = new Map();
    this.openSetups = new Set();
    this.retiring = new Map();
    this.waits = new AgentCardWaits(this.doc, reader, actor => this.mounts.get(actor));
    this.calendar = new TeamCardCalendar({
      host, workspace, read, visible: this.visible,
      renderTopic: item => topicRow(this.doc, item, this.reader, true),
      renderOutputs: (container, answer) => this.renderDayOutputs(container, answer),
    });
    this.observer = new this.win.IntersectionObserver(entries => {
      for (const entry of entries) {
        const actor = entry.target.dataset.teamActor;
        if (this.nodes.get(actor)?.card !== entry.target) continue;
        if (entry.isIntersecting) this.visible.add(actor);
        else this.visible.delete(actor);
      }
      this.schedule();
    });
    this.tick = this.win.setInterval(() => this.refresh(), MINUTE);
    this.visibility = () => this.refresh();
    this.doc.addEventListener('visibilitychange', this.visibility);
    this.style = mountAgentCardStyle(this.doc);
  }

  render(page, row) {
    const name = page.identityName?.(row) ?? actorName(row);
    const signature = cardSignature(row, page, name);
    const mounted = this.mounts.get(row.actor_id);
    const setupOpen = mounted?.setup && !mounted.setup.closed && !mounted.card.hasAttribute('data-retiring-agent');
    const sameRights = setupOpen && page.canEdit(row) === page.canEdit(mounted.setup.row) &&
      mounted.setup.row.enabled === row.enabled;
    const retaining = mounted && this.retiring.get(row.actor_id) === mounted.card;
    if (mounted?.signature === signature || sameRights || retaining) {
      if (setupOpen) mounted.setup.updateRow(row);
      page.buttons.set(row.actor_id, mounted.buttons);
      this.waits.paint(page, row, mounted);
      return mounted.card;
    }
    const buttons = new Map();
    page.buttons.set(row.actor_id, buttons);
    const { doc } = this;
    const card = element(doc, 'article', 'team-card team-agent-card');
    const entry = { card, buttons, signature, setup: null };
    this.mounts.set(row.actor_id, entry);
    card.dataset.teamActor = row.actor_id;
    const gallery = row.kind !== 'person' && row.seat_state !== 'ended';
    if (gallery) card.dataset.cardLook = 'agent';
    if (row.seat_state === 'ended') card.dataset.endedAgent = '';
    const activity = cardActivity(row);
    if (activity.busy) card.dataset.busy = '';
    const header = element(doc, 'header', 'agent-card-header');
    const avatar = element(doc, 'span', 'team-identity-dot agent-card-avatar', initials(name));
    avatar.dataset.teamIdentity = row.actor_id;
    avatar.dataset.teamIdentityKind = row.kind === 'person' ? 'human' : 'agent';
    avatar.setAttribute('aria-hidden', 'true');
    const color = page.color(row.actor_id, avatar.dataset.teamIdentityKind);
    if (color) avatar.classList.add(`agent-${color}`);
    const identity = element(doc, 'div', 'agent-card-identity');
    const role = ROLE_LABELS[row.roles?.[0]];
    const kind = row.kind === 'person'
      ? row.actor_id === page.answer.owner_id ? 'Owner' : 'Person'
      : row.kind === 'mac' ? "On Tony's Mac" : ['Hosted', role].filter(Boolean).join(' · ');
    const title = element(doc, 'h2', 'agent-card-name');
    paintActorChoice(title, row.actor_id, name);
    identity.append(title, element(doc, 'p', 'agent-card-kind', kind));
    const status = element(doc, 'div', 'agent-card-status');
    status.append(element(doc, 'span', 'agent-card-label', activity.since == null && activity.label === 'Last wrote'
      ? 'No recorded writes yet' : activity.label));
    if (Number.isFinite(activity.since)) {
      const duration = element(doc, 'span', 'agent-card-duration', cardDuration(activity.since, Date.now()));
      duration.dataset.cardSince = activity.since;
      status.append(duration);
    }
    if (gallery) {
      card.dataset.teamIdentity = row.actor_id;
      card.dataset.teamIdentityKind = 'agent';
      if (color) card.classList.add(`agent-${color}`);
      const openAgent = page.topicAgents?.openAgent ?? page.openAgentDay;
      const title = element(doc, 'h2', 'person-pill');
      title.append(page.button(row, 'agent', name, event => {
        if (page.topicRoster && (event.metaKey || event.ctrlKey)) {
          const href = routeHref({ kind: 'conversation', id: page.workspace, member: row.actor_id });
          this.win.open(href, '_blank', 'noopener,noreferrer');
          return;
        }
        return openAgent ? openAgent(row, { opener: event.currentTarget }) : page.menu(row);
      }, 'pill-name'));
      const waiting = page.waitSummary?.(row.actor_id);
      header.append(title, status);
      if (!page.topicAgents?.topicId && waiting?.count && waiting.first?.root_id)
        header.append(page.button(row, 'for-you', mixedWaitWords(waiting.wait_counts) || `${waiting.count} for you`,
          event => openAgent?.(row, { waiting: waiting.first.root_id, opener: event.currentTarget }), 'agent-card-for-you'));
      if (this.messages?.options.ask && row.actor_id !== this.reader && row.enabled !== false &&
          !Object.hasOwn(seatStates, row.seat_state)) {
        const ask = page.button(row, 'ask', 'Ask',
          event => this.messages.options.ask(row.actor_id, event.currentTarget), 'agent-card-ask-chip');
        ask.prepend(glyph('pencil', doc, 14));
        ask.setAttribute('aria-label', `Ask ${name}`);
        header.append(ask);
      }
    } else header.append(avatar, identity, status);
    card.append(header);
    if (page.topicAgents?.topicId) {
      entry.waitHost = element(doc, 'section', 'agent-card-waits');
      entry.waitHost.hidden = true;
      this.waits.paint(page, row, entry);
    }
    if (row.kind !== 'person' && page.send) {
      const gear = page.button(row, 'more', '⚙', () => {
        if (entry.setup && !entry.setup.closed) return;
        const host = element(doc, 'section', 'team-inline-setup');
        host.id = `agent-card-setup-${row.actor_id}`;
        const finish = () => {
          this.retiring.delete(row.actor_id);
          card.removeAttribute('data-inline-agent-setup');
          card.removeAttribute('data-retiring-agent');
          gear.setAttribute('aria-expanded', 'false');
          host.remove();
          entry.signature = null;
          page.paint();
          (page.buttons.get(row.actor_id)?.get('more') ?? page.back).focus({ preventScroll: true });
        };
        card.dataset.inlineAgentSetup = '';
        gear.setAttribute('aria-expanded', 'true');
        card.append(host);
        entry.setup = openInlineAgentSetup(host, page, row, {
          allowColor: row.actor_id !== this.reader, close: finish,
          retainRetirement: retained => {
            card.toggleAttribute('data-retiring-agent', retained);
            if (retained) this.retiring.set(row.actor_id, card);
            else this.retiring.delete(row.actor_id);
          },
        });
      }, 'agent-card-gear');
      gear.setAttribute('aria-label', `Setup for ${name}`);
      gear.setAttribute('aria-expanded', 'false');
      gear.setAttribute('aria-controls', `agent-card-setup-${row.actor_id}`);
      header.append(gear);
    } else {
      const panel = makeAgentSetup(page, row, doc);
      if (page.topicAgents && row.actor_id !== this.reader) {
        panel.append(page.button(row, 'color', 'Color…', event => page.topicAgents.color(row.actor_id, event.currentTarget)));
      }
      if (panel.childElementCount) {
        const gear = page.button(row, 'more', '⚙', () => {
          panel.hidden = !panel.hidden;
          if (panel.hidden) this.openSetups.delete(row.actor_id);
          else this.openSetups.add(row.actor_id);
          gear.setAttribute('aria-expanded', String(!panel.hidden));
        }, 'agent-card-gear');
        gear.setAttribute('aria-label', `Setup for ${name}`);
        panel.id = `agent-card-setup-${row.actor_id}`;
        gear.setAttribute('aria-controls', panel.id);
        panel.hidden = !this.openSetups.has(row.actor_id);
        gear.setAttribute('aria-expanded', String(!panel.hidden));
        header.append(gear);
        card.append(panel);
      }
    }
    let view = null;
    if (row.kind !== 'person') {
      const where = element(doc, 'p', 'agent-card-where');
      const section = element(doc, 'section', 'agent-card-topics');
      const heading = element(doc, 'h3', 'agent-card-label', 'Topics');
      const count = this.topicCounts.get(row.actor_id);
      const all = page.button(row, 'card-topics', count === undefined ? 'All ›' : `All ${count} ›`,
        event => void this.openTopics(row.actor_id, name, event.currentTarget), 'agent-card-all');
      all.setAttribute('aria-label', `All topics for ${name}`);
      const topics = element(doc, 'ul', 'agent-card-topic-list');
      section.append(heading, all, topics);
      card.append(where);
      if (entry.waitHost) card.append(entry.waitHost);
      card.append(section);
      const summary = gallery ? cardDisclosure(section, 'topics', 'Topics', heading) : null;
      view = { card, row, where, topics, all, gallery, summary };
      this.nodes.set(row.actor_id, view);
      this.paintTopics(view, this.cache.get(row.actor_id)?.value);
      card.append(this.outputs.section(page, row, name, { compact: gallery, fold: gallery }));
    }
    const waiting = gallery ? element(doc, 'section', 'agent-card-queue')
      : element(doc, 'section', 'agent-card-waiting');
    const actions = gallery ? element(doc, 'ul', 'agent-card-queue-actions')
      : element(doc, 'div', 'team-hold-links');
    if (gallery) {
      actions.setAttribute('role', 'list');
      waiting.append(element(doc, 'h3', 'agent-card-queue-label', 'Its queue'));
    } else waiting.append(element(doc, 'h3', 'agent-card-label', 'Waiting'));
    for (const [category, word] of Object.entries(holdWords)) {
      if (gallery && category === 'teams') continue;
      const entry = row.holds?.[category];
      const count = entry?.count;
      if (!count) continue;
      const line = gallery ? doc.createElement('li') : actions;
      if (line !== actions) actions.append(line);
      if (gallery && category === 'pieces' && entry.targets?.length) {
        line.append(count === 1 ? 'Build item ' : 'Build items ');
        entry.targets.forEach(({ workspace_id, item_number }, index) => {
          if (index) line.append(', ');
          const link = element(doc, 'a', 'agent-card-build-link', String(item_number));
          link.href = routeHref({ kind: 'item', id: workspace_id, item: String(item_number) });
          line.append(link);
        });
        if (count > entry.targets.length) {
          const extra = count - entry.targets.length;
          line.append(page.button(row, category, `+${extra}`, () => page.openList(row, category, category)));
        }
        continue;
      }
      const opening = category === 'asks' && count === 1 && entry.opening ? ` · “${entry.opening}”` : '';
      const numbers = entry.preview?.join(', ');
      const label = gallery && category === 'deliveries' ? `${count} ${word}${count === 1 ? '' : 's'} to handle`
        : gallery && category === 'pieces' && numbers
          ? `Build ${count === 1 ? 'item' : 'items'} ${numbers}${count > entry.preview.length ? ` +${count - entry.preview.length}` : ''}`
        : `${count} ${word}${count === 1 ? '' : 's'}${opening}`;
      line.append(page.button(row, category, label,
        () => page.openList(row, category, category)));
    }
    if (!actions.childElementCount) actions.append(element(doc, gallery ? 'li' : 'span', 'agent-card-empty', 'Nothing waiting'));
    waiting.append(actions);
    if (gallery) {
      const summary = cardDisclosure(waiting, 'queue', 'Its queue', waiting.firstElementChild);
      const { deliveries, asks, pieces } = row.holds ?? {};
      const firstItem = pieces?.targets?.[0]?.item_number ?? pieces?.preview?.[0];
      summary.textContent = [
        deliveries?.count ? `${deliveries.count} ${deliveries.count === 1 ? 'message' : 'messages'}` : '',
        asks?.count ? `${asks.count} ${asks.count === 1 ? 'ask' : 'asks'}` : '',
        firstItem ? `item ${firstItem}` : '',
      ].filter(Boolean).join(' · ') || 'Nothing waiting';
      (entry.waitHost ?? view.where).after(waiting);
      if (this.messages && !row.retired) view.where.after(this.messages.mount(page, row));
    } else card.append(waiting);
    if (view) this.calendar.mount(card, row, { bars: gallery, activityAfter: gallery ? view.where : null });
    const teams = row.holds?.teams;
    if (gallery && teams?.preview?.length) {
      const extra = teams.count - teams.preview.length;
      card.append(element(doc, 'p', 'agent-card-empty agent-card-teams',
        `On: ${teams.preview.join(', ')}${extra > 0 ? ` +${extra}` : ''}`));
    }
    return card;
  }

  mountDaySide(page, host, row) {
    const { actor_id: actor } = row;
    host.append(this.outputs.section(page, row, row.name || actor, { compact: true, limit: 6 }));
    this.calendar.mount(host, row, { bars: true });
    this.visible.add(actor);
    void this.outputs.load([actor]);
    void this.calendar.refresh();
  }

  async renderDayOutputs(container, { outputs, releases }) {
    if (!outputs.length && !releases.length) {
      container.append(element(this.doc, 'p', 'agent-card-empty', 'None recorded that day'));
      return;
    }
    const { renderAgentOutputTiles, agentReleaseLine, releasesOutsideTiles } = await import('./team-agent-outputs.js');
    const notice = element(this.doc, 'p', 'agent-card-empty');
    notice.setAttribute('role', 'status');
    if (outputs.length) container.append(renderAgentOutputTiles(this.doc, outputs, {
      openPdf: this.outputs?.openPdf,
      onError: message => { notice.textContent = message; notice.hidden = !message; },
    }));
    const line = agentReleaseLine(this.doc, releasesOutsideTiles(outputs, releases), 'Releases');
    if (line) container.append(line);
    notice.hidden = true;
    container.append(notice);
  }

  paintTopics(view, value) {
    const { doc } = this;
    const { row, topics, where, all, gallery } = view;
    const revision = JSON.stringify(value ?? null);
    if (view.revision === revision) return;
    view.revision = revision;
    const busy = row.now?.state === 'working' && !seatStates[row.seat_state];
    const location = row.now?.where ?? (busy ? value?.working_in : value?.topics?.[0]);
    const lastWrote = row.last_recorded_act?.recorded_ms;
    const locationKey = JSON.stringify(location
      ? [busy, location.topic_id, location.title, location.more] : lastWrote ?? null);
    if (view.locationKey !== locationKey) {
      const hadFocus = view.locationLink && doc.activeElement === view.locationLink;
      view.locationKey = locationKey;
      view.locationLink = location && topicLink(doc, location, 'agent-card-location');
      where.replaceChildren();
      if (view.locationLink) {
        view.locationLink.dataset.agentCardFocus = 'location';
        const place = gallery ? element(doc, 'span', 'agent-card-place') : where;
        if (gallery) {
          view.locationLink.replaceChildren(element(doc, 'span', 'agent-card-location-title', location.title));
          where.append(place);
        }
        place.append(busy ? 'Working in ' : 'Last worked in ', view.locationLink);
        if (location.more > 0) place.append(element(doc, 'span', 'agent-card-location-count', ` +${location.more}`));
      } else if (!gallery && Number.isFinite(lastWrote)) {
        where.textContent = `Last wrote ${date.format(lastWrote)}`;
      }
      if (gallery) {
        const activity = [];
        if (Number.isFinite(lastWrote)) {
          const ago = Math.floor((Date.now() - lastWrote) / MINUTE);
          activity.push(ago < 1 ? 'Wrote just now' : `Wrote ${cardDuration(lastWrote, Date.now())} ago`);
        }
        activity.push(row.kind === 'mac' ? "On Tony's Mac" : 'Hosted');
        where.append(element(doc, 'span', 'agent-card-activity', activity.join(' · ')));
      }
      if (hadFocus) (view.locationLink ?? all).focus({ preventScroll: true });
    }
    if (view.summary) view.summary.textContent = topicsSummary(value, this.topicCounts.get(row.actor_id));
    topics.setAttribute('aria-busy', value ? 'false' : 'true');
    all.disabled = !value;
    let rows;
    if (!value) {
      rows = Array.from({ length: 3 }, () => {
        const skeleton = element(doc, 'li', 'agent-card-topic-placeholder');
        skeleton.setAttribute('aria-hidden', 'true');
        return skeleton;
      });
    } else if (!value.topics.length) {
      rows = [element(doc, 'li', 'agent-card-empty', 'No topics in the last two weeks')];
    } else {
      rows = value.topics.map(item => topicRow(doc, item, this.reader));
    }
    arrangeCardFocusRows(doc, topics, rows, all, { preferNeighbor: true });
  }

  focusTarget(actor, previous) {
    const view = this.nodes.get(actor);
    if (!view?.card.isConnected) return null;
    if (previous.closest('.agent-card-messages')) {
      return this.messages?.focusTarget(view.card.querySelector('.agent-card-messages'), previous) ||
        this.mounts.get(actor)?.buttons.get('agent');
    }
    const exact = matchingCardControl(previous,
      [...view.card.querySelectorAll('[data-agent-card-focus]')].filter(node => !node.disabled));
    if (exact) return exact;
    const key = previous.dataset.agentCardFocus;
    if (key.startsWith('output:') || key === 'release-line') return this.outputs.views.get(actor)?.all;
    if (key.startsWith('calendar:')) return this.calendar.cards.get(actor)?.today;
    return view.all.disabled ? null : view.all;
  }

  observe(grid) {
    this.calendar.retain(grid);
    for (const card of this.observed) {
      if (grid.contains(card)) continue;
      this.observer.unobserve(card);
      this.observed.delete(card);
      this.visible.delete(card.dataset.teamActor);
    }
    for (const [actor, view] of this.nodes) {
      if (!grid.contains(view.card)) {
        this.nodes.delete(actor);
        continue;
      }
      if (!this.observed.has(view.card)) {
        this.observer.observe(view.card);
        this.observed.add(view.card);
      }
    }
    for (const [actor, mount] of this.mounts) {
      if (!grid.contains(mount.card)) this.mounts.delete(actor);
    }
    this.outputs.observe(grid);
    this.messages?.retain(grid);
  }

  refresh() {
    if (this.doc.visibilityState !== 'visible') return;
    const now = Date.now();
    for (const node of this.host.querySelectorAll('[data-card-since]')) {
      const words = cardDuration(Number(node.dataset.cardSince), now);
      if (node.textContent !== words) node.textContent = words;
    }
    this.schedule();
  }

  schedule() {
    this.messages?.schedule();
    void this.calendar.refresh();
    if (this.disposed || this.scheduled || this.reading || this.doc.visibilityState !== 'visible') return;
    this.scheduled = this.win.requestAnimationFrame(() => {
      this.scheduled = null;
      void this.readVisible();
    });
  }

  async readVisible() {
    if (this.disposed || this.doc.visibilityState !== 'visible') return;
    const now = Date.now();
    const ids = [...this.visible].filter(id => now - (this.cache.get(id)?.started ?? -Infinity) >= MINUTE).slice(0, MAX_BATCH);
    if (!ids.length) return;
    for (const id of ids) this.cache.set(id, { ...this.cache.get(id), started: now });
    this.reading = true;
    try {
      const answer = await this.read('workspace_team_cards', { workspace_id: this.workspace, actor_ids: ids, allow_missing: true });
      if (this.disposed) return;
      for (const item of answer.items) {
        const actor = item.actor_id;
        if (!ids.includes(actor) || !Array.isArray(item.topics)) continue;
        this.cache.get(actor).value = item;
        const view = this.nodes.get(actor);
        if (view) this.paintTopics(view, item);
      }
    } catch {
      // Keep the last good reading. The next interval can retry.
    } finally {
      const visible = ids.filter(actor => this.visible.has(actor));
      if (!this.disposed && this.doc.visibilityState === 'visible' && visible.length) await this.outputs.load(visible);
      this.reading = false;
      this.schedule();
    }
  }

  async openTopics(actor, name, opener, membership = null) {
    if (this.dialog) return;
    const { doc } = this;
    const dialog = element(doc, 'dialog', 'team-sheet agent-card-all-sheet');
    this.dialog = dialog;
    const title = element(doc, 'h2', '', membership ? `Topics ${name} is in` : `Topics · ${name}`);
    title.id = membership ? 'agent-setup-topics-title' : 'agent-card-all-title';
    dialog.setAttribute('aria-labelledby', title.id);
    const close = element(doc, 'button', 'quiet', 'Close');
    close.type = 'button';
    const header = element(doc, 'header', 'team-sheet-header');
    header.append(title, close);
    const content = element(doc, 'div', 'team-sheet-content');
    const list = element(doc, 'ul', 'agent-card-topic-list');
    const status = element(doc, 'p', 'agent-card-empty');
    status.setAttribute('role', 'status');
    const feedback = element(doc, 'div', 'agent-setup-topic-feedback');
    const notice = element(doc, 'span', 'agent-card-empty');
    notice.setAttribute('role', 'status');
    const undo = element(doc, 'button', 'quiet', 'Undo');
    undo.type = 'button';
    undo.hidden = true;
    feedback.append(notice, undo);
    const more = element(doc, 'button', 'quiet', 'Earlier topics');
    more.type = 'button';
    more.hidden = true;
    content.append(list);
    if (membership) content.append(feedback);
    content.append(status, more);
    dialog.append(header, content);
    // A membership change can remove the card that opened the sheet.
    (membership ? doc.body : this.host).append(dialog);
    close.onclick = () => dialog.close();
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (this.dialog === dialog) this.dialog = null;
      const current = membership ? opener : this.nodes.get(actor)?.all ?? opener;
      if (current.isConnected) current.focus();
      else if (membership?.current()) membership.backTarget().focus();
    });
    dialog.showModal();
    let cursor;
    let pending = null;
    let removal = null, timer;
    const current = () => dialog.open && (!membership || membership.current());
    const enqueue = action => {
      const task = Promise.resolve(pending).then(action).finally(() => {
        if (pending === task) pending = null;
      });
      pending = task;
      return task;
    };
    const clearUndo = (words = '', focus = list.querySelector('a') ?? close) => {
      this.win.clearTimeout(timer);
      removal = null;
      const focused = doc.activeElement === undo;
      undo.hidden = true;
      notice.textContent = words;
      if (focused && current()) focus.focus({ preventScroll: true });
    };
    dialog.addEventListener('close', () => this.win.clearTimeout(timer), { once: true });
    const change = async (item, present, removed) => {
      const receipt = await membership.changeAgentTopic(actor, item, present, removed);
      if (receipt?.status !== 'committed')
        throw Object.assign(Error(receipt?.error?.message ?? 'The topic could not be updated.'), { code: receipt?.error?.code });
      return receipt;
    };
    undo.onclick = () => {
      const accepted = removal;
      if (!accepted || accepted.requested || !current()) return;
      if (Date.now() >= accepted.deadline) { clearUndo(); return; }
      accepted.requested = true;
      this.win.clearTimeout(timer);
      undo.setAttribute('aria-disabled', 'true');
      notice.textContent = 'Undoing…';
      return enqueue(() => undoRemoval(accepted));
    };
    const undoRemoval = async accepted => {
      const { item, removed, index } = accepted;
      if (!membership.current()) return;
      try {
        const receipt = await change(item, true, removed);
        if (!current()) return;
        const row = [...list.children].find(row => row.dataset.topicId === item.topic_id) ??
          list.insertBefore(memberRow({ ...item, topic_revision: receipt.result?.version ?? item.topic_revision }), list.children[index] ?? null);
        if (status.textContent === 'Not in any topics') status.textContent = '';
        const words = `Added back to ${item.title}`;
        if (!removal || removal === accepted) clearUndo(words, row.querySelector('a'));
        else status.textContent = words;
      } catch (error) {
        if (!current()) return;
        const words = error.code === 'TOO_MANY_PARTICIPANTS'
          ? `${item.title} is full, so ${name} wasn't added back.`
          : `Couldn't add ${name} back: ${error.message}`;
        if (!removal || removal === accepted) clearUndo(words);
        else status.textContent = words;
      }
    };
    const memberRow = item => {
      const row = element(doc, 'li', 'agent-card-topic agent-setup-topic');
      row.dataset.topicId = item.topic_id;
      const link = topicLink(doc, item, 'agent-card-topic-link');
      link.setAttribute('aria-label', item.title);
      const title = element(doc, 'span', 'agent-card-topic-title', item.title);
      link.replaceChildren(title);
      if (item.title_truncated) {
        let reading = false;
        const readTitle = async () => {
          if (reading || title.textContent !== item.title || !current()) return;
          reading = true;
          try {
            const { topic } = await membership.read('reply_destination', { topic_id: item.topic_id });
            if (current() && link.isConnected && topic?.id === item.topic_id) {
              title.textContent = topic.title;
              link.setAttribute('aria-label', topic.title);
            }
          } catch { /* Keep the bounded title until the next focus. */ }
          finally { reading = false; }
        };
        link.addEventListener('focus', readTitle);
      }
      if (Number.isFinite(item.activity_ms)) link.append(timeNode(item.activity_ms, doc));
      row.append(link);
      if (!item.may_remove) return row;
      const remove = element(doc, 'button', 'quiet', 'Remove');
      const rowRefusal = element(doc, 'span', 'agent-card-empty agent-setup-topic-refusal');
      rowRefusal.setAttribute('role', 'status');
      remove.type = 'button';
      remove.setAttribute('aria-label', `Remove ${name} from ${item.title}`);
      const removeTopic = async () => {
        if (!current()) return;
        const hadUndo = Boolean(removal);
        remove.disabled = true;
        status.textContent = '';
        rowRefusal.textContent = '';
        try {
          const receipt = await change(item, false);
          if (!current()) return;
          const next = row.nextElementSibling ?? row.previousElementSibling;
          const index = [...list.children].indexOf(row);
          row.remove();
          (next?.querySelector('a') ?? close).focus({ preventScroll: true });
          this.win.clearTimeout(timer);
          removal = { item: { ...item, topic_revision: receipt.result?.version ?? item.topic_revision },
            removed: { ...receipt, person: receipt.person ?? { actor_id: actor, name, kind: 'agent' } },
            index, deadline: Date.now() + TOPIC_UNDO_MS };
          notice.textContent = `Removed from ${item.title}`;
          undo.removeAttribute('aria-disabled');
          undo.hidden = false;
          timer = this.win.setTimeout(() => clearUndo(), TOPIC_UNDO_MS);
          if (!list.childElementCount) {
            if (cursor === null) status.textContent = 'Not in any topics';
            else void load();
          }
        } catch (error) {
          if (current()) {
            if (hadUndo) rowRefusal.textContent = error.message;
            else clearUndo(error.message);
          }
        } finally {
          remove.disabled = false;
        }
      };
      remove.onclick = () => { if (!pending && current()) return enqueue(removeTopic); };
      row.append(remove, rowRefusal);
      return row;
    };
    const load = async () => {
      if (cursor === null || more.getAttribute('aria-disabled') === 'true') return;
      const earlier = Boolean(cursor);
      more.setAttribute('aria-disabled', 'true');
      status.textContent = 'Reading topics…';
      try {
        const args = {
          workspace_id: this.workspace, actor_id: actor, ...(cursor && { cursor }),
        };
        const result = membership ? await membership.read('workspace_team_agent_topics', args)
          : await this.read('workspace_team_card_topics', args);
        if (!current()) return;
        list.append(...result.items.map(item => membership ? memberRow(item) : topicRow(doc, item, this.reader)));
        cursor = result.next_cursor ?? null;
        if (!membership && Number.isInteger(result.topic_count)) {
          title.textContent = `Topics (${result.topic_count}) · ${name}`;
          this.topicCounts.set(actor, result.topic_count);
          const card = this.nodes.get(actor);
          if (card) {
            card.all.textContent = `All ${result.topic_count} ›`;
            if (card.summary) card.summary.textContent = topicsSummary(this.cache.get(actor)?.value, result.topic_count);
          }
        }
        status.textContent = '';
        if (membership && cursor === null && !list.childElementCount) {
          status.textContent = 'Not in any topics';
        } else if (earlier && !result.items.length) {
          status.textContent = cursor === null ? 'No earlier topics' : 'No earlier topics in this part of history';
        } else if (cursor === null && !list.childElementCount) {
          status.textContent = 'No topics recorded';
        }
        more.textContent = 'Earlier topics';
        more.hidden = more.hidden && cursor === null;
      } catch (error) {
        if (!current()) return;
        const code = error?.details?.error?.code ?? error?.code;
        if (code === 'RESYNC_REQUIRED') {
          cursor = undefined;
          list.replaceChildren();
          status.textContent = 'Topic history changed.';
          more.textContent = 'Start again';
        } else {
          status.textContent = 'Topics could not be read.';
          more.textContent = 'Retry';
        }
        more.hidden = false;
      } finally {
        more.setAttribute('aria-disabled', String(cursor === null));
      }
    };
    more.onclick = () => void load();
    await load();
  }

  prepareToLeave() {
    return [...this.mounts.values()].every(({ setup }) => !setup || setup.prepareToLeave());
  }

  holdsRetirement() {
    return [...this.mounts.values()].some(({ setup }) => setup?.holdsRetirement());
  }

  reportRetirementReadFailure() {
    return [...this.mounts.values()].some(({ setup }) => setup?.reportRetirementReadFailure());
  }

  dispose() {
    this.disposed = true;
    this.messages?.dispose();
    this.waits.dispose();
    this.calendar.dispose();
    this.observer.disconnect();
    this.win.clearInterval(this.tick);
    if (this.scheduled) this.win.cancelAnimationFrame(this.scheduled);
    this.doc.removeEventListener('visibilitychange', this.visibility);
    this.dialog?.close();
    this.outputs.dispose();
    this.style.remove();
  }
}

export { forYouRow };

export class AgentCardWaits {
  constructor(doc, reader, mountOf) {
    Object.assign(this, { doc, reader, mountOf });
    this.win = doc.defaultView;
    this.receipts = new Map();
    this.latestActions = new Map();
  }

  paint(page, row, entry) {
    const panel = entry.waitHost;
    if (!panel) return;
    const { doc, reader } = this;
    const { topicId, accept, reply, nameOf, openAgent, openWaiting } = page.topicAgents;
    const summary = page.waitSummary(row.actor_id);
    const first = summary?.first;
    const source = first?.ask_id ?? first?.message_id;
    let receipt = this.receipts.get(row.actor_id);
    if (receipt && receipt.timer === null && receipt.source !== source) {
      this.receipts.delete(row.actor_id);
      receipt = null;
    }
    const key = JSON.stringify([summary, receipt?.source, receipt?.at, receipt?.timer === null]);
    if (key === entry.waitKey) return;
    entry.waitKey = key;
    const active = doc.activeElement;
    const hadFocus = panel.contains(active);
    const agentLinkFocused = active && (active === entry.waitLink || active === entry.waitFallback);
    const openFocused = active && active === entry.waitOpen && source === entry.waitReplySource;
    const writing = entry.waitReplyHost?.contains(active) && source === entry.waitReplySource ? active : null;
    const selection = typeof writing?.selectionStart === 'number'
      ? [writing.selectionStart, writing.selectionEnd, writing.selectionDirection] : null;
    panel.replaceChildren();
    entry.waitOpen = null;
    if (source !== entry.waitReplySource) {
      entry.waitReplyHost = null;
      entry.waitReplySource = source;
    }
    panel.hidden = !summary?.count && !receipt;
    entry.waitLink = null;
    const focus = target => {
      if (hadFocus || agentLinkFocused) {
        const retained = (agentLinkFocused && entry.waitLink) || (openFocused && entry.waitOpen);
        (retained || target || entry.waitFallback || entry.buttons.get('agent'))?.focus({ preventScroll: true });
      }
    };
    if (panel.hidden) { focus(); return; }

    const count = summary?.count ?? 0;
    const header = element(doc, 'div', 'agent-card-waits-head');
    const heading = element(doc, 'h3', 'agent-card-label agent-card-waits-title', count ? `For you · ${count}` : 'For you');
    heading.tabIndex = -1;
    const details = waitWords(summary?.wait_counts);
    if (details) heading.setAttribute('aria-description', details);
    header.append(heading);
    const linkWords = total => total > 1 ? `All ${total} ›` : 'Agent view ›';
    const link = first ? element(doc, 'button', 'agent-card-wait-link agent-card-all', linkWords(count)) : null;
    if (link) {
      entry.waitLink = link;
      link.type = 'button';
      link.onclick = () => openAgent(row, { waiting: first.root_id, opener: link });
      header.append(link);
    }
    if (first?.ask_id || first?.go_ahead) watchAnswerFeedback(heading, () => {
      const answered = waitingAnswered(doc, { ask_id: source, actor_id: reader, revision: first.revision });
      const settled = answered && !first.more_from_author;
      const toAccept = answered && first.accept_after_answer === true;
      const remaining = Math.max(0, count - Number(settled));
      const counts = summary.wait_counts;
      const projected = (settled || toAccept) && counts?.questions > 0
        ? { questions: counts.questions - 1, to_accept: counts.to_accept + Number(toAccept) }
        : counts;
      heading.setAttribute('aria-description', waitWords(projected));
      const label = remaining ? `For you · ${remaining}` : 'For you';
      if (heading.textContent !== label) heading.textContent = label;
      const words = linkWords(remaining);
      if (link && link.textContent !== words) link.textContent = words;
    });
    panel.append(header);
    if (receipt) {
      const status = element(doc, 'p', 'agent-card-wait-receipt');
      status.setAttribute('role', 'status');
      if (receipt.timer === null) status.textContent = 'Reading the next wait…';
      else {
        const sent = timeNode(receipt.at, doc);
        delete sent.dataset.ms;
        sent.textContent = 'just now';
        status.append(`✓ ${receipt.words} · You · `, sent);
      }
      panel.append(status);
      focus(heading);
      return;
    }

    if (!first) { focus(heading); return; }

    const begin = () => {
      const active = doc.activeElement;
      const ownedFocus = panel.contains(active);
      const action = {};
      this.latestActions.set(row.actor_id, action);
      return words => {
        if (!page.current() || this.disposed || this.latestActions.get(row.actor_id) !== action) return;
        // Disabling the acted-on chip can move focus to the document body.
        const focused = ownedFocus && (doc.activeElement === active ||
          (doc.activeElement === doc.body && (active.disabled || !active.isConnected)));
        const previous = this.receipts.get(row.actor_id);
        if (previous?.timer != null) this.win.clearTimeout(previous.timer);
        const result = { source, words, at: Date.now(), timer: null };
        result.timer = this.win.setTimeout(() => {
          result.timer = null;
          if (page.current()) page.paint();
        }, WAIT_RECEIPT_MS);
        this.receipts.set(row.actor_id, result);
        page.paint();
        if (focused) this.mountOf(row.actor_id)?.waitHost?.querySelector('h3')?.focus({ preventScroll: true });
        void page.reload().catch(() => {});
      };
    };
    const current = () => page.current() && panel.isConnected && entry.waitKey === key;
    const waitRow = forYouRow(doc, first, () => {
      if (current()) openWaiting(source, { dossier: source === first.root_id, question: Boolean(first.ask_id) });
    });
    entry.waitOpen = waitRow.querySelector('.agent-card-wait-open');
    const actions = element(doc, 'div', 'agent-card-wait-actions');
    waitRow.append(actions);
    panel.append(waitRow);
    const context = { viewer: reader, topicId, current, nameOf, replyAfterEdit: true };
    if (first.kind === 'preview') {
      const button = element(doc, 'button', 'cover-answer cover-accept agent-card-wait-primary', 'Accept');
      const status = element(doc, 'span', 'cover-answer-status');
      status.setAttribute('role', 'status');
      button.type = 'button';
      button.onclick = async () => {
        if (!current()) return;
        const recorded = begin();
        button.disabled = true;
        status.textContent = '';
        try {
          if (await accept(source, topicId, button)) recorded('Accepted');
        } catch (error) { status.textContent = error.message; }
        finally { button.disabled = false; }
      };
      actions.append(button, status);
    } else {
      const choices = first.go_ahead
        ? coverAnswers(doc, first, { ...context, answering: () => {
          const recorded = begin();
          return (receipt, answer) => {
            if (receipt?.status === 'committed') recorded(answer === 'yes' ? 'Go ahead' : 'Don’t');
          };
        } })
        : choiceControls(doc, first, { ...context, committing: () => {
          const recorded = begin();
          return receipt => recorded(receipt.result.choice.option);
        } });
      if (choices) {
        waitRow.classList.add('agent-card-wait-question');
        actions.append(choices);
      } else {
        const button = element(doc, 'button', 'ask-choice-chip agent-card-wait-primary', '↩ Reply');
        button.type = 'button';
        button.onclick = () => {
          if (!current()) return;
          this.latestActions.delete(row.actor_id);
          reply(source, button, entry.waitReplyHost);
        };
        actions.append(button);
        if (first.can_thumb) {
          const thumb = element(doc, 'button', 'ask-choice-chip', '👍');
          thumb.type = 'button';
          thumb.setAttribute('aria-label', 'Thumbs up, mark read');
          const status = element(doc, 'span', 'cover-answer-status');
          status.setAttribute('role', 'status');
          thumb.onclick = async () => {
            if (!current()) return;
            const recorded = begin();
            thumb.disabled = true;
            try { if (await accept(source, topicId, thumb)) recorded('Read'); }
            catch (error) { status.textContent = error.message; }
            finally { thumb.disabled = false; }
          };
          actions.append(thumb, status);
        }
        if (!entry.waitReplyHost) {
          entry.waitReplyHost = element(doc, 'div', 'agent-card-wait-reply');
          entry.waitReplyHost.tabIndex = -1;
        }
        panel.append(entry.waitReplyHost);
      }
    }
    if (first.more_here > 0) {
      const more = element(doc, 'button', 'agent-card-wait-link agent-card-all', `+${first.more_here} more here ›`);
      more.type = 'button';
      more.onclick = () => openWaiting(first.root_id);
      panel.append(more);
    }
    if (writing?.isConnected) {
      writing.focus({ preventScroll: true });
      if (selection) writing.setSelectionRange(...selection);
    } else focus(panel.querySelector('.ask-choice-group button:not(:disabled), button.cover-answer:not(:disabled)') ?? heading);
  }

  dispose() {
    this.disposed = true;
    for (const receipt of this.receipts.values()) this.win.clearTimeout(receipt.timer);
    this.receipts.clear();
    this.latestActions.clear();
  }
}
