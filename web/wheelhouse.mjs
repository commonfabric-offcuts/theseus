// The card projects a reader's topic or outcome. It has no
// authority to answer, move or mark anything beyond the normal page actions.
import { answerFeedback, watchAnswerFeedback } from './answer-feedback.mjs';
import { choiceControls } from './ask-choice-controls.mjs';
import { coverAnswers } from './cover-answers.mjs';
import { forYouWords } from './for-you-row.mjs';
import { glyph } from './glyphs.mjs';
import { readNamedMessagePages } from './named-message-reads.mjs';
import { waitingDots } from './outcome-conversation.mjs';
import { questionOf } from './question-state.mjs';
import { mayAnswer, reactionsOf } from './reactions.mjs';
import { groupCounts, WORD } from './targets-words.mjs';
import { timeNode } from './times.mjs';
import { routeHref, topicTarget } from './topic-navigation.mjs';
import { dossierMap, recentWork, topicTiles } from './wheelhouse-map.mjs';
import { pair, samePin } from './upload-state.mjs';
import { activityChart, activityPlot } from './wheelhouse-activity.mjs';
import { heartbeatControl, nextUpdate } from './wheelhouse-heartbeat.mjs';

export function workers(topic, participants, end) {
  // Membership alone is not evidence of work. Core may set observed just
  // because a question is waiting, even if the last post was long ago.
  const work = topic.work;
  if (!recentWork(work, end)) return [];
  return participants.filter(person => person.actor_id === work.by && person.active && person.enabled && !person.seat_ended);
}

// Use the same outcome_checks snapshot as the editable Target panel.
export function outcomeHeading(view) {
  if (!view || (view.kind.kind === 'keep' && view.target?.text == null && !view.counts.total)) return null;
  return { text: view.target?.text, word: view.word, counts: view.counts };
}

async function askMessages(asks, topicId, read, current) {
  const ids = [...new Set(asks.filter(ask => !ask.withheld).map(ask => ask.message_id))];
  const messages = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const pages = await readNamedMessagePages(ids.slice(i, i + 100),
      message_ids => read('topic_messages', { topic_id: topicId, message_ids }), current);
    for (const { page, batch } of pages ?? []) {
      for (const item of page?.items ?? []) {
        if (item.topic_id === topicId && batch.includes(item.id) && item.intent === 'ask' &&
            !item.withheld && !item.removal && !item.withdrawal) messages.set(item.id, item);
      }
    }
    if (!current()) break;
  }
  return messages;
}

// Release pages can end early at the byte budget. An unavailable series
// must not be announced to assistive technology as zero deployments.
async function deploymentTimes(read, current, activity) {
  const dates = [];
  const args = { order: 'deployment', limit: 100, before_deployed_ms: activity.end_ms + 1 };
  while (current()) {
    const page = await read('releases', args);
    if (!page?.items) return null;
    for (const row of page.items) {
      if (row.deployed_ms < activity.start_ms) return dates;
      dates.push(row.deployed_ms);
    }
    if (page.next_cursor == null) return dates;
    if (!page.items.length || page.next_cursor === args.cursor) return null;
    args.cursor = page.next_cursor;
  }
  return null;
}

const COURSE_TOPIC_LIMIT = 50;

async function outcomeMessages(asks, read, current) {
  const grouped = new Map(), messages = new Map();
  for (const ask of asks) {
    if (ask.withheld) continue;
    if (!grouped.has(ask.topic_id)) grouped.set(ask.topic_id, []);
    grouped.get(ask.topic_id).push(ask);
  }
  for (const [id, group] of grouped) {
    if (!current()) break;
    for (const [key, item] of await askMessages(group, id, read, current)) messages.set(key, item);
  }
  return messages;
}

