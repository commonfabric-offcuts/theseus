// The card projects a reader's topic or outcome. It has no
// authority to answer, move or mark anything beyond the normal page actions.
import { answerFeedback, instantAnswer, watchAnswerFeedback } from './answer-feedback.mjs';
import { snoozeChip, wakeWords } from './ask-snooze.mjs';
import { snoozeOwner, choiceControls, isDismissOnlyChat, noResponseChip } from './ask-choice-controls.mjs';
import { coverAnswers } from './cover-answers.mjs';
import { askPreview, fillAskOpening } from './ask-preview.mjs';
import { replyWords } from './reply-basis.mjs';
import { forYouWords } from './for-you-row.mjs';
import { foldInMotion } from './fold-motion.mjs';
import { inlineWords, splitInlineSentence, wireCodeWords } from './message-format.mjs';
import { topicQuestion } from './wheelhouse-question.mjs';
import { paintComingUp, readComingUp } from './wheelhouse-coming-up.mjs';
import { glyph } from './glyphs.mjs';
import { readNamedMessagePages } from './named-message-reads.mjs';
import { waitingDots } from './outcome-conversation.mjs';
import { questionOf } from './question-state.mjs';
import { mayAnswer, reactionsOf } from './reactions.mjs';
import { groupCounts, WORD } from './targets-words.mjs';
import { timeNode } from './times.mjs';
import { followPlainLink, routeHref, topicTarget } from './topic-navigation.mjs';
import { dossierMap, dossierTiles, movingList, recentWork, topicTiles } from './wheelhouse-map.mjs';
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

