import { actorChoice, actorName, opaquePersonId, paintActorChoice } from './actor-names.mjs';
import { arrange, routeHref, topicTarget, WorkspacePages } from './topic-navigation.mjs';
import { spokenTime } from './times.mjs';
import { AGENT_PALETTE, defaultColor } from './author-colors.mjs';
import { TeamAdditions } from './team-additions.mjs';
import { retiredName } from './retired-actors.mjs';
import { TopicAgentRoster, lightRosterTarget, topicWorker } from './topic-agent-roster.mjs';
import { TeamManagement } from './team-management.mjs';
import { TeamAgentEditor } from './team-agent-editor.mjs';
import { finishPaint, finishUnpainted } from './action-timing.mjs';
import { roleChips } from './role-chips.mjs';
import { agentCreationRecord, confirmedAgent } from './agent-creation-record.mjs';

const labels = { person: 'Person', hosted: 'Hosted', mac: "On Tony's Mac" };
const holdWords = { deliveries: 'message', asks: 'ask', pieces: 'piece', teams: 'outcome' };
const listTitles = { deliveries: 'Waiting deliveries', asks: 'Open asks', pieces: 'Build work', teams: 'Team outcomes' };

// These imports stay out of the startup archive and on this document's build.
async function loadTeamModule(file, shell, current = () => true) {
  try { return await import(file); }
  catch (cause) {
    const served = current() && shell?.build ? await shell.served().catch(() => null) : null;
    const error = new Error('The Agents view could not open.', { cause });
    error.updated = Boolean(served && served !== shell.build);
    throw error;
  }
}

export const loadTeamCardViews = (shell, current) => loadTeamModule('./team-agent-cards.js', shell, current);
export const loadTeamAgentDay = (shell, current) => loadTeamModule('./team-agent-day.js', shell, current);

// The caller still owns the view, the action to retry, and the place to reload.
export function showTeamLoadFailure(host, { updated, words, back, retry, reload, backLabel = '‹ Feed', feedBack = false }) {
  const doc = host.ownerDocument;
  const status = el(doc, 'p', 'team-note', updated ? 'Theseus updated.' : words);
  status.setAttribute('role', 'status');
  const button = (label, act) => {
    const control = el(doc, 'button', 'choice-chip', label);
    control.type = 'button';
    control.onclick = act;
    return control;
  };
  const actions = updated
    ? [button('Reload', reload)]
    : [button(backLabel, back), button('Try again', retry)];
  if (updated) actions[0].classList.add('updated-reload');
  else if (feedBack) actions[0].dataset.topicFeedBack = '';
  host.classList.add('team-load-failure');
  host.hidden = false;
  host.replaceChildren(status, ...actions);
  (updated ? actions[0] : actions[1]).focus();
}

const filters = [
  { id: 'everyone', label: 'Everyone', empty: 'No team members to show.' },
  { id: 'hosted', label: 'Hosted', empty: 'No hosted agents on this team.' },
  { id: 'mac', label: "On Tony's Mac", empty: "No agents on Tony's Mac on this team." },
  { id: 'retired', label: 'Retired', empty: 'No retired agents on this team.' },
];
const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const names = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const dateAndTime = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const textAt = (format, ms) => Number.isFinite(ms) ? format.format(ms) : null;
const since = (ms, now) => Number.isFinite(ms) ? ` · since ${spokenTime(ms, 'since', now)}` : '';
const plural = (count, singular) => `${count} ${singular}${count === 1 ? '' : 's'}`;