export async function readWheelhouse({ topicId, workspaceId, viewer, read, current, compact = false }) {
  const answer = workspaceId ? await read('outcome_pulse', { workspace_id: workspaceId })
    : await read('topic_pulse', { topic_id: topicId });
  if (!current() || (workspaceId ? answer?.workspace_id !== workspaceId : answer?.topic_id !== topicId)) return null;
  const { pulse, refresh, heartbeat } = answer;
  if (pulse === null) return { pulse, refresh, heartbeat };
  const asks = answer.asks.filter(ask => ask.actor_id === viewer);
  // On a checking ask it is the asker who owes the next answer.
  if (compact) return { pulse, refresh, heartbeat, activity: answer.activity, asks: asks.filter(ask => !ask.checking) };
  // The summary contains neither answer fences nor deployment dates. Match
  // the reader's asks to the current messages, never to a similar excerpt.
  // Match the Course read's fifty-topic window without walking folders
  // or fetching a message history per tile.
  const [messages, topics] = workspaceId ? await Promise.all([outcomeMessages(asks, read, current),
    read('workspace_topics', { workspace_id: workspaceId, limit: COURSE_TOPIC_LIMIT })]) : [await askMessages(asks, topicId, read, current)];
  if (!current()) return null;
  const deployments = await deploymentTimes(read, current, answer.activity).catch(() => null);
  if (!current()) return null;
  // Never resurrect an older excerpt after the named read withdrew it.
  const visible = asks.filter(ask => ask.withheld ||
    messages.get(ask.message_id)?.topic_id === (workspaceId ? ask.topic_id : topicId));
  return { pulse, refresh, heartbeat, activity: answer.activity, asks: visible, messages, deployments,
    course: (answer.course ?? []).slice(0, 5), missing: answer.course_missing ?? 0,
    ...(workspaceId ? { topicMap: topicTiles(topics, workspaceId, viewer, answer.activity.end_ms),
      pipeline: answer.course_kind === 'pipeline' } : {}),
    tiles: answer.tiles ?? [] };
}

// A linked go-ahead retains its original wording after an edit. Core then
// withholds the answer fence. Never pair those words with a newer revision.
export function goAheadFor(item, wait, viewer, text) {
  if (item?.revision !== 1 || !mayAnswer(item, viewer, 'human')) return null;
  if (wait) return wait.ask_id === item.id && wait.actor_id === viewer && wait.go_ahead &&
    !wait.go_ahead_changed && wait.revision === item.revision &&
    Number.isSafeInteger(wait.answer_revision) ? wait : null;
  return { actor_id: viewer, ask_id: item.id, text, revision: item.revision,
    go_ahead: true, answer_revision: reactionsOf(item).answer_revision };
}

export function targetMini({ word, counts }) {
  const state = WORD[word] ?? 'No target yet';
  return counts.total ? state + ' · ' + groupCounts(counts) : state;
}

function stripFor(doc, node, card, data, context, active, toggle) {
  const { asks, pulse, activity } = data;
  const { target } = context;
  const plot = activityPlot(activity, asks, null, null);
  const summary = node('div', 'wh-summary');
  summary.append(node('h3', 'wh-headline', pulse.headline), activityChart(doc, plot, active.length, true));
  const counts = node('div', 'wh-minis');
  if (target) {
    const state = node('a', 'wh-mini wh-word', targetMini(target));
    state.dataset.word = target.word;
    state.dataset.whFocus = 'target';
    state.title = 'Open ' + target.workspace_title;
    state.href = routeHref({ kind: 'workspace', id: target.workspace_id });
    state.onclick = context.openTarget;
    counts.append(state);
  }
  counts.append(node('span', 'wh-mini' + (asks.length ? ' wh-you' : ''), `${asks.length} ${asks.length === 1 ? 'waits' : 'wait'} on you`),
    node('span', 'wh-mini', `${plot.messages} ${plot.messages === '1' ? 'message' : 'messages'} in 24 h`),
    node('span', 'wh-mini', `${active.length} at work`),
    node('span', 'wh-mini', `${plot.births} new ${plot.births === '1' ? 'dossier' : 'dossiers'}`), toggle);
  card.append(summary, counts);
}

function firstSummaryWords({ refresh, heartbeat }) {
  if (refresh?.pending) return 'Writing the first summary…';
  if (heartbeat?.cadence === 'hand') return 'Press ↻ for a first summary.';
  if (heartbeat?.cadence === 'morning') return 'The first summary comes at 7 AM.';
  return 'The first summary comes after new activity.';
}