export async function readWheelhouse({ topicId, workspaceId, viewer, read, current, compact = false, beforeFirst = false }) {
  const answer = workspaceId ? await read('outcome_pulse', { workspace_id: workspaceId })
    : await read('topic_pulse', { topic_id: topicId });
  if (!current() || (workspaceId ? answer?.workspace_id !== workspaceId : answer?.topic_id !== topicId)) return null;
  const { pulse, refresh, heartbeat } = answer;
  if (pulse === null && (!answer.asks || (!compact && !beforeFirst))) return { pulse, refresh, heartbeat };
  const asks = answer.asks.filter(ask => ask.actor_id === viewer);
  // On a checking ask it is the asker who owes the next answer.
  if (compact || pulse === null) return { pulse, refresh, heartbeat, activity: answer.activity, asks: asks.filter(ask => !ask.checking) };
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

// Topics need live answer fences even before the writer’s first headline.
// A compact chart has no release series. Never walk deployment history here.
export async function readTopicSummary(options) {
  const data = await readWheelhouse({ ...options, compact: true });
  return summaryQuestions(data, options);
}

async function summaryQuestions(data, options) {
  if (!data || !options.current()) return null;
  const { topicId, read, current } = options;
  const messages = options.workspaceId ? await outcomeMessages(data.asks ?? [], read, current)
    : await askMessages(data.asks ?? [], topicId, read, current);
  if (!current()) return null;
  const asks = (data.asks ?? []).filter(ask => {
    if (ask.withheld) return true;
    const item = messages.get(ask.message_id);
    if (options.workspaceId && item?.topic_id !== ask.topic_id) return false;
    const question = item && questionOf(item);
    return question?.state === 'waiting' && question.waiting_on?.includes(options.viewer);
  });
  return { ...data, messages, asks };
}

function noWriter({ refresh, heartbeat }) {
  return !refresh?.pending && heartbeat && !heartbeat.writer_id;
}

function updateButton(doc, node, data, context) {
  const button = node('button', 'wh-update');
  button.type = 'button';
  button.dataset.whFocus = 'update';
  const pending = data.refresh?.pending;
  const first = !context.rich && !data.pulse;
  const waiting = context.workspaceId ? 'Waiting for a Wheelhouse update' : 'Waiting for a topic summary';
  const label = pending ? waiting : first ? 'Start summary' : 'Update now';
  button.setAttribute('aria-label', label);
  if (noWriter(data)) {
    button.disabled = true;
    button.title = 'No writer available';
  }
  button.setAttribute('aria-disabled', String(Boolean(button.disabled || pending || context.sending)));
  button.append(pending ? waitingDots(doc, label) : glyph('refresh', doc, 15));
  button.onclick = () => {
    if (button.getAttribute('aria-disabled') === 'false' && button.isConnected && context.current()) context.update(button);
  };
  return button;
}

function depthButton(node, context) {
  const { rich } = context;
  const button = node('button', 'wh-depth', rich ? 'Lighter ‹' : 'Dive deeper ›');
  button.type = 'button';
  button.dataset.whFocus = 'depth';
  button.setAttribute('aria-expanded', String(rich));
  button.setAttribute('aria-label', rich ? 'Lighter: show the summary here' : 'Dive deeper: open the full Wheelhouse here');
  button.onclick = () => {
    if (!button.isConnected || !context.current()) return;
    // WebKit can leave focus on the previous field after a tap. Establish
    // the opener now, then respect any later move while the read is pending.
    button.focus({ preventScroll: true });
    context.changeDepth(button);
  };
  return button;
}

function topicHeader(doc, node, card, data, context) {
  const { pulse, heartbeat } = data;
  const line = node('div', pulse ? 'wh-byline' : 'wh-first');
  if (pulse) line.append(node('span', 'wh-writer-name', context.nameOf(pulse.writer_id)), ' · ', timeNode(pulse.written_ms, doc));
  else line.append(node('span', '', firstSummaryWords(data, context.workspaceId ? 'outcome' : 'topic')));
  if (!context.readOnly) {
    // Keep the separator with its control when the first line wraps.
    const firstControl = () => {
      const group = node('span', 'wh-first-control', ' · ');
      line.append(group);
      return group;
    };
    if (pulse || !noWriter(data)) {
      const update = updateButton(doc, node, data, context);
      if (!pulse && !data.refresh?.pending) update.append('Start');
      const parent = pulse ? line : firstControl();
      parent.append(update);
    }
    if (heartbeat) {
      if (pulse) line.append(' · ');
      context.menu = heartbeatControl(node, doc, pulse ? line : firstControl(), heartbeat, context);
    }
  }
  if (context.visit.canChangeDepth) {
    const group = node('span', 'wh-dive');
    group.append(node('span', 'wh-depth-separator', ' · '), depthButton(node, context));
    line.append(group);
  }
  if (!pulse) {
    card.append(line);
    return;
  }
  const summary = node('header', 'wh-summary');
  const text = node('div', 'wh-summary-text');
  text.append(node('h3', 'wh-headline', pulse.headline), line);
  summary.append(text, activityChart(doc, activityPlot(data.activity, data.asks, null, null), 0, true));
  card.append(summary);
}

function firstSummaryWords(data, lightScope) {
  const { refresh, heartbeat } = data;
  if (noWriter(data)) return "No writer available, so there's no summary yet.";
  if (lightScope) return 'No summary of this ' + lightScope + ' yet';
  if (refresh?.pending) return 'Writing the first summary…';
  if (heartbeat?.cadence === 'hand') return 'Press ↻ for a first summary.';
  if (heartbeat?.cadence === 'morning') return 'The first summary comes at 7 AM.';
  return 'The first summary comes after new activity.';
}

export function waitingQuestion(doc, ask, prompt, revision, openingOnly = false, preview = null, expanded = false) {
  const words = ask.withheld ? 'Question unavailable' : preview?.caption || prompt || ask.excerpt || 'Question';
  // A bare address at the preview boundary still has no reliable end.
  // A choice or original cover prompt is complete, even at 280+ characters.
  const partial = !expanded && (!prompt || [...words].length >= 280);
  const question = doc.createElement('div');
  question.className = 'wh-question';
  const formatted = forYouWords(doc, words, { partial, partialFences: !expanded && !prompt });
  if (preview && !ask.withheld) {
    const opening = doc.createElement('span');
    opening.className = preview.opening || !prompt ? 'ask-opening' : 'ask-prompt';
    if (expanded) opening.classList.add('ask-expanded');
    question.append(opening);
    if (preview.opening) {
      fillAskOpening(doc, opening, preview, forYouWords(doc, preview.opening));
      const caption = doc.createElement('span');
      caption.className = 'ask-prompt';
      caption.append(...formatted);
      question.append(caption);
      caption.hidden = preview.repeated;
    } else {
      opening.append(...formatted);
    }
  } else question.append(...(openingOnly && !prompt ? splitInlineSentence(doc, formatted)[0] : formatted));
  wireCodeWords(question, { doc });
  // Refresh replaces the card. Two links can share a label or destination.
  for (const [index, link] of question.querySelectorAll('a').entries())
    link.dataset.whFocus = JSON.stringify([ask.message_id, revision, 'link', index, link.href]);
  return question;
}

// Keep authored links and copy controls out of the dossier link, even
// inside emphasis. The question has a single tab stop across text runs.
function linkQuestion(question, label, makeLink) {
  const links = [];
  const wrap = parent => {
    let anchor;
    for (const child of [...parent.childNodes]) {
      if (child.hidden || child.matches?.('a, button, code, .md-fence, .linked-code-controls')) {
        anchor = null;
      } else if (child.matches?.('.ask-prompt') || child.querySelector?.('a, button, code, .md-fence')) {
        anchor = null;
        wrap(child);
      } else {
        if (!anchor) {
          if (!child.textContent.trim()) continue;
          anchor = makeLink(links.length);
          links.push(anchor);
          child.before(anchor);
        }
        anchor.append(child);
      }
    }
  };
  wrap(question);
  // A plain opening can sit inside the dossier link. With authored
  // links or code, only the runs outside the clamp are safe Tab stops.
  const opening = question.querySelector('.ask-opening');
  let stop = links.find(link => !opening?.contains(link));
  for (const link of links) link.tabIndex = link === stop ? 0 : -1;
  if (!stop) {
    stop = makeLink(links.length);
    stop.textContent = ' Open dossier';
    question.append(stop);
  }
  stop.setAttribute('aria-label', label);
}

function cardFor(doc, data, context) {
  const { topicId, workspaceId, viewer, nameOf, open, current, readOnly, target, rows, participants, looked } = context;
  const { pulse, asks, activity, deployments, messages, course, missing } = data;
  const node = (tag, className, words = '') => {
    const el = doc.createElement(tag);
    el.className = className;
    el.textContent = words;
    return el;
  };
  const { rich } = context;
  let card = node('article', 'wheelhouse');
  card.setAttribute('aria-label', rich ? 'Wheelhouse' : workspaceId ? 'Outcome summary' : 'Topic summary');
  const openCount = node('span', 'wh-open-count');
  const coming = () => {
    if (!context.upcoming) return;
    const section = node('section', 'wh-moving wh-upcoming');
    section.hidden = true;
    card.append(section);
    context.upcoming(section, node);
  };
  let active;
  if (!rich) {
    card.classList.add('wh-topic');
    topicHeader(doc, node, card, data, context);
    if (workspaceId) coming();
  } else {
    const top = node('div', 'wh-top');
    if (!readOnly) {
      if (data.heartbeat) context.menu = heartbeatControl(node, doc, top, data.heartbeat, context);
      top.append(updateButton(doc, node, data, context));
    }
    if (context.visit.canChangeDepth) top.append(depthButton(node, context));
    if (top.children.length) card.append(top);
    if (!pulse) {
      card.append(node('div', 'wh-empty', firstSummaryWords(data)));
      coming();
      if (!asks?.length) return { card };
    } else {
      active = workspaceId ? participants.filter(person => data.topicMap.workers.has(person.actor_id) &&
        person.active !== false && person.enabled !== false && !person.seat_ended)
        : workers(context.topic, participants, activity.end_ms);
      const byline = node('div', 'wh-byline');
      byline.append('Written by ', node('strong', '', nameOf(pulse.writer_id)), ' at ', timeNode(pulse.written_ms, doc), openCount);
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
      coming();
    }
  }
  const face = id => {
    const initials = nameOf(id).split(/[\s-]+/u).slice(0, 2).map(word => [...word][0]).join('').toLocaleUpperCase();
    const avatar = node('span', 'wh-face ' + context.pill(id), initials);
    avatar.setAttribute('aria-hidden', 'true');
    return avatar;
  };
  // A caught-up opening can paint before the complete list. Supply
  // titles and counts together when that list arrives.
  const labels = [];
  const link = (id, label, style, destination, title) => {
    const a = node('a', style, label);
    const route = destination ?? (workspaceId ? topicTarget(id) : topicTarget(topicId, id));
    a.href = routeHref(route);
    a.onclick = event => followPlainLink(event, () => {
      if (!current()) return;
      if (workspaceId || route.land === 'ask') context.openDestination(route, title ?? a.textContent);
      else open(id);
    });
    return a;
  };
  const waits = node('div', 'wh-waits'), visibleAsks = [];
  for (const ask of asks) {
    const item = ask.withheld ? null : messages.get(ask.message_id);
    const question = item && questionOf(item);
    if (item && (!question?.waiting_on?.includes(viewer) || question.state !== 'waiting' ||
      question.snoozed?.some(timer => timer.actor_id === viewer))) continue;
    const root = item?.stack_position?.root_id ?? ask.root_id;
    const destination = item ? { ...topicTarget(item.topic_id, item.id), land: 'ask' } : null;
    const outcomeWait = workspaceId && rich;
    const own = row => row.ask_id === item.id && row.actor_id === viewer;
    const choice = question?.choice_rows?.find(row => own(row) && row.revision === item.revision);
    const wait = item?.stack_position?.cover?.waiting?.find(own);
    const original = wait && wait.revision === item.revision && !wait.go_ahead_changed;
    const prompt = choice?.text || (original && wait.text);
    const entry = node('div', 'wh-wait');
    entry.dataset.ask = ask.message_id;
    const projected = item?.preview && item.reply_words_preview;
    const body = item?.body && replyWords(item.body, item.reply_basis, item.author_kind === 'agent' && !!item.reply_to);
    const content = (body ?? '') + (projected?.tail ?? '');
    // More and Less rerender public previews. Keep the owner's loaded
    // chat title in place when the disclosure opens, closes or refreshes.
    const preview = !choice?.group_chat && content &&
      askPreview(doc, { body: content, truncated: projected?.partial ?? item.preview }, prompt || null);
    const description = waitingQuestion(doc, ask, prompt, item?.revision, !rich && !workspaceId, preview);
    // Tab can reach a link past line three. Show its whole excerpt until
    // focus leaves, letting a press on the next link finish before refolding.
    if (preview?.repeated) {
      description.addEventListener('focusin', event => {
        if (!context.pressHold?.down && event.target.matches(':focus-visible'))
          event.target.closest('.ask-excerpt')?.classList.add('wh-revealed');
      });
      description.addEventListener('focusout', event => {
        const excerpt = event.target.closest('.ask-excerpt.wh-revealed');
        if (!excerpt) return;
        // A tap can blur the old link during the compatibility mouse
        // events after pointerup. Let its click land before the next paint.
        requestAnimationFrame(async () => {
          await context.pressHold?.over();
          if (excerpt.matches(':focus-within')) return;
          excerpt.classList.remove('wh-revealed');
          // Chromium can restore the old scroll offset when the first
          // Tab went straight to a link below the clamp.
          excerpt.scrollTop = 0;
        });
      });
    }
    const plainWords = description.querySelector('.ask-prompt')?.textContent ?? description.textContent;
    // The space beside the question follows its link. Leave authored links,
    // text selection, the disclosure and all answer controls to their owners.
    if (destination) entry.onclick = event => {
      if (!current() || !entry.isConnected || !entry.contains(event.target) ||
          event.target.closest('a, button, code, .md-fence, .linked-code-controls, .wh-actions, .wh-expanded') ||
          doc.getSelection?.()?.isCollapsed === false) return;
      return followPlainLink(event, () => context.openDestination(destination, plainWords));
    };
    // In the deeper view the title shares the question with a byline.
    const chatHeading = choice?.group_chat && (rich || workspaceId) ? node('span', 'wh-chat-heading', plainWords) : null;
    if (chatHeading) description.replaceChildren(chatHeading);
    const detail = node('div', 'wh-detail');
    detail.append(nameOf(ask.by));
    if (Number.isSafeInteger(ask.since_ms)) detail.append(' · ', timeNode(ask.since_ms, doc));
    if (workspaceId || rich) {
      detail.prepend('asked by ');
      if (destination) linkQuestion(description, plainWords, index => {
        const title = link(root, '', 'wh-ask', destination, plainWords);
        title.dataset.whFocus = JSON.stringify([ask.message_id, item.revision, 'ask', index]);
        return title;
      });
      if (outcomeWait) {
        const from = data.topicMap.titles.get(ask.topic_id);
        const named = from && from !== plainWords;
        const topic = link(ask.topic_id, named ? from : 'Topic', 'wh-topic-link');
        topic.dataset.whFocus = JSON.stringify([ask.message_id, item?.revision, 'topic']);
        if (named) detail.prepend(topic, ' · ');
        else detail.append(' · ', topic);
      }
      description.append(detail);
    }
    const owner = snoozeOwner();
    if (question?.snooze?.woke_ms) detail.append(node('span', 'wh-wake', wakeWords(question.snooze)));
    const actions = node('div', 'wh-actions');
    const controls = { viewer, topicId: workspaceId ? ask.topic_id : topicId, nameOf, current: () => current() && entry.isConnected, showReason: false };
    if (choice?.group_chat) {
      // Let the link take its accessible name from the loaded title.
      if (chatHeading) description.querySelector('.wh-ask')?.removeAttribute('aria-label');
      // An open disclosure can reuse the previous heading on refresh.
      controls.chatCard = { get heading() { return chatHeading ?? entry.querySelector('.wh-question') ?? description; } };
    }
    let answers;
    const canAnswer = !readOnly && item && !question.archived && !ask.checking;
    const canReply = canAnswer && !isDismissOnlyChat(choice);
    if (canAnswer) {
      if (choice?.can_choose) {
        // The answered row leaves this list. Complete any Wiki navigation
        // from the confirmed receipt even if the Record is off page.
        answers = choiceControls(doc, { ...choice, can_close_stale: false },
          { ...controls, committing: () => context.refresh, otherLabel: workspaceId && !owner ? 'Other…' : 'Reply…', snooze: Boolean(owner),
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
    if (workspaceId || rich) {
      if (root && destination) actions.append(answers ?? link(root, 'Open', 'wh-open', destination));
      if (rich) entry.append(face(ask.by));
      entry.append(description, actions);
    } else {
      if (answers) actions.append(answers);
      const renderPreview = preview && (full => waitingQuestion(doc, ask, prompt, item.revision, true, full || preview, !!full));
      topicQuestion({ node, entry, detail, description, actions, item, root, link, destination, prompt, canReply, context, renderPreview });
    }
    if (owner && canReply && !actions.querySelector('.ask-snooze')) {
      const chip = snoozeChip(doc, ask.message_id, owner, controls.current);
      const more = actions.querySelector('.wh-disclosure');
      if (more) more.before(chip);
      else actions.append(chip);
      if (question.can_close_no_response) {
        const row = { ask_id: ask.message_id, actor_id: viewer, revision: item.revision, can_close_no_response: true,
          no_response_retracted_through: question.no_response_retracted_through };
        chip.after(noResponseChip(doc, row, owner, controls.current, entry, () => context.refresh));
      }
    }
    for (const button of actions.querySelectorAll('button, a'))
      button.dataset.whFocus = JSON.stringify([ask.message_id, item?.revision, button.dataset.option, button.dataset.answer, button.className]);
    visibleAsks.push({ entry, id: ask.message_id, revision: item?.revision });
    waits.append(entry);
  }
  if (!rich || visibleAsks.length) {
    const status = node('h4', rich ? 'wh-label' : 'wh-status');
    let lastCount;
    watchAnswerFeedback(status, () => {
      let remaining = 0;
      for (const { entry, id, revision } of visibleAsks) {
        const state = answerFeedback(doc, id, viewer, revision);
        const answered = instantAnswer(state) && (state.phase === 'sending' || state.phase === 'saved');
        entry.hidden = answered;
        if (!answered) remaining++;
      }
      if (remaining === lastCount) return;
      lastCount = remaining;
      waits.hidden = !remaining;
      if (rich) {
        status.hidden = !remaining;
        status.textContent = 'Waiting on you · ' + remaining;
      } else {
        status.classList.toggle('wh-clear', !remaining);
        status.textContent = remaining ? remaining + (remaining === 1 ? ' question for you' : ' questions for you') : 'All clear';
        if (!remaining) {
          const check = node('span', '', '✓');
          check.setAttribute('aria-hidden', 'true');
          status.prepend(check, ' ');
        }
      }
    });
    card.append(status);
    if (visibleAsks.length) card.append(waits);
  }
  if (!rich) {
    if (workspaceId) return { card };
    const section = node('section', 'wh-moving');
    const actions = context.visit.fixedSummary ? context.fixedActions ?? node('div', 'wh-moving-actions') : null;
    const body = actions && node('div', 'wh-summary-body');
    const paint = movingList(section, { node, link, current: () => current() && section.isConnected, openDock: context.openDock,
      more: context.mapOpener, visit: context.visit, expand: context.feedRows, failed: context.status, actions, body });
    const updateMap = list => { if (list) paint(list); };
    updateMap(rows);
    card.append(section);
    coming();
    if (actions) {
      // Keep the heading and controls in the same rows when details open.
      // Collapsing a tall summary can otherwise require scrolling above the
      // top of the page to keep Show less under the finger.
      const status = card.querySelector(':scope > .wh-status');
      status.remove();
      body.append(...card.children);
      if (context.fixedActions) {
        // Keep the live action row connected while replacing the summary around it.
        actions.previousElementSibling.replaceWith(status);
        actions.nextElementSibling.replaceWith(body);
        card = actions.parentElement;
      } else {
        card.append(status, actions, body);
      }
    }
    return { card, updateMap };
  }
  if (!pulse) return { card };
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
      const row = link(step.root_id, '', 'wh-step', topicTarget(topicId ?? step.topic_id, step.root_id));
      // The same dossier can also appear in Log. Restore the exact link.
      row.dataset.whFocus = 'course:' + step.root_id;
      const text = node('span', 'wh-step-words');
      text.append(node('strong', '', step.title), ' · ');
      if (step.source === 'wait') {
        row.classList.add('wh-step-wait');
        const who = step.waits_on === viewer ? 'you' : nameOf(step.waits_on);
        // The entire Course row already links to the dossier.
        text.append(node('span', '', `waits on ${who}: ${inlineWords(step.next)}`));
      } else text.append(step.next);
      row.append(text);
      card.append(row);
    }
    const missingText = missing === 1 ? '1 dossier has no next step' : `${missing} dossiers have no next step`;
    if (missing) card.append(node('p', 'wh-missing', missingText));
  }
  if (pulse.moves.length) {
    card.append(node('h4', 'wh-label', 'Log · latest moves'));
    for (const move of pulse.moves.slice(0, 3)) {
      const row = link(move.root_id, '', 'wh-move', topicTarget(topicId ?? move.topic_id, move.root_id));
      row.dataset.whFocus = move.root_id;
      const text = node('span', 'wh-move-words');
      text.append(move.words);
      if (workspaceId) labels.push(titles => {
        const name = titles.get(move.topic_id);
        if (name && !move.words.startsWith(name)) text.prepend(node('strong', '', name), ' · ');
      });
      row.append(text);
      card.append(row);
    }
  }
  let updateMap;
  if (workspaceId) {
    const section = node('section', 'wh-dossiers');
    const paintMap = dossierMap(section, { node, link, current, openCount, openDock: context.openDock,
      more: context.mapOpener, topics: true, details: data.tiles, asOf: activity.end_ms });
    for (const label of labels) label(data.topicMap.titles);
    paintMap(data.topicMap);
    card.append(section);
  } else {
    updateMap = list => {
      // A bounded Moving page counts the quiet dossiers separately.
      if (!list) return;
      const total = Array.isArray(list) ? dossierTiles(list).total : list.total + list.more;
      openCount.textContent = ' · ' + total + ' open dossier' + (total === 1 ? '' : 's');
    };
    updateMap(rows);
  }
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

function focusByKey(root, key) {
  const match = [...root.querySelectorAll('[data-wh-focus]')].find(el => el.dataset.whFocus === key);
  const overflow = key.startsWith('moving:') ? root.querySelector('.wh-show-all') : null;
  (match ?? overflow)?.focus({ preventScroll: true });
}

// Replacing the card can leave focus on the document until the schedule
// arrives. A new focus or pointer choice, even followed by blur, wins.
function waitForComingFocus(doc, key) {
  const displaced = doc.activeElement;
  const controller = new AbortController();
  for (const type of ['focusin', 'pointerdown']) doc.addEventListener?.(type, () => controller.abort(),
    { capture: true, signal: controller.signal });
  return () => {
    const unchanged = !controller.signal.aborted && doc.activeElement === displaced;
    controller.abort();
    return unchanged ? key : null;
  };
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
    clearTimeout(this.visit?.rowTimer);
    this.visit?.takeComingFocus?.();
    this.menu?.close();
    this.menu = null;
    this.visit = null;
    this.observer?.disconnect();
    this.card?.remove();
    this.card = null;
    this.updateMap = null;
  }

  savedDepth() {
    try { return localStorage.getItem(this.key + '-depth'); } catch { return null; }
  }

  showFeed(host) {
    if (this.visit?.host !== host) this.show(host, host, { feed: true });
  }

  // Reading or moving a dossier can change the list without changing the
  // pulse. Refill only the Feed list and coalesce changes during a read.
  feedRowsChanged() {
    const visit = this.visit;
    if (!visit?.feed || this.options.workspaceId) return;
    visit.rowVersion = (visit.rowVersion ?? 0) + 1;
    if (visit.filling) visit.rowsDirty = true;
    if (visit.rowTimer) return;
    // A single answer can invalidate the Dock via topic, acts and reading.
    // Give the regular refresh a chance to serve that same list first.
    visit.rowTimer = setTimeout(() => {
      visit.rowTimer = null;
      if (this.visit === visit) this.refillFeedRows();
    }, 150);
  }

  async refillFeedRows() {
    const visit = this.visit;
    if (!visit?.feed) return;
    if (visit.pending || visit.filling) {
      visit.rowsDirty = true;
      return;
    }
    const paint = this.updateMap;
    const current = () => this.visit === visit && visit.host.isConnected && this.options.current(true) &&
      this.updateMap === paint && !visit.pending;
    if (!paint || !current()) return;
    visit.filling = true;
    visit.rowsDirty = false;
    try {
      const rows = await this.options.feedRows(() => current() && !visit.rowsDirty);
      if (current() && !visit.rowsDirty) this.options.hold(() => {
        if (current() && !visit.rowsDirty) paint(rows);
      });
    } catch {
      if (current() && !visit.rowsDirty) this.refresh();
    } finally {
      visit.filling = false;
      if (visit.rowsDirty && this.visit === visit) this.feedRowsChanged();
    }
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
        if (!this.visit.pending && (this.visit.again || !this.card || this.visit.failedOpening)) {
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
    let rich = Boolean(this.options.workspaceId);
    const canChangeDepth = feed || !this.options.workspaceId;
    const fixedSummary = feed && host.dataset?.fixedFeedSummary !== undefined;
    // A phone Feed opens compact even after the reader has dived deeper.
    if (canChangeDepth && !fixedSummary) {
      const depth = this.savedDepth();
      if (depth === 'rich' || depth === 'light') rich = depth === 'rich';
    }
    this.visit = { host, looked, feed, rich, canChangeDepth, opening, showAll: false, fixedSummary,
      disclosures: new Map(), fallback: [...host.childNodes] };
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
        (value === heartbeat.cadence && (this.kind !== 'topic' || heartbeat.revision !== 0))) return;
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
    const { host, looked, opening, feed, rich } = visit;
    const current = () => this.visit === visit && host.isConnected && this.options.current(feed);
    if (!current()) return;
    visit.pending = true;
    const pin = pair(this.options.authority());
    const place = card => {
      if (visit.fixedSummary) {
        if (card !== this.card) {
          this.card?.remove();
          host.append(card);
        }
      } else if (feed || this.options.workspaceId) host.replaceChildren(card);
      else {
        // The caught-up controls own the host. Only replace their sibling.
        const { fallback } = visit;
        if (host.firstChild !== fallback[0]) host.replaceChildren(...fallback);
        this.card?.remove();
        host.after(card);
      }
      this.card = card;
    };
    const options = { ...this.options, current, feed };
    const reading = rich ? readWheelhouse({ ...options, beforeFirst: !options.workspaceId }) : readTopicSummary(options);
    // A slow or unavailable schedule must not delay the summary or its questions.
    let upcoming, mounted;
    // Fail closed if this Core does not confirm a scoped result.
    const schedule = options.openComingUp && readComingUp(options).catch(() => null);
    visit.schedule = schedule;
    schedule?.then(result => {
      upcoming = result;
      mounted?.();
    });
    reading.then(async data => {
      // Answering a topic question does not require a writer's first headline.
      if (rich && !options.workspaceId && data?.pulse === null) data = await summaryQuestions(data, options);
      if (!current() || visit.again) return;
      if (!data) throw Error('The Wheelhouse could not be confirmed.');
      const details = this.options.context(feed);
      let rows = details.rows;
      if (feed && !this.options.workspaceId) {
        clearTimeout(visit.rowTimer);
        visit.rowTimer = null;
        visit.rowsDirty = false;
        const version = visit.rowVersion;
        try {
          rows = await this.options.feedRows(() => current() && !visit.again && version === visit.rowVersion);
        } finally {
          // A closed Dock has no page request to retire for us. A newer
          // invalidation must supersede even the visit's very first read.
          if (version !== visit.rowVersion) visit.again = true;
        }
      }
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
      const context = { ...this.options, ...details, looked, current, rows, visit, rich,
        changeDepth: opener => {
          if (visit.switching || this.card !== card) return;
          visit.switching = opener;
          visit.rich = !rich;
          this.refresh();
        },
        upcoming: options.openComingUp && ((section, node) => {
          const draw = () => {
            if (upcoming) paintComingUp(section, upcoming, node, context);
            else section.remove();
          };
          if (upcoming !== undefined) draw();
          else mounted = () => {
            if (!current() || visit.schedule !== schedule || card !== this.card || !section.isConnected) return;
            if (feed) this.options.hold(draw);
            else draw();
            const restore = visit.takeComingFocus?.();
            visit.takeComingFocus = null;
            if (restore && upcoming) focusByKey(section, restore);
          };
        }),
        fixedActions: visit.fixedSummary && !rich && this.card?.parentElement === host
          ? this.card.querySelector(':scope > .wh-moving-actions') : null,
        mapOpener: this.card?.querySelector('button.wh-more:not(.wh-upcoming-more)'),
        sending: this.sending, update, savingCadence: Boolean(this.savingCadence),
        setCadence: value => this.setCadence(value, data.heartbeat, current, pin),
        refresh: () => { if (current() && !visit.pending) this.refresh(); } };
      const doc = host.ownerDocument;
      const active = doc.activeElement;
      const switching = visit.switching;
      const keepDepth = switching && (active === switching || !active || active === doc.body);
      // A second refresh can supersede a still-loading schedule.
      const deferred = visit.takeComingFocus?.();
      visit.takeComingFocus = null;
      const key = keepDepth ? 'depth' : deferred ?? (this.card?.contains(active) ? active.dataset.whFocus : null);
      // A detached More panel can abandon an in-flight explanation read.
      // Reopening after a depth change must start with a usable disclosure.
      if (switching) visit.disclosures.clear();
      for (const id of visit.disclosures.keys()) {
        if (!data.messages?.has(id) || !visit.askIds.has(id)) visit.disclosures.delete(id);
      }
      this.menu?.close();
      let card, updateMap;
      this.observer?.disconnect();
      visit.failedOpening = false;
      const paint = () => {
        // WebKit can scroll by the sticky header height when the focused
        // switch is removed. Restore only the movement inside this paint,
        // before foldInMotion measures the new card and the rows below it.
        const view = switching && doc.defaultView;
        const top = view?.scrollY;
        // Revealing the caught-up questions above the rich card changes
        // its offset. Hold the depth control if the reader is still on it.
        const anchor = view && !feed && keepDepth && switching.getBoundingClientRect();
        // Building the new summary moves the existing More button out of
        // the old one. Measure the feed before even that first layout change.
        ({ card, updateMap } = cardFor(doc, data, context));
        this.menu = context.menu;
        place(card);
        if (view && view.scrollY !== top) view.scrollTo({ top, behavior: 'instant' });
        if (anchor) {
          const next = card.querySelector('.wh-depth').getBoundingClientRect();
          view.scrollBy({ top: next.top - anchor.top + (next.height - anchor.height) / 2, behavior: 'instant' });
        }
      };
      const draw = () => switching ? foldInMotion(doc, () => this.card, paint, !rich) : paint();
      if (feed) this.options.hold(draw, Boolean(switching));
      else draw();
      if (switching) {
        try { localStorage.setItem(this.key + '-depth', rich ? 'rich' : 'light'); } catch {}
        visit.switching = null;
      }
      this.updateMap = updateMap;
      this.menu?.restore(key);
      // An expanded panel moves intact. Restore its actual link or thumbnail.
      if (active && card.contains(active)) active.focus({ preventScroll: true });
      else if (key) {
        if (mounted && (deferred || active?.closest?.('.wh-upcoming')) &&
            (doc.activeElement === active || doc.activeElement === doc.body || !doc.activeElement)) {
          visit.takeComingFocus = waitForComingFocus(doc, key);
        } else focusByKey(card, key);
      }
      // A local answer can update counts and the Dock before the command
      // receipt reaches its button. Let the shared saved mark finish first.
      const answerPanel = visit.fixedSummary ? card.querySelector(':scope > .wh-summary-body') ?? card : card;
      if (data.messages && data.asks?.length) watchAnswerFeedback(answerPanel, () => {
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
      if (this.options.workspaceId && rich && data.pulse && !visit.seen) {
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
      const doc = host.ownerDocument;
      visit.takeComingFocus?.();
      visit.takeComingFocus = null;
      if (visit.switching) {
        // Keep the confirmed card, including its current answers and schedule.
        // Its button still requests the opposite of the displayed depth.
        const retry = visit.switching;
        visit.rich = !rich;
        visit.switching = null;
        retry.textContent = rich ? "Couldn't load the full Wheelhouse · Retry"
          : options.workspaceId ? "Couldn't load the outcome summary · Retry" : "Couldn't load the topic summary · Retry";
        retry.removeAttribute('aria-label');
        retry.classList.add('wh-depth-retry');
        return;
      }
      // A failed ordinary refresh must retire stale answers, but leave
      // the caught-up controls and a way to retry in the same place.
      visit.failedOpening = opening;
      visit.disclosures.clear();
      this.menu?.close();
      this.menu = null;
      this.observer?.disconnect();
      const retry = doc.createElement('button');
      retry.type = 'button';
      retry.textContent = this.options.workspaceId ? 'Try loading Wheelhouse again' : 'Try loading the topic summary again';
      retry.dataset.whFocus = 'depth';
      retry.onclick = () => {
        if (!current() || !retry.isConnected) return;
        retry.focus({ preventScroll: true });
        this.refresh();
      };
      const focused = this.card?.contains(doc.activeElement);
      if (feed) this.options.hold(() => place(retry));
      else place(retry);
      this.updateMap = null;
      if (focused) retry.focus({ preventScroll: true });
    }).finally(() => {
      visit.pending = false;
      // If the list won the race, give a failed early read its one
      // ordinary attempt now. A second failure keeps the fallback.
      if ((visit.again || opening && !visit.opening && visit.failedOpening) && current()) {
        visit.again = false;
        this.refresh();
      } else if (visit.rowsDirty && current()) this.feedRowsChanged();
    });
  }
}
