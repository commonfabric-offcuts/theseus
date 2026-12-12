// The pipeline's words (item 84; docs/pipeline.md): pure functions of what the
// `pipeline` and `pipeline_item` views answer. No DOM, and no numbers of its
// own: every number the words use arrives in the view (typical.min, stage_times.min).
import { shownTime } from './times.mjs';

export const GLYPHS = {
  building: ['🔨', 'Being built'], next: ['⏭', 'Next'], idle: ['💤', 'Not started'],
  decide: ['❓', 'Needs your decision'], shipped: ['✅', 'Shipped'], dropped: ['–', 'Dropped'],
};
export const SIZE_WORDS = { small: 'Small', medium: 'Medium', large: 'Large' };
// A busy Theseus (api.mjs isBusy), said in the page's own words with a Try again
// beside them: an act it was too busy to take, which saved nothing (`notSaved`; a
// one-line add's title says it beside its own words, held under the line); and a read it was too busy
// for, after the page's last act saved (that act's receipt says so), after the page
// was shown, or before anything was. And a change whose answer was lost, which
// may have been made (api.mjs unconfirmed): never said to be unsaved.
export const BUSY_WORDS = {
  notSaved: 'Not saved: Theseus was busy.',
  unconfirmed: 'Not known whether this was saved: Theseus did not confirm it.',
  savedNotShown: 'Saved. Theseus was busy, so this page does not show it yet.',
  behind: 'Theseus was busy, so this page may not show the latest changes.',
  unread: 'Theseus was busy, so this page could not be read yet.',
  again: 'Try again',
};
// A read that failed another way (the connection dropped, an answer that could not be
// read): the page says it could not be read, in its own words. A read's failure is
// never said as a change's, so it never asks for a change saved to be made again.
export const UNREAD_WORDS = {
  notSaved: 'Not saved: this page could not be read again first.',
  savedNotShown: 'Saved. This page could not be read again, so it does not show it yet.',
  behind: 'This page could not be read again, so it may not show the latest changes.',
  unread: 'This page could not be read yet.',
};
// The words for a read that did not go through: Theseus too busy for it, or it failed another way.
export const missedWords = busy => busy ? BUSY_WORDS : UNREAD_WORDS;
const EDITED_WORDS = { description: 'its words', size: 'its size', title: 'its title', candidate_group: 'its group', raised_by: 'who raised it', raised_note: 'who raised it', needs: 'what it waits for', gathering: 'where it gathers' };
// D14, with the one-line add (the form rule): a title on a section's first line, or a message's Add to pipeline.
export const EMPTY_WORDS = ['Nothing in this pipeline yet.',
  'Type a title on any section’s first line and press Return. Or open a message and choose Add to pipeline: whoever wrote it is recorded as who raised it.',
  'Stages and their times appear once work starts. Typical times appear once at least 3 past items of a size have been through a stage.'];