export function waitingQuestion(doc, ask, prompt, revision) {
  const words = ask.withheld ? 'Question unavailable' : prompt || ask.excerpt || 'Question';
  // Pulse excerpts can end mid-address. Treat the For You preview boundary
  // as a possible cut too, counting Unicode characters as Core does.
  const partial = !prompt || [...words].length >= 280;
  const question = doc.createElement('div');
  question.className = 'wh-question';
  question.append(...forYouWords(doc, words, { partial }));
  // Refresh replaces the card. Two links can share a label or destination.
  for (const [index, link] of question.querySelectorAll('a').entries())
    link.dataset.whFocus = JSON.stringify([ask.message_id, revision, 'link', index, link.href]);
  return question;
}

function cardFor(doc, data, context) {
  const { title, topicId, workspaceId, viewer, nameOf, open, current, readOnly, target, rows, topic, participants, looked } = context;
  const { pulse, asks, activity, deployments, messages, course, missing } = data;
  const node = (tag, className, words = '') => {
    const el = doc.createElement(tag);
    el.className = className;
    el.textContent = words;
    return el;
  };
  const card = node('article', 'wheelhouse');
  card.setAttribute('aria-label', 'Wheelhouse');
  const top = node('div', 'wh-top');
  const { compact, toggle } = context;
  const mark = node('span', 'wh-mark', 'Wheelhouse');
  top.append(mark);
  if (!compact) top.append(node('span', 'wh-title', '· ' + title));
  // Feed headers wrap. Keep Show less, the schedule and Update now together.
  const controls = toggle ? node('div', 'wh-controls') : top;
  if (toggle && !compact) controls.append(toggle);
  if (!readOnly) {
    if (data.heartbeat) context.menu = heartbeatControl(node, doc, controls, data.heartbeat, context);
    const button = node('button', 'wh-update');
    button.type = 'button';
    button.dataset.whFocus = 'update';
    const pending = data.refresh?.pending;
    const label = pending ? 'Waiting for a Wheelhouse update' : 'Update now';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-disabled', String(Boolean(pending || context.sending)));
    button.append(pending ? waitingDots(doc, label) : glyph('refresh', doc, 15));
    button.onclick = () => {
      if (button.getAttribute('aria-disabled') === 'false' && button.isConnected && current()) context.update(button);
    };
    controls.append(button);
  }
  if (toggle && controls.childElementCount) top.append(controls);
  card.append(top);
  if (!pulse) {
    card.append(node('div', 'wh-empty', firstSummaryWords(data)));
    return { card };
  }
  const active = workspaceId ? participants.filter(person => data.topicMap.workers.has(person.actor_id) &&
    person.active !== false && person.enabled !== false && !person.seat_ended) : workers(topic, participants, activity.end_ms);
  const byline = node('div', 'wh-byline');
  byline.append(compact ? '· written by ' : 'Written by ', node('strong', '', nameOf(pulse.writer_id)), ' at ', timeNode(pulse.written_ms, doc));
  if (compact) {
    card.classList.add('wh-compact');
    mark.after(byline);
    stripFor(doc, node, card, data, context, active, toggle);
    return { card };
  }
  // Count open rows for this reader, independently of what the writer saw.
  const openCount = node('span', 'wh-open-count');
  byline.append(openCount);
  card.append(node('h3', 'wh-headline', pulse.headline), byline);
  if (target) {
    const heading = node('div', 'wh-box wh-heading');
    const goal = node('div', 'wh-goal', target.text?.split(/\r?\n/)[0] || 'No target written yet.');
    const facts = node('div', 'wh-facts');
    const state = node('b', 'wh-word', WORD[target.word] ?? 'No target yet');
    state.dataset.word = target.word;
    facts.append(state, node('span', 'wh-checks', groupCounts(target.counts)));
    goal.append(facts);
    heading.append(node('div', 'wh-label', 'Heading'), goal);
    card.append(heading);
  }
  card.append(activityChart(doc, activityPlot(activity, asks, deployments, looked), active.length));
  const face = id => {
    const initials = nameOf(id).split(/[\s-]+/u).slice(0, 2).map(word => [...word][0]).join('').toLocaleUpperCase();
    const avatar = node('span', 'wh-face ' + context.pill(id), initials);
    avatar.setAttribute('aria-hidden', 'true');
    return avatar;
  };
  // A caught-up opening can paint before the complete list. Supply
  // titles and counts together when that list arrives.
  const labels = [];
  const link = (id, label, style, destination) => {
    const a = node('a', style, label);
    const route = destination ?? (workspaceId ? topicTarget(id) : topicTarget(topicId, id));
    a.href = routeHref(route);
    a.onclick = event => {
      if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      if (!current()) return;
      if (workspaceId) context.openDestination(route, a.textContent);
      else open(id);
    };
    return a;
  };
  const waits = node('div', 'wh-waits');
  for (const ask of asks) {
    const item = ask.withheld ? null : messages.get(ask.message_id);
    const question = item && questionOf(item);
    if (item && (!question?.waiting_on?.includes(viewer) || question.state !== 'waiting')) continue;
    const root = item?.stack_position?.root_id ?? ask.root_id;
    const destination = workspaceId ? topicTarget(ask.topic_id, ask.message_id) : null;
    const own = row => row.ask_id === item.id && row.actor_id === viewer;
    const choice = question?.choice_rows?.find(row => own(row) && row.revision === item.revision);
    const wait = item?.stack_position?.cover?.waiting?.find(own);
    const original = wait && wait.revision === item.revision && !wait.go_ahead_changed;
    const prompt = choice?.text || (original && wait.text);
    const entry = node('div', 'wh-wait');
    entry.dataset.ask = ask.message_id;
    const description = waitingQuestion(doc, ask, prompt, item?.revision);
    const plainWords = description.textContent;
    const detail = node('div', 'wh-detail');
    labels.push(titles => {
      const from = titles.get(workspaceId ? ask.topic_id : root);
      if (from && from !== plainWords) detail.prepend(from, ' · ');
    });
    detail.append('asked by ', nameOf(ask.by));
    if (Number.isSafeInteger(ask.since_ms)) detail.append(' · ', timeNode(ask.since_ms, doc));
    description.append(detail);
    const actions = node('div', 'wh-actions');
    const controls = { viewer, topicId: workspaceId ? ask.topic_id : topicId, nameOf, current: () => current() && card.isConnected, showReason: false };
    let answers;
    if (!readOnly && item && !question.archived && !ask.checking) {
      if (choice?.can_choose) {
        // The answered row leaves this list. Complete any Wiki navigation
        // from the confirmed receipt even if the Record is off page.
        answers = choiceControls(doc, { ...choice, can_close_stale: false },
          { ...controls, committing: () => context.refresh, otherLabel: 'Other…',
            otherReply: workspaceId ? (_, opener) =>
              context.openDestination({ ...destination, land: 'question' }, plainWords, opener) : undefined });
        for (const button of answers?.querySelectorAll('button[data-option]') ?? [])
          button.toggleAttribute('data-default', button.dataset.option === choice.default);
      } else {
        const permission = goAheadFor(item, wait, viewer, plainWords);
        if (permission) answers = coverAnswers(doc, permission, { ...controls,
          answering: () => receipt => { if (receipt?.status === 'committed') context.refresh(); } });
      }
    }
    if (answers) answers.setAttribute('aria-label', plainWords);
    if (root) actions.append(answers ?? link(root, 'Open', 'wh-open', destination));
    for (const button of actions.querySelectorAll('button, a'))
      button.dataset.whFocus = JSON.stringify([ask.message_id, item?.revision, button.dataset.option, button.dataset.answer, button.className]);
    entry.append(face(ask.by), description, actions);
    waits.append(entry);
  }
  if (waits.childElementCount) card.append(node('h4', 'wh-label', 'Waiting on you · ' + waits.childElementCount), waits);
  if (course.length || missing) {
    card.append(node('h4', 'wh-label', 'Course · next steps'));
    for (const step of course) {
      if (data.pipeline) {
        const row = link(null, '', 'wh-step', { kind: 'item', id: workspaceId, item: String(step.number) });
        row.dataset.whFocus = 'course:item:' + step.number;
        const text = node('span', 'wh-step-words');
        text.append(node('strong', '', step.section === 'now' ? 'Now' : 'Next'), ' · #' + step.number + ' ' + step.title);
        row.append(text);
        card.append(row);
        continue;
      }
      const row = link(step.root_id, '', 'wh-step', workspaceId ? topicTarget(step.topic_id, step.root_id) : null);
      // The same dossier can also appear in Log. Restore the exact link.
      row.dataset.whFocus = 'course:' + step.root_id;
      const text = node('span', 'wh-step-words');
      text.append(node('strong', '', step.title), ' · ');
      if (step.source === 'wait') {
        row.classList.add('wh-step-wait');
        const who = step.waits_on === viewer ? 'you' : nameOf(step.waits_on);
        text.append(node('span', '', `waits on ${who}: ${step.next}`));
      } else text.append(step.next);
      row.append(text);
      card.append(row);
    }
    const missingText = missing === 1 ? '1 dossier has no next step' : `${missing} dossiers have no next step`;
    if (missing && workspaceId) card.append(node('p', 'wh-missing', missingText));
    else if (missing) {
      const button = node('button', 'wh-missing', missingText);
      button.type = 'button';
      button.dataset.whFocus = 'course:missing';
      button.setAttribute('aria-haspopup', 'dialog');
      button.setAttribute('aria-controls', 'open-dossiers-popup');
      button.onclick = () => { if (current()) context.openDock(button); };
      card.append(button);
    }
  }
  if (pulse.moves.length) {
    card.append(node('h4', 'wh-label', 'Log · latest moves'));
    for (const move of pulse.moves.slice(0, 3)) {
      const row = link(move.root_id, '', 'wh-move', workspaceId ? topicTarget(move.topic_id, move.root_id) : null);
      row.dataset.whFocus = move.root_id;
      const text = node('span', 'wh-move-words');
      text.append(move.words);
      row.title = move.words;
      labels.push(titles => {
        const name = titles.get(workspaceId ? move.topic_id : move.root_id);
        if (name && !move.words.startsWith(name)) text.prepend(node('strong', '', name), ' · ');
        row.title = text.textContent;
      });
      row.append(text);
      card.append(row);
    }
  }
  const section = node('section', 'wh-dossiers');
  const paintMap = dossierMap(section, { node, link, current, openCount, openDock: context.openDock,
    more: context.mapOpener, topics: Boolean(workspaceId), details: data.tiles, asOf: activity.end_ms });
  const updateMap = list => {
    if (labels.length) {
      const titles = workspaceId ? list.titles : new Map(list.map(row => [row.root_id, row.title]));
      for (const label of labels.splice(0)) label(titles);
    }
    paintMap(list);
  };
  if (workspaceId) updateMap(data.topicMap);
  else if (rows) updateMap(rows);
  else paintMap(null, context.openingCount);
  card.append(section);
  const people = node('div', 'wh-people');
  if (active.length) people.append(node('span', 'wh-label', 'At work'));
  for (const person of active) {
    const member = node('span', 'wh-person');
    member.append(face(person.actor_id), nameOf(person.actor_id));
    people.append(member);
  }
  if (!readOnly) people.append(nextUpdate(node, doc, data.heartbeat));
  if (people.childElementCount) card.append(people);
  return { card, updateMap };
}

