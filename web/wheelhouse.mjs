// The card is a projection of a reader's topic. It has no
// authority to answer, move or mark anything beyond the normal page actions.
import { answerFeedback, watchAnswerFeedback } from './answer-feedback.mjs';
import { choiceControls } from './ask-choice-controls.mjs';
import { coverAnswers } from './cover-answers.mjs';
import { readNamedMessagePages } from './named-message-reads.mjs';
import { questionOf } from './question-state.mjs';
import { mayAnswer, reactionsOf } from './reactions.mjs';
import { groupCounts, WORD } from './targets-words.mjs';
import { timeNode } from './times.mjs';
import { routeHref, topicTarget } from './topic-navigation.mjs';
import { dossierMap } from './wheelhouse-map.mjs';
import { activityChart, activityPlot } from './wheelhouse-activity.mjs';

export function workers(topic, participants, end) {
  // Membership alone is not evidence of work. Core may set observed just
  // because a question is waiting, even if the last post was long ago.
  const work = topic.work;
  if (!work?.observed || !Number.isSafeInteger(work.seen_ms) || end - work.seen_ms > 3_600_000) return [];
  return participants.filter(person => person.actor_id === work.by && person.active && person.enabled && !person.seat_ended);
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

export async function readWheelhouse({ topicId, viewer, read, current, compact = false }) {
  const answer = await read('topic_pulse', { topic_id: topicId });
  if (!current() || answer?.topic_id !== topicId) return null;
  if (answer.pulse === null) return { pulse: null };
  const asks = answer.asks.filter(ask => ask.actor_id === viewer);
  // On a checking ask it is the asker who owes the next answer.
  if (compact) return { pulse: answer.pulse, activity: answer.activity, asks: asks.filter(ask => !ask.checking) };
  // The summary contains neither answer fences nor deployment dates. Match
  // the reader's asks to the current messages, never to a similar excerpt.
  const messages = await askMessages(asks, topicId, read, current);
  if (!current()) return null;
  const deployments = await deploymentTimes(read, current, answer.activity).catch(() => null);
  if (!current()) return null;
  // Never resurrect an older excerpt after the named read withdrew it.
  const visible = asks.filter(ask => ask.withheld || messages.has(ask.message_id));
  return { pulse: answer.pulse, activity: answer.activity, asks: visible, messages, deployments,
    course: (answer.course ?? []).slice(0, 5), missing: answer.course_missing ?? 0 };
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
  const { total, passing, holding, measured } = counts;
  if (!total) return state;
  // A measurement can be holding without being a pass/fail check.
  const checks = holding || measured ? groupCounts(counts) :
    `${passing} of ${total} ${total === 1 ? 'check' : 'checks'}`;
  return state + ' · ' + checks;
}

function stripFor(doc, node, card, data, context, active, toggle) {
  const { asks, pulse, activity } = data;
  const { target } = context;
  const plot = activityPlot(activity, asks, null, null);
  const summary = node('div', 'wh-summary');
  summary.append(node('h3', 'wh-headline', pulse.headline), activityChart(doc, plot, active.length, true));
  const counts = node('div', 'wh-minis');
  if (target) {
    const state = node('span', 'wh-mini wh-word', targetMini(target));
    state.dataset.word = target.word;
    state.title = groupCounts(target.counts);
    counts.append(state);
  }
  counts.append(node('span', 'wh-mini' + (asks.length ? ' wh-you' : ''), `${asks.length} ${asks.length === 1 ? 'waits' : 'wait'} on you`),
    node('span', 'wh-mini', `${plot.messages} ${plot.messages === '1' ? 'message' : 'messages'} in 24 h`),
    node('span', 'wh-mini', `${active.length} at work`),
    node('span', 'wh-mini', `${plot.births} new ${plot.births === '1' ? 'dossier' : 'dossiers'}`), toggle);
  card.append(summary, counts);
}

function cardFor(doc, data, context) {
  const { title, topicId, viewer, nameOf, open, current, readOnly, target, rows, topic, participants, looked } = context;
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
  top.append(node('span', 'wh-mark', 'Wheelhouse'));
  if (!compact) top.append(node('span', 'wh-title', '· ' + title));
  if (toggle && !compact) top.append(toggle);
  card.append(top);
  if (!pulse) {
    card.append(node('div', 'wh-empty', 'No summary yet.'), node('div', 'wh-next', 'Next update after new activity…'));
    return { card };
  }
  const active = workers(topic, participants, activity.end_ms);
  const byline = node('div', 'wh-byline');
  byline.append(compact ? '· written by ' : 'Written by ', node('strong', '', nameOf(pulse.writer_id)), ' at ', timeNode(pulse.written_ms, doc));
  if (compact) {
    card.classList.add('wh-compact');
    top.append(byline);
    stripFor(doc, node, card, data, context, active, toggle);
    return { card };
  }
  // The record does not say how many dossiers the writer consulted.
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
  const titles = new Map(rows.map(row => [row.root_id, row.title]));
  const link = (id, label, style) => {
    const a = node('a', style, label);
    a.href = routeHref(topicTarget(topicId, id));
    a.onclick = event => {
      if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      if (current()) open(id);
    };
    return a;
  };
  const waits = node('div', 'wh-waits');
  for (const ask of asks) {
    const item = messages.get(ask.message_id);
    const question = item && questionOf(item);
    if (item && (!question?.waiting_on?.includes(viewer) || question.state !== 'waiting')) continue;
    const root = item?.stack_position?.root_id;
    const own = row => row.ask_id === item.id && row.actor_id === viewer;
    const choice = question?.choice_rows?.find(row => own(row) && row.revision === item.revision);
    const wait = item?.stack_position?.cover?.waiting?.find(own);
    const original = wait && wait.revision === item.revision && !wait.go_ahead_changed;
    const words = ask.withheld ? 'Question unavailable' : choice?.text || (original && wait.text) || ask.excerpt || 'Question';
    const entry = node('div', 'wh-wait');
    entry.dataset.ask = ask.message_id;
    const description = node('div', 'wh-question', words);
    const from = titles.get(root);
    const detail = node('div', 'wh-detail');
    if (from && from !== words) detail.append(from, ' · ');
    detail.append('asked by ', nameOf(ask.by), ' · ', timeNode(ask.since_ms, doc));
    description.append(detail);
    const actions = node('div', 'wh-actions');
    const controls = { viewer, topicId, nameOf, current: () => current() && card.isConnected, showReason: false };
    let answers;
    if (!readOnly && item && !question.archived && !ask.checking) {
      if (choice?.can_choose) {
        // The answered row leaves this list. Complete any Wiki navigation
        // from the confirmed receipt even if the Record is off page.
        answers = choiceControls(doc, { ...choice, can_close_stale: false },
          { ...controls, committing: () => context.refresh });
        for (const button of answers?.querySelectorAll('button[data-option]') ?? [])
          button.toggleAttribute('data-default', button.dataset.option === choice.default);
      } else {
        const permission = goAheadFor(item, wait, viewer, words);
        if (permission) answers = coverAnswers(doc, permission, { ...controls,
          answering: () => receipt => { if (receipt?.status === 'committed') context.refresh(); } });
      }
    }
    if (root) actions.append(answers ?? link(root, 'Open', 'wh-open'));
    for (const button of actions.querySelectorAll('button, a'))
      button.dataset.whFocus = JSON.stringify([ask.message_id, item.revision, button.dataset.option, button.dataset.answer, button.className]);
    entry.append(face(ask.by), description, actions);
    waits.append(entry);
  }
  if (waits.childElementCount) card.append(node('h4', 'wh-label', 'Waiting on you · ' + waits.childElementCount), waits);
  if (course.length || missing) {
    card.append(node('h4', 'wh-label', 'Course · next steps'));
    for (const step of course) {
      const row = link(step.root_id, '', 'wh-step');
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
    if (missing) {
      const button = node('button', 'wh-missing',
        missing === 1 ? '1 dossier has no next step' : `${missing} dossiers have no next step`);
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
      const row = link(move.root_id, '', 'wh-move');
      row.dataset.whFocus = move.root_id;
      const text = node('span', 'wh-move-words');
      const name = titles.get(move.root_id);
      if (name && !move.words.startsWith(name)) text.append(node('strong', '', name), ' · ');
      text.append(move.words);
      row.title = text.textContent;
      row.append(text);
      card.append(row);
    }
  }
  const section = node('section', 'wh-dossiers');
  const updateMap = dossierMap(section, { node, link, current, openCount, openDock: context.openDock,
    more: context.mapOpener });
  updateMap(rows);
  card.append(section);
  const people = node('div', 'wh-people');
  if (active.length) people.append(node('span', 'wh-label', 'At work'));
  for (const person of active) {
    const member = node('span', 'wh-person');
    member.append(face(person.actor_id), nameOf(person.actor_id));
    people.append(member);
  }
  people.append(node('span', 'wh-next', 'Next update after new activity…'));
  card.append(people);
  return { card, updateMap };
}

// Keep the last look for this viewer and topic, constant through refreshes
// of one visit. A background read on a hidden tab is not a look.
export class TopicWheelhouse {
  constructor(options) {
    this.options = options;
    const { instance_id, actor, authority } = options.bootstrap;
    this.key = 'theseus-wheelhouse-' + JSON.stringify([instance_id, actor, authority.authority_epoch, options.topicId]);
  }

  clear() {
    this.visit = null;
    this.observer?.disconnect();
    this.card?.remove();
    this.card = null;
    this.updateMap = null;
  }

  showFeed(host) {
    if (this.visit?.host !== host) this.show(host, host, true);
  }

  show(host, page = host, feed = false) {
    if (this.visit?.host === host) {
      this.visit.fallback = [...page.childNodes];
      return this.refresh();
    }
    this.clear();
    let looked;
    try { looked = Number(localStorage.getItem(this.key)); } catch {}
    this.visit = { host, looked, feed, expanded: false, fallback: [...host.childNodes] };
    this.refresh();
  }

  messageChanged(id) {
    const visit = this.visit;
    if (visit?.pending || visit?.askIds?.has(id)) this.refresh();
  }

  refresh() {
    const visit = this.visit;
    if (!visit) return;
    if (visit.holding) { visit.afterAnswer = true; return; }
    if (visit.pending) { visit.again = true; return; }
    const { host, looked, fallback, feed, expanded } = visit;
    const compact = feed && !expanded;
    const current = () => this.visit === visit && host.isConnected && this.options.current(feed);
    if (!current()) return;
    visit.pending = true;
    readWheelhouse({ ...this.options, current, compact }).then(async data => {
      if (!current() || visit.again) return;
      if (!data) throw Error('The Wheelhouse could not be confirmed.');
      // A topic without a summary keeps its ordinary Feed. The empty
      // Wheelhouse belongs only on the caught-up page.
      if (feed && !data.pulse) {
        visit.expanded = false;
        this.observer?.disconnect();
        if (this.card) this.options.hold(() => this.card.remove());
        this.card = null;
        this.updateMap = null;
        return;
      }
      const rows = expanded ? await this.options.feedRows(current) : null;
      if (!current() || visit.again) return;
      if (visit.holding) { visit.afterAnswer = true; return; }
      visit.askIds = new Set(data.asks?.map(ask => ask.message_id));
      const context = { ...this.options, ...this.options.context(feed), looked, current, compact,
        mapOpener: this.card?.querySelector('.wh-more'),
        refresh: () => { if (current() && !visit.pending) this.refresh(); } };
      const doc = host.ownerDocument;
      if (feed) {
        if (expanded) context.rows = rows;
        const toggle = context.toggle = doc.createElement('button');
        toggle.type = 'button';
        toggle.className = 'wh-toggle';
        toggle.dataset.whFocus = 'toggle';
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.textContent = compact ? 'Show the whole Wheelhouse ▾' : 'Show less ▴';
        toggle.onclick = () => {
          if (!current() || !toggle.isConnected || visit.expanded !== expanded) return;
          visit.expanded = !expanded;
          toggle.setAttribute('aria-busy', 'true');
          this.refresh();
        };
      }
      const key = doc.activeElement?.dataset.whFocus;
      const { card, updateMap } = cardFor(doc, data, context);
      this.observer?.disconnect();
      if (feed) {
        this.options.hold(() => host.replaceChildren(card));
      } else if (data.pulse && fallback.length > 2) {
        const heading = doc.createElement('h2');
        heading.tabIndex = -1;
        heading.textContent = 'You’re all caught up';
        host.replaceChildren(heading, fallback[1]);
      } else if (host.firstChild !== fallback[0]) host.replaceChildren(...fallback);
      if (!feed) {
        this.card?.remove();
        host.after(card);
      }
      this.card = card;
      this.updateMap = updateMap;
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
      if (feed) {
        // A failed expansion can keep its strip. An old full card has
        // answer buttons, so replace it with a fresh read affordance.
        if (expanded && this.card?.classList.contains('wh-compact')) {
          visit.expanded = false;
          const toggle = this.card.querySelector('.wh-toggle');
          toggle.removeAttribute('aria-busy');
          toggle.textContent = 'Try the whole Wheelhouse again ▾';
          return;
        }
        this.observer?.disconnect();
        const retry = host.ownerDocument.createElement('button');
        retry.type = 'button';
        retry.textContent = 'Try loading Wheelhouse again';
        retry.dataset.whFocus = 'toggle';
        retry.onclick = () => { if (current() && retry.isConnected) this.refresh(); };
        const focused = host.contains(host.ownerDocument.activeElement);
        this.options.hold(() => host.replaceChildren(retry));
        this.card = retry;
        this.updateMap = null;
        if (focused) retry.focus({ preventScroll: true });
        return;
      }
      // On a failed read retain the ordinary caught-up controls, never old answers.
      this.card?.remove();
      this.card = null;
      this.updateMap = null;
      host.replaceChildren(...fallback);
    }).finally(() => {
      visit.pending = false;
      if (visit.again && current()) { visit.again = false; this.refresh(); }
    });
  }
}