function retiredDetails(row, date) {
  const words = date ? [`Retired ${date}`] : [];
  const {held, handed, closed, successor} = row.waiting_messages ?? {};
  if (held) words.push(`its ${plural(held, 'waiting message')} ${held === 1 ? 'is' : 'are'} held for Undo`);
  if (handed) words.push(successor ? `its ${plural(handed, 'waiting message')} went to ${successor}`
    : `its ${plural(handed, 'waiting message')} ${handed === 1 ? 'was' : 'were'} handed on`);
  if (closed) words.push(`its ${plural(closed, 'waiting message')} ${closed === 1 ? 'was' : 'were'} closed`);
  if (row.name_free) words.push('its name is free');
  return words.join(' · ');
}
const age = (ms, now) => {
  if (!Number.isFinite(ms)) return null;
  const minutes = Math.max(0, Math.floor((now - ms) / 60000));
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} hr`;
  return `${Math.floor(minutes / 1440)} d`;
};

export function teamStatus(item, now = Date.now()) {
  const wrote = age(item.last_recorded_act?.recorded_ms, now);
  const lastWrote = wrote === '0 min' ? 'Last wrote just now' : wrote ? `Last wrote ${wrote} ago` : 'No recorded writes yet';
  const { now: turn, holds = {} } = item;
  if (item.kind === 'mac') return { tone: item.stale ? 'stale' : 'idle', main: lastWrote, detail: 'Theseus sees only what it posts' };
  if (item.kind === 'person') return { tone: 'idle', main: lastWrote };
  if (item.seat_state === 'ended') return { tone: 'idle', main: 'Seat ended' };
  if (item.seat_state === 'ending') return { tone: 'waiting', main: 'Ending seat' };
  if (item.seat_state === 'pending' || item.seat_state === 'preparing') return { tone: 'waiting', main: 'Setting up seat' };
  if (item.seat_state === 'refused') return { tone: 'waiting', main: 'Setup needs attention' };
  if (turn?.state === 'working') {
    const number = turn.item_number;
    const work = Number.isInteger(number) ? `Building item ${number}` : 'Working';
    return { tone: 'working', main: work + since(turn.since_ms, now), detail: lastWrote };
  }
  if (item.stale && holds.deliveries?.count) {
    const pending = textAt(day, holds.deliveries.oldest_ms);
    const idle = textAt(day, turn?.since_ms);
    return { tone: 'stale', main: `${holds.deliveries.count} waiting${pending ? ` since ${pending}` : ''}`,
      detail: idle ? `Last visible turn ${idle}` : 'Turn time unavailable' };
  }
  const waiting = holds.asks?.count ? 'asks' : holds.deliveries?.count ? 'deliveries' : null;
  if (waiting) {
    const hold = holds[waiting];
    const oldest = age(hold.oldest_ms, now);
    return { tone: 'waiting', main: `Waiting: ${plural(hold.count, holdWords[waiting])}${oldest ? ` · oldest ${oldest}` : ''}`,
      detail: lastWrote };
  }
  return { tone: 'idle', main: 'Idle' + since(turn?.since_ms, now), detail: lastWrote };
}

function rosterActivity(row, now = Date.now()) {
  const busy = row.now?.state === 'working';
  const turnAge = age(row.now?.since_ms, now);
  const wrote = age(row.last_recorded_act?.recorded_ms, now);
  let text;
  if (busy) text = turnAge ? `busy ${turnAge}` : 'busy';
  else if (['pending', 'preparing'].includes(row.seat_state)) text = 'starting up';
  else if (row.seat_state === 'ended' || row.seat_state === 'ending' || row.seat_state === 'refused') text = teamStatus(row, now).main;
  else if (row.kind !== 'mac' && turnAge) text = `idle since ${spokenTime(row.now.since_ms, 'since', now)}`;
  else if (wrote) text = wrote === '0 min' ? 'wrote just now' : `wrote ${wrote} ago`;
  else text = 'idle';
  return { busy, text };
}

export function teamSummary(answer, nameOf = actorName) {
  const owner = answer.items.find(item => item.actor_id === answer.owner_id);
  const agents = plural(answer.items.filter(item => item.kind !== 'person').length, 'agent');
  const seats = answer.hosted_seats;
  return {
    team: !owner ? agents : owner.kind === 'person' ? `${agents} and ${nameOf(owner)}`
      : `${agents} including ${nameOf(owner)} (owner)`,
    seats: `${seats.in_use} of ${seats.limit} hosted seats in use`,
  };
}

export function teamOrder(items, ownerId) {
  const rank = item => item.actor_id === ownerId ? 0 : 1;
  return [...items].sort((a, b) => rank(a) - rank(b) ||
    names.compare(actorName(a), actorName(b)) || names.compare(a.actor_id, b.actor_id));
}

export function teamFilterRows(rows, filter) {
  if (filter === 'retired') return rows.filter(row => row.retired);
  return rows.filter(row => !row.retired && (filter === 'everyone' || row.kind === filter));
}

export function followTeamCommits({ load, live, doc = document, now = () => performance.now(), timers = globalThis,
  onError = () => {} }) {
  const interval = 5000;
  let lastStart = -Infinity, timer = null, queued = null, reading = false, failed = false, disposed = false;
  const visible = () => !disposed && doc.visibilityState === 'visible';

  function schedule() {
    if (!queued || reading || timer !== null || !visible()) return;
    const remaining = queued.immediate ? 0 : lastStart + interval - now();
    if (remaining <= 0) {
      void read();
      return;
    }
    timer = timers.setTimeout(() => {
      timer = null;
      schedule();
    }, remaining);
  }

  async function read() {
    const request = queued;
    queued = null;
    reading = true;
    lastStart = now();
    try {
      failed = (await load()) === false;
      request.resolve(!failed);
    } catch (error) {
      failed = true;
      request.reject(error);
    } finally {
      reading = false;
      schedule();
    }
  }

  function requestRefresh(immediate = false) {
    if (!visible()) return Promise.resolve(false);
    if (!queued) {
      const request = { immediate };
      request.promise = new Promise((resolve, reject) => {
        request.resolve = resolve;
        request.reject = reject;
      });
      queued = request;
    } else if (immediate) {
      queued.immediate = true;
      clearScheduled();
    }
    const { promise } = queued;
    schedule();
    return promise;
  }

  function clearScheduled() {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  }

  function cancelQueued() {
    clearScheduled();
    queued?.resolve(false);
    queued = null;
  }

  // Team can change on commits outside the live feed's content and reading versions.
  const stop = live?.listen(event => {
    const changed = event.kind === 'commit' && !(event.initial && event.seq === live.initialSeq);
    if (changed || (failed && event.state === 'live' && !event.initial)) {
      void requestRefresh().catch(onError);
    }
  });
  const visibilityChanged = () => {
    if (visible()) void requestRefresh().catch(onError);
    else cancelQueued();
  };
  doc.addEventListener('visibilitychange', visibilityChanged);
  return { refresh: () => requestRefresh(), afterAction: () => requestRefresh(true), dispose() {
    disposed = true;
    stop?.();
    doc.removeEventListener('visibilitychange', visibilityChanged);
    cancelQueued();
  } };
}

const el = (doc, tag, cls, words) => {
  const element = doc.createElement(tag);
  if (cls) element.className = cls;
  if (words !== undefined) element.textContent = words;
  return element;
};

const topicAgent = row => row.kind !== 'person' && !row.retired && row.seat_state !== 'ended';

// Setup belongs to the existing Agents entry. Never copy a row, a draft or
// editor state into history. The saved settings are read again on return.
export class AgentSetupHistory {
  constructor(shell, bootstrap, topicId, current) {
    Object.assign(this, { shell, topicId, current, viewer: bootstrap.actor, instance: bootstrap.instance_id });
    this.roster = new Set();
  }

  entry() {
    const { shell, topicId } = this;
    if (!this.current() || !shell.places || shell.restoringHistory) return;
    const route = shell.route(), state = shell.win.history?.state;
    if (route?.kind === 'topic' && route.id === topicId && route.view === 'agents' &&
        state?.aimPlace === shell.places.index) return state;
  }

  remember(actor, day) {
    this.changed = true;
    const state = this.entry();
    if (!state || (!actor && !state.aimSetup)) return;
    const next = { ...state };
    if (actor) next.aimSetup = { actor, day, topic: this.topicId, viewer: this.viewer, instance: this.instance };
    else delete next.aimSetup;
    try { this.shell.win.history.replaceState(next, ''); }
    catch { /* A browser can throttle repeated replacements. Keep Setup usable. */ }
  }

  card(actor, open) {
    if (open) this.roster.add(actor);
    else if (!this.roster.delete(actor)) return;
    if (!this.inDay) this.showRoster();
  }

  showRoster() {
    this.inDay = false;
    this.remember([...this.roster].at(-1), false);
  }

  showDay(actor) {
    this.inDay = true;
    this.remember(actor, true);
  }

  targetRoster() {
    // A shelf or pill choice supersedes a pending Back, even without a
    // gear click. A real, already open editor keeps its history entry.
    if (!this.changed) this.showRoster();
  }

  async restore(page, openDay, untouched) {
    const state = this.entry(), saved = state?.aimSetup;
    if (!saved || this.changed || !untouched() || !page.answer || page.draft) return;
    const { actor, day } = saved;
    const row = () => page.buttons.get(actor)?.get('more')?.isConnected &&
      page.answer?.items.find(item => item.actor_id === actor && topicAgent(item) &&
        item.enabled && item.seat_state !== 'ending' && ['mac', 'hosted'].includes(item.kind));
    if (saved.topic !== this.topicId || saved.viewer !== this.viewer || saved.instance !== this.instance ||
        typeof day !== 'boolean' || typeof actor !== 'string' || !row()) return this.showRoster();
    const still = () => !this.changed && !page.draft && this.entry()?.aimPlace === state.aimPlace;
    // Use this same first page for the editor. A second request could
    // disagree with the access check, leaving a refused Setup on screen.
    const access = await page.read('workspace_team_agent_setup', {
      workspace_id: page.workspace, actor_id: actor, limit: 12,
    }).catch(() => null);
    if (!still() || !untouched()) return;
    const member = row();
    if (!member || access?.workspace_id !== page.workspace || access.actor_id !== actor ||
        access.can_edit_setup !== true || !Array.isArray(access.items)) return this.showRoster();
    if (day) {
      const editor = await openDay(member, () => still() && Boolean(row()), access);
      // Removal during the lazy import cancels either outcome. Forget
      // only this entry's choice, even if the agent returns later.
      if (still() && !row()) this.showRoster();
      return editor;
    }
    const card = page.cards.mounts.get(actor);
    this.changed = true;
    if (!card?.openSetup || !page.focusAgent(actor)) return this.showRoster();
    return card.openSetup(access);
  }
}

const activityRank = row => row.now?.state === 'working' ? 0 : ['pending', 'preparing'].includes(row.seat_state) ? 2 : 1;

function holdHref(category, row) {
  if (category === 'teams') return routeHref({ kind: 'workspace', id: row.workspace_id });
  return routeHref(topicTarget(row.topic_id, row.message_id));
}

function holdRowWords(category, row, ordinal) {
  if (category === 'teams') return row.title || row.workspace_id;
  if (category === 'pieces' && row.item_number) return `Item ${row.item_number}`;
  const label = { asks: 'Ask', deliveries: 'Delivery', pieces: 'Build topic' }[category];
  const at = textAt(dateAndTime, row.recorded_ms);
  return `${label} ${ordinal}${at ? ` · ${at}` : ''}`;
}

export function topicAgentWaitSummary(detail, latest, detailAt, latestAt) {
  // The first wait and its categories should come from the same commit when
  // the detail read has already passed the topic's attention read.
  if (latest === undefined || detailAt > latestAt) return detail;
  if (latest === null) return undefined;
  const first = detail?.first;
  const firstSource = latest.first_dossier_source_id ?? latest.first_message_id;
  const sameSource = first?.root_id === latest.first &&
    (!firstSource || first?.message_id === firstSource);
  return { count: latest.count, wait_counts: latest.wait_counts, first: sameSource ? first : null };
}

// The cards above the directory fill in independently as they scroll into
// view. Keep the pressed button in place without capturing the pointer:
// dragging away must still cancel the click.
function holdTeamGrid(grid, event) {
  if (!event.isPrimary || event.button !== 0 || !event.target.closest('button') || grid.style.blockSize) return;
  const win = grid.ownerDocument.defaultView;
  const controller = new AbortController();
  grid.style.blockSize = grid.getBoundingClientRect().height + 'px';
  grid.style.overflow = 'clip';
  const release = end => {
    if (end.type !== 'blur' && end.pointerId !== event.pointerId) return;
    controller.abort();
    grid.style.blockSize = grid.style.overflow = '';
  };
  for (const name of ['pointerup', 'pointercancel', 'blur'])
    win.addEventListener(name, release, { capture: name !== 'blur', signal: controller.signal });
}

// The team snapshot supplies both eligibility and the write fence. A topic
// may also display a visitor who has never joined this outcome.
class TeamCoordinator {
  constructor(page, bootstrap) {
    this.page = page;
    this.bootstrap = bootstrap;
    this.empty = el(page.doc, 'p', 'team-coordinator-empty',
      "Nobody answers the conversation yet. Pick a coordinator on an agent's card.");
    this.notice = el(page.doc, 'p', 'team-note team-coordinator-notice');
    this.notice.setAttribute('role', 'status');
    this.update(null);
  }

  binding() {
    const { instance_id, actor, authority } = this.bootstrap;
    return JSON.stringify([instance_id, actor, authority]);
  }

  update(answer) {
    const binding = this.binding();
    if (binding !== this.bound) {
      this.bound = binding;
      this.pending = this.saving = null;
      this.say('');
    }
    // A later switch back to this agent is a new choice, even if the
    // original write was confirmed only by the roster after a lost reply.
    if (this.pending && answer && (answer.coordinator_id === this.pending.id ||
        answer.workspace_revision > this.pending.revision)) this.pending = null;
    this.answer = answer;
    this.eligible = new Set();
    for (const row of answer?.items ?? []) {
      if (topicAgent(row) && row.enabled === true) this.eligible.add(row.actor_id);
    }
    this.empty.hidden = Boolean(this.page.topicRoster) || answer?.coordinator_id !== null;
  }

  say(words) {
    this.notice.textContent = words;
    this.notice.hidden = !words;
  }

  paint(entry) {
    const { row, status, buttons } = entry, id = row.actor_id;
    const name = this.eligible.has(id) ? entry.name : null;
    const role = !name ? null : this.answer.coordinator_id === id ? 'current' : 'choice';
    // Don't mutate retained controls for unrelated roster updates.
    if (entry.coordination === role && entry.coordinatorName === name &&
        (role !== 'choice' || buttons.get('coordinator').getAttribute('aria-disabled') === String(Boolean(this.saving)))) return;
    entry.coordinatorName = name;
    if (entry.coordination !== role) {
      entry.mark?.remove();
      entry.description?.remove();
      buttons.get('coordinator')?.remove();
      buttons.delete('coordinator');
      entry.coordination = role;
      if (role === 'current') {
        entry.mark = el(this.page.doc, 'span', 'agent-card-coordinator', 'Coordinator');
        entry.description = el(this.page.doc, 'span', 'agent-card-duty', "Answers the conversation · picks up what isn't named");
        status.prepend(entry.mark);
        status.append(entry.description);
      } else if (role === 'choice') {
        const button = el(this.page.doc, 'button', 'agent-card-coordinate', 'Make coordinator');
        button.type = 'button';
        button.dataset.teamMember = id;
        button.dataset.teamAction = 'coordinator';
        button.onclick = () => this.choose(id, button);
        buttons.set('coordinator', button);
        status.append(button);
      }
    }
    const button = buttons.get('coordinator');
    if (role === 'current') entry.mark.setAttribute('aria-label', `Coordinator · ${name}`);
    if (button) {
      button.setAttribute('aria-label', `Make coordinator · ${name}`);
      button.setAttribute('aria-disabled', String(Boolean(this.saving)));
    }
  }

  busy(request) {
    this.saving = request;
    // Keep keyboard focus while blocking concurrent clicks across the grid.
    for (const entry of this.page.cards.mounts.values())
      entry.buttons.get('coordinator')?.setAttribute('aria-disabled', String(Boolean(request)));
  }

  result(request, receipt) {
    const exact = receipt?.instance_id === this.bootstrap.instance_id && receipt.operation_id === request.operation &&
      receipt.kind === 'workspace.coordinator_set' && receipt.recorded === true;
    const saved = exact && receipt.status === 'committed' && receipt.result?.workspace_id === this.page.workspace &&
      receipt.result.coordinator_id === request.id && Number.isSafeInteger(receipt.result.version);
    const refused = exact && receipt.status === 'rejected';
    if (saved || refused) this.pending = null;
    if (saved) return '';
    if (refused && receipt.error?.code === 'REVISION_CONFLICT') return 'Someone else changed this at the same moment. Try again.';
    return refused && receipt.error?.message || 'The coordinator change was not confirmed. Choose again to retry.';
  }

  async choose(id, button) {
    const { page, answer } = this;
    if (this.saving || !page.current() || this.binding() !== this.bound || !this.eligible.has(id) ||
        answer.coordinator_id === id || !Number.isSafeInteger(answer.workspace_revision)) return;
    if (this.pending?.id !== id) this.pending = { id, revision: answer.workspace_revision, operation: crypto.randomUUID() };
    const request = this.pending;
    const current = () => page.current() && this.saving === request && this.bound === this.binding();
    const held = page.doc.activeElement === button;
    this.busy(request);
    this.say('Changing coordinator…');
    try {
      let words;
      try {
        const receipt = await page.send('workspace.coordinator_set', { workspace_id: page.workspace }, { actor_id: id },
          { workspace_revision: request.revision }, request.operation);
        if (!current()) return;
        words = this.result(request, receipt);
      } catch (error) {
        if (!current()) return;
        words = `The coordinator change was not confirmed: ${error.message}`;
      }
      // Only the roster decides which card wears the mark.
      try {
        if (await page.reload() === false) words += ' The current coordinator could not be read.';
      } catch (error) { words += ` The current coordinator could not be read: ${error.message}`; }
      if (!current()) return;
      this.say(words.trim());
      if (held && page.doc.activeElement === page.doc.body) {
        const controls = page.buttons.get(id);
        (controls?.get('coordinator') ?? controls?.get('agent'))?.focus({ preventScroll: true });
      }
    } finally {
      // A temporary identity check can suspend this same page during either
      // await. Release only our own controls, even if a result was discarded.
      if (this.saving === request) {
        if (!current()) this.say('');
        this.busy(null);
      }
    }
  }
}

// Team rows describe where agents run. The shared name resolver needs
// directory kinds so that even the first paint uses the right palette.
const teamPerson = ({ actor_id, name, kind }) => ({ actor_id, name, kind: kind === 'person' ? 'human' : 'agent' });

export class TeamPage {
  identityName(row) {
    if (row.kind === 'person' && !opaquePersonId(row.actor_id)) return actorName(row);
    return this.personChoice(teamPerson(row), this.people ?? []);
  }

  constructor({ host, workspace, member, read, reload, add, send, cards, bootstrap, current = () => true, doc = host.ownerDocument,
    backHost = host, color = defaultColor, agentColors = null, topicAgents = null, undoCurrent = current, createAgent = null,
    shell = null, reloadAfterUpdate = null, personChoice = actorChoice, openAgentDay = null, changeAgentTopic = null }) {
    Object.assign(this, { host, workspace, member, read, reload, send, cards, current, doc, color, agentColors,
      topicAgents, createAgent, shell, reloadAfterUpdate, personChoice, openAgentDay, changeAgentTopic });
    // The Conversation grid has Team's outcome-wide shortcut. Only an
    // ordinary topic roster mixes in the topic's local attention snapshot.
    this.workspaceWaits = Boolean(openAgentDay || (topicAgents && !topicAgents.roster));
    this.back = topicAgents ? el(doc, 'button', 'team-back', topicAgents.backLabel ?? '‹ Feed') : el(doc, 'a', 'team-back', '← Outcome');
    if (topicAgents) {
      this.back.type = 'button';
      this.back.onclick = topicAgents.back;
      if (topicAgents.feedBack) this.back.dataset.topicFeedBack = '';
    } else this.back.href = routeHref({ kind: 'workspace', id: workspace });
    this.filter = filters[0];
    this.retiredPage = { items: [], next: null, request: 0, revision: null, loading: false, error: '' };
    this.filterBar = el(doc, 'div', 'team-filters');
    this.filterBar.hidden = true;
    const filterRow = el(doc, 'div', 'team-filter-row');
    this.filterTabs = el(doc, 'div', 'team-filter-tabs');
    this.filterTabs.setAttribute('role', 'tablist');
    this.filterTabs.setAttribute('aria-label', 'Filter Team');
    filterRow.append(this.filterTabs);
    this.filterBar.append(filterRow);
    this.filterButtons = filters.map(filter => {
      const button = el(doc, 'button', 'team-filter topic-header-tab', filter.label);
      button.type = 'button';
      button.id = 'team-filter-' + filter.id;
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-controls', 'team-filter-panel');
      const count = el(doc, 'span', 'topic-knowledge-count');
      count.hidden = true;
      button.append(' ', count);
      button.addEventListener('click', () => {
        this.filter = filter;
        this.paint();
        this.revealSelectedFilter();
        void this.refreshRetired({ retry: true });
      });
      this.filterTabs.append(button);
      return button;
    });
    this.filterTabs.addEventListener('keydown', event => {
      const index = this.filterButtons.indexOf(event.target);
      if (index < 0 || event.defaultPrevented || event.isComposing ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const last = this.filterButtons.length - 1;
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? last
        : event.key === 'ArrowLeft' ? (index === 0 ? last : index - 1)
        : event.key === 'ArrowRight' ? (index === last ? 0 : index + 1) : null;
      if (next === null) return;
      event.preventDefault();
      event.stopPropagation();
      const button = this.filterButtons[next];
      button.focus({ preventScroll: true });
      button.click();
    });
    this.note = el(doc, 'p', 'team-note', 'Opening Team…');
    this.note.setAttribute('role', 'status');
    this.creationFailure = el(doc, 'div');
    this.creationFailure.hidden = true;
    this.grid = el(doc, 'div', 'team-grid');
    if (!topicAgents?.roster) {
      this.filterPanel = el(doc, 'div', 'team-filter-panel');
      this.filterPanel.id = 'team-filter-panel';
      const Resize = doc.defaultView?.ResizeObserver;
      if (Resize) {
        this.filterResize = new Resize(() => this.revealSelectedFilter());
        this.filterResize.observe(this.filterTabs);
      }
    }
    this.createdHere = [];
    if (topicAgents?.topicId || openAgentDay) {
      const repaintOrder = () => queueMicrotask(() => {
        if (this.current() && this.waitOrderPending && !this.holdsGridOrder()) this.paint();
      });
      this.grid.addEventListener('pointerover', event => {
        if (event.pointerType !== 'touch') this.pointerInGrid = Boolean(event.target.closest?.('.team-agent-card'));
      });
      this.grid.addEventListener('pointerleave', () => { this.pointerInGrid = false; repaintOrder(); });
      this.grid.addEventListener('focusout', repaintOrder);
    }
    this.moreRetired = el(doc, 'button', 'quiet team-more-retired', 'More retired agents');
    this.moreRetired.type = 'button';
    this.moreRetired.hidden = true;
    this.moreRetired.addEventListener('click', () => { void this.loadRetired(false); });
    this.sheet = el(doc, 'dialog', 'team-sheet');
    this.sheet.setAttribute('aria-labelledby', 'team-sheet-title');
    this.sheetTitle = el(doc, 'h2'); this.sheetTitle.id = 'team-sheet-title';
    this.closeButton = el(doc, 'button', 'quiet', 'Close'); this.closeButton.type = 'button';
    this.closeButton.addEventListener('click', () => this.closeSheet());
    const sheetHeader = el(doc, 'header', 'team-sheet-header');
    sheetHeader.append(this.sheetTitle, this.closeButton);
    this.sheetContent = el(doc, 'div', 'team-sheet-content');
    this.sheet.append(sheetHeader, this.sheetContent);
    this.sheet.addEventListener('cancel', event => {
      if (this.editor?.saving) event.preventDefault();
    });
    this.sheet.addEventListener('close', () => {
      const { member, action } = this.opener ?? {};
      if (this.sheet.open) return;
      this.list = null;
      this.clearEditor();
      this.sheetContent.replaceChildren();
      const actions = this.buttons.get(member);
      (actions?.get(action) ?? actions?.get('more') ?? this.backTarget()).focus({ preventScroll: true });
    });
    this.buttons = new Map();
    this.editAttempts = new Map();
    this.setupAttempts = new Map();
    const controls = el(doc, 'div', 'team-management-controls');
    if (topicAgents) {
      controls.classList.add('topic-agents-controls');
      controls.append(this.back);
    } else backHost.append(this.back);
    if (!topicAgents?.roster) {
      this.overview = el(doc, 'div', 'team-overview');
      this.overview.hidden = true;
      this.heading = el(doc, 'h2', 'team-heading');
      this.explanation = el(doc, 'p', 'team-explanation');
      this.overview.append(this.heading, this.explanation);
      controls.append(this.overview);
      this.seats = el(doc, 'span', 'team-seat-count');
      filterRow.append(this.seats);
    }
    if (send) this.management = new TeamManagement({host: controls, workspace, read, send, reload, current, undoCurrent, createAgent});
    if (this.management) this.management.add.onclick = () => void this.openCreation();
    host.append(controls);
    if (topicAgents?.roster) {
      this.topicRoster = new TopicAgentRoster(this, rosterActivity);
      this.topicRoster.host.hidden = true;
      host.append(this.topicRoster.host);
    }
    if (this.cards?.wheelhouse) host.append(this.cards.wheelhouse.root);
    host.append(this.filterBar);
    const panelContents = [this.note, this.creationFailure];
    if (bootstrap && cards && send) {
      this.coordinator = new TeamCoordinator(this, bootstrap);
      panelContents.push(this.coordinator.notice, this.coordinator.empty);
    }
    panelContents.push(this.grid, this.moreRetired);
    if (this.filterPanel) {
      this.filterPanel.append(...panelContents);
      host.append(this.filterPanel);
    } else host.append(...panelContents);
    if (!this.topicRoster) this.additions = new TeamAdditions({ host, workspace, read, reload, add, current,
      focusMember: id => this.buttons.get(id)?.get('more'),
      exclude: id => this.arrival?.agent.id === id || this.draft?.confirmed?.agent.id === id });
    this.additions?.section.addEventListener('pointerdown', event => holdTeamGrid(this.grid, event));
    host.append(this.sheet);
  }

  backTarget() {
    return this.topicAgents?.backFocus?.() ?? this.back;
  }

  stopFilterResize() {
    this.filterResize?.disconnect();
  }

  revealSelectedFilter() {
    const strip = this.filterTabs;
    if (this.filterBar.hidden || !(strip.scrollWidth > strip.clientWidth)) return;
    const selected = this.filterButtons[filters.indexOf(this.filter)].getBoundingClientRect();
    const bounds = strip.getBoundingClientRect();
    const style = this.doc.defaultView.getComputedStyle(strip);
    const start = bounds.left + parseFloat(style.paddingLeft);
    const end = bounds.right - parseFloat(style.paddingRight);
    const left = selected.left < start ? selected.left - start : selected.right > end ? selected.right - end : 0;
    if (left) strip.scrollBy({ left, behavior: 'instant' });
  }

  paintFilterCount(index, count) {
    const badge = this.filterButtons[index].querySelector('.topic-knowledge-count');
    const words = count?.toLocaleString() ?? '';
    if (badge.textContent === words) return false;
    badge.textContent = words;
    badge.hidden = count == null;
    return true;
  }

  retiredFilterCount() {
    const page = this.retiredPage;
    if (page.revision != null && page.revision === this.answer?.retired_revision &&
        !page.loading && !page.error && page.next === null) return page.items.length;
    return null;
  }

  paintFilters(roster) {
    this.filterBar.hidden = !this.answer || Boolean(this.topicRoster);
    if (this.filterBar.hidden) return;
    let changed = false;
    for (const [index, filter] of filters.entries()) {
      const count = filter.id === 'retired' ? this.retiredFilterCount() : teamFilterRows(roster, filter.id).length;
      if (this.paintFilterCount(index, count)) changed = true;
      const button = this.filterButtons[index];
      const selected = filter === this.filter;
      if (button.getAttribute('aria-selected') !== String(selected)) {
        button.setAttribute('aria-selected', String(selected));
        button.tabIndex = selected ? 0 : -1;
        changed = true;
      }
    }
    const tab = this.filterButtons[filters.indexOf(this.filter)];
    if (this.filterPanel.getAttribute('aria-labelledby') !== tab.id) {
      this.filterPanel.setAttribute('aria-labelledby', tab.id);
      this.filterPanel.setAttribute('role', 'tabpanel');
      this.filterPanel.tabIndex = 0;
    }
    if (changed) this.revealSelectedFilter();
  }

  paintOverview(answer) {
    if (!this.overview) return;
    if (this.overview.hidden !== !answer) this.overview.hidden = !answer;
    if (!answer) {
      this.heading.textContent = this.explanation.textContent = this.seats.textContent = '';
      return;
    }
    const summary = teamSummary(answer, row => this.identityName(row));
    const heading = `${answer.title || 'Outcome'} team · ${summary.team}`;
    if (this.heading.textContent !== heading) this.heading.textContent = heading;
    if (this.seats.textContent !== summary.seats) this.seats.textContent = summary.seats;
    const coordinator = answer.items.find(row => row.actor_id === answer.coordinator_id &&
      !row.retired && row.seat_state !== 'ended' && row.enabled !== false);
    const guidance = coordinator
      ? `${this.identityName(coordinator)} answers here; the others answer when named`
      : 'Name an agent to get an answer';
    const explanation = this.topicAgents ? `The conversation follows the team · ${guidance}` : '';
    if (this.explanation.textContent !== explanation) this.explanation.textContent = explanation;
  }

  clearCreationFailure() {
    this.creationFailure.hidden = true;
    this.creationFailure.replaceChildren();
  }

  async openCreation({ resume = false } = {}) {
    if (!this.createAgent || !this.answer?.can_add_agent || !this.current()) return;
    if (this.draft) {
      if (!resume) this.draft.reveal();
      return;
    }
    // The first press will focus the card when the module finishes loading.
    if (this.openingCreation) return;
    this.openingCreation = true;
    const current = this.topicAgents?.startCreation?.() ?? this.current;
    this.clearCreationFailure();
    let code;
    try {
      code = await loadTeamModule('./agent-creation.mjs', this.shell, current);
    } catch (error) {
      if (current() && this.answer?.can_add_agent) showTeamLoadFailure(this.creationFailure, {
        updated: error.updated, words: 'The new agent card could not open.',
        back: () => this.back.click(), backLabel: this.back.textContent, feedBack: this.topicAgents?.feedBack,
        retry: () => void this.openCreation(), reload: this.reloadAfterUpdate,
      });
      return;
    } finally {
      this.openingCreation = false;
    }
    if (!current() || !this.answer?.can_add_agent) return;
    try {
      const { AgentCreation, AgentDraft } = code;
      const creation = new AgentCreation({ ...this.createAgent, read: this.read, workspace: this.workspace,
        colors: this.agentColors, topicId: this.topicRoster ? this.topicAgents.topicId : null });
      if (resume && !confirmedAgent(creation.record)) return;
      const draft = this.draft = new AgentDraft({ doc: this.doc, workspace: this.workspace, answer: this.answer,
        outside: creation.record?.form.outside ?? false, color: this.color, creation, read: this.read,
        current: () => this.current() && this.draft === draft, refresh: this.reload,
        repaint: () => {
          if (draft.confirmed && !draft.setupCard) {
            const kind = draft.confirmed.seat ? 'hosted' : 'mac';
            if (this.filter.id !== kind) this.filter = filters[0];
          }
          this.paint();
          this.additions?.paintCards();
        },
        dismiss: () => this.closeCreation(),
        finished: (agent, words, color, onTeam) => {
          this.arrival = { agent, words, color, onTeam };
          this.createdHere.push(agent.id);
          this.closeCreation();
        },
      });
      creation.current = () => this.current() && this.draft === draft;
      this.paint();
      if (draft.confirmed) this.additions?.paintCards();
      await draft.open();
    } catch (error) {
      if (current()) {
        this.note.hidden = false;
        this.note.textContent = error.message || 'The new agent card could not open.';
      }
    }
  }

  closeCreation() {
    const finished = Boolean(this.draft.setupCard);
    const restoreFocus = this.draft.setupCard === this.doc.activeElement;
    this.draft = null;
    this.paint();
    this.additions?.paintCards();
    if (!finished) this.management.add.focus({ preventScroll: true });
    else if (restoreFocus) this.host.querySelector('[data-creation-arrival]')?.focus({ preventScroll: true });
  }

  paintCreationArrival() {
    if (!this.arrival) return;
    const { agent, words } = this.arrival;
    const color = this.agentColors?.color(agent.id) ?? this.arrival.color;
    const card = [...this.grid.children].find(card => card.dataset.teamActor === agent.id);
    if (!card) return;
    if (card.dataset.creationArrival !== '') card.dataset.creationArrival = '';
    if (!card.hasAttribute('tabindex') || card.tabIndex !== -1) card.tabIndex = -1;
    const badge = card.querySelector('.agent-creation-arrived') ?? el(this.doc, 'p', 'agent-creation-arrived');
    if (badge.textContent !== words) badge.textContent = words;
    for (const family of AGENT_PALETTE) card.classList.toggle(`agent-${family}`, family === color);
    if (!badge.isConnected) card.firstElementChild.after(badge);
  }

  focusAgent(member, setup = false, sourceName = null) {
    this.topicAgents?.setupHistory?.targetRoster();
    const card = [...this.grid.children].find(child => child.dataset.teamActor === member);
    this.visitingAuthor?.remove();
    this.visitingAuthor = null;
    if (!card) {
      if (!this.topicAgents || !this.answer || sourceName === null) return false;
      // This name came from the visible source message. Keep the Team read and its cards scoped to members.
      const entry = this.visitingAuthor = el(this.doc, 'section', 'team-card team-visiting-author');
      const name = el(this.doc, 'h2', 'person-pill agent-pill');
      name.dataset.teamAgent = member;
      const color = this.color(member);
      if (color) name.classList.add(`agent-${color}`);
      name.append(el(this.doc, 'span', 'pill-name', sourceName));
      entry.append(name, el(this.doc, 'p', 'agent-card-kind', 'Writes in this topic · not on this team'));
      this.grid.before(entry);
    }
    this.topicRoster?.reveal();
    const destination = card ?? this.visitingAuthor;
    destination.tabIndex = -1;
    lightRosterTarget(destination);
    const gear = this.buttons.get(member)?.get('more');
    if (setup && gear && gear.getAttribute('aria-expanded') !== 'true') gear.click();
    return true;
  }

  revealWheelhouseAgent(member) {
    if (this.focusAgent(member) || this.filter === filters[0]) return;
    this.filter = filters[0];
    this.paint();
    this.focusAgent(member);
  }

  async load(timing) {
    try {
      if (!this.current()) return false;
      const topicId = this.topicRoster && this.topicAgents.topicId;
      const answer = await this.read('workspace_team', { workspace_id: this.workspace, directory_count: true,
        ...(this.cards && { card_locations: true }), ...(topicId && { topic_id: topicId }),
        ...(this.workspaceWaits && { workspace_waits: true }) }, timing);
      if (!this.current()) return false;
      if (answer.workspace_id !== this.workspace || !Array.isArray(answer.items) || !answer.hosted_seats ||
          topicId && answer.topic_id !== topicId) {
        throw Error('Team could not be confirmed.');
      }
      this.answer = answer;
      this.people = answer.items.map(teamPerson);
      this.coordinator?.update(answer);
      this.management?.paint(answer);
      if (this.management && !this.createAgent) this.management.add.hidden = true;
      void this.draft?.observe(answer);
      if (!this.topicAgents) this.back.textContent = answer.title ? `← ${answer.title}` : '← Outcome';
      if (this.createAgent && answer.can_add_agent && !this.checkedCreation) {
        this.checkedCreation = true;
        let saved;
        try {
          saved = agentCreationRecord(this.createAgent.bootstrap, this.workspace,
            this.topicRoster ? this.topicAgents.topicId : null, this.createAgent.storage).record;
        } catch { /* Storage errors must not prevent Team from opening. */ }
        if (confirmedAgent(saved) && (saved.topicId ?? null) === (this.topicRoster ? this.topicAgents.topicId : null)) {
          await this.openCreation({ resume: true });
          if (!this.current()) return false;
        }
      }
      this.paint();
      this.additions?.paint(answer);
      if (this.member) {
        if (this.topicAgents) {
          const row = answer.items.find(item => item.actor_id === this.member && topicAgent(item));
          if (row && this.topicAgents.openAgent) this.topicAgents.openAgent(row, { setup: this.topicAgents.setup });
          else if (this.topicAgents.missingAgent) this.topicAgents.missingAgent();
          else this.focusAgent(this.member, this.topicAgents.setup, this.topicAgents.sourceName);
        }
        const card = [...this.grid.children].find(child => child.dataset.teamActor === this.member);
        this.member = null;
        if (card && !this.topicAgents) {
          const reducedMotion = this.doc.defaultView.matchMedia('(prefers-reduced-motion: reduce)').matches;
          card.tabIndex = -1;
          card.classList.add('team-card-arrival');
          card.focus({ preventScroll: true });
          card.scrollIntoView({ block: 'center', behavior: reducedMotion ? 'instant' : 'smooth' });
        }
      }
      finishPaint(timing, 'agents_grid_dom');
      await this.refreshRetired();
      if (this.sheet.open) {
        const { member, action, category } = this.opener;
        const row = answer.items.find(item => item.actor_id === member);
        if (!row || (category && !row.holds?.[category]?.count)) this.closeSheet();
        else if (category && this.list) {
          this.list.entry = row.holds[category];
          this.sheetTitle.textContent = `${listTitles[category]} · ${actorName(row)}`;
          return await this.loadList(this.list, true);
        } else if (this.editor) {
          if (!this.canEdit(row)) this.closeSheet();
          else {
            this.editor.showTeamRead('');
            this.editor.showUpdates(row);
          }
        } else if (category) this.openList(row, category, action);
        else this.menu(row);
      }
      return true;
    } catch (error) {
      if (!this.current()) return false;
      this.coordinator?.update(null);
      if (this.coordinator) {
        for (const entry of this.cards.mounts.values()) this.coordinator.paint(entry);
      }
      const code = error?.details?.error?.code ?? error?.code;
      if (!['FORBIDDEN', 'NOT_FOUND', 'INVALID_ACTOR'].includes(code)) {
        if (this.cards?.reportRetirementReadFailure?.() || this.topicAgents?.reportRetirementReadFailure?.()) return false;
        if (this.editor) {
          this.editor.showTeamRead('The Team could not be read. Your edits are still here.');
          return false;
        }
      }
      this.closeSheet();
      this.answer = null;
      this.people = [];
      this.visitingAuthor?.remove();
      this.visitingAuthor = null;
      this.management?.paint(null);
      Object.assign(this.retiredPage, { request: this.retiredPage.request + 1, items: [], next: null, revision: null, loading: false, error: '' });
      this.filterBar.hidden = true;
      if (this.filterPanel) {
        this.filterPanel.removeAttribute('role');
        this.filterPanel.removeAttribute('aria-labelledby');
        this.filterPanel.removeAttribute('tabindex');
      }
      if (!this.topicAgents) this.back.textContent = '← Outcome';
      this.buttons.clear();
      this.grid.replaceChildren();
      this.cards?.observe(this.grid);
      if (this.cards?.wheelhouse) this.cards.setWheelhouse([], null, this);
      this.additions?.paint(null);
      this.topicRoster?.paint(null);
      this.moreRetired.hidden = true;
      this.paintOverview(null);
      this.note.hidden = false;
      this.note.textContent = error?.message || 'Team could not be read.';
      return false;
    } finally {
      finishUnpainted(timing, 'agents_grid_dom');
    }
  }

  refreshRetired({ retry = false } = {}) {
    if (!this.answer || this.filter.id !== 'retired') return;
    const page = this.retiredPage;
    if (page.loading && page.loadingRevision === this.answer.retired_revision) return;
    if (page.revision !== this.answer.retired_revision || (retry && page.error)) return this.loadRetired(true);
  }

  async loadRetired(first) {
    const page = this.retiredPage;
    if (!first && (page.loading || page.next === null)) return;
    const request = ++page.request;
    page.loading = true;
    page.loadingRevision = this.answer?.retired_revision;
    page.error = '';
    const cursor = first ? null : page.next;
    this.paint();
    try {
      const answer = await this.read('workspace_retired', { workspace_id: this.workspace,
        ...(cursor === null ? {} : { cursor }) });
      if (!this.current() || page.request !== request) return;
      if (answer.workspace_id !== this.workspace || !Array.isArray(answer.items)) throw Error('Retired agents could not be confirmed.');
      if (!first && answer.retired_revision !== page.revision) return this.loadRetired(true);
      const now = performance.now();
      const items = answer.items.map(item => item.undo
        ? {...item, undo: {...item.undo, expiresAt: now + item.undo.remaining_ms}} : item);
      page.items = first ? items : [...page.items, ...items];
      page.next = answer.next_cursor;
      page.revision = answer.retired_revision;
    } catch (error) {
      if (!this.current() || page.request !== request) return;
      page.items = [];
      page.next = null;
      page.error = error?.message || 'Retired agents could not be read.';
    } finally {
      if (this.current() && page.request === request) {
        page.loading = false;
        if (this.filter.id === 'retired') this.paint();
        else if (this.paintFilterCount(filters.length - 1, this.retiredFilterCount())) this.revealSelectedFilter();
      }
    }
  }

  waitSummary(actor) {
    if (this.workspaceWaits) return this.answer?.waiting_on_you?.[actor];
    return topicAgentWaitSummary(this.answer?.waiting_on_you?.[actor], this.topicAgents?.waiting?.(actor),
      this.answer?.commit_seq, this.topicAgents?.waitingAt?.());
  }

  holdsGridOrder() {
    return this.pointerInGrid || this.grid.contains(this.doc.activeElement);
  }

  paint() {
    this.paintOverview(this.answer);
    const roster = this.answer?.items ?? [];
    this.topicRoster?.paint(this.answer);
    const all = this.topicRoster && this.answer ? this.topicRoster.rows(roster) : roster;
    this.paintFilters(all);
    const selected = this.filter;
    const retired = selected.id === 'retired';
    const page = this.retiredPage;
    const visible = this.draft && !this.topicRoster ? all.filter(row => !this.draft.pendingMember(row.actor_id)) : all;
    const rows = teamOrder(teamFilterRows(retired ? page.items : visible, selected.id), this.answer?.owner_id);
    if (this.topicAgents || this.openAgentDay) {
      const waits = new Map(rows.map(row => [row.actor_id, this.waitSummary(row.actor_id)]));
      const rosterRank = row => row.seat_state === 'ended' ? 2 : row.kind === 'person' ? 1 : 0;
      rows.sort((a, b) => {
        if (rosterRank(a) !== rosterRank(b)) return rosterRank(a) - rosterRank(b);
        const left = waits.get(a.actor_id), right = waits.get(b.actor_id);
        const first = left?.first?.order, second = right?.first?.order;
        if (first && second) return first[0] - second[0] || first[1] - second[1];
        if (Boolean(left?.count) !== Boolean(right?.count)) return left?.count ? -1 : 1;
        return activityRank(a) - activityRank(b);
      });
      this.waitOrderPending = false;
      if ((this.topicAgents?.topicId || this.openAgentDay) && this.holdsGridOrder()) {
        const oldOrder = new Map([...this.grid.children].map((card, index) => [card.dataset.teamActor, index]));
        const desired = rows.map(row => row.actor_id);
        rows.sort((a, b) => (oldOrder.get(a.actor_id) ?? Infinity) - (oldOrder.get(b.actor_id) ?? Infinity));
        this.waitOrderPending = rows.some((row, index) => row.actor_id !== desired[index]);
      }
    }
    // Keep this visit's arrivals ahead of normal activity sorting, including
    // when the user creates another agent without leaving Team.
    for (const id of this.createdHere) {
      const index = rows.findIndex(row => row.actor_id === id);
      if (index > 0) rows.unshift(...rows.splice(index, 1));
    }
    const active = this.doc.activeElement;
    const focused = this.grid.contains(active) ? active.dataset : null;
    const focusedCard = focused && active.closest('.team-agent-card');
    this.buttons.clear();
    const retained = this.answer ? this.cards?.retiring : null;
    // A retirement holds the confirmation open, but the retained card
    // still has to register its controls and refresh its waits.
    const cards = rows.map(row => retained?.has(row.actor_id) ? this.cards.render(this, row) : this.card(row));
    if (retained?.size) {
      const drawn = new Set(rows.map(row => row.actor_id));
      for (const actor of retained.keys()) {
        if (drawn.has(actor)) continue;
        const entry = this.cards.mounts.get(actor);
        // A topic might lose the participant before the command returns.
        // Keep Retry and then Undo until setup releases the card.
        if (entry) cards.push(this.cards.register(this, entry.row, entry));
      }
    }
    if (!this.topicRoster && this.arrival && !this.arrival.onTeam &&
        !roster.some(row => row.actor_id === this.arrival.agent.id)) {
      const arrival = this.arrival;
      if (!arrival.outsideCard) {
        const { element, button } = this.additions.card(arrival.agent);
        element.dataset.teamActor = arrival.agent.id;
        button.before(el(this.doc, 'p', 'agent-card-kind', `Not on ${this.answer.title}’s team`));
        arrival.outsideCard = { element, button };
      }
      const { element, button } = arrival.outsideCard;
      button.hidden = this.answer?.may_add_members !== true;
      cards.unshift(element);
    }
    if (this.draft) {
      const id = this.draft.confirmed?.agent.id;
      if (id) {
        const index = cards.findIndex(card => card.dataset.teamActor === id);
        const member = index < 0 ? undefined : cards.splice(index, 1)[0];
        cards.unshift(this.draft.mountSetup(member));
      } else cards.unshift(this.draft.card);
    }
    if (this.cards) arrange(this.grid, cards, focusedCard);
    else this.grid.replaceChildren(...cards);
    this.cards?.observe(this.grid);
    if (this.cards?.wheelhouse) {
      const members = all.filter(row => !row.topicOnly && topicWorker(row));
      this.cards.setWheelhouse(teamOrder(members, this.answer?.owner_id), this.answer?.waiting_on_you, this);
    }
    this.topicRoster?.painted(rows, cards);
    this.paintCreationArrival();
    this.note.textContent = this.topicRoster ? ''
      : retired && page.error ? page.error : rows.length ? ''
      : retired && page.loading ? 'Reading retired agents…' : retired && page.next ? '' : selected.empty;
    this.note.hidden = !this.note.textContent;
    this.moreRetired.hidden = !retired || page.next === null;
    this.moreRetired.disabled = page.loading;
    if (focused && active !== this.doc.activeElement) {
      // A child such as the wait panel may already have focused its
      // replacement control during the repaint.
      if (this.grid.contains(this.doc.activeElement)) return;
      if (this.draft?.footer.contains(active)) {
        active.focus({ preventScroll: true });
        return;
      }
      if (focusedCard === active) {
        const replacement = cards.find(card => card.dataset.teamActor === focused.teamActor);
        if (replacement) {
          replacement.tabIndex = active.tabIndex;
          replacement.focus({ preventScroll: true });
        }
        return;
      }
      const actions = this.buttons.get(focused.teamMember);
      const target = focused.agentCardFocus && focusedCard
        ? this.cards?.focusTarget(focusedCard.dataset.teamActor, active)
        : actions?.get(focused.teamAction) ?? (focused.teamAction === 'for-you' ? actions?.get('agent') : null);
      // A queue entry can disappear or an active seat can become an
      // ended card with only setup controls. Stay on the same member.
      const fallback = focusedCard && this.buttons.get(focusedCard.dataset.teamActor);
      (target ?? fallback?.get('agent') ?? fallback?.get('more'))?.focus({ preventScroll: true });
    }
  }

  refreshIdentityNames() {
    if (!this.answer) return;
    // Directory entries or saved colors may arrive after the roster.
    if (this.cards?.mounts && [...this.cards.mounts.values()].some(entry =>
      entry.name !== this.identityName(entry.row))) this.paint();
    else this.paintOverview(this.answer);
  }

  paintIdentityColors() {
    this.refreshIdentityNames();
    if (this.draft?.current()) this.draft.creation.keepLatestColor();
    for (const dot of this.host.querySelectorAll('[data-team-identity], [data-team-agent]')) {
      const id = dot.dataset.teamIdentity ?? dot.dataset.teamAgent;
      const color = id === this.draft?.confirmed?.agent.id ? this.draft.setupColor :
        this.color(id, dot.dataset.teamIdentityKind ?? 'agent');
      for (const name of AGENT_PALETTE) dot.classList.toggle(`agent-${name}`, name === color);
    }
    this.cards?.wheelhouse?.paint();
  }

  button(row, action, words, onClick, cls = 'team-link') {
    const button = el(this.doc, 'button', cls, words);
    button.type = 'button';
    button.dataset.teamMember = row.actor_id;
    button.dataset.teamAction = action;
    button.addEventListener('click', onClick);
    // A direct Agent link can open Outputs for a member with no card in this roster.
    if (!this.buttons.has(row.actor_id)) this.buttons.set(row.actor_id, new Map());
    this.buttons.get(row.actor_id).set(action, button);
    return button;
  }

  card(row) {
    const { doc } = this;
    if (row.topicOnly) return this.topicRoster.shortCard(row);
    if (row.retired) {
      const card = el(doc, 'article', 'team-card');
      card.dataset.teamActor = row.actor_id;
      const date = textAt(day, row.retired_ms);
      card.append(el(doc, 'h2', 'team-card-name', retiredName(row)));
      const details = retiredDetails(row, date);
      if (details) card.append(el(doc, 'p', 'team-status-detail', details));
      const remaining = row.undo?.expiresAt - performance.now();
      if (this.management && remaining > 0) {
        const undo = el(doc, 'button', 'quiet', 'Undo');
        undo.type = 'button';
        undo.onclick = () => this.management.showUndo(actorName(row), row.undo.retirement_id,
          Math.max(0, Math.ceil(row.undo.expiresAt - performance.now())), row.actor_id, true);
        setTimeout(() => { undo.hidden = true; }, remaining);
        card.append(undo);
      }
      return card;
    }
    if (this.cards) return this.cards.render(this, row);
    const name = this.identityName(row);
    const status = teamStatus(row);
    const card = el(doc, 'article', 'team-card');
    card.dataset.teamActor = row.actor_id;
    card.dataset.tone = status.tone;
    this.buttons.set(row.actor_id, new Map());
    const heading = el(doc, 'header', 'team-card-heading');
    const dot = el(doc, 'span', 'team-identity-dot'); dot.setAttribute('aria-hidden', 'true');
    dot.dataset.teamIdentity = row.actor_id;
    dot.dataset.teamIdentityKind = row.kind === 'person' ? 'human' : 'agent';
    const color = this.color(row.actor_id, dot.dataset.teamIdentityKind);
    if (color) dot.classList.add(`agent-${color}`);
    const title = el(doc, 'h2', 'team-card-name');
    paintActorChoice(title, row.actor_id, name);
    const kind = el(doc, 'span', 'team-kind', labels[row.kind] ?? '');
    const more = this.button(row, 'more', '⋯', () => this.menu(row), 'team-more quiet');
    more.setAttribute('aria-label', `More for ${name}`);
    more.setAttribute('aria-haspopup', 'dialog');
    heading.append(dot, title, kind, more);
    card.append(heading);

    const roles = el(doc, 'div', 'team-roles');
    if (row.actor_id === this.answer.owner_id) roles.append(el(doc, 'span', 'team-role owner', 'Owner'));
    if (row.actor_id === this.answer.coordinator_id) roles.append(el(doc, 'span', 'team-role coordinator', 'Coordinator'));
    if (Array.isArray(row.roles)) {
      roles.append(row.roles.length ? roleChips(doc, row.roles) : el(doc, 'span', 'team-role', 'No role yet'));
    }
    if (roles.childElementCount) card.append(roles);
    const activity = el(doc, 'div', 'team-status');
    const line = el(doc, 'p', 'team-status-line');
    const light = el(doc, 'span', 'team-status-dot'); light.setAttribute('aria-hidden', 'true');
    line.append(light, el(doc, 'span', '', status.main));
    activity.append(line);
    if (status.detail) activity.append(el(doc, 'p', 'team-status-detail', status.detail));
    card.append(activity);

    const facts = el(doc, 'dl', 'team-card-facts');
    facts.append(el(doc, 'dt', '', 'Holds'));
    const links = el(doc, 'dd', 'team-hold-links');
    for (const category of ['deliveries', 'asks', 'pieces']) {
      const entry = row.holds?.[category];
      if (!entry?.count) continue;
      links.append(this.button(row, category, plural(entry.count, holdWords[category]),
        () => this.openList(row, category, category)));
    }
    if (!links.childElementCount) links.append(el(doc, 'span', 'muted', 'Nothing waiting'));
    facts.append(links);
    if (row.prompt) {
      const prompt = row.prompt.state === 'saved'
        ? ['v' + row.prompt.version, row.prompt.editor_name, textAt(dateAndTime, row.prompt.recorded_ms)].filter(Boolean).join(' · ')
        : 'None yet';
      const words = el(doc, 'dd', 'team-prompt', prompt);
      if (this.canEdit(row)) {
        const edit = this.button(row, 'prompt', row.prompt.state === 'saved' ? 'Edit' : 'Bring it in',
          () => this.openEditor(row, 'prompt'));
        edit.setAttribute('aria-label', row.prompt.state === 'saved' ? `Edit prompt for ${name}` : `Bring in a prompt for ${name}`);
        words.append(' ', edit);
      }
      facts.append(el(doc, 'dt', '', 'Prompt'), words);
    }
    card.append(facts);
    return card;
  }

  clearEditor() {
    this.editor?.footer.remove();
    this.editor = null;
    delete this.sheet.dataset.agentEditor;
  }

  showSheet(row, action, title, category = null) {
    this.list = null;
    this.clearEditor();
    this.opener = { member: row.actor_id, action, category };
    this.sheetTitle.textContent = title;
    this.sheetContent.replaceChildren();
    if (!this.sheet.open) this.sheet.showModal();
    this.closeButton.focus({ preventScroll: true });
  }

  closeSheet() {
    this.list = null;
    this.clearEditor();
    if (this.sheet.open) this.sheet.close();
    this.sheetContent.replaceChildren();
  }

  menu(row) {
    this.showSheet(row, 'more', actorName(row));
    if (this.canEdit(row)) {
      const edit = el(this.doc, 'button', 'team-sheet-choice', 'Edit role and prompt…');
      edit.type = 'button';
      edit.addEventListener('click', () => this.openEditor(row));
      this.sheetContent.append(edit);
    }
    for (const category of ['deliveries', 'asks', 'pieces', 'teams']) {
      const entry = row.holds?.[category];
      if (!entry?.count) continue;
      const button = el(this.doc, 'button', 'team-sheet-choice', `${listTitles[category]} · ${entry.count}`);
      button.type = 'button';
      button.addEventListener('click', () => this.openList(row, category, 'more'));
      this.sheetContent.append(button);
    }
    if (row.can_retire && this.management) {
      const button = el(this.doc, 'button', 'team-sheet-choice team-retire-choice', `Retire ${actorName(row)}`);
      button.type = 'button';
      button.onclick = () => {
        const opener = this.buttons.get(row.actor_id)?.get('more');
        this.closeSheet();
        void this.management.openRetire(row, opener ?? this.backTarget());
      };
      this.sheetContent.append(button);
    }
    if (!this.sheetContent.childElementCount) this.sheetContent.append(el(this.doc, 'p', 'muted', 'Nothing waiting'));
  }

  canEdit(row) {
    return Boolean(this.send && row.can_edit_roles && row.enabled && !['ending', 'ended'].includes(row.seat_state));
  }

  openEditor(row, action = 'more') {
    this.showSheet(row, action, `Edit ${actorName(row)}`);
    if (!this.editAttempts.has(row.actor_id)) this.editAttempts.set(row.actor_id, {});
    const editor = new TeamAgentEditor({
      host: this.sheetContent, actor: row.actor_id, name: actorName(row),
      workspace: this.workspace, hosted: row.kind === 'hosted',
      attempts: this.editAttempts.get(row.actor_id), read: this.read, send: this.send,
      current: () => this.current() && this.sheet.open && this.editor === editor,
      cancel: () => this.closeSheet(), updated: () => this.reload(),
    });
    this.editor = editor;
    this.sheet.append(editor.footer);
    this.sheet.dataset.agentEditor = '';
    editor.cancelButton.focus({ preventScroll: true });
    void editor.load();
  }

  openList(row, category, action) {
    const entry = row.holds[category];
    this.showSheet(row, action, `${listTitles[category]} · ${actorName(row)}`, category);
    const items = el(this.doc, 'ul', 'team-sheet-list');
    const note = el(this.doc, 'p', 'muted'); note.setAttribute('role', 'status');
    const more = el(this.doc, 'button', 'team-sheet-more', 'More'); more.type = 'button';
    const state = { entry, category, items, note, more, cursor: null, rows: [], pages: 0, request: null };
    more.addEventListener('click', () => this.loadList(state));
    this.sheetContent.append(items, note, more);
    this.list = state;
    void this.loadList(state);
  }

  async loadList(state, refresh = false) {
    if (this.list !== state || (state.request && !refresh) || !this.current()) return;
    // Keep a pending expansion when a recheck takes over its request.
    const pages = refresh ? state.request?.pages ?? Math.max(1, state.pages) : state.pages + 1;
    const request = { pages };
    state.request = request;
    const current = () => this.list === state && state.request === request && this.sheet.open && this.current();
    state.more.setAttribute('aria-disabled', 'true');
    if (!refresh) state.note.textContent = 'Opening list…';
    try {
      let cursor = refresh ? null : state.cursor;
      let loaded = refresh ? 0 : state.pages;
      const rows = [];
      while (loaded < pages) {
        const args = { ...state.entry.args, ...(cursor === null ? {} : { cursor }) };
        const result = await this.read(state.entry.view, args);
        if (!current()) return;
        if (result.workspace_id !== this.workspace || result.actor_id !== args.actor_id || result.category !== state.category) {
          throw Error('Team hold list could not be confirmed.');
        }
        rows.push(...result.items);
        loaded += 1;
        cursor = result.next_cursor;
        if (cursor === null) break;
      }

      // A recheck can append the requested page without replacing links
      // from the loaded pages when those rows are still the same.
      const sameRows = !refresh || JSON.stringify(rows.slice(0, state.rows.length)) === JSON.stringify(state.rows);
      if (!sameRows) this.clearListRows(state);
      const firstNew = state.items.childElementCount;
      for (const row of refresh ? rows.slice(firstNew) : rows) {
        const li = el(this.doc, 'li');
        const link = el(this.doc, 'a', '', holdRowWords(state.category, row, state.items.childElementCount + 1));
        link.href = holdHref(state.category, row);
        li.append(link);
        state.items.append(li);
      }
      state.rows = refresh ? rows : state.rows.concat(rows);
      state.pages = loaded;
      state.cursor = cursor;
      state.more.textContent = 'More';
      if (cursor === null && this.doc.activeElement === state.more) {
        (state.items.children[firstNew]?.firstElementChild ?? this.closeButton).focus({ preventScroll: true });
      }
      state.more.hidden = cursor === null;
      state.note.textContent = state.rows.length ? '' : 'Nothing waiting';
      return true;
    } catch (error) {
      if (!current()) return;
      this.clearListRows(state);
      state.rows = [];
      state.pages = 0;
      state.cursor = null;
      state.note.textContent = error?.message || 'This list could not be read.';
      state.more.textContent = 'Retry';
      state.more.hidden = false;
      return false;
    } finally {
      if (state.request === request) {
        state.request = null;
        state.more.removeAttribute('aria-disabled');
      }
    }
  }

  clearListRows(state) {
    if (state.items.contains(this.doc.activeElement)) this.closeButton.focus({ preventScroll: true });
    state.items.replaceChildren();
  }
}

// Health is instance-wide. Choose an outcome from the reader's existing
// outcome list before asking Core for any roster or activity.
export class HealthTeamLink {
  constructor({ host, instanceId, read, key, doc = host.ownerDocument }) {
    Object.assign(this, { instanceId, read, key, doc });
    this.panel = el(doc, 'div', 'health-team');
    this.panel.id = 'health-team-options';
    this.panel.hidden = true;
    this.toggle = el(doc, 'button', 'health-team-toggle', 'Team');
    this.toggle.type = 'button';
    this.toggle.setAttribute('aria-expanded', 'false');
    this.toggle.setAttribute('aria-controls', this.panel.id);
    this.links = el(doc, 'ul', 'health-team-links');
    this.note = el(doc, 'p', 'muted');
    this.note.setAttribute('role', 'status');
    this.more = el(doc, 'button', 'quiet', 'More outcomes');
    this.more.type = 'button';
    this.more.hidden = true;
    this.more.addEventListener('click', () => void this.load(this.pages));
    this.panel.append(this.links, this.note, this.more);
    host.append(this.toggle, this.panel);
    this.toggle.addEventListener('click', () => {
      this.panel.hidden = !this.panel.hidden;
      this.toggle.setAttribute('aria-expanded', String(!this.panel.hidden));
      if (!this.panel.hidden) void this.refresh();
      else {
        this.pages = null;
        this.links.replaceChildren();
      }
    });
  }

  async refresh() {
    if (this.panel.hidden) return true;
    const key = this.key();
    const previous = this.pages;
    if (key !== null && key === previous?.key && (previous.loading || previous.confirmed)) return true;
    const focused = this.doc.activeElement;
    const link = this.links.contains(focused) ? focused : null;
    const restore = link?.getAttribute('href') ?? (focused === this.toggle ? previous?.restore : null);
    if (link) this.toggle.focus({ preventScroll: true });
    this.links.replaceChildren();
    this.pages = { data: new WorkspacePages(this.instanceId), key, loaded: 0, wanted: previous?.wanted ?? 1, restore };
    return this.load(this.pages);
  }

  async load(pages) {
    if (!pages || pages.loading || (pages.data.started && pages.data.next === null)) return true;
    const { data } = pages;
    const valid = () => this.pages === pages && !this.panel.hidden && this.key() === pages.key;
    const count = Math.max(1, pages.wanted - pages.loaded);
    pages.wanted = pages.loaded + count;
    pages.loading = true;
    this.more.setAttribute('aria-disabled', 'true');
    this.note.textContent = 'Reading outcomes…';
    try {
      let firstNew = null;
      for (let page = 0; page < count; page += 1) {
        const cursor = data.next;
        const result = await this.read(cursor === null ? {} : { cursor });
        if (!valid()) return true;
        if (!data.accept(result, cursor)) throw Error('The outcome list could not be confirmed.');
        pages.loaded += 1;
        for (const row of result.items) {
          const li = el(this.doc, 'li');
          const link = el(this.doc, 'a', '', row.title || row.id);
          link.href = routeHref({ kind: 'team', id: row.id });
          firstNew ??= link;
          li.append(link);
          this.links.append(li);
          if (pages.restore === link.getAttribute('href') && this.doc.activeElement === this.toggle) link.focus({ preventScroll: true });
        }
        if (data.next === null) break;
      }
      pages.confirmed = true;
      pages.wanted = pages.loaded;
      pages.restore = null;
      this.note.textContent = this.links.childElementCount ? '' : 'No active outcomes to show.';
      this.more.textContent = 'More outcomes';
      if (data.next === null && this.doc.activeElement === this.more) (firstNew ?? this.toggle).focus();
      this.more.hidden = data.next === null;
      return true;
    } catch (error) {
      if (!valid()) return true;
      pages.confirmed = false;
      this.note.textContent = error?.message || 'Outcomes could not be read.';
      this.more.textContent = 'Retry outcomes';
      this.more.hidden = false;
      return false;
    } finally {
      pages.loading = false;
      if (this.pages === pages) this.more.removeAttribute('aria-disabled');
    }
  }
}