// Keep the last look for this viewer and topic, constant through refreshes
// of one visit. A background read on a hidden tab is not a look.
export class TopicWheelhouse {
  constructor(options) {
    this.options = options;
    const { instance_id, actor, authority } = options.bootstrap;
    const { workspaceId, topicId } = options;
    this.kind = workspaceId ? 'outcome' : 'topic';
    this.field = workspaceId ? 'workspace_id' : 'topic_id';
    this.target = { [this.field]: workspaceId ?? topicId };
    const scope = workspaceId ? this.target : topicId;
    this.key = 'theseus-wheelhouse-' + JSON.stringify([instance_id, actor, authority.authority_epoch, scope]);
  }

  clear() {
    this.menu?.close();
    this.menu = null;
    this.visit = null;
    this.observer?.disconnect();
    this.card?.remove();
    this.card = null;
    this.updateMap = null;
  }

  showFeed(host) {
    if (this.visit?.host !== host) this.show(host, host, { feed: true });
  }

  show(host, page = host, { feed = false, opening = false } = {}) {
    if (this.visit?.host === host) {
      if (this.options.workspaceId) return this.refresh();
      // An unchanged caught-up heading can own focus while the list finishes.
      const sameHeading = page.childNodes.length === 1 && page.firstChild?.matches?.('h2') && page.isEqualNode(host);
      this.visit.fallback = [...(sameHeading ? host : page).childNodes];
      if (this.visit.opening && !opening) {
        this.visit.opening = false;
        if (host.firstChild !== this.visit.fallback[0]) host.replaceChildren(...this.visit.fallback);
        this.updateMap?.(this.options.context().rows);
        // A failed or superseded opening read must get the same chance
        // the ordinary completed landing would have had.
        if (!this.visit.pending && (this.visit.again || !this.card && !this.visit.emptyReadOnly)) {
          this.visit.again = false;
          this.refresh();
        }
        return;
      }
      return this.refresh();
    }
    this.clear();
    let looked;
    try { looked = Number(localStorage.getItem(this.key)); } catch {}
    this.visit = { host, looked, feed, opening, expanded: false, fallback: [...host.childNodes] };
    this.refresh();
  }

