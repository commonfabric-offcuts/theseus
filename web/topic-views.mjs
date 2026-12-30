import { checkedView, readFailure, RevisionTargets } from './freshness.mjs';
import { oldestUnreadOf } from './unanswered.mjs';
import { learnReactions, reactionsOf } from './reactions.mjs';
import { laterActs, laterPosition } from './stack-order.mjs';
import { revisionOf } from './message-edit-writing.mjs';
import { planTopicWindow, boundMap, topicActRanges, TOPIC_RECORD_BUDGET, TOPIC_RUN_BUDGET } from './topic-working-set.mjs';

const LIVE_MESSAGE_BATCH_SIZE = 30;
const archiveCountRead = Symbol('archiveCountRead');

// The version of the person's own writing on a message (0 before any, or from an older server), and the marks it shows.
const yoursVersion = yours => (Number.isSafeInteger(yours?.version) ? yours.version : 0);
const carried = yours => [yours?.note === true, yours?.reply === true];

const integer = n => Number.isSafeInteger(n) && n >= 0;
const designRevision = item => integer(item?.design_revision) ? item.design_revision : 0;
function takeDesign(item, source) {
  if (designRevision(source) <= designRevision(item)) return false;
  item.design = source.design;
  item.design_revision = source.design_revision;
  return true;
}
// What places a dossier for the reader (docs/dossier-below-more.md): its first
// message, through, below and the revision of the act that set them, and the
// Revisions of the dossier's name, cover and personal place, its historical
// places (550) and the reader's starred messages (635) each affect its drawing.
// A position snapshot alone is not a change.
const PLACING = ['level', 'view', 'level_revision', 'trashed', 'trash_revision', 'root_id', 'joined_source_id', 'through', 'below', 'member_count', 'aside_revision', 'aside_keep', 'aside_until_ms', 'name_revision', 'place_revision', 'cover_revision', 'cover_refresh_revision', 'order_key', 'order_tie', 'order_entry_key'];
const starsOf = position => (position.starred ?? []).join(' ');
const samePlaces = (a, b) => JSON.stringify(a?.places ?? []) === JSON.stringify(b?.places ?? []);
const samePlace = (a, b) => (a ? b !== undefined && b !== null && PLACING.every(key => a[key] === b[key]) && samePlaces(a, b) && starsOf(a) === starsOf(b) && JSON.stringify(a.cover) === JSON.stringify(b.cover) : !b);
// A cover read advances a watermark on every root in the topic. Retain it
// for later reads without marking the other covers as changed. Any other act
// (including a new field) can change membership, order or message controls.
const coverFields = new Set(['cover', 'cover_revision', 'cover_refresh', 'cover_refresh_revision', 'cover_nature']);
function actPaint() {
  const ids = new Set();
  let full = false;
  return {
    learn(id, before, after, position = false) {
      if (!before || !after) full = true;
      if (full) return;
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (key === 'cover_read_seq' || position && (key === 'at' || key === 'has_other_messages')) continue;
        if (before[key] === after[key] || JSON.stringify(before[key]) === JSON.stringify(after[key])) continue;
        if (!coverFields.has(key)) { full = true; return; }
        ids.add(id);
      }
    },
    get changed() { return full || ids.size > 0; },
    get covers() { return !full && ids.size ? [...ids] : undefined; },
  };
}
const invalid = message => Object.assign(Error(message), { code: 'INVALID_FRESHNESS_VIEW' });
const behind = () => Object.assign(Error('The requested version is not available yet.'), { code: 'RESOURCE_NOT_CURRENT' });
// A tab can outlive its server. Only an explicit argument refusal sends
// us back to paging. Restart the whole read so partial batches never land.
async function loadedActs(view, messages, alone, version, read, current) {
  const ids = [...messages.keys()];
  if (alone && !messages.has(alone.id)) ids.push(alone.id);
  const batches = [], found = new Map();
  for (let start = 0; start < ids.length; start += 100) batches.push(ids.slice(start, start + 100));
  let reached = null;
  while (batches.length) {
    const batch = batches.shift();
    let answer;
    try {
      answer = checkedView(await read('message_acts', { topic_id: view.topicId, message_ids: batch }), view.instanceId);
    } catch (error) {
      if (!current()) return false;
      const { code } = readFailure(error);
      if (code === 'INVALID_ARGUMENT') return pagedActs(view, messages, alone, version, read, current);
      if (code !== 'VIEW_TOO_LARGE' || batch.length === 1) throw error;
      const middle = Math.floor(batch.length / 2);
      batches.unshift(batch.slice(0, middle), batch.slice(middle));
      continue;
    }
    if (!current()) return false;
    const requested = new Set(batch);
    if (answer.topic_id !== view.topicId || !integer(answer.version) || !Array.isArray(answer.items) ||
        answer.items.some(item => !requested.delete(item?.message_id) || !integer(item.seq) ||
          !item.acts || typeof item.acts !== 'object' || Array.isArray(item.acts))) throw invalid('The requested acts are malformed.');
    if (answer.version < version) throw behind();
    // A newer change seen partway through does not cover the earlier batches.
    reached ??= answer.version;
    for (const item of answer.items) found.set(item.message_id, item.acts);
  }
  return { found, reached };
}

async function pagedActs(view, messages, alone, version, read, current) {
  let oldest = alone?.seq ?? Infinity;
  for (const item of messages.values()) oldest = Math.min(oldest, item.seq);
  const found = new Map();
  const ranges = view.windowOptions ? topicActRanges(messages, view.runs, alone) : [{ oldest, newest: null, count: 100 }];
  let reached = null;
  for (const range of ranges) {
    let cursor = range.newest === null ? null : range.newest + 1;
    do {
      const answer = checkedView(await read('message_acts', { topic_id: view.topicId, limit: Math.min(100, range.count), ...(cursor === null ? {} : { cursor }) }), view.instanceId);
      if (!current()) return false;
      if (answer.topic_id !== view.topicId || !Array.isArray(answer.items) || !integer(answer.version) || !(answer.next_cursor === null || integer(answer.next_cursor)) ||
          answer.items.some(item => typeof item?.message_id !== 'string' || !integer(item.seq) || !item.acts || typeof item.acts !== 'object')) throw invalid('The acts page is malformed.');
      if (cursor !== null && answer.next_cursor !== null && answer.next_cursor >= cursor) throw invalid('The acts paging made no progress.');
      reached ??= answer.version;
      if (answer.version < version) throw behind();
      for (const item of answer.items) if (messages.has(item.message_id) || alone?.id === item.message_id) found.set(item.message_id, item.acts);
      cursor = answer.items.length && answer.items.at(-1).seq < range.oldest ||
        view.windowOptions && answer.next_cursor !== null && answer.next_cursor <= range.oldest ? null : answer.next_cursor;
    } while (cursor !== null);
  }
  return { found, reached };
}