// A message's first line as an item's title: its first line with words, without
// list or heading marks, emphasis, or the names it opens by addressing ("@Tony");
// only its first sentence or clause (to a full stop, question mark, colon or
// semicolon); and a long one cut at a word near 100 characters.
export function firstLine(text) {
  let line = String(text ?? '').split('\n')
    .map(part => part.replace(/\*\*|__|`/g, '').replace(/^\s*(?:[#>*\-•]+\s*|\d+[.)]\s+)*/, '').replace(/^(?:@[\w.-]+[,:]?\s+)+/, '').trim())
    .find(Boolean) ?? '';
  const end = line.slice(12).search(/[.!?:;](?:\s|$)/);
  if (end >= 0) line = line.slice(0, end + 12 + (line[end + 12] === '?' ? 1 : 0));
  if (line.length <= 100) return line;
  const cut = line.slice(0, 100), space = cut.lastIndexOf(' ');
  return `${(space > 60 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, '')}…`;
}

// A name that starts a sentence is capitalised: "Fable orders it".
export const sentenceName = name => name ? name[0].toUpperCase() + name.slice(1) : '';

// "Alice", "Alice and Bob", "Alice, Bob and Carol".
export function listWords(words) {
  const list = words.map(String);
  return list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
}

// An ask that holds a piece or a release until it is answered (item 259):
// "Held: waiting on you — Please restart fseventsd", the reader named "you".
export function heldWords(held, reader) {
  const waiting = (Array.isArray(held?.waiting_on) ? held.waiting_on : []).map(id => id === reader ? 'you' : id);
  return { lead: `Held: waiting on ${listWords(waiting.length ? waiting : ['an answer'])}`, line: held?.line || 'their answer' };
}

// "1 h 39 min", "25 min", "23 h".
export function duration(ms) {
  const minutes = Math.max(0, Math.round(ms / 60000)), hours = Math.floor(minutes / 60), rest = minutes % 60;
  if (!hours) return `${minutes} min`;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

export const glyphWords = glyph => GLYPHS[glyph] ?? GLYPHS.idle;

// "Build since 5:41 AM · 1 h 39 min so far"
export function stageLine(stage, now) {
  return { name: stage.name, since: `since ${shownTime(stage.entered_ms, now)}`, soFar: `${duration(now - stage.entered_ms)} so far` };
}

function landingPathChanged(piece) {
  const observed = piece.landing_path.observation;
  if (observed.freeze_revision !== piece.freeze.piece_revision) return 'a new freeze';
  const before = observed.approval, approval = piece.approval;
  if (before?.seq !== approval?.seq || before?.at_ms !== approval?.at_ms) {
    if (!approval) return 'the approval changed';
    return before ? 'a new approval' : 'the auditor’s approval';
  }
  if (observed.piece_revision !== piece.version) return 'a change to the piece';
  return 'a release went live';
}

function ordinaryLandingLines(reading, approval, now, offer) {
  const remaining = 'the whole Node suite compared with live, then the landing slot.';
  if (!approval) return [[`Still due: the auditor’s approval of this exact head, then ${remaining}`]];
  const approved = ['The auditor approved this exact head ', { at: approval.at_ms }, '. '];
  const comparison = reading.node_comparison;
  if (!comparison) return [[...approved, `Still due: ${remaining}`]];
  const base = { code: comparison.base_commit.slice(0, 8) }, at = { at: comparison.at_ms };
  const liveMoved = comparison.base_commit !== reading.base_commit;
  if (liveMoved || now >= comparison.expires_ms) {
    const ending = liveMoved ? ', before live moved.' : ', and that result has expired.';
    return [[...approved, 'The whole Node suite was compared with live ', base, ' at ', at, ending,
      ' Still due: a fresh comparison, then the landing slot.']];
  }
  const summary = [...approved, 'The whole Node suite, compared with live ', base, ' at ', at, ', '];
  if (comparison.status !== 'passed') {
    return [[...summary, 'didn’t pass:'], [comparison.reason], ['Next: fix it, then compare again. The landing slot waits for a pass.']];
  }
  if (offer?.status === 'ready') return [
    [...summary, 'found no new failure.'],
    [{ strong: 'Ready to land.' }, ` The command is with ${offer.recipient}, and the final preflight against live still runs first.`],
  ];
  return [[...summary, 'found no new failure. Still due: the landing slot.']];
}

export function landingPathWords(piece, pipeline, now) {
  if (!pipeline.ships_in_releases) return null;
  if (piece.kind === 'release') return piece.freeze?.judged
    ? { lead: 'Judged landing', stamp: [' · this release pays its own gauntlet.'], lines: [] } : null;
  if (piece.kind !== 'piece' || !piece.stage) return null;
  const { freeze, landing_path: reading, approval } = piece;
  if (!freeze) return { lead: 'Landing path not read yet', lines: [
    ['Its head isn’t frozen, so there’s nothing exact to read. Next: freeze it.'],
  ] };
  if (!reading) return { lead: 'Landing path not read yet', lines: [
    ['Frozen at ', { code: freeze.head_commit.slice(0, 8) }, ' ', { at: freeze.at_ms },
      '. Next: make the proposed merge on live, and the landing kit reads it.'],
  ] };
  if (reading.needs_checking_again) return { lead: 'Landing path needs reading again', lines: [
    [`Read as ${reading.path} at `, { at: reading.at_ms },
      `, before ${landingPathChanged(piece)}. Next: read it again on live.`],
  ] };
  if (piece.landing_offer?.status === 'held') return { lead: 'Landing path needs reading again', lines: [
    ['Read as ordinary at ', { at: reading.at_ms },
      `, before ${piece.landing_offer.reason}. Next: resolve the hold, then read it again on live.`],
  ] };
  const stamp = [' · read ', { at: reading.at_ms }, ' on live ', { code: reading.base_commit.slice(0, 8) }];
  if (reading.path === 'uncertain') return { lead: 'Landing path uncertain', stamp, lines: [
    [`The installed guard refused: ${reading.refusal}`],
    ['It isn’t ordinary until a reading says so. Next: fix what it names, then read it again.'],
  ] };
  if (reading.path === 'ordinary') return { lead: 'Ordinary landing', stamp, lines: ordinaryLandingLines(reading, approval, now, piece.landing_offer) };
  const waiters = reading.blocking_waiters;
  const waiterLinks = listWords(waiters).split(/(\d+)/).map((part, index) => index % 2 ? { item: part } : part);
  return { lead: 'Judged landing', stamp, lines: [
    ['It changes guarded paths, so it pays its own gauntlet.'],
    ...(reading.guarded_paths.length ? [['Guarded paths: ', ...reading.guarded_paths.map((path, i) => [i ? ', ' : '', { code: path }]).flat()]] : []),
    ...(reading.evidence_required.length ? [[`Evidence it needs: ${reading.evidence_required.join(' · ')}`]] : []),
    waiters.length ? ['Blocked until ', ...waiterLinks, waiters.length === 1
      ? ' ships. It’s approved and waiting.' : ' ship. They’re approved and waiting.'] : ['Nothing waiting blocks it.'],
  ] };
}

// What past visits say about a stage, or that they are too few (D2).
export function typicalWords(typical, { size, unitMany = 'items' } = {}) {
  if (!typical) return '';
  if ('too_few' in typical) return `Too few past ${unitMany} to show a typical time for this stage: ${typical.too_few} so far, and it takes ${typical.min}.`;
  const loose = typical.loose ? ' Only a few past items, so read it loosely.' : '';
  if (typical.basis === 'release') return `Past releases took ${duration(typical.ms)} in this stage (median of the last ${typical.of}).${loose}`;
  if (typical.basis === 'outcome') return `Past data: this outcome's past ${unitMany} took ${duration(typical.ms)} in this stage (median of ${typical.of}). Not a promise.${loose}`;
  return `Past ${size ?? ''} items took ${duration(typical.ms)} in this stage (median of ${typical.of}).${loose}`.replace('Past  items', 'Past items');
}

// A cell of "How long stages have taken".
export function typicalCell(typical) {
  if (!typical) return ['', ''];
  if ('too_few' in typical) return ['Too few past items', `${typical.too_few} so far`];
  return [duration(typical.ms), `median of ${typical.of}`];
}

// Who raised an item, as a phrase after its size: "raised by fable", or "found in review".
export function raisedWords(item) {
  if (item.raised_by) return { prefix: 'raised by ', who: item.raised_by };
  return { prefix: item.raised_note || '', who: null };
}

// Where an item came from, grouped by topic: "From Shared targets #257, and #263; the wake plan, step 6".
// Returns runs of {text} and {message} parts for the page to link, and whether it folds.
export function sourceRuns(sources, reader) {
  const shown = sources?.shown ?? [];
  const groups = [];
  for (const source of shown) {
    const key = source.kind === 'message' ? (source.readable ? `t:${source.topic_title}` : 'unreadable')
      : source.kind === 'page' ? `p:${source.memory_item_id}` : `n:${source.text}`;
    let group = groups.find(entry => entry.key === key);
    if (!group) groups.push(group = { key, list: [] });
    group.list.push(source);
  }
  const parts = [];
  groups.forEach((group, index) => {
    if (index) parts.push({ text: '; ' });
    group.list.forEach((source, i) => {
      if (i) parts.push({ text: i === group.list.length - 1 ? ', and ' : ', ' });
      if (source.kind === 'message' && source.readable) {
        parts.push({ message: source, text: `${i ? '' : `${source.topic_title} `}#${source.seq}` });
        if (source.author === reader) parts.push({ text: ' (you)' });
      } else if (source.kind === 'message') parts.push({ text: "a message you can't open" });
      else if (source.kind === 'page') parts.push({ page: source, text: `“${source.title}”` });
      else parts.push({ text: source.text });
    });
  });
  const names = groups.map(group => group.key.startsWith('t:') ? group.key.slice(2) : group.key.startsWith('n:') ? group.key.slice(2)
    : group.key === 'unreadable' ? "messages you can't open" : `“${group.list[0].title}”`);
  const messages = sources?.messages ?? 0, notes = sources?.notes ?? 0, yours = sources?.yours ?? 0;
  const count = [messages ? `${messages} message${messages === 1 ? '' : 's'}` : '', notes ? `${notes} note${notes === 1 ? '' : 's'}` : '']
    .filter(Boolean).join(' and ') + (yours ? `, ${yours === messages ? (yours === 1 ? 'yours' : 'all yours') : `${yours} from you`}` : '');
  const total = sources?.count ?? shown.length;
  return { parts, folds: total > 3, summary: `From ${listWords(names)} · ${count}`, more: total - shown.length };
}

// "Still gathering context in a reply thread under Friction log #462 (you). It moves up to Next when ..."
export function gatheringWords(gathering, reader) {
  if (!gathering) return null;
  if (gathering.kind === 'thread') {
    if (!gathering.readable) return { lead: 'Still gathering context in a reply thread you can’t open', link: null, after: '. It moves up to Next when it is ready to build.' };
    return { lead: 'Still gathering context in a reply thread under ', link: `${gathering.topic_title} #${gathering.seq}`,
      mine: gathering.author === reader, after: '. It moves up to Next when it is ready to build, and keeps the thread for whoever builds it.' };
  }
  return { lead: 'Still gathering context on a Notebook page, ', link: `“${gathering.title}”`,
    after: '. It moves up to Next when it is ready to build, and keeps the page for whoever builds it.' };
}

// A move made on the owner's word (item 170): "your word", or "tony's word".
const wordOf = (owner, reader) => owner === reader ? 'your word' : `${owner}'s word`;

// Runs of words as one line of text, and with each stretch of plain words (no word run, linked or not) as one run.
const joined = runs => runs.map(run => run.text).join('');
const merged = runs => runs.reduce((out, run) => {
  const last = out[out.length - 1];
  if (last && !('message' in last) && !('message' in run)) out[out.length - 1] = { text: last.text + run.text };
  else out.push(run);
  return out;
}, []);

// A piece set aside (183), on each of its items: "Set aside to Later with 184 by you, 7:12 AM, after Build › Review: <why>",
// and an Undo of it, which brings the one item back and leaves the piece closed. `by` is the runs naming who moved it,
// and on whose word (170).
function asideRuns(payload, section, number, by, when, sectionWords) {
  if (payload.set_aside) {
    const others = payload.set_aside.numbers.filter(other => other !== number);
    return [{ text: `Set aside to ${sectionWords?.[section] ?? section}${others.length ? ` with ${listWords(others)}` : ''} by ` }, ...by,
      { text: `, ${when}, after ${payload.set_aside.stages.join(' › ')}: ${payload.set_aside.note}` }];
  }
  if (payload.set_aside_stays) return [{ text: 'Put back by ' }, ...by, { text: `, ${when}. Its piece stays set aside: a new piece builds it.` }];
  return null;
}

// The latest move, as the row says it: "Moved above 72 by you, 7:12 AM.", "Moved to Next by fable, 6:35 AM, from your Friction log message",
// or, made on the owner's word, "Moved to Later by fable on your word, 6:35 AM."
export function placedWords(placed, reader, sectionWords, now, number) {
  if (!placed || placed.kind !== 'moved') return null;
  const who = (placed.by === reader ? 'you' : placed.by) + (placed.go_ahead ? ` on ${wordOf(placed.go_ahead, reader)}` : '');
  const when = shownTime(placed.ms, now);
  const aside = asideRuns(placed, placed.section, number, [{ text: who }], when, sectionWords);
  if (aside) return joined(aside);
  if (placed.section === 'dropped') return `Dropped by ${who}, ${when}.`;
  let where;
  if (placed.relative?.above !== undefined && placed.relative.above !== null) where = `above ${placed.relative.above}`;
  else if (placed.relative?.below !== undefined && placed.relative.below !== null) where = `below ${placed.relative.below}`;
  else where = `to ${sectionWords?.[placed.section] ?? placed.section}`;
  if (placed.undo_of) return `Put back by ${who}, ${when}.`;
  const because = placed.because && !placed.go_ahead ? `, from ${placed.because.author === reader ? 'your' : `${placed.because.author}'s`} ${placed.because.topic_title} message` : '';
  return `Moved ${where} by ${who}, ${when}${because}.`;
}

// What an item waits for: " · waits for 88" while 88 has not shipped.
export const waitsWords = needs => {
  const open = (needs ?? []).filter(need => !need.shipped).map(need => need.number);
  return open.length ? ` · waits for ${listWords(open)}` : '';
};

// The three facts boxes (9.1): Live now, Next release, Being built; or an unsized pipeline's own.
export function factBoxes(answer, now) {
  const facts = answer.facts ?? {}, pipeline = answer.pipeline;
  if (!pipeline.ships_in_releases) {
    const building = facts.building ?? { items: [], pieces: 0 };
    return [
      ['Being prepared', building.items.length ? `${building.items.length} ${building.items.length === 1 ? pipeline.unit_one : pipeline.unit_many}` : 'Nothing yet',
        building.items.length ? listWords(building.items) : ''],
      ['Done', `${facts.done ?? 0} ${(facts.done ?? 0) === 1 ? pipeline.unit_one : pipeline.unit_many}`, 'Since this outcome began.'],
    ];
  }
  const live = facts.live ? ['Live now', `Release ${facts.live.release}`, `deployed ${shownTime(facts.live.deployed_ms, now)}`] : ['Live now', 'Nothing released yet', ''];
  let next;
  if (facts.next_release) {
    const stage = facts.next_release.stage;
    next = ['Next release', `Release ${facts.next_release.release}${stage ? `, in ${stage.name.toLowerCase()}` : ''}`,
      stage ? `since ${shownTime(stage.entered_ms, now)}, with ${facts.next_release.items.length} items` : ''];
  } else {
    const waiting = facts.approved_waiting ?? [];
    next = ['Next release', 'Nothing combined yet', waiting.length ? `${listWords(waiting)} ${waiting.length === 1 ? 'is' : 'are'} approved and wait${waiting.length === 1 ? 's' : ''} to be combined.` : ''];
  }
  const building = facts.building ?? { items: [], pieces: 0 };
  const built = building.items.length
    ? ['Being built', `${building.items.length} item${building.items.length === 1 ? '' : 's'} in ${building.pieces} piece${building.pieces === 1 ? '' : 's'}`, building.items.join(', ')]
    : ['Being built', 'Nothing yet', ''];
  return [live, next, built];
}

function releaseApprovalWords(numbers) {
  if (!numbers?.length) return 'Waiting for approval.';
  if (numbers.length === 1) return `Waiting for ${numbers[0]}’s approval.`;
  return `Waiting for approvals on ${listWords(numbers)}.`;
}

export function releaseOptionWords(options, now) {
  const entries = [];
  if (options?.single) entries.push(['single', 'Ship the ready fix now', options.single]);
  if (options?.group) entries.push(['group', 'Ship the proposed group', options.group]);
  return entries.map(([kind, heading, option]) => ({
    kind, heading, token: option.token,
    items: option.items,
    estimate: option.estimated_live_ms == null ? 'Live estimate unavailable' : `Live about ${shownTime(option.estimated_live_ms, now)}`,
    savings: option.deploys_saved > 0
      ? `${option.deploys_saved} fewer ${option.deploys_saved === 1 ? 'deploy' : 'deploys'} if grouped`
      : '',
    blocker: {
      companion_approval: releaseApprovalWords(option.approval_pending_items),
      combined_evidence: 'Waiting for checks on the combined change.',
      fallback_time_too_soon: 'The estimated live time is later than the group’s fallback.',
    }[option.blocker],
    fallback: option.evidence
      ? (options.single?.items?.[0]?.number != null
        ? `If the group isn’t cleared to merge by ${shownTime(option.evidence.fallback_at_ms, now)}, ship ${options.single.items[0].number} on its own.`
        : (option.evidence.sources?.[0]?.node_comparison_sha256 === null
          ? `This group check expires at ${shownTime(option.evidence.fallback_at_ms, now)}.`
          : `If the group isn’t cleared to merge by ${shownTime(option.evidence.fallback_at_ms, now)}, ship ${option.items[0].number} on its own.`))
      : '',
  }));
}

export function releaseChoiceWords(choice, reader) {
  if (!choice) return '';
  const kind = choice.option === 'group' ? 'the proposed group' : 'the ready fix';
  const who = choice.by === reader ? 'You' : sentenceName(choice.by);
  const status = {
    ready: 'Ready for landing.',
    merge_admitted: 'Cleared to merge. It goes live once the landing check passes.',
    predecessor_changed: 'Dev advanced. Recheck against the live release.',
    source_changed: 'A source approval or its evidence changed.',
    group_changed: 'The checked group changed.',
    fallback_time_passed: 'The fallback time passed.',
    fallback_time_too_soon: 'The current live estimate is past the fallback.',
    release_in_progress: 'Landing is in progress.',
    shipped: 'Shipped.',
    landing_slot_taken: 'Another release is in progress.',
  }[choice.status];
  return `${who} chose ${kind} for ${listWords(choice.items)}. ${status ?? ''}`.trim();
}

// A piece's topic line: "Topic: Building 37, 35 and 34 · built together as one large piece · Activity seen 7:16 AM".
export function pieceTopicWords(piece, now) {
  const together = piece.items.length > 1 && piece.size ? ` · built together as one ${piece.size} piece` : '';
  const work = piece.topic?.work;
  let activity = '';
  if (work?.observed && work.seen_ms) activity = ` · Activity seen ${shownTime(work.seen_ms, now)}`;
  else if (work?.seen_ms) activity = ` · No activity seen since ${shownTime(work.seen_ms, now)}`;
  else activity = ' · No activity seen yet';
  return { together, activity };
}

// "Build: 5:41 AM to 6:31 AM, 46 min · sent back with 3 findings"
export function historyLine(entry, now) {
  const outcome = entry.left_note || entry.left_outcome || '';
  return `${entry.name}: ${shownTime(entry.entered_ms, now)} to ${shownTime(entry.left_ms, now)}, ${duration(entry.left_ms - entry.entered_ms)}${outcome ? ` · ${outcome}` : ''}`;
}

// An item's events in its record: "Added by fable, 6:35 AM", "Moved to Next by fable ...".
export const eventWords = (event, reader, sectionWords, now, number) => joined(eventRuns(event, reader, sectionWords, now, number));

// The same line as runs of words; a move made on the owner's word has the run "tony's word" (or "your word"),
// carrying the message it was said in when the reader can open it, so the page links it: "Moved to Later by fable on tony's word, 6:35 AM."
export function eventRuns(event, reader, sectionWords, now, number) {
  const who = event.by === reader ? 'you' : event.by;
  const when = shownTime(event.ms, now);
  if (event.kind === 'added') return [{ text: `Added by ${who}, ${when}${event.payload?.imported ? ', from the hand-written page' : ''}.` }];
  if (event.kind === 'edited') return [{ text: `Edited by ${who}, ${when}: ${listWords(Object.keys(event.payload?.after ?? {}).map(key => EDITED_WORDS[key] ?? key))}.` }];
  if (event.kind === 'moved') {
    const after = event.payload?.after ?? {}, relative = event.payload?.relative;
    const owner = event.payload?.go_ahead;
    const by = owner ? [{ text: `${who} on ` }, { text: wordOf(owner, reader), message: event.because?.readable ? event.because : null }] : [{ text: who }];
    const aside = asideRuns(event.payload ?? {}, after.section, number, by, when, sectionWords);
    if (aside) return merged(aside);
    const what = after.section === 'dropped' ? 'Dropped' : event.payload?.undo_of ? 'Put back'
      : `Moved ${relative?.above != null ? `above ${relative.above}` : relative?.below != null ? `below ${relative.below}` : `to ${sectionWords?.[after.section] ?? after.section}`}`;
    return merged([{ text: `${what} by ` }, ...by, { text: `, ${when}.` }]);
  }
  return [{ text: `${event.kind} by ${who}, ${when}.` }];
}

// The waiting row: " · about 92, <title> · fable asked you, since 7:05 AM".
export const waitingWords = (row, now) => ` · about ${row.number}, ${row.item_title} · ${row.by} asked you, since ${shownTime(row.since_ms, now)}`;

// Checks that a view answer has the shape these words read; a failure names what is missing.
export function checkPipeline(answer, instanceId) {
  if (!answer || answer.error) throw Object.assign(Error(answer?.error?.message ?? 'The pipeline could not be read.'), { details: answer });
  if (answer.instance_id !== instanceId) throw Error('This pipeline belongs to a different instance.');
  if (answer.pipeline !== null && (typeof answer.pipeline !== 'object' || !Array.isArray(answer.pipeline.stages))) throw Error('The pipeline could not be confirmed.');
  if (answer.items !== undefined && !Array.isArray(answer.items)) throw Error('The pipeline could not be confirmed.');
  return answer;
}