  messageChanged(id) {
    const visit = this.visit;
    if (visit?.pending || visit?.askIds?.has(id)) this.refresh();
  }

  outcomeActorChanges(items) {
    const visit = this.visit;
    if (!visit) return;
    // A cover act names its topic, even when it supplies the first step.
    // The byte budget can truncate the topic page before the Course limit.
    const { pending, courseTopics, previewIds, askIds } = visit;
    if (items.some(({ resource_kind: kind, resource_id: id }) => {
      if (kind === 'acts') return pending || courseTopics?.titles.has(id) ||
        (courseTopics?.more && courseTopics.total < COURSE_TOPIC_LIMIT);
      return ['edit', 'question', 'removal', 'withdrawal'].includes(kind) &&
        (pending || askIds?.has(id) || previewIds?.has(id));
    })) this.refresh();
  }

  async setCadence(value, heartbeat, current, pin) {
    const { authority, bootstrap, command, status } = this.options;
    if (this.savingCadence || !current() || !heartbeat.can_change || this.options.context().readOnly ||
        value === heartbeat.cadence) return;
    if (!samePin(pin, authority())) return this.refresh();
    const prior = this.cadenceRequest;
    if (!prior || prior.args.cadence !== value || prior.expected.cadence_revision !== heartbeat.revision ||
        !samePin(pin, prior.expected.authority)) {
      this.cadenceRequest = { v: 1, instance_id: bootstrap.instance_id, operation_id: crypto.randomUUID(),
        kind: this.kind + '.pulse_cadence', target: this.target, args: { cadence: value },
        expected: { cadence_revision: heartbeat.revision, authority: pair(pin) } };
    }
    const request = this.cadenceRequest;
    const settle = receipt => {
      if (receipt?.operation_id !== request.operation_id || receipt.instance_id !== request.instance_id ||
          receipt.kind !== request.kind || receipt.recorded !== true) return false;
      const saved = receipt.status === 'committed' && receipt.result?.[this.field] === this.target[this.field] &&
        receipt.result.cadence === value && receipt.result.revision === heartbeat.revision + 1;
      if (!saved && receipt.status !== 'rejected') return false;
      if (this.cadenceRequest === request) this.cadenceRequest = null;
      return saved;
    };
    this.savingCadence = true;
    this.menu?.setSaving(true);
    try {
      const receipt = await command(request, { onChecked: answer => {
        settle(answer);
        if (current()) this.refresh();
      } });
      if (!settle(receipt)) throw Error(receipt?.error?.message || 'The Wheelhouse schedule was not confirmed.');
    } catch (error) {
      if (!settle(error.details) && current()) status(error);
    } finally {
      this.savingCadence = false;
      this.menu?.setSaving(false);
      this.refresh();
    }
  }