// A reply's line reads how the message it answers begins: its first 120
// characters, as Core cuts it (aim_next/conversation.py, reply_to_excerpt).
const excerptOf = body => Array.from(body).slice(0, 120).join('');
const terminalFields = item => {
  if (item.removal) Object.assign(item, { removal_action: null, go_ahead: false, blocks: null, no_answer: false, awaiting_reply: false, awaiting_ask_reply: false, no_agent_notified: false });
};
// What else on the page holds messages' words (the conversation's own items,
// keyed by id) follows each edited message: its later revision, and the line
// of each reply to it that shows one. edits: id -> the message as read.
export function followEdits(items, edits) {
  for (const edited of edits.values()) {
    // Held at this revision or a later one, read since: what holds it, and the lines answering it, are as new.
    const held = items.get(edited.id);
    if (held && revisionOf(held) >= revisionOf(edited)) continue;
    if (held) {
      const { body, preview, revision, edited_ms } = edited;
      const next = { ...held, body, preview, revision, edited_ms };
      for (const key of ['edit_echo', 'previous_edit_echoes', 'edit_placement']) {
        if (Object.hasOwn(edited, key)) next[key] = edited[key];
        else delete next[key];
      }
      items.set(edited.id, next);
    }
    for (const [id, other] of items) {
      if (other.reply_to === edited.id && typeof other.reply_to_excerpt === 'string') items.set(id, { ...other, reply_to_excerpt: excerptOf(edited.body) });
    }
  }
}
// A bounded cache of what this topic has actually loaded. Feed position and
// older-message/Notebook paging frontiers are deliberately independent.
export class TopicViews {
  // holds(id): whether something else on the page shows message id or a reply's line to it (followEdits).
  // reading(what): a read of what shows the cards ('acts', 'reaction:<id>')
  // begins; the function it returns is called once that read has landed, so
  // what was said of an act on a card goes (stack-feed.mjs answered).
  constructor({ instanceId, topicId, reader = null, paint = () => {}, invalidate = () => {}, requestRefresh = () => {}, holds = () => false, reading = () => () => {}, actMessages = null, arrived = () => {}, audienceChanged = null, window = null, evicted = () => {}, offPageActs = () => {}, archiveCountChanged = () => {} }) {
    Object.assign(this, { instanceId, topicId, reader, paint, invalidate, requestRefresh, holds, reading, actMessages, arrived, audienceChanged, offPageActs });
    this.windowOptions = window; this.evicted = evicted; this.windowEpoch = 0;
    this.windowHints = new Map(); this.windowGaps = []; this.windowRoots = new Set(); this.windowPressure = null;
    this.windowKnowledge = 0; this.windowReadFloor = 0; this.windowAt = 0;
    this.archiveCountFloor = 0;
    this.archiveCountChanged = archiveCountChanged;
    this.dossierActsAt = 0;
    this.scope = { kind: 'topic', id: topicId };
    this.membershipRevision = 0; this.movedPointers = [];
    this.messages = new Map(); this.memory = new Map(); this.deletedMemory = new Map(); this.revisions = new RevisionTargets();
    this.removals = new Map();
    // Loaded messages form runs, each holding every topic message between its
    // oldest and newest; a gap between runs holds messages never loaded.
    this.runs = new Map(); this.runCount = 0;
    this.olderCursor = null; this.memoryCursor = null; this.newest = 0; this.memoryTail = 0;
    this.topic = null; this.messageTarget = null; this.unloadedChanged = false;
    // The oldest message the reader has not read, as the latest commit any
    // answer was read at had it: every page of the topic's messages says it,
    // and topic_unread, which the page reads again after each commit, since
    // reading, marks and replies move it without changing the topic.
    this.oldestUnread = null; this.unreadAt = -1;
    // The message the New line is drawn under. The first answer places it;
    // during the visit it moves only to show more unread, never up as the
    // person reads; once nothing holds it (held, below) it fades where it is.
    // placeAfresh (an explicit Mark read) has the next
    // topic_unread read asked after it place the line wherever the oldest
    // unread message is: asked is how many reads were asked, and afreshFrom
    // the count when the line was last asked to be placed afresh.
    this.line = null; this.asked = 0; this.afreshFrom = null;
    // What this page read on screen while the line held (held, below): one
    // entry for each range of cards it saw that reaches the line, kept until
    // the reader acts, unless its report is known to have settled nothing.
    this.sight = new Set(); this.sightHeld = false;
    this.dossierSeen = new Map();
    this.dossierSightings = new Map();
    this.currentItem = null; this.openingItem = null;
    // The message the Reader shows that no loaded page holds (opened alone,
    // from a link to an older message): { id, seq, acts }, its acts read with
    // the loaded messages' (readActs), absent until first read.
    this.alone = null;
    // Loaded messages whose words changed since they were painted: an edited
    // message, and each loaded reply whose line reads its words (takeRevised).
    // edits: each edited message as read since, loaded or not (takeEdits); quoted:
    // the latest revision read of each edited message only a loaded reply's line shows.
    this.revised = new Set(); this.edits = new Map(); this.quoted = new Map();
    this.receiptEdits = new WeakSet();
    // yours: the messages whose card's marks of the person's own note and saved reply changed (item 127).
    this.yours = new Set();
    // Item 803: discovery is by canonical dossier id, never by star count.
    // History uses the ordinary frontier/runs; there is no supplemental run.
    this.starRoots = new Set(); this.starCursor = null; this.starsLoaded = false;
    this.starSerial = 0; this.starredPending = false; this.starredError = null;
    this.starHistoryChanged = false;
  }
  resetStars() {
    // In a windowed feed stars already arrive with acts and positions.
    // There is no history read, so do not insert and remove a loading row.
    if (this.windowOptions) return;
    ++this.starSerial; this.starRoots.clear(); this.starCursor = null; this.starsLoaded = false;
    this.starredPending = true; this.starredError = null;
    this.invalidate('starred', 0, true); this.paint('starred');
  }
  // One bounded read per refresh turn. Exhaust history to establish that no
  // admitted reply is missing, including replies older than a starred root's
  // currently loaded branches. Foreground reads can interrupt every turn.
  async readStarred(read, current) {
    // Windowed feeds do not fill ordinary history for stars. Their current
    // records carry star/place truth; the outline's paged starred links reach
    // other dossiers through the same explicit bounded landing as any link.
    if (this.windowOptions) {
      if (!current()) return false;
      this.starRoots.clear(); this.starsLoaded = true;
      this.starredPending = false; this.starredError = null; this.paint('starred');
      return true;
    }
    const serial = this.starSerial, mine = () => current() && serial === this.starSerial;
    try {
      if (!this.starsLoaded) {
        const cursor = this.starCursor;
        const page = checkedView(await read('stars', { topic_id: this.topicId, limit: 50, ...(cursor === null ? {} : { cursor }) }), this.instanceId);
        if (!mine()) return false;
        let previous = cursor ?? Infinity;
        if (!Array.isArray(page.items) || page.items.some(item => {
          const bad = item?.topic_id !== this.topicId || typeof item?.dossier?.id !== 'string' || !item.dossier.id ||
            !integer(item.star) || item.star < 1 || item.star >= previous;
          previous = item?.star; return bad;
        }) || !(page.next_cursor === null || integer(page.next_cursor) && page.items.length && page.next_cursor === page.items.at(-1).star)) throw invalid('The starred dossiers page is malformed.');
        for (const item of page.items) if (![item.message_id, item.dossier.id].some(id => this.removals.get(id)?.kind === 'unsent')) this.starRoots.add(item.dossier.id);
        this.starCursor = page.next_cursor; this.starsLoaded = page.next_cursor === null;
      } else if (this.starRoots.size && this.olderCursor !== null) {
        const cursor = this.olderCursor;
        const windowReadStart = this.windowKnowledge;
        const page = await read('topic_messages', { topic_id: this.topicId, audience: 'all', direction: 'before', cursor, limit: 30 });
        if (!mine()) return false;
        // A simultaneous More or commit reload owns its own frontier. Retry
        // from that frontier rather than claiming continuity across its gap.
        if (cursor !== this.olderCursor) return false;
        this.page(page, 'topic');
        if (page.next_cursor !== null && (!page.items.length || page.next_cursor !== page.items[0].seq || page.next_cursor >= cursor)) throw invalid('The starred history paging made no progress.');
        // Keep bounded history reads interruptible, but draw the accumulated
        // history once it is complete. Redrawing every older page constructs
        // all its unrelated cards and starts more missing-head reads while
        // the starred dossiers are still loading.
        if (this.messagesPage(page, { cursor, draw: false, windowReadStart })) this.starHistoryChanged = true;
      }
      const complete = this.starsLoaded && (!this.starRoots.size || this.olderCursor === null);
      if (complete && this.starHistoryChanged) { this.paintMessages(); this.starHistoryChanged = false; }
      this.starredPending = !complete; this.starredError = null; this.paint('starred');
      return complete;
    } catch (error) {
      if (!mine()) return false;
      const failure = readFailure(error);
      // A failed fill still shows the history it successfully read. Do not
      // publish cached material while authority or access is being rechecked.
      if (this.starHistoryChanged && !['authority', 'forbidden', 'reconnect'].includes(failure.kind)) {
        this.paintMessages(); this.starHistoryChanged = false;
      }
      if (failure.kind !== 'defer') { this.starredError = error; this.paint('starred'); }
      throw error;
    }
  }
  // The ids whose marks changed since the last call, once.
  takeYours() { const ids = this.yours; this.yours = new Set(); return ids; }
  // The later of two reads of the person's own writing on a message (yours, docs/topic-reading.md): each save raises
  // its version, so a read that answers late never puts back a note or a reply since saved or sent.
  laterYours(known, item) {
    const later = yoursVersion(item.yours) >= yoursVersion(known?.yours) ? item.yours : known.yours;
    if (known && JSON.stringify(carried(known.yours)) !== JSON.stringify(carried(later))) this.yours.add(item.id);
    return later;
  }
  // The ids repainted for an edit since the last call, once.
  takeRevised() { const ids = this.revised; this.revised = new Set(); return ids; }
  takeEdits() { const edits = this.edits; this.edits = new Map(); return edits; }
  learnRemoval(id, removal) {
    if (!removal || this.removals.has(id)) return;
    this.removals.set(id, removal);
    // A removal need not advance the join clock. Hide the old source now,
    // then let the position read find another one, including outside this page.
    let lostSource = false;
    for (const item of (this.actMessages?.() ?? this.messages).values()) {
      if (item.stack_position?.joined_source_id !== id) continue;
      item.stack_position = { ...item.stack_position, joined_source_id: null };
      lostSource = true;
    }
    if (lostSource) this.invalidate('acts', 0, true);
    if (this.windowOptions) this.rememberWindowHint(id, { removal });
    if (removal.kind === 'unsent') {
      if (!this.windowOptions) ++this.windowKnowledge;
      this.archiveCountFloor = this.windowKnowledge;
      this.archiveCountChanged();
      this.messages.delete(id); this.runs.delete(id); this.starRoots.delete(id);
      this.dossierSeen.delete(id);
      this.dossierSightings.delete(id);
      this.edits.delete(id); this.quoted.delete(id); this.revised.delete(id);
      if (this.alone?.id === id) this.alone = null;
    } else {
      const item = this.messages.get(id);
      if (item) { item.removal = removal; terminalFields(item); this.revised.add(id); }
    }
    for (const item of this.messages.values()) {
      if (item.reply_to === id && typeof item.reply_to_excerpt === 'string' && !item.reply_to_withheld) {
        item.reply_to_removal = removal; this.revised.add(item.id);
      }
    }
    this.paintMessages();
  }
  // A loaded reply's line shows how message id begins.
  quotes(id) { for (const other of this.messages.values()) if (other.reply_to === id && typeof other.reply_to_excerpt === 'string') return true; return false; }
  // The reply line of each loaded reply to an edited message reads its latest words.
  requote(item) {
    this.edits.set(item.id, item);
    for (const other of this.messages.values()) {
      if (other.reply_to !== item.id || typeof other.reply_to_excerpt !== 'string') continue;
      other.reply_to_excerpt = excerptOf(item.body); this.revised.add(other.id);
    }
  }
  // A message's later revision replaces the one held (docs/message-edit.md),
  // and a loaded reply to it reads its new first words. An answer read before
  // the edit, at a lower revision, changes nothing. True when one was taken.
  learnRevision(item, known = this.messages.get(item.id)) {
    if (this.removals.get(item.id)?.kind === 'unsent') return false;
    // A canonical read may fill in the fields missing from a same-revision receipt.
    const promotingReceipt = this.receiptEdits.has(known) && revisionOf(item) === revisionOf(known);
    if (!promotingReceipt) {
      if (!known || revisionOf(item) <= revisionOf(known)) return false;
    }
    item.withdrawal = known.withdrawal ?? item.withdrawal;
    item.removal = this.removals.get(item.id) ?? known.removal ?? item.removal;
    terminalFields(item);
    if (known.acts) item.acts = laterActs(known.acts, item.acts);
    item.yours = this.laterYours(known, item);
    item.stack_position = this.visiblePosition(known.stack_position, item.stack_position);
    if (item.stack_position?.root_id === item.id) takeDesign(item, known);
    this.messages.set(item.id, item);
    if (promotingReceipt && item.body === known.body) {
      // Promote the receipt to the canonical projection without changing
      // reply excerpts. Repaint only when the view adds or changes a field.
      this.edits.set(item.id, item);
      const keys = new Set([...Object.keys(item), ...Object.keys(known)]);
      if ([...keys].every(key => {
        // Ordinary topic reads omit the empty added-ask list carried by the receipt.
        const before = key === 'added_edit_asks' ? known[key] ?? [] : known[key];
        const after = key === 'added_edit_asks' ? item[key] ?? [] : item[key];
        return before === after || JSON.stringify(before) === JSON.stringify(after);
      })) return false;
    } else this.requote(item);
    this.revised.add(item.id);
    return true;
  }
  learnEditReceipt(id, fields) {
    const known = this.messages.get(id);
    if (!known || known.removal || known.withdrawal || revisionOf(known) >= fields.revision) return false;
    const item = { ...known, ...fields };
    if (!this.learnRevision(item, known)) return false;
    this.receiptEdits.add(item);
    return true;
  }
  // An edited message no loaded page holds: the lines that show it read its words, unless a later revision was read.
  learnQuoted(item) {
    if (this.removals.get(item.id)?.kind === 'unsent') return false;
    if (revisionOf(item) <= (this.quoted.get(item.id) ?? 1)) return false;
    this.quoted.set(item.id, revisionOf(item)); this.requote(item);
    return true;
  }
  // The Reader shows message id, at seq in the topic: when no loaded page holds
  // it, its acts are kept as the loaded messages' are. True when that asks for
  // a read of the acts. The item, once its acts are read: aloneItem.
  showAlone(id, seq) {
    if (id === null || this.removals.get(id)?.kind === 'unsent' || this.messages.has(id) || !integer(seq)) { this.alone = null; return false; }
    if (this.alone?.id === id) return false;
    this.alone = { id, seq }; return true;
  }
  aloneItem(id) { return this.alone?.id === id && this.alone.acts ? this.alone : null; }
  retain(current = this.currentItem, opening = this.openingItem) {
    this.currentItem = current; this.openingItem = opening;
    this.revisions.retain([...this.memory.keys(), current, opening].filter(Boolean));
    for (const item of this.memory.values()) this.revisions.observe(item.id, item.revision);
  }
  keys(item) {
    if (item.resource_kind === 'workspace_link') return []; // The rail owns these; no Notebook or topic read.
    if (item.resource_kind === 'topic') return [{ key: 'topic', version: item.version }];
    // Its outcome's record changed (its team, owner or coordinator) and the topic's
    // version did not: the topic is read again for who may organise it now.
    if (item.resource_kind === 'workspace') return [{ key: 'topic', version: 0 }];
    this.retain(); this.revisions.observe(item.resource_id, item.version); this.paint('offer');
    if (this.memory.has(item.resource_id)) return [{ key: 'memory:' + item.resource_id, version: item.version }];
    this.unloadedChanged = true;
    return this.memoryCursor === null ? [{ key: 'notebook', version: item.version }] : [];
  }
  refreshKeys() {
    return [{ key: 'topic', version: this.topic?.version ?? 0 },
      ...[...this.memory.values()].map(item => ({ key: 'memory:' + item.id, version: item.revision })),
      ...(this.memoryCursor === null ? [{ key: 'notebook', version: 0 }] : [])];
  }
  page(answer, versionKey) {
    checkedView(answer, this.instanceId);
    if (!Array.isArray(answer.items) || !(answer.next_cursor === null || integer(answer.next_cursor)) ||
        !integer(answer.relevant_versions?.[versionKey])) throw invalid('The list page is malformed.');
    return answer;
  }
  placeSentMessage(page, result) {
    const item = page?.items?.[0], previous = page?.previous;
    const held = this.messages.get(previous?.id);
    // The server looked one visible row further in this same snapshot.
    // A sparse dossier or unrelated global sequence cannot prove adjacency.
    if (!held || held.seq !== previous.seq || held.seq !== this.newest || held.topic_id !== this.topicId ||
        page.membership_revision !== this.membershipRevision || page.instance_id !== this.instanceId ||
        !integer(page.commit_seq) || page.commit_seq < this.windowAt ||
        page.items?.length !== 1 || item?.id !== result.message_id || item.seq !== result.seq ||
        !integer(item.seq) || item.seq <= held.seq || item.topic_id !== this.topicId || item.author_id !== this.reader ||
        this.messages.has(item.id) || this.removals.has(item.id)) return false;
    try {
      return this.messagesPage(page, { anchored: true, cursor: item.seq + 1, previous: held.id, draw: false });
    } catch {
      // A newer feed hint or an unusable projection needs a fresh page.
      return false;
    }
  }
  messagesPage(answer, { initial = false, cursor, live = false, anchored = false, contiguous = false, draw = true, sparse = false,
    previous: previousId,
    windowEpoch = this.windowEpoch, windowReadStart, reserveArrival = false } = {}) {
    if (windowEpoch !== this.windowEpoch || (windowReadStart ?? this.windowKnowledge) < this.windowReadFloor) return false;
    // An explicit return to an old message adds one bounded run without moving the ordinary paging frontier.
    this.page(answer, 'topic');
    const membership = answer.membership_revision ?? 0;
    if (membership < this.membershipRevision) return false;
    if (membership > this.membershipRevision) this.invalidate('dossier_move', membership);
    this.membershipRevision = membership;
    const moved = this.learnUnread(answer);
    if (!initial && !live && !anchored && cursor !== this.olderCursor || live && cursor !== this.newest) { if (moved) this.paint('line'); return false; }
    let previous = -1;
    const ids = new Set(), withdrawnParents = new Set();
    for (const item of answer.items) {
      if (!item || typeof item.id !== 'string' || !integer(item.seq) || item.seq < 1 || item.seq <= previous || ids.has(item.id) ||
          item.topic_id !== this.topicId || typeof item.body !== 'string' || typeof item.author_id !== 'string' ||
          live && item.seq <= cursor || !initial && !live && item.seq >= cursor) throw invalid('The message page belongs to another frontier.');
      previous = item.seq; ids.add(item.id);
      if (item.reply_to && item.reply_to_author && !item.reply_to_withheld && item.reply_to_withdrawn === true) withdrawnParents.add(item.reply_to);
      const known = this.messages.get(item.id);
      const hint = this.windowHints.get(item.id);
      if (hint && (hint.seq !== undefined && hint.seq !== item.seq || hint.author_id !== undefined && hint.author_id !== item.author_id ||
          hint.revision > revisionOf(item) || integer(answer.commit_seq) && hint.at > answer.commit_seq ||
          Object.entries(hint.acts ?? {}).some(([key, value]) => (item.acts?.[key] ?? 0) < value) ||
          hint.reactions > reactionsOf(item).version || hint.yours > yoursVersion(item.yours) ||
          hint.position > (item.stack_position?.at?.acts ?? 0))) throw behind();
      // What makes a message itself never changes. Its words change only by
      // an edit, which a later revision carries (docs/message-edit.md).
      if (known && (known.seq !== item.seq || known.author_id !== item.author_id ||
          !this.receiptEdits.has(known) && revisionOf(known) === revisionOf(item) && known.body !== item.body)) throw invalid('An immutable message changed.');
    }
    // A page is contiguous in the topic. It extends the run it continues (the
    // newest message for a live page, the oldest for an older page) and joins
    // every run it overlaps; a page that does neither, such as the newest page
    // a commit reload reads after a gap, starts a run of its own.
    const joined = sparse ? new Set() : new Set(answer.items.map(item => this.runs.get(item.id)));
    if (previousId) joined.add(this.runs.get(previousId));
    if (!sparse && !initial && (!anchored || contiguous)) for (const item of this.messages.values()) if (item.seq === cursor) joined.add(this.runs.get(item.id));
    // Consecutive global sequences leave no possible topic message between
    // them. This closes a reconstructed interval without an extra empty read;
    // larger global sequence gaps still require an actual paging overlap.
    if (!sparse && this.windowOptions && answer.items.length) for (const item of this.messages.values()) {
      if (item.seq === answer.items[0].seq - 1 || item.seq === answer.items.at(-1).seq + 1) joined.add(this.runs.get(item.id));
    }
    joined.delete(undefined);
    const run = sparse ? null : joined.size ? joined.values().next().value : ++this.runCount;
    // A dossier page can skip unrelated messages between any two members.
    // Keep known runs and join adjacent sequences without claiming gaps.
    const runs = sparse ? new Map() : null;
    if (runs) {
      let prior;
      for (const item of answer.items) {
        const adjacent = prior?.seq === item.seq - 1 ? runs.get(prior.id) : undefined;
        runs.set(item.id, this.runs.get(item.id) ?? adjacent ?? ++this.runCount);
        prior = item;
      }
    }
    // Reserve the pinned dossier root and give the latest replies priority
    // when the page spans more history runs than the window can retain.
    const preferred = sparse ? [...answer.items].reverse() : answer.items;
    const capacity = this.windowOptions?.(answer.items) ?? null;
    const windowOptions = capacity && reserveArrival ? { ...capacity,
      budget: Math.max(0, (capacity.budget ?? TOPIC_RECORD_BUDGET) - LIVE_MESSAGE_BATCH_SIZE),
      maxRuns: Math.max(0, (capacity.maxRuns ?? TOPIC_RUN_BUDGET) - 1),
    } : capacity;
    if (windowOptions) {
      const candidate = new Map(this.messages), candidateRuns = new Map(this.runs);
      for (const [id, other] of candidateRuns) if (joined.has(other)) candidateRuns.set(id, run);
      for (const item of answer.items) {
        const known = candidate.get(item.id);
        candidate.set(item.id, { ...item, stack_position: laterPosition(known?.stack_position, item.stack_position) });
        candidateRuns.set(item.id, runs?.get(item.id) ?? run);
      }
      const admission = planTopicWindow(candidate, candidateRuns, { prefer: preferred.map(item => item.id), ...windowOptions });
      const required = answer.items.at(-1)?.id;
      if (admission.blocked || required && !admission.keep.has(required) && this.removals.get(required)?.kind !== 'unsent') {
        this.windowPressure = [...admission.rejectedPins, ...(required && !admission.keep.has(required) ? [required] : [])];
        this.paint('window');
        return false;
      }
    }
    for (const [id, other] of this.runs) if (joined.has(other)) this.runs.set(id, run);
    for (const id of withdrawnParents) this.rememberParentWithdrawal(id);
    if (withdrawnParents.size) for (const item of this.messages.values()) {
      if (withdrawnParents.has(item.reply_to) && item.reply_to_author && !item.reply_to_withheld && !item.reply_to_withdrawn) {
        item.reply_to_withdrawn = true; this.revised.add(item.id);
      }
    }
    // A message read again keeps any act the page heard of after this page
    // was read, and the latest revision of its words the page has seen.
    // Keep the Core position separate from the position chosen for display.
    const positionRows = answer.items.map(({ id, stack_position }) => ({
      message_id: id, stack_position, previousPosition: this.messages.get(id)?.stack_position,
    }));
    for (const item of answer.items) {
      const known = this.messages.get(item.id);
      if (this.removals.get(item.id)?.kind === 'unsent') continue;
      const parentRemoval = typeof item.reply_to_excerpt === 'string' && !item.reply_to_withheld
        ? this.removals.get(item.reply_to) ?? known?.reply_to_removal ?? item.reply_to_removal ?? null : null;
      if (known && JSON.stringify(parentRemoval) !== JSON.stringify(known.reply_to_removal ?? null)) this.revised.add(item.id);
      item.reply_to_removal = parentRemoval;
      if (known) known.reply_to_removal = parentRemoval;
      if (item.reply_to_author && !item.reply_to_withheld && (item.reply_to_withdrawn ||
          known?.reply_to_withdrawn || withdrawnParents.has(item.reply_to) || this.windowHints.get(item.reply_to)?.parentWithdrawn)) {
        item.reply_to_withdrawn = true;
        if (known && !known.reply_to_withdrawn) {
          known.reply_to_withdrawn = true;
          this.revised.add(item.id);
        }
      }
      item.withdrawal = known?.withdrawal ?? item.withdrawal;
      item.removal = this.removals.get(item.id) ?? known?.removal ?? item.removal;
      if (item.removal) { this.removals.set(item.id, item.removal); terminalFields(item); }
      if (known && (revisionOf(item) !== revisionOf(known) || this.receiptEdits.has(known))) {
        if (!this.learnRevision(item, known)) {
          if (known.acts || item.acts) known.acts = laterActs(known.acts, item.acts);
          known.withdrawal ??= item.withdrawal;
          known.removal ??= item.removal;
          known.yours = this.laterYours(known, item);
          if (known.stack_position?.root_id === known.id) takeDesign(known, item);
        }
        this.runs.set(item.id, runs?.get(item.id) ?? run); continue;
      }
      if (known?.acts) item.acts = laterActs(known.acts, item.acts);
      item.yours = this.laterYours(known, item);
      item.stack_position = this.visiblePosition(known?.stack_position, item.stack_position);
      if (item.stack_position?.root_id === item.id) takeDesign(item, known);
      this.messages.set(item.id, item); this.runs.set(item.id, runs?.get(item.id) ?? run);
    }
    this.learnPositions(positionRows, null, null, windowReadStart, answer.commit_seq);
    // Each position Core answers carries the act it had reached when it read the page (at.acts). The Reader's
    // neighbours are read after the page, so an acts read reaching no later act than the first page's has moved no
    // dossier since either: it asks for them nothing (readActs, item 426).
    if (initial && this.neighborsAt === undefined) {
      const seen = answer.items.reduce((most, item) => integer(item.stack_position?.at?.acts) ? Math.max(most, item.stack_position.at.acts) : most, -Infinity);
      if (seen > -Infinity) this.neighborsAt = seen;
    }
    // A message of the reader's own arriving is a reply, from this page or
    // another: an act, as below. The repaint of the messages places the line.
    if (live && this.reader !== null && answer.items.some(item => item.author_id === this.reader)) { this.sight.clear(); this.sightHeld = false; }
    if (!sparse) this.newest = Math.max(this.newest, ...answer.items.map(item => item.seq));
    if (integer(answer.commit_seq)) this.windowAt = Math.max(this.windowAt, answer.commit_seq);
    if (!live && !anchored) this.olderCursor = answer.next_cursor;
    if (!this.windowOptions && this.starsLoaded && this.starRoots.size && this.olderCursor !== null) {
      this.starredPending = true; this.invalidate('starred', 0); this.paint('starred');
    }
    if (live) this.arrived(answer.items);
    this.trimWindow(preferred, windowOptions);
    // A removal can arrive before the first page that names its source.
    // Core omits an absent join. Only a masked source without a replacement
    // has null here. Refresh once for the retained page, even on idle Live.
    if (this.removals.size && answer.items.some(({ id }) => this.messages.get(id)?.stack_position?.joined_source_id === null)) {
      this.invalidate('acts', 0, true);
      this.requestRefresh({ changes: false });
    }
    if (draw) this.paintMessages();
    return true;
  }
  trimWindow(incoming = [], options = null) {
    if (!this.windowOptions) return [];
    options ??= this.windowOptions(incoming) ?? {};
    const plan = planTopicWindow(this.messages, this.runs, { prefer: incoming.map(item => item.id), ...options });
    this.windowPressure = plan.blocked ? [...plan.rejectedPins] : null;
    if (plan.blocked) return [];
    this.windowRoots = plan.roots;
    const related = new Set([...plan.keep, ...plan.roots]);
    for (const id of plan.keep) {
      const item = this.messages.get(id);
      if (typeof item.reply_to_excerpt === 'string') related.add(item.reply_to);
    }
    for (const [id, revision] of this.quoted) if (!related.has(id)) {
      this.rememberWindowHint(id, { revision }); this.quoted.delete(id);
    }
    for (const id of this.edits.keys()) if (!related.has(id)) this.edits.delete(id);
    const ranges = plan.runs.map(ids => ({ oldest: this.messages.get(ids[0]).seq, newest: this.messages.get(ids.at(-1)).seq }))
      .sort((a, b) => b.newest - a.newest);
    this.windowGaps = ranges.slice(1).map((range, at) => ({ before: ranges[at].oldest, after: range.newest }));
    if (!plan.evict.length) return [];
    const removed = plan.evict.map(id => this.messages.get(id));
    for (const item of removed) {
      this.rememberWindowHint(item.id, { seq: item.seq, author_id: item.author_id, revision: revisionOf(item), at: this.windowAt,
        acts: Object.fromEntries(Object.entries(item.acts ?? {}).filter(([key, value]) => key.endsWith('_revision') && integer(value))),
        position: item.stack_position?.at?.acts ?? 0, reactions: reactionsOf(item).version, yours: yoursVersion(item.yours) });
      this.messages.delete(item.id);
      this.dossierSeen.delete(item.id);
      this.dossierSightings.delete(item.id);
      for (const map of [this.runs, this.positions, this.edits, this.quoted]) map?.delete(item.id);
      for (const set of [this.revised, this.yours]) set.delete(item.id);
    }
    this.pruneWindowRemovals();
    this.runs.clear();
    for (const run of plan.runs) { const identity = ++this.runCount; for (const id of run) this.runs.set(id, identity); }
    const oldest = Math.min(...[...this.messages.values()].map(item => item.seq));
    if (Number.isFinite(oldest) && removed.some(item => item.seq < oldest)) this.olderCursor = oldest;
    this.windowEpoch++;
    this.evicted(plan.evict);
    return plan.evict;
  }
  rememberWindowHint(id, facts) {
    if (!this.windowOptions) return;
    const known = this.windowHints.get(id) ?? {};
    this.windowHints.delete(id); this.windowHints.set(id, { ...known, ...facts,
      revision: Math.max(known.revision ?? 1, facts.revision ?? 1) });
    ++this.windowKnowledge;
    if (this.windowHints.size > 256) this.windowReadFloor = Math.max(this.windowReadFloor, this.windowKnowledge - 256);
    boundMap(this.windowHints); this.pruneWindowRemovals();
  }
  rememberParentWithdrawal(id) {
    if (id && !this.windowHints.get(id)?.parentWithdrawn) this.rememberWindowHint(id, { parentWithdrawn: true });
  }
  pruneWindowRemovals() {
    for (const id of this.removals.keys()) if (!this.messages.has(id) && !this.windowRoots.has(id) &&
      !this.windowHints.has(id) && this.alone?.id !== id) this.removals.delete(id);
  }
  paintMessages() {
    this.paint('messages');
    if (this.revised.size) this.paint('edited');
    if (this.yours.size) this.paint('yours');
  }
  // Whether the line holds: a message at or above it (its own or a newer one)
  // is unread, as the answer that drives the counts and the Unread pills says,
  // or this page read one on screen while the line held. Reading on screen is
  // not reading for the line: it holds until the reader acts on what it marks
  // (acted, below: opening a message at or above it in the Reader, a reply,
  // Mark read). Read elsewhere, where this page did not see it, nothing holds
  // it, and it fades where it is. A faded line is gone for the reader: a
  // message that then arrives, or is marked unread, brings the line just
  // below it, as when there was none.
  get held() {
    const value = this.oldestUnread;
    return Boolean(this.line && (value && value.seq >= this.line.seq || this.sightHeld || this.sight.size));
  }
  // The page sees the cards of messages `from` through `through` on screen
  // now, and report is the promise of Core's receipt for reporting them
  // (ReadThrough.seen). While the line holds, a range that reaches it holds
  // it from this moment, so an act that follows (acted, below) releases it
  // however late the report goes out. Only cards seen on screen are sighted:
  // the Reader showing a message is an open, an act. A faded line is never
  // brought back by reading.
  sighted(from, through, report) {
    if (!this.held || through < this.line.seq) return;
    const entry = { from, through };
    this.sight.add(entry);
    report.then(receipt => this.seen(entry, receipt));
  }
  // A read-through receipt can cover several coalesced ranges. Only the
  // versions present at the actual sighting can leave the header count.
  dossierReading(from, through, visible, unloaded = null) {
    const revisions = new Map(), reopened = [];
    for (const id of visible) {
      const item = this.messages.get(id);
      if (item?.unread !== true || item.author_id === this.reader || item.seq < from || item.seq > through) continue;
      const revision = revisionOf(item);
      if (revision > (this.dossierSightings.get(id) ?? 1)) reopened.push(item.seq);
      this.dossierSightings.set(id, revision);
      revisions.set(id, revision);
    }
    if (unloaded) revisions.set(unloaded.id, unloaded.revision);
    return { from, through, revisions, reopened, unloaded };
  }
  confirmDossierReading({ from, through, revisions, unloaded }, receipt) {
    const result = receipt?.result;
    if (receipt?.recorded !== true || receipt.status !== 'committed' || result?.topic_id !== this.topicId ||
        !integer(result.from_seq) || !integer(result.seq) || result.from_seq > from || result.seq < through) return [];
    const changed = [];
    for (const [id, revision] of revisions) {
      if (result.seen_revisions && result.seen_revisions[id] !== revision) continue;
      // A Record page in flight may admit the visible message after this receipt.
      if (id === unloaded?.id && !this.messages.has(id)) this.dossierSeen.set(id, revision);
      else if (this.settleDossierMessage(id, revision)) changed.push(id);
    }
    return changed;
  }
  settleDossierMessage(id, revision) {
    const item = this.messages.get(id);
    if (item?.unread !== true || revisionOf(item) !== revision || this.dossierSeen.get(id) === revision) return false;
    this.dossierSeen.set(id, revision);
    return true;
  }
  // Core settles a person's ordinary delivery when they reply to it.
  // A reply already present when an agent edited the message cannot read the edit.
  learnDossierReply(reply) {
    const parent = this.messages.get(reply.reply_to);
    if (reply.author_id !== this.reader || !parent || !integer(reply.sent_ms) ||
        (revisionOf(parent) > 1 && !(reply.sent_ms > parent.edited_ms))) return;
    this.settleDossierMessage(parent.id, revisionOf(parent));
  }
  dossierRead(item) { return this.dossierSeen.get(item.id) === revisionOf(item); }
  unreadForDossier(item, marked) {
    return item.author_id !== this.reader && (marked || item.unread === true && !this.dossierRead(item));
  }
  // Core's receipt for a sighted range (ReadThrough.seen). The range stops
  // holding only when its report is known to have settled nothing: Core
  // committed it and acknowledged no delivery (read already, here or
  // elsewhere), or the call reported nothing new (null: its cards were
  // reported already or wait to be). Any other answer keeps it, a failed
  // report among them: its answer may have been lost after Core recorded it,
  // and if Core did not record it, its cards are still unread anyway.
  seen(entry, receipt) {
    if (!this.sight.has(entry)) return;
    this.holding(() => {
      // Settled reports need one visit-level hold, not an ever growing list
      // of ranges. Unknown results keep exactly the same read-line meaning.
      if (!(receipt === null || receipt?.status === 'committed' && receipt.result?.acknowledged === 0)) this.sightHeld = true;
      this.sight.delete(entry);
    });
  }
  // The reader acted on what the line marks: what they read on screen no
  // longer holds it, so it fades unless something at or above it is unread.
  acted() { this.holding(() => { this.sight.clear(); this.sightHeld = false; }); }
  // The Reader shows message seq to the reader: at or above the line, an act.
  opened(seq) { if (this.line && seq >= this.line.seq) this.acted(); }
  holding(change) {
    const held = this.held;
    change();
    if (held !== this.held) this.paint('line');
  }
  // Keeps what an answer says of the oldest unread message unless an answer
  // read at a later commit said otherwise, and moves the line: afresh, to the
  // oldest unread message the latest answer names, even when this answer is
  // older (with none, the line stays where it is to fade); else only when that
  // shows more unread (there was no line or it had faded, or the message is
  // further back). True when the line moves, fades or comes back.
  learnUnread(answer, afresh = false) {
    const said = oldestUnreadOf(answer);
    if (said === undefined || said.at < this.unreadAt && !afresh) return false;
    const held = this.held;
    if (said.at >= this.unreadAt) { this.oldestUnread = said.value; this.unreadAt = said.at; }
    const value = this.oldestUnread, more = value && (!held || value.seq < this.line.seq);
    const line = afresh ? value ?? this.line : more ? value : this.line;
    const moved = this.line?.id !== line?.id;
    this.line = line;
    return moved || held !== this.held;
  }
  placeAfresh() { this.afreshFrom = this.asked; this.acted(); }
  // Reads where the oldest unread message is now, and moves the line when it
  // moved. The first read asked after placeAfresh that answers places the line
  // afresh, so one that fails leaves that to the next.
  async readUnread(read, current = () => true) {
    const asked = ++this.asked;
    const answer = checkedView(await read('topic_unread', { topic_id: this.topicId }), this.instanceId);
    if (!current()) return false;
    if (answer.topic_id !== this.topicId || oldestUnreadOf(answer) === undefined) throw invalid('The oldest unread answer is for another topic or says nothing.');
    const afresh = this.afreshFrom !== null && asked > this.afreshFrom;
    if (afresh) this.afreshFrom = null;
    if (this.learnUnread(answer, afresh)) this.paint('line');
    return true;
  }
  // The page's own act, as Core answered it (stack-feed.mjs). A fold, star or
  // deal places no dossier, so when the neighbours were read at or after the
  // last act the reader had heard of before it (acts_before), the acts read
  // it brings has moved none of them, and asks for them nothing (item 426).
  ownAct(kind, result) {
    if (result?.brought_back) return; // A star that brings its dossier back is also a move (item 635).
    if (!['message.fold', 'message.star', 'message.deal'].includes(kind) || !integer(result?.acts_version) || !integer(result.acts_before)) return;
    if (this.neighborsAt !== undefined && this.neighborsAt >= result.acts_before) this.neighborsAt = Math.max(this.neighborsAt, result.acts_version);
  }
  // What people recorded about the loaded messages (docs/reply-stacks.md),
  // refreshed by ID even across gaps in the loaded history. Each batch
  // must have reached the newest act the change named.
  async readActs(version, read, current) {
    const alone = this.alone;
    // Supplemental admitted originals share current acts/positions without
    // entering pagination runs or being removed and fetched after a star.
    const messages = this.actMessages?.() ?? this.messages;
    if (!messages.size && !alone) {
      if (current()) {
        if (integer(version)) this.dossierActsAt = Math.max(this.dossierActsAt, version);
        if (this.dossierPaging) this.offPageActs();
      }
      return true;
    }
    const landed = this.reading('acts');
    const result = await loadedActs(this, messages, alone, version, read, current);
    if (!result || !current()) return false;
    const { found, reached } = result;
    if (reached < version) throw behind();
    this.dossierActsAt = Math.max(this.dossierActsAt, reached);
    // The Reader's neighbours beyond what the page loaded carry Core's place
    // for their dossier, which an act on another device can move (Move below
    // More, Bring back) with no change to the topic: an answer that reaches a
    // later act than they were last asked for at asks for them again (item
    // 426), as a topic change does. An acts read that reaches no later act
    // (one for a topic change, or the page's own) moves no dossier, so the
    // neighbours already resolved stand.
    const moved = reached > (this.neighborsAt ?? -Infinity);
    // Each act takes the later of what the page holds and the answer, by its
    // revision: an answer read before a commit the page has since heard of
    // puts back nothing (stack-order.mjs, laterActs).
    const paint = actPaint();
    const currentMessages = this.actMessages?.() ?? this.messages;
    for (const [id, acts] of found) {
      const item = currentMessages.get(id) ?? (alone?.id === id ? alone : null), later = item && laterActs(item.acts, acts);
      if (item && JSON.stringify(item.acts) !== JSON.stringify(later)) {
        paint.learn(id, item.acts, later);
        item.acts = later;
      }
    }
    // A message the answers never named has had no act made.
    if (alone && !alone.acts) { paint.learn(alone.id, null, {}); alone.acts = {}; }
    // What was learned is drawn even when reading the places after it fails
    // (superseded, or deferred behind the page's own reads): the next read
    // learns nothing new, so it would draw nothing.
    let complete = false;
    try {
      await this.readPositions(read, current, paint);
      complete = current();
    } finally {
      if (paint.changed) this.paint('acts', complete ? paint.covers : undefined);
      // An Archive row can change even when its dossier is outside this window.
      else if (moved && current()) this.offPageActs();
      // Acts count apart from the topic's versions, so the neighbours are
      // asked for afresh (force), even over a read already under way that
      // began before this act.
      if (moved) { this.neighborsAt = reached; this.invalidate('neighbors', version, true); }
    }
    if (current()) landed();
    return true;
  }
  // An older page can carry the same act clock as a retraction. A terminal
  // source cannot displace its replacement, even on the same clock.
  visiblePosition(known, answer) {
    const next = laterPosition(known, answer);
    if (!this.removals.has(next?.joined_source_id)) return next;
    // A newly paged reply has no prior position of its own. Its siblings
    // may already have learned a replacement on the same snapshot.
    for (const item of this.messages.values()) {
      const p = item.stack_position;
      if (p?.root_id === next.root_id && p.at.acts === next.at.acts && p.joined_source_id &&
          !this.removals.has(p.joined_source_id)) return { ...next, joined_source_id: p.joined_source_id };
    }
    return { ...next, joined_source_id: null };
  }
  forgetArchiveCounts() {
    // An expired checkpoint may skip an off-page unsend without moving either clock.
    this.archiveCountFloor = ++this.windowKnowledge;
    this.archiveCountChanged();
  }
  confirmedArchiveCount(position) {
    const proof = position[archiveCountRead];
    return position.at?.acts >= this.dossierActsAt && proof?.start >= this.archiveCountFloor ? proof.count : null;
  }
  archiveCountProofs(rows, messages, start, commit) {
    let canProve = start >= this.archiveCountFloor && (!integer(commit) || commit >= this.windowAt);
    const counted = rows.filter(row => integer(row.stack_position?.member_count));
    if (!counted.length) return null;
    const previousByRoot = new Map(counted.map(row => [row.stack_position.root_id, new Set()]));
    const remember = position => {
      const previous = previousByRoot.get(position?.root_id);
      if (previous && this.confirmedArchiveCount(position) !== null) previous.add(position);
    };
    // A sparse page can report a count on a different member of a loaded dossier.
    for (const item of messages.values()) remember(item.stack_position);
    for (const row of rows) remember(row.previousPosition);
    const proofs = new Map();
    let conflict = false;
    for (const { stack_position: position } of counted) {
      for (const previous of previousByRoot.get(position.root_id)) {
        const prior = previous[archiveCountRead];
        const ordered = integer(commit) && integer(prior.commit);
        if (ordered && commit < prior.commit) {
          // An older reply may win a display tie. Keep the newer count from
          // the dossier rather than treating the raw count as its proof.
          if (position.at.acts === previous.at.acts && position.at.messages === previous.at.messages &&
              prior.commit > (proofs.get(position)?.commit ?? -Infinity)) proofs.set(position, prior);
          continue;
        }
        if (position.member_count === prior.count) continue;
        conflict = true;
        canProve &&= ordered && commit > prior.commit;
      }
    }
    // A reply can contradict its dossier's count while a later page elsewhere
    // in the topic prevents this read from proving a number of its own.
    if (conflict) {
      start = this.archiveCountFloor = ++this.windowKnowledge;
      proofs.clear();
    }
    if (canProve) for (const { stack_position: position } of counted) {
      if (!proofs.has(position)) proofs.set(position, { start, commit, count: position.member_count });
    }
    return proofs;
  }
  // Keeps the later of each read position, for every loaded message of its
  // dossier. True when what places a dossier changed (samePlace): every act in
  // the topic raises a position's snapshot (at), and that alone draws nothing.
  // A row is the word on its own message: one sharing a root only by the
  // position a join or split made stale is read in the same answer, and its
  // own row places it (item 470).
  learnPositions(rows, rechecking = null, paint = null, windowReadStart, commit) {
    let changed = false;
    const messages = this.actMessages?.() ?? this.messages;
    const countProofs = this.archiveCountProofs(rows, messages, windowReadStart, commit);
    const take = (item, position) => {
      if (!samePlace(position, item.stack_position)) {
        changed = true;
        paint?.learn(item.id, item.stack_position, position, true);
      }
      item.stack_position = position;
    };
    const read = new Set(rows.filter(row => row.stack_position).map(row => row.message_id));
    for (const row of rows) {
      if (!row.stack_position) continue;
      const actsAt = row.stack_position.at?.acts;
      if (integer(actsAt)) this.dossierActsAt = Math.max(this.dossierActsAt, actsAt);
      const item = messages.get(row.message_id);
      if (!item) continue;
      const known = item.stack_position;
      let position = this.visiblePosition(known, row.stack_position);
      // An off-page unsend can remove a member while leaving this position's
      // ordering clocks alone. A read begun earlier cannot restore its count.
      const countProof = countProofs?.get(position);
      if (countProof && position === row.stack_position) position = { ...position, [archiveCountRead]: countProof };
      // Unsending the newest act can lower Core's visible clock. Use only
      // the replacement source from a read begun after the removal.
      if (position === known && rechecking?.get(item.id) === known && known.root_id === row.stack_position.root_id &&
          !this.removals.has(row.stack_position.joined_source_id)) {
        position = { ...known, joined_source_id: row.stack_position.joined_source_id };
      }
      if (typeof row.unread === 'boolean' && laterPosition(known, row.stack_position) === row.stack_position) {
        const changedReading = position.root_id !== item.stack_position?.root_id && item.unread !== row.unread;
        if (changedReading) item.unread = row.unread;
        // An edit or message page may already know the new root. The
        // position's confirmed audience still retires an earlier arrival cue.
        if (changedReading || row.for_reader === false) this.audienceChanged?.(item.id, row.for_reader, changedReading);
      }
      take(item, position);
      for (const [id, other] of messages) {
        if (read.has(id) || other.stack_position?.root_id !== position.root_id) continue;
        take(other, laterPosition(other.stack_position, position));
      }
    }
    if (rows.length) this.archiveCountChanged();
    return changed;
  }
  async readPositions(read, current = () => true, paint = null) {
    // A cached pre-355 Core has no position contract; its ordinary act reads
    // remain usable until the page is reloaded onto the new release.
    const messages = this.actMessages?.() ?? this.messages;
    if (![...messages.values()].some(item => item.stack_position)) return;
    const ids = [...messages.keys()]; let changed = false;
    // A page learned before a later one fails is drawn, as in readActs.
    try {
      for (let start = 0; start < ids.length; start += 100) {
        const args = { topic_id: this.topicId, message_ids: ids.slice(start, start + 100) };
        const rechecking = new Map();
        for (const id of args.message_ids) {
          const position = messages.get(id)?.stack_position;
          if (position?.joined_source_id === null) rechecking.set(id, position);
        }
        const windowReadStart = this.windowKnowledge, windowAt = this.windowAt;
        let raw = await read('stack_positions', this.audienceChanged ? { ...args, reading: true } : args);
        if (!current()) return;
        // An open tab can outlast the Core advertising dossier reading.
        if (this.audienceChanged && raw?.error?.code === 'INVALID_ARGUMENT') raw = await read('stack_positions', args);
        const answer = checkedView(raw, this.instanceId);
        if (!current()) return;
        if (answer.topic_id !== this.topicId || !Array.isArray(answer.items)) throw invalid('The dossier positions belong to another topic.');
        // During readActs the outer finally owns the combined paint, even
        // if a later page fails. Standalone position reads own their paint.
        const countReadStart = windowAt === this.windowAt ? windowReadStart : undefined;
        if (this.learnPositions(answer.items, rechecking, paint, countReadStart) && !paint) changed = true;
      }
    } finally { if (changed) this.paint('acts'); }
    return changed;
  }
  runOf(id) { return this.runs.get(id); }
  validMemory(item) {
    if (!item || typeof item.id !== 'string' || !integer(item.seq) || item.seq < 1 || !integer(item.revision) || item.revision < 1 ||
        item.owner_scope?.kind !== 'topic' || item.owner_scope.id !== this.topicId || item.source_ref?.kind !== 'memory' ||
        item.source_ref.id !== item.id || item.source_ref.revision !== item.revision || typeof item.body !== 'string' ||
        item.read_revision !== undefined && !(integer(item.read_revision) && item.read_revision <= item.revision)) throw invalid('The Notebook summary has a different identity.');
    const old = this.memory.get(item.id);
    if (old && old.seq !== item.seq) throw invalid('The Notebook item moved to another sequence.');
  }
  memoryItem(item) {
    this.validMemory(item);
    if((this.deletedMemory.get(item.id)?.revision??0)>=item.revision)return;
    this.deletedMemory.delete(item.id);
    const old = this.memory.get(item.id);
    // A read only moves forward, so an answer older than the one shown, at
    // the same revision, never relights a page the reader has read since.
    if (old && item.revision === old.revision && (old.read_revision ?? 0) > (item.read_revision ?? 0)) item = { ...item, read_revision: old.read_revision };
    if (!old || item.revision >= old.revision) this.memory.set(item.id, item);
    this.retain(); this.revisions.observe(item.id, item.revision);
  }
  // The reader's own read state of every loaded Notebook page, read again
  // from the start of the Notebook through the last page loaded, so a page
  // read since, here or on another device, loses its light. Pages not loaded
  // stay unloaded, and the Notebook's own paging is left where it was.
  async readState(read, pageMax = 20) {
    if (!this.memory.size) return true;
    const limit = Math.min(pageMax, Math.max(20, this.memory.size));
    let cursor = 0;
    do {
      const answer = this.page(await read('memory_items', { owner_scope: this.scope, cursor, limit }), 'notebook');
      let previous = cursor;
      for (const item of answer.items) { this.validMemory(item); if (item.seq <= previous) throw invalid('Notebook paging moved backwards.'); previous = item.seq; }
      for (const item of answer.items) if (this.memory.has(item.id)) this.memoryItem(item);
      if (answer.next_cursor !== null && answer.next_cursor <= cursor) throw invalid('Notebook continuation made no progress.');
      cursor = answer.next_cursor;
    } while (cursor !== null && cursor < this.memoryTail);
    this.paint('memory'); this.paint('offer'); return true;
  }
  memoryPage(answer, { initial = false, cursor, live = false } = {}) {
    this.page(answer, 'notebook');
    if (!initial && (live ? this.memoryCursor !== null || cursor !== this.memoryTail : cursor !== this.memoryCursor)) return false;
    let previous = initial ? 0 : cursor;
    for (const item of answer.items) { this.validMemory(item); if (item.seq <= previous) throw invalid('Notebook paging moved backwards.'); previous = item.seq; }
    for (const item of answer.items) this.memoryItem(item);
    this.memoryTail = Math.max(this.memoryTail, previous);
    if (!live) this.memoryCursor = answer.next_cursor;
    this.unloadedChanged = live ? answer.next_cursor !== null : this.unloadedChanged && answer.next_cursor !== null;
    this.paint('memory'); this.paint('offer'); return true;
  }
  // One message of this topic read again, alone, in the shape of a page's item: the answer, or what refresh
  // returns without one. Refused (the reader can no longer read it, or the topic), as an answer or as the read's
  // error: true, so the card is left as it is and the page goes on; false when the read was superseded. Busy and
  // the like throw, to be read again.
  async named(id, read, current) {
    const refused = value => ['FORBIDDEN', 'INVALID_ARGUMENT'].includes((value?.details ?? value)?.error?.code);
    let named;
    try { named = await read('topic_messages', { topic_id: this.topicId, message_ids: [id] }); }
    catch (error) { if (refused(error)) return current() ? true : false; throw error; }
    if (!current()) return false;
    if (refused(named)) return true;
    return checkedView(named, this.instanceId);
  }
  async readMoved(read, current) {
    let cursor = null, pointers = [], arrivals = [], at = this.membershipRevision;
    do {
      const answer = checkedView(await read('dossier_moves', { topic_id: this.topicId, limit: 100, ...(cursor === null ? {} : { cursor }) }), this.instanceId);
      if (!current()) return false;
      at = Math.max(at, answer.membership_revision);
      pointers.push(...answer.items); arrivals.push(...answer.arrivals);
      cursor = answer.next_cursor;
    } while (cursor !== null);
    const ids = [...this.messages.keys()];
    for (let n = 0; n < ids.length; n += 100) {
      const batch = ids.slice(n, n + 100), answer = checkedView(await read('topic_membership', { topic_id: this.topicId, message_ids: batch }), this.instanceId);
      if (!current()) return false;
      if (answer.membership_revision < at) throw behind();
      at = Math.max(at, answer.membership_revision);
      const kept = new Set(answer.message_ids);
      for (const id of batch) if (!kept.has(id)) {
        this.messages.delete(id); this.runs.delete(id); this.positions?.delete(id);
        this.dossierSeen.delete(id); this.dossierSightings.delete(id);
      }
    }
    this.membershipRevision = at; this.movedPointers = pointers;
    // A moved dossier can predate the newest loaded message. Load its root by a bounded page,
    // keeping the ordinary earlier-messages frontier and any unsent writing.
    for (const root of arrivals) if (!this.messages.has(root.root_id)) {
      const windowEpoch = this.windowEpoch, windowReadStart = this.windowKnowledge;
      const answer = await read('topic_messages', { topic_id: this.topicId, direction: 'after', cursor: root.seq - 1, limit: 30 });
      if (!current()) return false;
      // Anchored page validation expects an upper cursor. It does not move the paging frontier.
      if (!this.messagesPage(answer, { anchored: true, cursor: Number.MAX_SAFE_INTEGER, windowEpoch, windowReadStart })) throw behind();
    }
    this.newest = Math.max(this.dossierPaging ? this.newest : 0, ...[...this.messages.values()].map(item => item.seq));
    this.paint('messages');
    if (this.dossierPaging) this.paint('dossierCounts');
    return true;
  }
  async refresh(key, version, read, current = () => true) {
    if (key === 'dossier_move') return this.readMoved(read, current);
    if (key === 'topic') {
      const answer = checkedView(await read('topic', { topic_id: this.topicId }), this.instanceId);
      if (!current()) return false;
      if (answer.topic?.id !== this.topicId || !integer(answer.topic.version) || !Array.isArray(answer.participants) ||
          !answer.summary || answer.summary.topic_id !== this.topicId ||
          !(answer.summary.latest_message_id === null || typeof answer.summary.latest_message_id === 'string')) throw invalid('The topic summary is malformed.');
      if (answer.topic.version < Math.max(version, this.topic?.version ?? 0)) throw behind();
      const changedTip = answer.summary.latest_message_id !== this.messageTarget;
      this.outcomeTarget = answer.outcome_target ?? null;
      this.topic = answer.topic; this.participants = answer.participants; this.messageTarget = answer.summary.latest_message_id;
      this.paint('topic');
      if (this.messageTarget && !this.messages.has(this.messageTarget) &&
          (!this.dossierPaging || changedTip && answer.topic.version > this.dossierPaging.topicVersion))
        this.invalidate('messages', answer.topic.version);
      this.invalidate('neighbors', answer.topic.version); return true;
    }
    if (key === 'messages') {
      if (!this.messageTarget || this.messages.has(this.messageTarget)) return true;
      const cursor = this.newest;
      const windowEpoch = this.windowEpoch, windowReadStart = this.windowKnowledge;
      const answer = await read('topic_messages', { topic_id: this.topicId, audience: 'all', direction: 'after', cursor, limit: LIVE_MESSAGE_BATCH_SIZE });
      if (!current()) return false;
      if (!this.messagesPage(answer, { live: true, cursor, windowEpoch, windowReadStart })) return false;
      if (!answer.items.length && !this.messages.has(this.messageTarget)) {
        if (this.dossierPaging) return true;
        throw behind();
      }
      return this.messages.has(this.messageTarget);
    }
    if (key.startsWith('whisper:')) {
      // A whisper moves nothing in the topic's own facts: its sequence is the target.
      const seq = Number(key.slice(8));
      if (this.newest >= seq) return true;
      const cursor = this.newest;
      const windowEpoch = this.windowEpoch, windowReadStart = this.windowKnowledge;
      const answer = await read('topic_messages', { topic_id: this.topicId, audience: 'all', direction: 'after', cursor, limit: LIVE_MESSAGE_BATCH_SIZE });
      if (!current()) return false;
      if (!this.messagesPage(answer, { live: true, cursor, windowEpoch, windowReadStart })) return false;
      return this.newest >= seq || !answer.items.length;
    }
    if (key.startsWith('reaction:')) {
      // Reactions on a message this page has not loaded come with it when it loads.
      const id = key.slice(9);
      if (!this.messages.has(id)) return true;
      const landed = this.reading(key);
      const answer = checkedView(await read('reactions', { message_id: id }), this.instanceId);
      if (!current()) return false;
      if (answer.message_id !== id) throw invalid('The reactions answer is for another message.');
      if (reactionsOf(answer).version < version) throw behind();
      if (learnReactions(this.messages, answer)) this.paint('reactions', id);
      landed();
      return true;
    }
    if (key.startsWith('answered_in:')) {
      const id = key.slice('answered_in:'.length);
      if (!this.messages.has(id)) return true;
      const answer = await this.named(id, read, current);
      if (typeof answer === 'boolean') return answer;
      const item = answer.items?.[0], known = this.messages.get(id);
      if (!item || !known) return true;
      if (answer.items.length !== 1 || item.id !== id || item.seq !== known.seq || item.topic_id !== this.topicId)
        throw invalid('The answer link is for another message.');
      known.answered_in = item.answered_in;
      if (known.added_edit_asks?.length && revisionOf(item) >= revisionOf(known)) {
        known.awaiting_edit_ask = item.awaiting_edit_ask;
        known.awaiting_reply = item.awaiting_reply;
        known.awaiting_ask_reply = item.awaiting_ask_reply;
      }
      this.paint('answered_in', id);
      return true;
    }
    if (key.startsWith('design:')) {
      const id = key.slice('design:'.length);
      const loaded = () => this.messages.get(id) ?? this.actMessages?.().get(id);
      const before = loaded();
      if (!before || before.removal || before.stack_position?.root_id !== id || designRevision(before) >= version) return true;
      const answer = await this.named(id, read, current);
      if (typeof answer === 'boolean') return answer;
      if (!Array.isArray(answer.items) || answer.items.length > 1) throw invalid('The design answer is malformed.');
      const item = answer.items[0], known = loaded();
      if (!item || !known || known.removal || known.stack_position?.root_id !== id) return true;
      if (item.id !== id || item.seq !== known.seq ||
          item.topic_id !== this.topicId || item.author_id !== known.author_id)
        throw invalid('The design answer is for another message.');
      if (item.removal || item.withheld || item.stack_position?.root_id !== id) return true;
      if (!integer(item.design_revision) || !Object.hasOwn(item, 'design') || item.design_revision < version) throw behind();
      if (takeDesign(known, item)) this.paint('message_design', id);
      return true;
    }
    if (key.startsWith('edit:')) {
      // A message edited (an actor-scope change, docs/message-edit.md): one this page
      // shows, or whose words a loaded reply's line or another holder shows, is read
      // again, alone, in the shape of a page's item.
      const id = key.slice(5), known = this.messages.get(id);
      if (this.windowOptions && !known) this.rememberWindowHint(id, { revision: version });
      if (!known && !this.quotes(id) && !this.holds(id)) return true;
      const answer = await this.named(id, read, current);
      if (typeof answer === 'boolean') return answer;
      if (!Array.isArray(answer.items) || answer.items.length > 1 || answer.items.some(item => item?.id !== id || item.topic_id !== this.topicId ||
          typeof item.body !== 'string' || known && (item.seq !== known.seq || item.author_id !== known.author_id))) throw invalid('The edited message answer is for another message.');
      // No longer readable here: what is shown stays until the topic is read again.
      if (!answer.items.length) return true;
      if (revisionOf(answer.items[0]) < version) throw behind();
      if (known ? this.learnRevision(answer.items[0]) : this.learnQuoted(answer.items[0])) this.paint('edited');
      return true;
    }
    if (key.startsWith('edit_placement:')) {
      const id = key.slice('edit_placement:'.length);
      if (this.messages.has(id) || !this.messages.size) return true;
      const windowEpoch = this.windowEpoch, windowReadStart = this.windowKnowledge;
      const answer = await this.named(id, read, current);
      if (typeof answer === 'boolean') return answer;
      const item = answer.items?.[0];
      if (!item) return true;
      if (item.id !== id || item.topic_id !== this.topicId || answer.items.length !== 1)
        throw invalid('The edited reply answer is for another message.');
      if (revisionOf(item) < version) throw behind();
      const root = item.edit_placement?.root_id;
      if (!root || ![...this.messages.values()].some(each => each.id === root || each.stack_position?.root_id === root)) return true;
      return this.messagesPage(answer, { anchored: true, sparse: true, cursor: Number.MAX_SAFE_INTEGER, windowEpoch, windowReadStart });
    }
    if (key.startsWith('yours:')) {
      // The person's own note or saved reply on a message changed (an actor-scope change, item 127): a card this
      // page shows reads it again, alone, in the shape of a page's item; one it does not show reads it as it loads.
      const id = key.slice(6), known = this.messages.get(id);
      if (!known) return true;
      const answer = await this.named(id, read, current);
      if (typeof answer === 'boolean') return answer;
      if (!Array.isArray(answer.items) || answer.items.length > 1 || answer.items.some(item => item?.id !== id || item.seq !== known.seq ||
          !integer(item.yours?.version))) throw invalid('The message answer is for another message.');
      if (!answer.items.length) return true;
      if (answer.items[0].yours.version < version) throw behind();
      const latest = this.messages.get(id);
      latest.yours = this.laterYours(latest, answer.items[0]);
      if (this.yours.size) this.paint('yours');
      return true;
    }
    if (key === 'acts') return this.readActs(version, read, current);
    if (key === 'notebook') {
      if (this.memoryCursor !== null) { this.unloadedChanged = true; return true; }
      const cursor = this.memoryTail;
      const answer = await read('memory_items', { owner_scope: this.scope, cursor, limit: 20 });
      if (!current()) return false;
      if (!this.memoryPage(answer, { live: true, cursor })) return false;
      if (answer.next_cursor !== null && !answer.items.length) throw invalid('Notebook continuation made no progress.');
      return answer.next_cursor === null;
    }
    if (key.startsWith('memory:')) {
      const id = key.slice(7), old = this.memory.get(id)??this.deletedMemory.get(id);
      if (!old) return true;
      const answer = this.page(await read('memory_items', { owner_scope: this.scope, cursor: old.seq - 1, limit: 1 }), 'notebook');
      if (!current()) return false;
      const item = answer.items[0];
      if(item?.id!==id) {
        const remove=revision=>{this.deletedMemory.set(id,{seq:old.seq,revision});this.memory.delete(id);
          this.revisions.observe(id,revision);this.paint('memory');this.paint('offer');return true;};
        let latest;
        try {latest=checkedView(await read('memory_current',{item_id:id}),this.instanceId);}
        catch(error){
          if(!current())return false;
          // The old scoped list confirms absence. If the page has become
          // unreadable, retain no stale title or body and disclose no new scope.
          if(readFailure(error).kind!=='forbidden')throw error;
          return remove(Math.max(version,old.revision));
        }
        if(!current())return false;
        const moved=['topic','workspace'].includes(latest.owner_scope?.kind)&&typeof latest.owner_scope.id==='string'&&
          (latest.owner_scope.kind!==this.scope.kind||latest.owner_scope.id!==this.scope.id);
        if(latest.source_ref?.kind!=='memory'||latest.source_ref.id!==id||!integer(latest.source_ref.revision)||
            latest.source_ref.revision<Math.max(version,old.revision))
          throw invalid('The requested Notebook item was not returned.');
        if(!moved&&latest.deleted!==true){
          // The page can leave before the scoped read and return before this
          // separate read. Retry that newer revision through the scoped list.
          if(latest.source_ref.revision>Math.max(version,old.revision))throw behind();
          throw invalid('The requested Notebook item was not returned.');
        }
        return remove(latest.source_ref.revision);
      }
      if (answer.items.length !== 1 || item.seq !== old.seq) throw invalid('The requested Notebook item was not returned.');
      this.validMemory(item);
      if (item.revision < Math.max(version, this.memory.get(id)?.revision ?? 0)) throw behind();
      this.memoryItem(item); this.paint('memory'); this.paint('offer'); return true;
    }
    throw invalid('Unknown topic resource.');
  }
}