  async update(button, revision, current, pin) {
    const { authority, bootstrap, command, status } = this.options;
    if (this.sending || !current() || this.options.context().readOnly) return;
    // Never send from a card read on an earlier connection. A fresh card
    // can start a new request, but must never rebind an unconfirmed one.
    if (!samePin(pin, authority())) return this.refresh();
    if (this.request?.expected.pulse_revision !== revision || !samePin(pin, this.request.expected.authority)) {
      this.request = { v: 1, instance_id: bootstrap.instance_id, operation_id: crypto.randomUUID(),
        kind: this.kind + '.pulse_refresh', target: this.target, args: {},
        expected: { pulse_revision: revision, authority: pair(pin) } };
    }
    const request = this.request;
    this.sending = true;
    button.setAttribute('aria-disabled', 'true');
    const settle = receipt => {
      if (receipt?.operation_id !== request.operation_id || receipt.instance_id !== request.instance_id ||
          receipt.kind !== request.kind || receipt.recorded !== true) return false;
      const committed = receipt.status === 'committed' && receipt.result?.[this.field] === this.target[this.field] &&
        receipt.result.revision === revision;
      if (!committed && receipt.status !== 'rejected') return false;
      if (this.request === request) this.request = null;
      // A matching recorded conflict means the requested update arrived
      // first. Reread it without showing a writing error to the reader.
      return committed || receipt.error?.code === 'REVISION_CONFLICT';
    };
    try {
      const receipt = await command(request, { onChecked: answer => {
        settle(answer);
        if (current()) this.refresh();
      } });
      if (!settle(receipt)) throw Error(receipt?.error?.message || 'The Wheelhouse update request was not confirmed.');
    } catch (error) {
      if (!settle(error.details) && current()) status(error);
    } finally {
      this.sending = false;
      // Only a fresh read can turn the glyph into dots. A changed summary
      // might already have overtaken the command receipt.
      this.refresh();
    }
  }

  refresh() {
    const visit = this.visit;
    if (!visit) return;
    if (visit.holding) { visit.afterAnswer = true; return; }
    if (visit.pending) { visit.again = true; return; }
    const { host, looked, opening, feed, expanded } = visit;
    const compact = feed && !expanded;
    const current = () => this.visit === visit && host.isConnected && this.options.current(feed);
    if (!current()) return;
    visit.pending = true;
    visit.emptyReadOnly = false;
    const pin = pair(this.options.authority());
    readWheelhouse({ ...this.options, current, compact }).then(async data => {
      if (!current() || visit.again) return;
      if (!data) throw Error('The Wheelhouse could not be confirmed.');
      const details = this.options.context(feed);
      // An empty card belongs only on a writable caught-up page.
      if (!data.pulse && (feed || details.readOnly)) {
        // Closing the schedule menu can remove the focused option.
        const focused = !feed && this.card?.contains(host.ownerDocument.activeElement);
        visit.expanded = false;
        this.menu?.close();
        this.menu = null;
        this.observer?.disconnect();
        if (feed) {
          if (this.card) this.options.hold(() => this.card.remove());
        } else {
          visit.emptyReadOnly = true;
          this.card?.remove();
          const { fallback } = visit;
          if (host.firstChild !== fallback[0]) host.replaceChildren(...fallback);
          if (focused) host.querySelector('h2')?.focus({ preventScroll: true });
        }
        this.card = null;
        this.updateMap = null;
        return;
      }
      const rows = expanded ? await this.options.feedRows(current) : null;
      if (!current() || visit.again) return;
      if (visit.holding) { visit.afterAnswer = true; return; }
      visit.askIds = new Set(data.asks?.map(ask => ask.message_id));
      if (this.options.workspaceId) {
        visit.courseTopics = data.pipeline ? null : data.topicMap;
        visit.previewIds = new Set(data.topicMap?.tiles.map(tile => tile.messageId));
        // A Course title can also come from its dossier's opening message.
        if (visit.courseTopics) for (const step of data.course) visit.previewIds.add(step.root_id);
      }
      if (data.refresh?.pending) this.request = null;
      const update = button => this.update(button, data.pulse?.revision ?? 0, current, pin);
      const context = { ...this.options, ...details, looked, current, compact,
        mapOpener: this.card?.querySelector('button.wh-more'),
        sending: this.sending, update, savingCadence: Boolean(this.savingCadence),
        setCadence: value => this.setCadence(value, data.heartbeat, current, pin),
        refresh: () => { if (current() && !visit.pending) this.refresh(); } };
      const doc = host.ownerDocument;
      if (feed) {
        if (expanded) context.rows = rows;
        const toggle = context.toggle = doc.createElement('button');
        toggle.type = 'button';
        toggle.className = 'wh-toggle';
        toggle.dataset.whFocus = 'toggle';
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.textContent = !compact ? 'Show less ▴' :
          visit.retryExpansion ? 'Try the whole Wheelhouse again ▾' : 'Show the whole Wheelhouse ▾';
        toggle.onclick = () => {
          if (!current() || !toggle.isConnected || visit.expanded !== expanded) return;
          visit.retryExpansion = false;
          visit.expanded = !expanded;
          toggle.setAttribute('aria-busy', 'true');
          this.refresh();
        };
      }
      const key = doc.activeElement?.dataset.whFocus;
      this.menu?.close();
      const { card, updateMap } = cardFor(doc, data, context);
      this.menu = context.menu;
      const { fallback } = visit;
      this.observer?.disconnect();
      if (feed) {
        this.options.hold(() => host.replaceChildren(card));
      } else if (this.options.workspaceId) {
        host.replaceChildren(card);
      } else {
        if (host.firstChild !== fallback[0]) host.replaceChildren(...fallback);
        this.card?.remove();
        host.after(card);
      }
      this.card = card;
      this.updateMap = updateMap;
      this.menu?.restore(key);
      if (key) [...card.querySelectorAll('[data-wh-focus]')].find(el => el.dataset.whFocus === key)?.focus({ preventScroll: true });
      // A local answer can update counts and the Dock before the command
      // receipt reaches its button. Let the shared saved mark finish first.
      if (data.messages && data.asks?.length) watchAnswerFeedback(card, () => {
        if (!current() || card !== this.card) return;
        visit.holding = data.asks.some(ask => {
          const revision = data.messages.get(ask.message_id)?.revision;
          const state = answerFeedback(doc, ask.message_id, context.viewer, revision);
          return (state?.phase === 'sending' || state?.showingSaved) && card.contains(state.origin?.deref());
        });
        if (!visit.holding && visit.afterAnswer) {
          visit.afterAnswer = false;
          this.refresh();
        }
      });
      if (!compact && data.pulse && !visit.seen) {
        this.observer = new IntersectionObserver(entries => {
          if (!current() || card !== this.card || doc.hidden || !entries.some(entry => entry.isIntersecting)) return;
          try { localStorage.setItem(this.key, String(data.activity.end_ms)); } catch {}
          visit.seen = true;
          this.observer.disconnect();
        });
        this.observer.observe(card);
      }
    }).catch(() => {
      if (!current() || visit.again) return;
      if (visit.holding) { visit.afterAnswer = true; return; }
      if (feed || this.options.workspaceId) {
        // A failed expansion can keep its strip. An old full card has
        // answer buttons, so replace it with a fresh read affordance.
        if (expanded && this.card?.classList.contains('wh-compact')) {
          visit.expanded = false;
          // Update now or a cadence change may have settled during expansion.
          // Reread just the summary so its controls reflect the latest receipt.
          visit.retryExpansion = true;
          visit.again = true;
          return;
        }
        this.menu?.close();
        this.menu = null;
        this.observer?.disconnect();
        const retry = host.ownerDocument.createElement('button');
        retry.type = 'button';
        retry.textContent = 'Try loading Wheelhouse again';
        retry.dataset.whFocus = 'toggle';
        retry.onclick = () => { if (current() && retry.isConnected) this.refresh(); };
        const focused = host.contains(host.ownerDocument.activeElement);
        if (feed) this.options.hold(() => host.replaceChildren(retry));
        else host.replaceChildren(retry);
        this.card = retry;
        this.updateMap = null;
        if (focused) retry.focus({ preventScroll: true });
        return;
      }
      // On a failed read retain the ordinary caught-up controls, never old answers.
      this.menu?.close();
      this.menu = null;
      this.card?.remove();
      this.card = null;
      this.updateMap = null;
      const { fallback } = visit;
      if (host.firstChild !== fallback[0]) host.replaceChildren(...fallback);
    }).finally(() => {
      visit.pending = false;
      // If the list won the race, give a failed early read its one
      // ordinary attempt now. A second failure keeps the fallback.
      if ((visit.again || opening && !visit.opening && !this.card && !visit.emptyReadOnly) && current()) {
        visit.again = false;
        this.refresh();
      }
    });
  }
}
