import { linkHref, railLink } from './rail-links.mjs';
import { appendRailClock, clockLines } from './coming-up-clock.mjs';
import { waitTotal, validWaitCounts, needsYou, waitWords, paintAskBadge } from './dossier-waits.mjs';
import { closingTopics, projectClosingTopics } from './topic-close-projection.mjs';
import { validCardId } from './card-details.mjs';
import { currentImages, imageBarrier, uploadWork } from './upload-state.mjs';
import { holdsWriting } from './editor.mjs';
import { equalWritingValue, writingValue } from './writing-comparison.mjs';
import { activeAskFor, paintState, paintWork, stateTitle, waitingQuestion, waitsOn } from './topic-state.mjs';
import { arrangeItems, book, levelScope, orderOf, placeLevel, rowKey, scopeOf } from './outline-order.mjs';
import { menuRouteHash, menuRouteRead, menuRouteValid } from './menu-route.mjs';
import { oldestFirst, presses } from './waiting-questions.mjs';
import { unreached } from './api.mjs';
import { reportScriptFault } from './page-notices.mjs';

const validId = id => typeof id === 'string' && id.length > 0 && [...id].length <= 200 && !/[\x00-\x1f]/.test(id);
// SQLite BINARY text ordering compares non-BMP identifiers by their code points.
export function afterId(id, previous) {
  const a = [...id], b = [...previous];
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i].codePointAt(0) > b[i].codePointAt(0);
  }
  return a.length > b.length;
}
const badRoute = () => { throw Error('This destination link is incomplete or ambiguous. Open Outcomes to choose a place.'); };
// An opening may name the message its topic answers ('from'); a topic, the
// message to open in the Reader when it opens ('message', docs/links.md), or
// that it opens at the reader's oldest unread, latest message, or current wait;
// a topic or an outcome can name a page of its
// Notebook to open ('page'), at a revision ('revision') or as it stands.
const OPTIONAL = {cards:['write','view','card'],opening:['from'],topic:['message','land','starRoot','at','page','revision','act','choice','view','knowledge','wiki','wikiPage','wikiSection'],workspace:['page','revision','act','person'],people:['person'],team:['member','newAgent'],conversation:['member','wait','act','choice']};
const REVISION = /^[1-9][0-9]{0,17}$/;
export const isKnowledgeRoute = route => route?.kind === 'topic' && Boolean(route.knowledge || route.wiki);
export function followPlainLink(event, open) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  event.preventDefault();
  return open();
}
export const topicAgentsTarget = id => ({ kind: 'topic', id, view: 'agents' });
export const topicWikiTarget = (id, wiki = null, page = null, section = null) => ({
  kind: 'topic', id, ...(wiki === null ? { knowledge: '1' } : { wiki, ...(page === null ? {} : { wikiPage: page }) }),
  ...(section === null ? {} : { wikiSection: section }),
});
export function routeKey(route) {
  const fields = {root:[],health:[],people:[],person:['id'],team:['id'],'work-through':[],image:['id','message'],'phone-check':['id'],topic:['id'],workspace:['id'],conversation:['id'],pipeline:['id'],measurements:['id'],tool:['id','tool'],cards:['id'],item:['id','item'],create:['intent'],opening:['workspace','opening','topic']}[route?.kind];
  const optional = (OPTIONAL[route?.kind] ?? []).filter(key=>key in route);
  const validField = key => {
    if (key === 'land') return [true, 'dossier', 'waiting', 'question', 'cover', 'ask', 'preview'].includes(route[key]);
    if (key === 'wikiSection') {
      const section = route[key];
      return typeof section === 'string' && section.trim().length > 0 && [...section].length <= 500;
    }
    if (key === 'choice' && route.act === 'discussion-answer')
      return validId(route.choice.slice(route.choice.indexOf(':') + 1));
    return validId(route[key]);
  };
  if (!fields || Object.keys(route).length !== fields.length + optional.length + 1 || ![...fields,...optional].every(validField)) badRoute();
  if ('wikiPage' in route && (!route.wiki || !/^kp-.+$/u.test(route.wikiPage))) badRoute();
  if ('wikiSection' in route && !route.wikiPage) badRoute();
  if ('wiki' in route && !/^wiki-.+$/u.test(route.wiki)) badRoute();
  if (route.kind === 'topic' && 'view' in route && (route.view !== 'agents' || optional.length !== 1)) badRoute();
  if ('knowledge' in route && (route.knowledge !== '1' || route.wiki)) badRoute();
  if (isKnowledgeRoute(route) && optional.some(key => !['knowledge', 'wiki', 'wikiPage', 'wikiSection'].includes(key))) badRoute();
  // Landing links name a message. A waiting landing may need its Reader.
  if ('land' in route && !('message' in route)) badRoute();
  if ('starRoot' in route && (route.land !== true || optional.length !== 3)) badRoute();
  if (!menuRouteValid(route)) badRoute();
  if (route.newAgent !== undefined && (route.newAgent !== '1' || route.member)) badRoute();
  if (route.wait && !route.member) badRoute();
  if (route.person && (route.page || route.act)) badRoute();
  if (route.kind === 'cards' && route.write !== undefined && route.write !== 'new') badRoute();
  if (route.kind === 'cards' && route.view !== undefined && !['text','cards'].includes(route.view)) badRoute();
  if ('card' in route && (!validCardId(route.card) || route.write || route.view === 'text')) badRoute();
  // A page is named alone (not with a message), and a revision only with its page.
  if (('page' in route && 'message' in route) || ('revision' in route && !('page' in route)) || ('revision' in route && !REVISION.test(route.revision))) badRoute();
  if ('at' in route && (!['unread', 'latest', 'waiting'].includes(route.at) || 'message' in route || 'page' in route)) badRoute();
  return JSON.stringify([route.kind,...fields.map(key=>route[key]),...optional.map(key=>[key,route[key]])]);
}
export function routeHref(route) {
  routeKey(route);
  const page = route.page ? {page:route.page,...(route.revision?{revision:route.revision}:{})} : {};
  if (route.kind === 'work-through') return '?work-through';
  if (route.kind === 'person') return '?' + new URLSearchParams({ person: route.id });
  if (route.kind === 'people') return route.person ? '?people&' + new URLSearchParams({person: route.person}) : '?people';
  if (route.kind === 'team') return '?' + new URLSearchParams({ team: route.id, ...(route.member ? { member: route.member } : {}), ...(route.newAgent ? { new: 'agent' } : {}) });
  if (route.kind === 'conversation') return '?' + new URLSearchParams({ conversation: route.id,
    ...(route.member ? { member: route.member } : {}), ...(route.wait ? { wait: route.wait } : {}) }) + menuRouteHash(route);
  if (route.kind === 'image') return '?' + new URLSearchParams({ image: route.id, message: route.message });
  if (route.kind === 'topic' && route.view === 'agents') return '?' + new URLSearchParams({ topic: route.id, view: route.view });
  if (isKnowledgeRoute(route)) return '?' + new URLSearchParams({
    topic: route.id, ...(route.wiki ? { wiki: route.wiki, ...(route.wikiPage ? { page: route.wikiPage } : {}),
      ...(route.wikiSection ? { section: route.wikiSection } : {}) } : { view: 'knowledge' }),
  });
  const params = route.kind === 'root' ? null : route.kind === 'health' ? {health:''} : route.kind === 'topic' ? {topic:route.id,...(route.message?{message:route.message}:{}),...(route.land?{land:route.land === true ? 'only' : route.land}:{}),...(route.at?{at:route.at}:{}),...page} :
    route.kind === 'workspace' ? {workspace:route.id,...page,...(route.person?{person:route.person}:{})} : route.kind === 'pipeline' ? {pipeline:route.id} : route.kind === 'measurements' ? {measurements:route.id} : route.kind === 'tool' ? {workspace:route.id,tool:route.tool} : route.kind === 'cards' ? {cards:route.id,...(route.write?{write:route.write}:{}),...(route.view?{view:route.view}:{}),...(route.card?{card:route.card}:{})} :
    route.kind === 'item' ? {pipeline:route.id,item:route.item} : route.kind === 'phone-check' ? {'phone-check':route.id} : route.kind === 'create' ? {new:'outcome',intent:route.intent} :
      {workspace:route.workspace,opening:route.opening,opening_topic:route.topic,...(route.from?{opening_from:route.from}:{})};
  if (route.starRoot) params.star = route.starRoot;
  return (params ? '?' + new URLSearchParams(params) : '/') + menuRouteHash(route);
}
// A topic can open at a named message, the oldest unread message, or a wait.
export const topicTarget = (id, message = null, at = null) => ({kind:'topic',id,...(message?{message}:{}),
  ...(at === 'waiting' && message ? { land: 'waiting' } : at ? { at } : {})});
// A new opening in an outcome whose topic answers one message.
export const startFrom = (workspace, message) => ({kind:'opening',workspace,opening:crypto.randomUUID(),topic:crypto.randomUUID(),from:message});
export function parseRoute(url) {
  const p=url.searchParams, keys=[...p.keys()];
  if (new Set(keys).size !== keys.length) badRoute();
  let route;
  if (!keys.length) route={kind:'root'};
  else if (keys.length===2 && p.has('image') && p.has('message')) route={kind:'image',id:p.get('image'),message:p.get('message')};
  // The instance's Health page (docs/health.md).
  else if (keys.length===1 && p.get('health')==='') route={kind:'health'};
  else if (keys.length===1 && p.has('person')) route={kind:'person',id:p.get('person')};
  else if (keys.length===1 && p.get('people')==='') route={kind:'people'};
  else if (keys.length===2 && p.get('people')==='' && p.has('person')) route={kind:'people',person:p.get('person')};
  else if (keys.length===1 && p.has('team')) route={kind:'team',id:p.get('team')};
  else if (keys.length===2 && p.has('team') && p.get('new')==='agent') route={kind:'team',id:p.get('team'),newAgent:'1'};
  else if (keys.length===2 && p.has('team') && p.has('member')) route={kind:'team',id:p.get('team'),member:p.get('member')};
  else if (keys.length===1 && p.get('work-through')==='') route={kind:'work-through'};
  else if (keys.length===1 && p.has('topic')) route={kind:'topic',id:p.get('topic')};
  else if (keys.length===2 && p.has('topic') && p.has('message')) route={kind:'topic',id:p.get('topic'),message:p.get('message')};
  else if (keys.length===4 && p.has('topic') && p.has('message') && p.get('land')==='only' && p.has('star'))
    route={kind:'topic',id:p.get('topic'),message:p.get('message'),land:true,starRoot:p.get('star')};
  else if (keys.length===3 && p.has('topic') && p.has('message') && ['only', 'dossier', 'waiting', 'question', 'cover', 'ask', 'preview'].includes(p.get('land')))
    route={kind:'topic',id:p.get('topic'),message:p.get('message'),land:p.get('land') === 'only' ? true : p.get('land')};
  // A topic opened at its oldest unread message: what its unread count leads to (item 613).
  else if (keys.length===2 && p.has('topic') && p.has('at')) route={kind:'topic',id:p.get('topic'),at:p.get('at')};
  else if (keys.length===2 && p.has('topic') && p.get('view')==='agents') route=topicAgentsTarget(p.get('topic'));
  else if (keys.length===2 && p.has('topic') && p.get('view')==='knowledge') route=topicWikiTarget(p.get('topic'));
  else if (p.has('topic') && p.has('wiki') && keys.every(key => ['topic','wiki','page','wiki_page','section'].includes(key))) {
    if (p.has('page') && p.has('wiki_page')) badRoute();
    route=topicWikiTarget(p.get('topic'), p.get('wiki'), p.get('page') ?? p.get('wiki_page'), p.get('section'));
  }
  // A Notebook page's link: its topic's or its outcome's, the page, and perhaps its revision.
  else if ([2,3].includes(keys.length) && (p.has('topic') || p.has('workspace')) && p.has('page') && (keys.length===2 || p.has('revision')) && !(p.has('topic') && p.has('workspace'))) {
    route={kind:p.has('topic')?'topic':'workspace',id:p.get('topic') ?? p.get('workspace'),page:p.get('page'),...(p.has('revision')?{revision:p.get('revision')}:{})};
  }
  else if (p.has('workspace') && (keys.length===1 || keys.length===2 && p.get('legacy')==='1'))
    route={kind:'workspace',id:p.get('workspace')};
  else if (keys.length===2 && p.has('workspace') && p.has('person')) route={kind:'workspace',id:p.get('workspace'),person:p.get('person')};
  else if (p.has('conversation') && keys.every(key => ['conversation', 'member', 'wait'].includes(key)))
    route={kind:'conversation',id:p.get('conversation'),...(p.has('member')?{member:p.get('member')}:{}),
      ...(p.has('wait')?{wait:p.get('wait')}:{})};
  // An outcome's pipeline, and one item's record in it (docs/pipeline.md).
  else if (keys.length===1 && p.has('pipeline')) route={kind:'pipeline',id:p.get('pipeline')};
  // An outcome's Measurements: every check's readings by release (docs/targets.md).
  else if (keys.length===1 && p.has('measurements')) route={kind:'measurements',id:p.get('measurements')};
  // A skill's or tool's page, in its home outcome (docs/skills-and-tools.md).
  else if (keys.length===2 && p.has('workspace') && p.has('tool')) route={kind:'tool',id:p.get('workspace'),tool:p.get('tool')};
  else if (keys.length===2 && p.has('pipeline') && /^[1-9][0-9]{0,8}$/.test(p.get('item') ?? '')) route={kind:'item',id:p.get('pipeline'),item:p.get('item')};
  // A Notebook page as a deck of cards (docs/decks.md).
  else if (p.has('cards') && keys.every(k=>['cards','write','view','card'].includes(k))) route={kind:'cards',id:p.get('cards'),...(p.has('write')?{write:p.get('write')}:{}),...(p.has('view')?{view:p.get('view')}:{}),...(p.has('card')?{card:p.get('card')}:{})};
  else if (keys.length===2 && p.get('new')==='outcome' && p.has('intent')) route={kind:'create',intent:p.get('intent')};
  // The phone check, posting what the phone did to one topic (docs/device-evidence.md).
  else if (keys.length===1 && p.has('phone-check')) route={kind:'phone-check',id:p.get('phone-check')};
  else if ([3,4].includes(keys.length) && ['workspace','opening','opening_topic'].every(k=>p.has(k)) && (keys.length===3 || p.has('opening_from'))) {
    route={kind:'opening',workspace:p.get('workspace'),opening:p.get('opening'),topic:p.get('opening_topic'),...(p.has('opening_from')?{from:p.get('opening_from')}:{})};
  }
  else badRoute();
  Object.assign(route, menuRouteRead(url));
  routeKey(route);return route;
}

export class WorkspacePages {
  constructor(instanceId) { this.instanceId=instanceId;this.loaded=new Map();this.next=null;this.started=false; }
  get items() { return [...this.loaded.values()]; }
  accept(answer,cursor=null) {
    if (cursor!==null && (!this.started || cursor!==this.next)) return false;
    const fail=()=>{throw Error('The outcome list could not be confirmed. Retry outcomes.');};
    if (answer?.instance_id!==this.instanceId || !Array.isArray(answer.items) ||
      !(answer.next_cursor===null || validId(answer.next_cursor))) fail();
    let previous=cursor??'';
    for(const item of answer.items) {
      if (!validId(item?.id) || !afterId(item.id,previous) || !validId(item.owner_id) || typeof item.title!=='string' ||
        new TextEncoder().encode(item.title).length>1024 || typeof item.title_truncated!=='boolean' || !Number.isInteger(item.version) || item.version<1) fail();
      previous=item.id;
    }
    if (answer.next_cursor!==null && (!answer.items.length || answer.next_cursor!==previous)) fail();
    // The person's own order of their outcomes, which every page carries (outline-order.mjs).
    const order=orderOf(answer);
    if (cursor===null) this.loaded.clear();
    for(const item of answer.items) this.loaded.set(item.id,structuredClone(item));
    if (order) this.order=order;
    this.next=answer.next_cursor;this.started=true;return true;
  }
  empty() { return new WorkspacePages(this.instanceId); }
  last() { return [...this.loaded.keys()].pop() ?? null; }
  precedes(a,b) { return afterId(b,a); }
}

// An outcome's topics come in three lists (docs/topic-list.md): the ones that
// are neither done nor archived, the done ones and the archived ones.
// Only the Done list uses completion time for the position in DONE:POSITION:ID.
// Where the right rail shows an outcome's Build topics (item 297, docs/rails.md),
// the open list leaves them out (apart): a Build topic not done or archived is in none of the three.
export const TOPIC_LISTS = { active: {}, done: { done: true }, archived: { archived: true } };
const listOf = (item, apart = false) => item.archived === true ? 'archived' : item.state === 'done' ? 'done' : apart && item.build === true ? 'build' : 'active';
// What a list asks Core for: an open list kept apart from the Build topics leaves them out.
export const listArgs = (list, apart = false) => list === 'active' && apart ? { build: false } : TOPIC_LISTS[list];
const doneFlag = item => item.state === 'done' ? 1 : 0;
// Open and Archived use their stable key even when the state or activity
// timestamp changes. Only unarchived Done rows use the time of completion.
const key = item => [doneFlag(item), Number.isSafeInteger(item.list_position) ? item.list_position : 0, item.id];
const completionTime = item => Number.isSafeInteger(item.state_ms) ? item.state_ms : 0;
const listKey = item => listOf(item) === 'done' ? [1, completionTime(item), item.id] : key(item);
export const topicPosition = item => listOf(item) === 'done'
  ? `1:${completionTime(item)}:${item.id}` : `${doneFlag(item)}:${item.list_position}:${item.id}`;
function position(cursor) {
  const first = cursor.indexOf(':'), second = cursor.indexOf(':', first + 1);
  return [Number(cursor.slice(0, first)), Number(cursor.slice(first + 1, second)), cursor.slice(second + 1)];
}
// Negative when a comes before b in a list: the topics not done first, then
// newer position, then, at the same position, the larger id (compared as the server
// does, by code point).
function compare([doneA, positionA, idA], [doneB, positionB, idB]) {
  return doneA - doneB || positionB - positionA || (idA === idB ? 0 : afterId(idA, idB) ? -1 : 1);
}
export const hasPlacement = item => (item?.home === null || validId(item?.home)) && Array.isArray(item.aliases);

// The standing Conversation sits beside the first active page, outside its
// cursor. Older Core supplies the row through separate reads.
export async function readTopicList(read, args, conversationRead = () => {}) {
  const answer = await read('workspace_topics', args);
  if (args.cursor || args.archived || args.done || args.build === true || args.folder_id) return answer;
  if (Object.hasOwn(answer, 'conversation_topic')) {
    const topic = answer.conversation_topic;
    if (topic !== null && (topic?.kind !== 'conversation' || topic.workspace_id !== args.workspace_id ||
        typeof topic.id !== 'string' || !topic.id))
      throw Error('The conversation topic identity could not be confirmed. Retry topics.');
    conversationRead(topic && { topic_id: topic.id });
    return answer;
  }
  const found = await read('conversation', { workspace_id: args.workspace_id });
  const conversation = found.conversation;
  if (found.instance_id !== answer.instance_id) throw Error('The conversation topic identity could not be confirmed. Retry topics.');
  if (!conversation) { conversationRead(null); return { ...answer, conversation_topic: null }; }
  const record = await read('topic', { topic_id: conversation.topic_id });
  const topic = record.topic;
  if (found.instance_id !== answer.instance_id || record.instance_id !== answer.instance_id || topic?.id !== conversation.topic_id || topic.workspace_id !== args.workspace_id)
    throw Error('The conversation topic identity could not be confirmed. Retry topics.');
  conversationRead(conversation);
  return { ...answer, conversation_topic: { ...topic, unread: conversation.unread ?? 0,
    addressed: conversation.addressed ?? 0 } };
}

// Keep the same cap when a list uses a title from an open topic or a pipeline piece.
function topicListTitle(title, limit) {
  if (typeof title !== 'string' || !(title.length > limit)) return title;
  let count = 0, end = 0;
  for (const point of title) {
    if (count === limit) return title.slice(0, end) + '…';
    count++;
    if (count < limit) end += point.length;
  }
  return title;
}

// The open topic owns the title and placement. Only a strictly newer
// attention update can supersede the list's reader-specific fields.
const readerFields = ['wait_counts', 'waiting_roots', 'waiting_on', 'asks', 'cover_waiting',
  'unread', 'addressed', 'needs_you', 'rail_badges'];
function currentRow(retained, current) {
  const row = { ...retained, ...current };
  // Only the topic list projects clocks. A retained navigation snapshot
  // must not mask a new list answer, even when its wait counts are newer.
  if (!retained) return row;
  if (retained.coming_up) row.coming_up = retained.coming_up;
  else delete row.coming_up;
  if (!(current.wait_counts_at > (retained.read_ms ?? 0))) {
    for (const key of readerFields) {
      if (Object.hasOwn(retained, key)) row[key] = retained[key];
      else delete row[key];
    }
    delete row.wait_counts_at;
  } else if (validWaitCounts(current.wait_counts) && current.needs_you == null) {
    // Attention omits Core's combined total. Subtract the old waits to
    // isolate named messages that were not also Asks, then add live waits.
    const previous = waitTotal(retained.wait_counts), waiting = waitTotal(current.wait_counts);
    if (waiting !== previous || !validWaitCounts(retained.wait_counts)) {
      const named = row.addressed ?? 0;
      const separate = Math.min(named, Math.max(0, needsYou(retained) - previous));
      row.needs_you = separate + waiting;
    }
  }
  return row;
}

// Folder pages refresh independently. Repainting a retained alias (for
// example, after a failed retry) must not make its snapshot newer.
const topicReadOrder = new WeakMap();
let nextTopicRead = 0;
const paintedAsks = new WeakMap();
export const topicAskSnapshot = link => paintedAsks.get(link);

// Only workspace navigation data lives here. Existing sessions own all writing.
export class TopicPages {
  // apart: the open topics are listed apart from the outcome's Build topics,
  // which the right rail shows (item 297); a Build topic is in neither list here.
  constructor(instanceId, workspaceId, current, list = 'active', apart = false, titleLimit, folderId = null, homeOf = null) {
    if (!Object.hasOwn(TOPIC_LISTS, list) && !(list === 'build' && apart)) throw Error('Unknown topic list.');
    Object.assign(this, { instanceId, workspaceId, current, list, apart, titleLimit, folderId, homeOf });
    this.loaded = new Map(); this.next = null; this.started = false; this.groups = null;
  }
  // The open topic's row shows what the page knows of it, with the counts the
  // list read for it: the topic view itself carries no unread count. It is in
  // the list where what the page knows of it puts it, in its place there.
  get items() {
    const current = this.current, here = current && listOf(current, this.apart) === this.list;
    const loadedCurrent = this.loaded.get(current?.id);
    // A matching first-page answer settles root membership even if a
    // later page reflects another move or omitted the placement fields.
    const root = this.outlineScope === 'root';
    const confirmed = here && root && this.selectedHome?.topic_id === current.id;
    const home = here && this.folderId && (this.homeOf ? this.homeOf(current) : current.home);
    // Preserve aliases while old folder lists catch up to a move.
    const inFolder = home === this.folderId ||
      loadedCurrent && (home === undefined || loadedCurrent.home !== this.folderId);
    const inRootNow = confirmed ? this.selectedHome.home === null :
      loadedCurrent || (hasPlacement(current) ? current.home === null : this.folders?.length === 0);
    const visibleHere = here && (this.folderId ? inFolder : !root || inRootNow);
    const loaded = new Map(this.loaded);
    if (this.conversation && listOf(this.conversation, this.apart) === this.list) loaded.set(this.conversation.id, this.conversation);
    const inRoot = item => this.outlineScope !== 'root' || item === this.conversation || hasPlacement(item) && item.home === null;
    const items = [...loaded.values()].filter(item => item.id !== current?.id && inRoot(item));
    const retained = loaded.get(current?.id);
    if (visibleHere && (confirmed || !retained || inRoot(retained))) {
      const row = currentRow(retained, current);
      if (typeof current.title === 'string' && current.title_truncated === undefined) delete row.title_truncated;
      items.push(row);
    }
    const projected = items.map(item => {
      const title = topicListTitle(item.title, this.titleLimit);
      return title === item.title ? item : { ...item, title, title_truncated: true };
    });
    return projectClosingTopics(this.instanceId, this.workspaceId, projected.sort((a, b) => compare(listKey(a), listKey(b))));
  }
  accept(answer, cursor = null) {
    if (cursor !== null && (!this.started || cursor !== this.next)) return false;
    const fail = () => { throw Error('The topic list could not be confirmed. Retry topics.'); };
    if (answer?.instance_id !== this.instanceId || !Array.isArray(answer.items) ||
        !(answer.next_cursor === null || typeof answer.next_cursor === 'string' && answer.next_cursor)) fail();
    const groups = answer.groups;
    if (groups !== undefined && !['done', 'archived'].every(name => Number.isSafeInteger(groups?.[name]) && groups[name] >= 0)) fail();
    let previous = cursor === null ? null : position(cursor); const ids = new Set();
    for (const item of answer.items) {
      if (!item || typeof item.id !== 'string' || !item.id || ids.has(item.id) || item.workspace_id !== this.workspaceId ||
          typeof item.title !== 'string' || !Number.isSafeInteger(item.list_position) || item.list_position < 0 || listOf(item, this.apart) !== this.list ||
          !validRailBadges(item.rail_badges) ||
          previous !== null && compare(previous, listKey(item)) >= 0) fail();
      previous = listKey(item); ids.add(item.id);
    }
    if (answer.next_cursor !== null && (!answer.items.length || answer.next_cursor !== topicPosition(answer.items.at(-1)))) fail();
    // The person's own order of the outcome's topics, which every page carries (outline-order.mjs).
    const order = orderOf(answer, true);
    // wait_counts_at is a commit sequence, not wall time. workspace_topics
    // may omit a watermark. The draft captures the attention version before
    // the read, so an update arriving during the request can still win.
    const read_ms = answer.read_ms ?? answer.commit_seq ?? this.current?.wait_counts_at;
    const readOrder = ++nextTopicRead;
    const snapshot = item => {
      const row = structuredClone(item);
      topicReadOrder.set(row, readOrder);
      if (read_ms != null) row.read_ms = read_ms;
      else if (validWaitCounts(row.wait_counts)) row.read_ms ??= 0;
      return row;
    };
    if (cursor === null) {
      const item = answer.conversation_topic;
      if (item != null && (typeof item.id !== 'string' || !item.id || item.workspace_id !== this.workspaceId || typeof item.title !== 'string' || !Number.isSafeInteger(item.list_position) || item.list_position < 0)) fail();
      this.loaded.clear();
      this.conversation = item == null ? null : snapshot(item);
      this.outlineScope = answer.outline_scope;
      this.folders = answer.folders;
      this.selectedHome = answer.selected_home;
    }
    for (const item of answer.items) this.loaded.set(item.id, snapshot(item));
    if (order) this.order = order;
    this.next = answer.next_cursor; this.started = true;
    if (groups !== undefined) this.groups = { done: groups.done, archived: groups.archived };
    return true;
  }
  empty() { return new TopicPages(this.instanceId, this.workspaceId, this.current, this.list, this.apart, this.titleLimit, this.folderId, this.homeOf); }
  copy() { const fresh = this.empty(); takePages(fresh, this); fresh.loaded = new Map(this.loaded); return fresh; }
  last() { const item = [...this.loaded.values()].pop(); return item ? topicPosition(item) : null; }
  precedes(a, b) { return compare(position(a), position(b)) < 0; }
}

export const PAGE = 20;

export const hasUnread = item => Number.isSafeInteger(item?.unread) && item.unread > 0;
export const UNREAD_LOOKUP_ERROR = 'Topics could not be loaded. Press the unread count again to retry.';

// Walk the same ordered topic lists for a visible outline or for the Outcomes
// page, where no topic list has been opened yet.
export async function findOutcomeUnread(select, load, current, found = topic => topic) {
  while (current()) {
    const { topic, more } = select();
    if (!more) return found(topic);
    if (!await load(more) && current()) throw Error(UNREAD_LOOKUP_ERROR);
  }
}

// Look through the outline's regular topics first, including Done. The
// Outcomes page has no Done disclosure, and its count includes those topics.
export async function readOutcomeUnread(read, instanceId, workspaceId, current) {
  const active = new TopicPages(instanceId, workspaceId, null, 'active', true);
  const done = new TopicPages(instanceId, workspaceId, null, 'done');
  const select = () => {
    for (const pages of active.groups?.done === 0 ? [active] : [active, done]) {
      const items = pages.items, saved = pages === done ? undefined : pages.order?.ids;
      const topic = (saved ? arrangeItems(items, saved) : items).find(hasUnread);
      // A placed topic may still be on a later Core page and precede this one.
      const missingPlace = saved?.some(id => !pages.loaded.has(id) && id !== pages.conversation?.id);
      if (pages.started && topic && (!missingPlace || pages.next === null)) return { topic };
      if (!pages.started || pages.next !== null) return { more: pages };
    }
    return {};
  };
  const load = async pages => {
    const cursor = pages.next;
    const args = { workspace_id: workspaceId, ...listArgs(pages.list, pages.apart), limit: PAGE };
    if (cursor !== null) args.cursor = cursor;
    const answer = await readTopicList(read, args);
    return current() && pages.accept(answer, cursor);
  };
  return findOutcomeUnread(select, load, current);
}
// WorkspacePages also uses reread; publication stays a shared adapter rather
// than requiring a topic-only method on every paged owner.
function takePages(pages, fresh) {
  Object.assign(pages, { loaded: fresh.loaded, conversation: fresh.conversation, next: fresh.next,
    groups: fresh.groups ?? pages.groups, order: fresh.order ?? pages.order,
    outlineScope: fresh.outlineScope, folders: fresh.folders, selectedHome: fresh.selectedHome, started: true });
}
// The current topic is already drawn even beyond the loaded page. A cursor
// whose only remaining row is that topic promises nothing new. Probe only
// that possible tail, validate it, and consume a confirmed duplicate/empty
// answer; an actual unshown row remains behind the original cursor.
async function currentTail(pages, read) {
  const current = pages.current, cursor = pages.next;
  if (!current || cursor === null || pages.loaded.has(current.id) ||
      !pages.items.some(item => item.id === current.id) || !pages.precedes(cursor, topicPosition(current))) return;
  const answer = await read({ limit: 1, cursor }), probe = pages.empty();
  probe.started = true; probe.next = cursor; probe.accept(answer, cursor);
  if ([...probe.loaded.keys()].every(id => id === current.id)) pages.accept(answer, cursor);
}

// A route keeps only how far its reader opened this list in this document.
// Fresh Core reads still own the rows, counts and whether anything remains.
const topicExtents = new WeakMap();
// A reload reads again everything the reader has loaded, the pages More added
// included: from the start, in pages as large as the view allows, until it
// passes the last row they had. The list changes once, when all have arrived,
// so a reload never folds the list back to its first page.
export async function reread(pages, read, pageMax = PAGE) {
  const fresh = pages.empty(), last = pages.last() ?? pages.extent?.last ?? null;
  const limit = Math.min(pageMax, Math.max(PAGE, pages.loaded.size, pages.extent?.count ?? 0));
  let cursor = null;
  do {
    fresh.accept(await read({ limit, ...(cursor === null ? {} : { cursor }) }), cursor);
    cursor = fresh.next;
  } while (cursor !== null && last !== null && fresh.precedes(cursor, last));
  await currentTail(fresh, read);
  takePages(pages, fresh);
}

// Back may restore the card along with its save receipts. Only a confirmed
// save of this editor's draft can be treated as history when leaving again.
function confirmedCardSave(editor, { ticket, envelope, receipt, detached, error, dispatched }) {
  const result = receipt?.result, draft = editor.draft;
  return !detached && !error && dispatched === true && ticket?.key === editor.key && ticket.operationId &&
    envelope?.kind === 'draft.save' && envelope.operation_id === ticket.operationId &&
    editor.matches(receipt, ticket.operationId, 'draft.save') && receipt.status === 'committed' &&
    result?.draft_id === draft.id && result.generation === draft.generation &&
    Number.isSafeInteger(result.draft_revision) && result.draft_revision > 0 && result.draft_revision <= draft.revision;
}

// A topic switch can take a locally durable editor and its send identities
// back up on return. Other routes still require a confirmed private save. A reply in doubt holds
// nothing (docs/replies-in-doubt.md, item 547): it is kept, in Core and on this
// device, and its Review button is there when the reader comes back.
// Back can restore a saved card reply while confirmation is pending. It
// may join these owners only if its writing matches Core or is still empty.
function recoveredCard({ editor, attempts }) {
  const { draft, recoveryServerDraft: saved } = editor;
  const matchesSaved = Number.isSafeInteger(saved?.revision) && saved.revision > 0 &&
    saved.id === draft.id && saved.generation === draft.generation && saved.revision === draft.revision &&
    equalWritingValue(writingValue(saved), writingValue(draft));
  return editor.context.sourceRef?.kind === 'message' && editor.context.kind === 'reply' &&
    editor.localVersion === 0 && !editor.dirty && (matchesSaved || !holdsWriting(draft)) &&
    !editor.submissions.length && (!attempts?.length || matchesSaved && attempts.every(entry => confirmedCardSave(editor, entry))) &&
    !editor.unavailable && !editor.conflict && !editor.authorityRecovery && !editor.journalError &&
    !uploadWork(editor) && !currentImages(editor).length && !imageBarrier(editor);
}

// An image Theseus already holds (one the draft names, retained from it) loses nothing when the page leaves,
// even while this page is still checking it; only an image still on its way to Theseus holds the press.
export function writingImagesAttached(editors) {
  return editors.every(editor =>
    currentImages(editor).every(image =>
      image.origin === 'retained-ref' ? editor.draft.attachments.some(ref => ref.id === image.retained_ref?.id) :
      image.ready_descriptor && image.association?.cycle_id === editor.clientCycleId &&
      editor.draft.attachments.some(ref => ref.id === image.association.media_id)));
}

export class TopicNavigation {
  constructor({ registry, topicId, current = topicId ? {kind:'topic',id:topicId} : {kind:'root'}, navigate, navigateTarget, beforeLeave, sending }) {
    Object.assign(this, { registry, topicId, current, navigate, navigateTarget, beforeLeave, sending }); this.serial = 0;
  }
  cancelPending() { this.serial++; }
  open(topicId, title = topicId) { return this.openTarget({kind:'topic',id:topicId},title); }
  async openTarget(destination, title = destination.kind, noteOpening = null) {
    const started = globalThis.performance?.now() ?? 0;
    const destinationKey=routeKey(destination);
    const request = ++this.serial;
    if (destinationKey === routeKey(this.current)) return false;
    if(this.beforeLeave){await this.beforeLeave(destinationKey,title);if(request!==this.serial)return false;}
    // still: the guard's last look, handed to the move, which asks it again where it is made (a move in place may
    // wait first, in-place-navigation.mjs). Without writing owners there is nothing for it to look at.
    const navigate = (still = () => true) => this.navigateTarget ? this.navigateTarget(structuredClone(destination), still, title, started, noteOpening) :
      destination.kind==='topic' ? this.navigate(destination.id, still) : badRoute();
    // An outcome only creates its registry once the pencil needs writing.
    const writing = () => typeof this.registry === 'function' ? this.registry() : this.registry;
    const registry = writing();
    if (!registry) {
      const moved = navigate(() => request === this.serial && !writing()?.hasUnprotectedWriting && !this.sending?.());
      return noteOpening?.confirm ? (await moved) !== false : true;
    }
    const local = this.current.kind === 'topic' && destination.kind === 'topic' &&
      typeof registry.journal?.keepForTopicSwitch === 'function';
    const inline = registry.inline, current = registry.current;
    const snapshots = [...registry.sessions.values()].map(owner => ({ owner, editor: owner.editor, version: owner.editor.localVersion,
      savedCard: local && owner.attempts?.length && recoveredCard(owner),
      sendIds: JSON.stringify(owner.editor.submissions.map(item => item.id)), needsSave: owner.editor.dirty }));
    const editors = snapshots.map(s => s.editor);
    const originalOwners = new Set(snapshots.map(snapshot => snapshot.owner));
    const same = () => writing() === registry && !registry.disposed && registry.inline === inline && registry.current === current &&
      (registry.sessions.size === snapshots.length || noteOpening?.confirm &&
        [...registry.sessions.values()].every(owner => originalOwners.has(owner) || recoveredCard(owner))) &&
      snapshots.every(s => registry.sessions.get(s.editor.key) === s.owner && s.owner?.editor === s.editor && s.editor.localVersion === s.version &&
        (!s.savedCard || recoveredCard(s.owner)) && JSON.stringify(s.editor.submissions.map(item => item.id)) === s.sendIds);
    // An act still validating a correction has no frozen submission yet.
    // Only a send kept with its original topic and operation IDs can move.
    const protectedSends = () => local && snapshots.every(({ owner, editor }) =>
      [...owner.sends.keys()].every(id => editor.submissions.some(item =>
        item.id === id && !item.detached && item.topicId === editor.context.topicId &&
        item.prepareOperationId && item.sendOperationId)));
    const sendGuard = () => {
      if ((registry.hasInFlightSend && !protectedSends()) || this.sending?.())
        throw Object.assign(Error('Wait for the send to finish before changing topics.'), { pendingSend: true });
    };
    const imagesAttached = () => writingImagesAttached(editors);
    const localFailure = cause => Error('Keep this page open because some writing or image bytes could not be saved on this device. Free space and try again.', { cause });
    try {
      sendGuard();
      if (!imagesAttached()) throw Error('Stayed here: finish, retry, or remove the selected image before changing topics.');
      const saves = Promise.allSettled(snapshots.map(s => s.needsSave ? registry.flush(s.editor, { switching: local }) : null));
      // A pending save or send already has its own journaled operation.
      // Keep the current text and image bytes outside that network queue.
      const results = local ? null : await saves;
      if (request !== this.serial) return false;
      if (!same()) throw Error('Writing changed while saving. Stayed here; choose the topic again when ready.');
      for (let n = 0; results && n < snapshots.length; ++n) {
        const { editor, needsSave, version } = snapshots[n], result = results[n];
        if (result.status === 'rejected' || needsSave && (editor.unavailable || editor.authorityRecovery || editor.conflict ||
            editor.dirty || editor.ackVersion < version || result.value && (result.value.recorded !== true || result.value.status !== 'committed'))) {
          // A save that failed goes on as the cause, so the line knows whether it was about reaching Theseus.
          throw Error('Your writing is not confirmed saved to Theseus. Stayed here; check the saved-writing status and retry the topic when it is saved.', { cause: result.reason });
        }
      }
      // Rewriting a restored save takes a storage transaction before the
      // destination can start reading. Keep checking that card in same().
      try { await registry.keepEditorsLocal(snapshots.filter(s => !s.savedCard).map(s => s.editor)); }
      catch (cause) { throw localFailure(cause); }
      if (request !== this.serial) return false;
      if (local && snapshots.some(s => s.needsSave || s.editor.submissions.some(item =>
          !item.detached && item.status !== 'confirmed'))) {
        try { registry.journal.keepForTopicSwitch(); }
        catch (cause) { throw Error('Keep this topic open. Allow storage for this site, then try switching again.', { cause }); }
      }
      // The guard's last look: false once a newer choice has taken this one's place; it throws why the page stays
      // when what it cleared has changed. The move asks it again where it is made, since the person may write on
      // while a move waits (in-place-navigation.mjs reads the build the server serves first).
      const still = () => {
        if (request !== this.serial) return false;
        sendGuard();
        const blocked = local ? registry.hasUnprotectedLocalWriting || editors.some(editor =>
          editor.dirty && (editor.unavailable || editor.conflict || editor.authorityRecovery)) : registry.hasUnprotectedWriting;
        if (!same() || !imagesAttached() || blocked) throw Error('Keep this page open until your writing and selected images are safely saved, then choose the topic again.');
        return true;
      };
      if (!still()) return false;
      if (local) registry.localDeparture = still;
      if (noteOpening?.confirm) return (await navigate(still)) !== false;
      navigate(still); return true;
    } catch (error) {
      // Preserve through the same registry even after a refused or offline save.
      const kept = await Promise.allSettled([registry.keepEditorsLocal(editors)]);
      if (request !== this.serial) return false;
      // What failed is keeping them on this device, which reaching Theseus does not mend.
      const unkept = kept.find(r => r.status === 'rejected');
      if (unkept) throw localFailure(unkept.reason);
      throw error;
    }
  }
}

const localGroupReveals = new WeakSet();

// Reveal the already drawn current topic when the outline displays it or
// takes the keys. The queued toggle still lets the tree update its rows.
export function revealTopicGroup(group) {
  if (!group || group.open) return;
  localGroupReveals.add(group);
  group.open = true;
}

export function isPencilClick(event) {
  return !event.defaultPrevented && event.button === 0 && event.metaKey && event.shiftKey && !event.ctrlKey && !event.altKey;
}

// Match the labels and identities returned by search(post_destinations).
export function pencilTarget(workspace, item) {
  const label = text => [...text.trim().replace(/\s+/gu, ' ')].slice(0, 160).join('');
  const conversation = item.kind === 'conversation';
  return { kind: conversation ? 'outcome' : 'topic', topicId: item.id, workspaceId: workspace.id,
    outcome: label(workspace.title), topic: conversation ? 'Conversation' : label(item.title) };
}

const pencilSelector = 'a.nav-item[data-topic-id], a.ol-conversation-control, a.outcome-topic-card';
const pencilLinks = new WeakMap();
export function bindPencilLink(link, compose, canCompose) {
  if (compose) pencilLinks.set(link, { compose, canCompose });
  else pencilLinks.delete(link);
}

// Read the live hover and availability at keydown. A retained rail can
// outlive the page that supplied its composer.
export function hoveredPencil(doc) {
  for (const link of doc.querySelectorAll(`:is(${pencilSelector}):hover`)) {
    const binding = pencilLinks.get(link);
    if (!binding || binding.canCompose?.() === false || link.closest('[inert], [hidden]') || !link.getClientRects().length) continue;
    const focus = doc.activeElement;
    return () => binding.compose(focus?.isConnected && focus !== doc.body ? focus : link);
  }
}

// Modal dialogs make the links below them inert. Remember the pressed
// link by geometry, then check the real hit after the backdrop drops.
// Never replay a click or follow a link that moved under the pointer.
export function topicBehindPencil(doc, event) {
  if (!isPencilClick(event)) return;
  for (const link of doc.querySelectorAll(pencilSelector)) {
    if (!pencilLinks.has(link)) continue;
    const rect = link.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX >= rect.right || event.clientY < rect.top || event.clientY >= rect.bottom) continue;
    const href = linkHref(link);
    return click => {
      if (!isPencilClick(click) || linkHref(link) !== href ||
          doc.elementFromPoint(click.clientX, click.clientY)?.closest(pencilSelector) !== link) return;
      pencilLinks.get(link)?.compose(link);
    };
  }
}

// Look only at siblings. Folded topics may be interleaved with folders,
// and the last visible topic may still have its own star rows after it.
export function topicFoldIndex(rows) {
  let index = rows.length;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (!row.hidden && row.matches?.('a[data-topic-id]')) break;
    if (row.dataset.folderId) index = i;
  }
  return index;
}

// The topic list: the topics neither done nor archived, then a "Done (N)" line
// and an "Archived (N)" line that each open to list theirs. Whether each line
// is open is kept per person on this browser; a closed one is not read.
export class TopicRail {
  // key: the line under the topics that says what the work ring means, shown
  // while a row in view wears one.
  constructor({ pages, host, more, foldButton = null, retry, message, loadingRow = null, read, readOwner, open, denied, updated, painted = null, reader = null, nameOf, pageMax = PAGE, titleLimit = pages.titleLimit, done = null, archived = null, storage = null, area = host, key = null, outline = false, rootScope = outline, aliasOf = null, selectTopic = null, activateTopic = null, compose = null, canCompose = null, orderHost = host, levelOrder = false, foldersAtLevel = null, placeLocalFolders = null }) {
    Object.assign(this, { pages, host, more, retry, message, loadingRow, read, readOwner, open, isDenied: denied, updated, painted, reader, nameOf, pageMax, storage, area, key, outline, rootScope, aliasOf, selectTopic, activateTopic, compose, canCompose, levelOrder, foldersAtLevel, placeLocalFolders });
    pages.titleLimit = titleLimit;
    this.rowItems = new WeakMap();
    this.epoch = 0; this.readAttempt = 0; this.selected = pages.current;
    this.denied = false; this.loading = null; this.queued = null; this.queuedAsked = false; this.failedMore = false; this.serial = 0;
    this.lists = [{ name: 'active', pages, host, more, foldButton }];
    const kept = this.kept();
    for (const [name, parts] of [['done', done], ['archived', archived]]) {
      if (!parts) continue;
      const list = { name, pages: new TopicPages(pages.instanceId, pages.workspaceId, pages.current, name, pages.apart, pages.titleLimit, pages.folderId), ...parts };
      list.host.dataset.topicGroup = name;
      this.lists.push(list);
      list.details.open = kept[name] === true;
      list.more.onclick = () => this.load(list);
      // Opening a line reads its list, unless a read of it is under way; a
      // list read before reads again with the others. The person asked for
      // it, so it shows at once, under the pointer that opened it too.
      list.details.addEventListener('toggle', () => {
        const revealed = localGroupReveals.delete(list.details) && list.details.open;
        if (!revealed) this.keep(name, list.details.open);
        this.paint(true);
        if (!revealed && list.details.open && !list.reading) this.load(list.pages.started ? false : list, true);
      });
    }
    if (reader) {
      let extents = topicExtents.get(document);
      if (!extents) topicExtents.set(document, extents = new Map());
      this.extents = extents;
      for (const list of this.lists) {
        const scope = [pages.instanceId, reader, pages.workspaceId, pages.apart, list.name];
        const placement = pages.folderId ?? (outline ? 'root' : null);
        list.extentKey = JSON.stringify(placement ? [...scope, placement] : scope);
        list.pages.extent = extents.get(list.extentKey) ?? null;
      }
    }
    more.onclick = () => this.load(true); retry.onclick = () => this.load(this.failedMore, true);
    // The lists keep still under the pointer: a change found while it is over
    // them changes what rows say, and moves rows once it leaves. A row with
    // keyboard focus keeps it: rows move around it, and it leaves its list
    // only once focus moves on.
    this.pointed = false; this.owed = false;
    area.addEventListener('pointerenter', () => { this.pointed = true; });
    area.addEventListener('pointerleave', () => { this.pointed = false; if (this.owed) this.paint(); });
    area.addEventListener('focusin', () => { if (this.owed) this.paint(); });
    area.addEventListener('focusout', event => { if (this.owed && !area.contains(event.relatedTarget)) this.paint(); });
    // Mobile browsers can retarget a gap tap to a nearby link. The outline
    // positions its unread dot outside the link, at the edge of the drawer.
    // Accept that dot's own bounds, without admitting the gap in between.
    for (const list of this.lists) list.host.addEventListener('touchend', event => {
      const link = event.target.closest('a[data-topic-id]'), touch = event.changedTouches?.[0];
      if (!link || !touch) return;
      const box = link.getBoundingClientRect();
      if (touch.clientX >= box.left && touch.clientX <= box.right && touch.clientY >= box.top && touch.clientY <= box.bottom) return;
      const dot = this.outline && event.target.closest('.rail-pip[data-lands="unread"]');
      const hit = dot && dot.getBoundingClientRect();
      if (!hit || touch.clientX < hit.left || touch.clientX >= hit.right ||
          touch.clientY < hit.top || touch.clientY >= hit.bottom) event.preventDefault();
    }, { passive: false });
    this.links = new Map();
    // An inline title owns its slot through publish, even when the list
    // sees the commit before the command reply. Confirmed arrivals stay
    // at the pencil until a post-publish read reconciles their level.
    this.creating = new Map();
    this.closeProjection = closingTopics(host.ownerDocument ?? globalThis.document);
    this.stopCloseProjection = this.closeProjection?.subscribe(this, (rail, change) => rail.closingChanged(change));
    // The person's own order of these topics (outline-order.mjs): a move, here
    // or on another device, shows wherever the list is drawn. It is asked for,
    // so it shows under the pointer too.
    this.stopOrder = book.listen(scope => { if (scope === this.scope) this.paint(true); }, orderHost);
    this.paint();
  }
  orderScope(order = this.pages.order) {
    const { workspaceId, folderId } = this.pages;
    return order?.level ? levelScope(workspaceId, folderId) : scopeOf(workspaceId);
  }
  get scope() { return this.orderScope(); }
  // An intentional kept act, distinct from a background read publication.
  closingChanged(change) {
    if (change.instanceId !== this.pages.instanceId || change.workspaceId !== this.pages.workspaceId) return;
    for (const list of this.lists) for (const link of [...list.host.children]) {
      if (link.dataset?.topicId !== change.topic.id) continue;
      const item = this.rowItems.get(link);
      if (item && !this.closeProjection.project(this.pages.instanceId, this.pages.workspaceId, [item]).length) {
        this.creating.delete(item.id);
        link.remove(); this.links.delete(item.id);
      }
    }
    this.paint(true); this.updated?.();
  }
  disposeProjection() {
    this.stopCloseProjection?.(); this.stopCloseProjection = null;
    this.stopOrder?.(); this.stopOrder = null;
  }
  // Which folded lines this person keeps open in this tab.
  get flatStorageKey() { return `aim-next.topic-lists.${this.pages.instanceId}.${this.reader}`; }
  get storageKey() {
    const placement = this.pages.folderId ?? (this.outline ? 'root' : null);
    return placement ? `${this.flatStorageKey}.${placement}` : this.flatStorageKey;
  }
  kept() {
    try {
      const saved = this.storage?.getItem(this.storageKey) ??
        (this.outline && !this.pages.folderId ? this.storage?.getItem(this.flatStorageKey) : null);
      const value = JSON.parse(saved ?? '{}');
      return value && typeof value === 'object' ? value : {};
    } catch { return {}; }
  }
  keep(name, open) {
    try { this.storage?.setItem(this.storageKey, JSON.stringify({ ...this.kept(), [name]: open })); } catch { /* kept for this page only */ }
  }
  // How many topics the done and archived lines hold, from the latest list read.
  get groups() { return this.lists.map(list => list.pages).filter(pages => pages.groups).sort((a, b) => b.readAt - a.readAt)[0]?.groups ?? null; }
  // Whether the outcome has no topics at all, as far as the lists read say.
  get empty() {
    return this.pages.started && this.lists.every(list => list.pages.items.length === 0) && !(this.groups?.done || this.groups?.archived);
  }
  title(id) {
    const arrival = this.creating.get(id);
    if (arrival?.confirmed) return topicListTitle(arrival.title, this.pages.titleLimit);
    for (const list of this.lists) {
      const item = list.pages.items.find(item => item.id === id);
      if (item) return item.title;
    }
    return id;
  }
  // The message of the question a topic waits on the reader for, as the lists last read it, or null.
  question(id, advance = false) {
    for (const list of this.lists) {
      const item = list.pages.items.find(item => item.id === id);
      if (item) return railQuestion(item, this.reader, advance);
    }
    return null;
  }
  // Leaving changes selection at once, retaining the known row until a complete
  // fresh list replaces it. Current-topic facts are separate from selection.
  updateCurrent(topic) {
    this.selected = structuredClone(topic);
    const arrival = this.creating.get(topic?.id);
    if (arrival?.confirmed && topic.title && topic.title !== arrival.title) {
      // A renamed heading outranks a list sent before that edit, even
      // when a subsequent click clears the current topic.
      Object.assign(arrival, { title: topic.title, renamed: true });
      this.invalidate();
    }
    if (topic) for (const list of this.lists) list.pages.current = structuredClone(topic);
    this.paint();
  }
  invalidate() { ++this.epoch; }

  // Keep a confirmed departure out of the old list even if a read sent
  // before the commit is still pending. Each list reopens on its next read.
  removePlacements(ids) {
    if (!ids.length) return;
    this.invalidate();
    const previous = this.visitPrevious;
    if (previous && ids.includes(previous.id)) this.visitPrevious = null;
    for (const id of ids) this.creating.delete(id);
    for (const list of this.lists) for (const id of ids) {
      const retained = previous?.id === id && list.name === listOf(previous, this.pages.apart);
      if (retained || list.pages.current?.id === id || list.pages.loaded.has(id)) (list.moved ??= new Set()).add(id);
    }
    this.paint(true);
  }

  // A return can overtake the departure read. Retire that read before
  // revealing cached rows. A reload supplies missing rows.
  restorePlacements(ids) {
    if (!ids.length) return;
    this.invalidate();
    for (const list of this.lists) for (const id of ids) list.moved?.delete(id);
    this.paint(true);
  }

  row(item, labelsOnly = false, source = item) {
    // Pointer hold freezes placement only. A stale read must not repaint
    // the old name while the pointer remains in the list.
    const arrival = this.creating.get(item.id);
    if (arrival?.renamed) item = { ...item, title: this.title(item.id) };
    let link = this.links.get(item.id);
    if (!link) {
      link = document.createElement('a'); link.className = 'nav-item'; link.dataset.topicId = item.id;
      // Resolve against the displayed item again when a delayed rename click commits.
      link.onclick = event => this.activate(item.id, event);
      if (this.compose) bindPencilLink(link, opener => this.compose(this.rowItems.get(link), opener), this.canCompose);
      this.links.set(item.id, link);
    }
    // A row drawn again with what it already shows is left alone, so the
    // pointer's hover and a click under way stay on what they were on.
    const alias = this.aliasOf?.(item);
    const aliasesTruncated = this.outline && item.aliases_truncated === true && hasPlacement(item);
    const showWaitBadge = hasReaderWait(item, this.reader);
    const waiting = validWaitCounts(item.wait_counts) ? waitTotal(item.wait_counts) : item.cover_waiting;
    const fallback = Number.isSafeInteger(waiting) && waiting > 0 ? waiting : Number(showWaitBadge);
    const badges = this.outline ? railBadges(item, fallback) : null;
    // The outline does not draw work or state descriptions. A newer version
    // of those facts must not replace its title or badges.
    const upcoming = clockLines(item.coming_up);
    const labels = [upcoming, alias, aliasesTruncated, item.title, item.unread ?? 0, item.addressed ?? 0];
    const shows = JSON.stringify(this.outline ? [...labels, badges, showWaitBadge] : [
      ...labels, item.needs_you, waiting, item.state, item.waiting_on, item.asks, item.state_note, item.work, item.wait_counts,
      waitsOn(item).length || item.asks?.length ? stateTitle(item, this.reader, this.nameOf) : null,
      item.work?.by ? this.nameOf?.(item.work.by) : null,
    ]);
    if (drawn.get(link) !== shows) {
      drawn.set(link, shows);
      if (upcoming || this.outline || showWaitBadge || alias || aliasesTruncated) {
        const title = document.createElement('span');
        title.className = 'topic-rail-title';
        title.textContent = item.title;
        link.replaceChildren(title);
        if (upcoming) appendRailClock(link, upcoming);
        if (alias) {
          const mark = document.createElement('span');
          mark.className = 'ol-alias-arrow'; mark.setAttribute('aria-hidden', 'true'); mark.textContent = ' ↗';
          title.append(mark);
        }
        if (aliasesTruncated) {
          const more = document.createElement('span');
          more.className = 'sr-only'; more.textContent = ' Also in more folders than the rail lists.';
          title.append(more);
        }
      } else link.textContent = item.title;
      if (this.outline) paintRailMarks(link, item, badges, showWaitBadge);
      else paintMarks(link, item, this.reader, this.nameOf, showWaitBadge);
      if (alias) link.setAttribute('data-folder-alias', '');
      else if (this.aliasOf) link.removeAttribute('data-folder-alias');
    }
    // A newer read can confirm the same count, including zero, without a DOM change.
    if (this.outline && !labelsOnly) paintedAsks.set(link, {
      asks: badges.asks, version: item.wait_counts_at ?? item.read_ms ?? 0, order: topicReadOrder.get(source) ?? 0,
    });
    if (this.selectTopic) link.draggable = hasPlacement(item);
    if ((Number.isSafeInteger(waiting) && waiting > 0) || (this.outline && showWaitBadge)) link.setAttribute('data-cover-waiting', '');
    else link.removeAttribute('data-cover-waiting');
    const question = this.outline ? null : railQuestion(item, this.reader);
    const href = routeHref(this.outline ? outlineTopicTarget(item, this.reader, false, badges) : hasUnread(item)
      ? topicTarget(item.id, null, 'unread')
      : topicTarget(item.id, question, question || showWaitBadge ? 'waiting' : null));
    if (this.outline || this.host.closest?.('.rail')) railLink(link, href, this.outline);
    else link.href = href;
    if (!labelsOnly) {
      // A newly created link can outlive its root placement until the
      // post-publish read settles. Its confirmed folder owns the bar.
      const filed = arrival?.confirmed && this.pages.selectedHome?.topic_id === item.id && this.pages.selectedHome.home !== null;
      const selected = item.id === this.selected?.id && !alias && !filed;
      if (selected && link.getAttribute?.('aria-current') !== 'page') link.setAttribute('aria-current', 'page');
      else if (!selected) link.removeAttribute('aria-current');
    }
    this.rowItems.set(link, item);
    return link;
  }
  retainForVisit(id) {
    const link = this.links.get(id);
    this.visitPrevious = this.rowItems.get(link);
    // The selected row may be a display copy. A partial refresh can keep
    // that copy on screen after the loaded source supplying its order is gone.
    const order = paintedAsks.get(link)?.order;
    if (this.visitPrevious && order) topicReadOrder.set(this.visitPrevious, order);
  }
  paintActorNames() {
    for (const link of this.links.values()) {
      const item = this.rowItems.get(link);
      if (item) this.row(item, true);
    }
  }

  activate(id, event) {
    const link = this.links.get(id);
    const item = this.rowItems.get(link);
    if (this.compose && isPencilClick(event) && this.canCompose?.() !== false) {
      event.preventDefault();
      if (item) this.compose(item, event.currentTarget ?? link);
      return;
    }
    if (this.selectTopic?.(item, link, event)) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const badge = landsOnWaiting(event.target), unread = landsOnUnread(event.target, event);
    const reply = landsOnReply(event.target);
    const open = () => {
      const now = this.rowItems.get(link);
      if (reply && now?.rail_badges?.oldest_reply_id) return this.open(id, this.title(id), now.rail_badges.oldest_reply_id);
      if (this.outline && now) {
        const target = outlineTopicTarget(now, this.reader, true);
        return this.open(id, this.title(id), target.message ?? null, target.land ?? target.at);
      }
      if (!badge && (hasUnread(now) || unread)) return this.open(id, this.title(id), null, 'unread');
      const message = this.question(id, true);
      if (badge || message || hasReaderWait(now, this.reader)) return this.open(id, this.title(id), message, 'waiting');
      return this.open(id, this.title(id), null);
    };
    if (this.activateTopic) return this.activateTopic(item, link, event, open);
    return open();
  }

  // Apply a fenced title receipt to each loaded appearance of the topic.
  renameTopic({ topic_id: id, title, version }) {
    const renamed = item => {
      const copy = { ...item, title, version, title_truncated: false };
      // A title receipt changes neither the Ask count nor when it was read.
      if (topicReadOrder.has(item)) topicReadOrder.set(copy, topicReadOrder.get(item));
      return copy;
    };
    if (this.selected?.id === id && this.selected.version < version) this.selected = renamed(this.selected);
    for (const { pages } of this.lists) {
      const item = pages.loaded.get(id);
      if (item && item.version < version) pages.loaded.set(id, renamed(item));
      if (pages.current?.id === id && pages.current.version < version) pages.current = renamed(pages.current);
    }
    const link = this.links.get(id), item = link && this.rowItems.get(link);
    if (item && item.version < version) {
      this.invalidate();
      const clipped = topicListTitle(title, this.pages.titleLimit);
      this.row({ ...renamed(item), title: clipped, title_truncated: clipped !== title }, true);
    }
  }
  // Use the order this rail drew, including rows held under the pointer.
  rows(list) {
    return [...list.host.children].map(link => ({ link, item: this.rowItems.get(link) })).filter(row => row.item);
  }
  // The outline's own CSS visibility applies to unread navigation.
  shownLists() {
    if (this.denied) return [];
    return this.lists.filter(list => !list.details || displayed(list.details));
  }
  shownRows(list) {
    if (this.denied || list.details && (!list.details.open || !displayed(list.details))) return [];
    return this.rows(list).filter(({ link }) => displayed(link));
  }
  unreadDestination() {
    for (const list of this.shownLists()) {
      if (list.details && !list.details.open) continue;
      const row = this.shownRows(list).find(({ item }) => hasUnread(item));
      if (row) return { topic: row.item };
      // Exhaust this list before choosing from a later one or falling back
      // to the outcome. The same bounded pages supply the rail's More rows.
      if (!list.pages.started || list.pages.next !== null) return { more: list };
      if (list.name === 'active' && this.outline && hasUnread(this.pages.conversation))
        return { topic: this.pages.conversation };
    }
    return {};
  }
  // The outcome page uses this list's rows and group folds independently of
  // the outline's visibility. Cards receive values and actions only.
  presentation() {
    return {
      reader: this.reader, started: this.pages.started, busy: Boolean(this.loading),
      message: this.message.hidden ? '' : this.message.textContent,
      retry: this.retry.hidden ? null : () => this.load(this.failedMore, true),
      groups: this.denied ? [] : this.lists.filter(list => !list.details?.hidden).map(list => ({
        name: list.name, label: list.label?.textContent ?? '', opened: !list.details || list.details.open,
        toggle: list.details ? () => { list.details.open = !list.details.open; this.paint(true); } : null,
        more: list.more.hidden || list.details && !list.details.open ? null : () => this.load(list),
        rows: (list.details && !list.details.open ? [] : this.rows(list)).map(({ item, link }) => ({
          item: structuredClone(item), href: linkHref(link), activate: event => this.activate(item.id, event),
          ...pencilLinks.get(link),
        })),
      })),
    };
  }
  // asked: the person asked for this change (More, Retry, opening a line), so
  // it shows at once, under the pointer too.
  paint(asked = false) {
    // A topic two lists hold, because one was read before it moved, is shown
    // where the list read last puts it.
    const owner = new Map();
    for (const list of this.lists) for (const item of list.pages.items) {
      if (list.moved?.has(item.id) || this.outline && item.kind === 'conversation') continue;
      const held = owner.get(item.id);
      if (!held || list.pages.readAt > held.pages.readAt) owner.set(item.id, list);
    }
    // A previous current row can sit beyond the loaded extent. Retain
    // its existing position for this visit without changing paging cursors.
    const previous = this.visitPrevious;
    const visitList = previous && !owner.has(previous.id)
      ? this.lists.find(list => list.name === listOf(previous, this.pages.apart) && !list.moved?.has(previous.id))
      : null;
    if (visitList && !this.denied) owner.set(previous.id, visitList);
    // Done always follows completion time. Keep saved ranks intact for reopening.
    const saved = book.ids(this.scope), mixed = this.pages.order?.level;
    const rows = this.lists.map(list => {
      const items = list.pages.items.filter(item => owner.get(item.id) === list && this.creating.get(item.id)?.confirmed !== false);
      if (list === visitList && !this.denied) {
        items.push(previous);
        items.sort((a, b) => compare(listKey(a), listKey(b)));
      }
      const ordered = mixed || list.name === 'done' ? items : arrangeItems(items, saved);
      return ordered.map(item => this.row(item, false, list.pages.loaded.get(item.id)));
    });
    // Folder labels and disclosure facts update even while the pointer
    // holds the current arrangement of topic rows.
    const folderRows = this.denied ? [] : this.foldersAtLevel?.(this.pages, asked) ?? [];
    const hold = this.pointed && !asked, focused = document.activeElement;
    // A pointer or keyboard hold preserves position, never selection.
    for (const [id, link] of this.links) if (!owner.has(id)) link.removeAttribute('aria-current');
    this.owed = hold;
    if (hold) for (const [id, entry] of this.creating) {
      if (entry.confirmed && !owner.has(id) && this.links.has(id)) this.row({ id, title: this.title(id) });
    }
    if (!hold) {
      // The focused row stays in the list that holds it, where it is, until focus moves on.
      const kept = this.lists.find(list => list.foldButton !== focused && !list.moved?.has(focused?.dataset?.topicId) &&
        [...list.host.children].includes(focused));
      this.lists.forEach((list, index) => {
        let nodes = rows[index];
        if (kept && list !== kept) nodes = nodes.filter(node => node !== focused);
        if (list === kept && !nodes.includes(focused)) {
          this.owed = true;
          const links = this.rows(list).map(({ link }) => link);
          nodes = [...nodes]; nodes.splice(Math.min(links.indexOf(focused), nodes.length), 0, focused);
        }
        const folders = index === 0 ? folderRows : [];
        if (mixed && list.name !== 'done') {
          const folderNodes = new Map(folders.map(({ folder, box }) => [rowKey('folder', folder.id), box]));
          const topicNodes = new Map(nodes.map(node => [rowKey('topic', node.dataset.topicId), node]));
          nodes = placeLevel([...folderNodes.keys()], [...topicNodes.keys()], saved)
            .map(id => folderNodes.get(id) ?? topicNodes.get(id));
        } else if (folders.length) nodes = [...folders.map(({ box }) => box), ...nodes];
        if (!index && !this.denied && this.creating.size) {
          for (const [id, entry] of this.creating) {
            if (!entry.confirmed || list.moved?.has(id) || owner.has(id) && owner.get(id) !== list) continue;
            // Use the actual link as soon as it exists. The receipt only
            // confirms an id, so never add a fabricated row to pages.loaded.
            const at = nodes.findIndex(node => node.dataset.topicId === id);
            entry.needsPlacement = at > 0;
            const link = at < 0 ? this.row({ id, title: this.title(id) }) : nodes.splice(at, 1)[0];
            nodes.unshift(link);
            owner.set(id, list);
          }
        }
        // The outline's star rows belong to their topic. Keep their elements
        // in place when the refreshed topic page confirms the same parent.
        if (!index && !this.denied && this.placeLocalFolders) nodes = this.placeLocalFolders(nodes);
        const children = nodes.flatMap(node => {
          const group = [node];
          if (!node.dataset.topicId) return group;
          for (let child = node.nextElementSibling; child && child.dataset.parentTopicId === node.dataset.topicId;
            child = child.nextElementSibling) {
            // Empty star containers are also live. Removing one makes the
            // outline observer put it straight back and measure the rail again.
            if (child.children.length || (!child.firstChild && child.classList.contains('ol-dossiers'))) group.push(child);
          }
          return group;
        });
        // Once the fold is among the rows, keep it in the projection so
        // a refresh never removes it or treats it as a saved topic.
        if (list.foldButton?.parentElement === list.host) {
          children.splice(topicFoldIndex(children), 0, list.foldButton);
        }
        const focusedStars = focused?.closest?.('.ol-dossiers');
        const localFolder = !index && this.placeLocalFolders && focused?.closest?.('[data-folder-draft]');
        const fixedFolder = focused && (folders.find(({ box }) => box.contains(focused))?.box || localFolder);
        let fixed = focusedStars && children.includes(focusedStars) ? focusedStars : focused;
        if (fixedFolder) fixed = fixedFolder;
        arrange(list.host, children, fixed);
      });
      for (const [id, link] of this.links) if (!owner.has(id) && link !== focused) { link.remove(); this.links.delete(id); }
    }
    this.more.hidden = this.denied || this.pages.next === null;
    const groups = this.groups;
    for (const list of this.lists.slice(1)) {
      // A closed line keeps the rows it read before, some since moved on; once
      // the counts are known only the open topic, put here by what the page
      // knows of it, adds to them. The line never counts fewer than it holds,
      // so counts read before the open topic moved here never say "(0)".
      const items = list.pages.items, held = groups && !list.details.open ? items.filter(item => item.id === this.pages.current?.id).length : items.length;
      const count = Math.max(groups ? groups[list.name] : 0, held);
      list.details.hidden = this.denied || count === 0;
      const title = list.name === 'done' ? 'Done' : 'Archived';
      const label = `${title} (${count})`;
      if (list.label.textContent !== label) list.label.textContent = label;
      if (list.control) {
        list.control.hidden = list.details.hidden;
        list.control.setAttribute('aria-label', `${title}, ${count} ${count === 1 ? 'topic' : 'topics'}`);
        list.control.setAttribute('aria-expanded', String(list.details.open));
        if (list.badge.textContent !== String(count)) list.badge.textContent = count;
        list.badge.hidden = false;
      }
      // A local reveal can show the current topic before the first read.
      // More starts that read when the group may hold additional topics.
      const unstarted = list.details.open && !list.pages.started && (!groups || count > held);
      list.more.hidden = this.denied || (list.pages.next === null && !unstarted);
    }
    this.host.hidden = this.denied;
    // The key shows while a row the person can see (in the topic list, or a line they opened) wears the ring.
    if (this.key) this.key.hidden = this.denied || !this.lists.some(list => (list === this.lists[0] || list.details.open) &&
      list.pages.items.some(item => owner.get(item.id) === list && item.work?.observed === true));
    this.painted?.();
  }
  matchOutlineScope(read = []) {
    if (!this.rootScope || this.pages.folderId) return;
    for (const list of this.lists.slice(1)) {
      if (!read.includes(list) && list.pages.started && list.pages.outlineScope !== this.pages.outlineScope)
        list.pages = list.pages.empty();
      list.pages.outlineScope = this.pages.outlineScope;
      list.pages.folders = this.pages.folders;
    }
  }
  // A More asked for while a read runs shares it. A reload never joins a read
  // already sent: it may have been asked for after a commit that read cannot
  // show, so it runs once more after it; any number of reloads asked meanwhile
  // make that one. A reload reads every list that is open. A line just opened
  // reads its list from the start, as a reload does. Settles true when the
  // lists were read, false when they were not. more is true for the first
  // list's More, or the list whose More or line was pressed.
  load(more = false, asked = more !== false, openingTrigger = 'initial', sharedRoot = null) {
    const target = more === true ? this.lists[0] : more || null, first = target !== null && !target.pages.started;
    if (this.loading) {
      if (target && (!first || target.reading)) return this.loading;
      // The read made after it shows at once if any that wait on it was asked for.
      this.queuedAsked ||= asked;
      // A sync can share a queued folder open, but must not demote it.
      if (!this.queued || openingTrigger !== 'folder-sync') this.queuedTrigger = openingTrigger;
      this.queued ??= this.loading.then(() => {
        const again = this.queuedAsked, trigger = this.queuedTrigger;
        this.queued = null; this.queuedAsked = false; this.queuedTrigger = null;
        // A queued refresh may follow a newer commit. It must read its own root.
        return this.load(false, again, trigger);
      });
      return this.queued;
    }
    const cursor = target && !first ? target.pages.next : null;
    if (target && !first && cursor === null) return Promise.resolve(true);
    const previousIds = new Set(this.lists.flatMap(list => list.pages.items.map(item => item.id)));
    // Keep busy controls focusable; repeated activation shares this read.
    for (const control of [this.retry, ...this.lists.map(list => list.more)]) control.setAttribute('aria-disabled', 'true');
    // A failed read also retires any first page another list could share.
    // Only published pages advance serial.
    ++this.readAttempt;
    const epoch = this.epoch, owner = this.readOwner?.();
    const current = () => epoch === this.epoch && owner?.() !== false;
    const drafts = new Map();
    // The first active answer can switch root ↔ flat. Its continuation
    // belongs to the newly confirmed scope, even before reread publishes.
    let mode = this.pages.outlineScope;
    const reading = list => async args => {
      const folder = this.pages.folderId;
      const scoped = folder ? { folder_id: folder } : this.rootScope &&
        (mode === 'root' || list === this.lists[0] && !args.cursor) ? { scope: 'root' } : {};
      const order = this.levelOrder && (folder || scoped.scope) ? { order_scope: 'level' } : {};
      const answer = await this.read({ workspace_id: this.pages.workspaceId, ...listArgs(list.name, this.pages.apart), ...scoped, ...order, ...args }, openingTrigger, current, sharedRoot);
      if (!this.rootScope || folder) return answer;
      const outlineScope = answer.outline_scope ?? (scoped.scope ? 'root' : 'flat');
      if (list === this.lists[0] && !args.cursor) mode = outlineScope;
      return { ...answer, outline_scope: outlineScope };
    };
    const read = async list => {
      const fresh = list.pages.copy(); fresh.extent = list.pages.extent;
      // The injected current row is already drawn even outside the cursor's
      // extent. On departure, reread through that row before dropping its
      // overlay; a first-page answer alone cannot disprove its membership.
      const previous = list.pages.current, last = fresh.last();
      if (this.selected === null && previous && !fresh.loaded.has(previous.id) &&
          list.pages.items.some(item => item.id === previous.id) &&
          (last === null || fresh.precedes(last, topicPosition(previous)))) fresh.loaded.set(previous.id, previous);
      fresh.current = this.selected === null ? null : structuredClone(list.pages.current);
      drafts.set(list, fresh);
      const view = reading(list);
      if (!target || first || list.moved?.size) await reread(fresh, view, this.pageMax);
      if (target && !first && fresh.next !== null) {
        const next = fresh.next;
        fresh.accept(await view({ limit: PAGE, cursor: next }), next);
        await currentTail(fresh, view);
      }
    };
    const lists = target ? [target] : this.lists.filter(list => list === this.lists[0] || list.details.open);
    for (const list of lists) list.reading = true;
    // Match closed-topic reads to the scope the first open page confirms.
    const readLists = async () => {
      if (this.rootScope && !this.pages.folderId && !target) {
        await read(lists[0]);
        return Promise.all(lists.slice(1).map(read));
      }
      return Promise.all(lists.map(read));
    };
    if (this.loadingRow) this.loadingRow.hidden = this.pages.started || this.pages.items.length > 0;
    this.loading = readLists()
      .then(() => {
        if (!current()) return true;
        // Publish all requested lists together, only for the run that read them.
        for (const list of lists) {
          const fresh = drafts.get(list);
          const previous = this.visitPrevious;
          // A bounded page can omit the previous row while it still belongs
          // to this list. Only the end of that list settles its absence.
          if (previous && fresh.next === null && list.name === listOf(previous, this.pages.apart) &&
              !fresh.loaded.has(previous.id)) this.visitPrevious = null;
          takePages(list.pages, fresh);
          list.moved = null;
          if (this.selected === null) list.pages.current = null;
          list.pages.readAt = ++this.serial;
        }
        this.matchOutlineScope(lists);
        for (const list of lists) book.learn(this.orderScope(list.pages.order), list.pages.order);
        for (const list of lists) if (this.extents) {
          list.pages.extent = { last: list.pages.last(), count: list.pages.loaded.size };
          this.extents.set(list.extentKey, list.pages.extent);
        }
        const focused = document.activeElement;
        this.denied = false;
        this.paint(asked);
        this.message.hidden = true; this.retry.hidden = true;
        const pressed = this.lists.find(list => list.more === focused);
        if ((pressed || focused === this.retry) && focused.hidden) {
          const links = this.rows(pressed ?? this.lists[0]).map(({ link }) => link);
          (links.find(link => !previousIds.has(link.dataset.topicId)) ?? links.find(link => link.dataset.topicId === this.pages.current?.id) ?? links[0])?.focus();
        }
        return true;
      }).catch(error => {
        if (!current() || error?.code === 'READ_SUPERSEDED') return true;
        if (reportScriptFault(error)) return false;
        const focused = document.activeElement;
        if (this.isDenied(error)) { this.denied = true; this.paint(asked); }
        this.failedMore = target && !first && !this.denied ? target : false;
        this.message.textContent = this.denied ? 'Workspace topics are unavailable. Retry to check access.' : error.message + ' Retry topics.';
        const covered = unreached(error) && this.host.ownerDocument.documentElement.hasAttribute('data-reconnecting');
        this.message.hidden = this.retry.hidden = covered;
        if (!covered && this.lists.some(list => list.more === focused) && focused.hidden) this.retry.focus();
        return false;
      }).finally(() => {
        this.loading = null;
        if (this.loadingRow) this.loadingRow.hidden = true;
        for (const list of lists) list.reading = false;
        for (const control of [this.retry, ...this.lists.map(list => list.more)]) control.removeAttribute('aria-disabled');
        if (owner?.() !== false) {
          this.updated?.();
          this.painted?.();
        }
      });
    return this.loading;
  }
}

export const displayed = node => !node.hidden && (globalThis.getComputedStyle?.(node).display ?? '') !== 'none';

// Puts exactly nodes in host, in their order, moving only what is out of place,
// and never fixed: moving a node takes it out of the page for a moment, which
// takes away its focus, so the others move around it instead.
export function arrange(host, nodes, fixed = null) {
  const wanted = new Set(nodes);
  for (const child of [...host.children]) if (!wanted.has(child)) child.remove();
  nodes.forEach((node, index) => {
    if (node === fixed && [...host.children].includes(fixed)) {
      // What sits where the fixed node belongs belongs after it: send it to the end until the fixed node is in place.
      while (host.children[index] !== fixed) host.insertBefore(host.children[index], null);
    } else if (host.children[index] !== node) host.insertBefore(node, host.children[index] ?? null);
  });
}

// A count of what waits unread in a topic or outcome, marked when part of it
// was sent to the reader by name. The caller has just set the row's text, so
// the row holds no earlier count; a row without unread messages gets none.
const drawn = new WeakMap();
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
// The message the reader is being asked, for a topic-row landing in its feed.
const questionsOf = (item, reader) => (Array.isArray(item?.asks) ? item.asks : [])
  .filter(ask => activeAskFor(ask, reader) && !ask.until_ms)
  .map(ask => ({ topic_id: item.id, message_id: ask.message_id, ms: ask.since_ms }));
// Painting is passive; only an actual press advances the reader's questions.
// Keep Conversation inspection's existing fallback when none waits on this reader.
export const firstActiveQuestionOf = (item, reader) => oldestFirst(questionsOf(item, reader))[0]?.message_id ?? null;
export const questionOf = (item, reader) => firstActiveQuestionOf(item, reader) ?? waitingQuestion(item, reader);
export const nextQuestionOf = (item, reader) => presses.next('topic:' + item.id, questionsOf(item, reader))?.message_id ?? waitingQuestion(item, reader);
// Attention can clear the last Ask before the topic's message list catches
// up. Keep the link and a plain press in sync with the badge. Conversation
// still allows inspection of another person's question.
function railQuestion(item, reader, advance = false) {
  if (item.kind !== 'conversation' && validWaitCounts(item.wait_counts) && !item.wait_counts.questions) return null;
  return advance ? nextQuestionOf(item, reader) : questionOf(item, reader);
}

// Only the left outline gives a personal wait precedence over unread.
// Painting never advances the Ask cycle. An explicit zero clears stale Asks.
function outlineTopicTarget(item, reader, advance, badges = railBadges(item, item.cover_waiting)) {
  if (badges.asks || hasReaderWait(item, reader)) {
    // The topic header retains snoozed questions for Coming up. Neither
    // the cycle nor its fallback may use those for an active wait.
    const visible = item.asks?.some(ask => ask.until_ms)
      ? { ...item, asks: item.asks.filter(ask => !ask.until_ms) } : item;
    return topicTarget(item.id, railQuestion(visible, reader, advance), 'waiting');
  }
  return topicTarget(item.id, null, hasUnread(item) ? 'unread' : 'latest');
}
// What a topic's row carries after its title, in the outline and in the right
// rail alike (item 297): its unread count (marked when part of it was sent to
// the reader by name), where it stands (Waiting on you, Ready for review…) and
// the work ring. The caller has just set the row's title, so it holds no earlier mark.
// A topic's unread count is also where its oldest unread message is reached
// (item 613): a press on it opens the topic there, its dossier open and the
// message on the screen (app.mjs, landOnUnread). The count is Core's, by the
// rule the topic's oldest unread message is found by (docs/attention.md), so
// it counts nothing the press cannot reach.
export const UNREAD_TIP = 'Show the oldest unread message';
// Return activates the row's existing keyboard stop (click detail 0), rather
// than adding an interactive child inside its link/treeitem. A pointer keeps
// the row's ordinary destination and chooses unread by pressing its count.
export const landsOnUnread = (target, event = null) => Boolean(
  target?.closest?.('.rail-pip[data-lands]') || target?.closest?.('.unread-count[data-lands]') ||
  event?.detail === 0 && target?.querySelector?.('.rail-pip[data-lands]') ||
  event?.detail === 0 && target?.querySelector?.('.unread-count[data-lands]'));
export const landsOnWaiting = target => Boolean(target?.closest?.('.rail-need[data-lands]') || target?.closest?.('.topic-state[data-lands]'));
export const landsOnReply = target => Boolean(target?.closest?.('.rail-reply[data-lands]'));
export const hasReaderWait = (item, reader) => validWaitCounts(item?.wait_counts)
  ? waitTotal(item.wait_counts) > 0 : waitsOn(item).includes(reader);
export function validRailBadges(badges) {
  if (badges === undefined) return true; // Retained pages can predate the split.
  if (!badges || ![badges.asks, badges.replies].every(n => Number.isSafeInteger(n) && n >= 0)) return false;
  const destination = [badges.oldest_reply_id, badges.oldest_reply_topic_id];
  return badges.replies ? destination.every(id => typeof id === 'string' && id.length > 0)
    : destination.every(id => id === null);
}

export function railBadges(item, fallback = 0) {
  // A fresh wait count can arrive before the corresponding topic list.
  const known = validRailBadges(item?.rail_badges) ? item?.rail_badges : null;
  return { ...known, asks: validWaitCounts(item?.wait_counts) ? waitTotal(item.wait_counts) : known?.asks ?? fallback,
    replies: known?.replies ?? 0 };
}

// Keep the unread, direct reply and question destinations independent.
export function paintRailPip(host, item) {
  const doc = host.ownerDocument, pip = doc.createElement('span');
  pip.className = 'rail-pip';
  pip.setAttribute('aria-hidden', 'true');
  host.append(pip);
  if (hasUnread(item)) {
    pip.dataset.lands = 'unread';
    const words = doc.createElement('span');
    words.className = 'sr-only';
    words.textContent = `, ${item.unread} unread` + (item.addressed ? `, ${item.addressed} sent to you by name` : '');
    host.append(words);
  }
}

export function paintRailMarks(host, item, badges = railBadges(item), waiting = false) {
  const { asks, replies } = badges;
  if (asks || replies || hasUnread(item)) paintRailPip(host, item);
  if (hasUnread(item) && host.tagName === 'A') {
    const keys = host.ownerDocument.createElement('span');
    keys.className = 'sr-only';
    keys.textContent = asks || waiting ? '. Return shows what is waiting on you' : '. Return shows the oldest unread message';
    host.append(keys);
  }
  if (!asks && !replies) return;
  const badge = host.ownerDocument.createElement('span');
  badge.className = asks ? 'rail-need' : 'rail-reply';
  if (asks) paintAskBadge(badge, asks);
  else badge.textContent = String(replies);
  badge.setAttribute('role', 'img');
  const questions = asks && badge.getAttribute('title');
  const detail = item.wait_counts?.to_accept && waitTotal(item.wait_counts) === asks && waitWords(item.wait_counts);
  const replyWords = replies && `${replies} ${replies === 1 ? 'reply' : 'replies'} to you`;
  badge.setAttribute('aria-label', [questions, detail, replyWords].filter(Boolean).join(' · '));
  if (asks && waiting) badge.dataset.lands = 'waiting';
  else if (!asks && badges.oldest_reply_id) {
    badge.dataset.lands = 'reply';
    badge.title = 'Show the oldest unread reply to you';
  }
  host.append(badge);
}

export function paintMarks(host, item, reader, nameOf, showWaitBadge = false) {
  const count = paintUnread(host, item);
  if (count) {
    count.dataset.lands = 'unread';
    const keys = document.createElement('span'); keys.className = 'sr-only';
    keys.textContent = '. Return shows the oldest unread message'; host.append(keys);
  }
  paintState(host, item, reader, nameOf, showWaitBadge);
  paintWork(host, item, reader, nameOf);
  return count;
}
// The count, or null when nothing waits unread.
export function paintUnread(host, item) {
  if (!(Number.isSafeInteger(item.unread) && item.unread > 0)) return null;
  const addressed = Number.isSafeInteger(item.addressed) && item.addressed > 0 ? item.addressed : 0;
  return paintCount(host, item.unread, addressed ? 'unread-count addressed' : 'unread-count',
    `, ${item.unread} unread` + (addressed ? `, ${addressed} sent to you by name` : ''));
}
// The revisions of a Notebook page since the reader last read it: 0 for a
// page they have not read, or have read as it now stands.
export function changedSince(item) {
  return Number.isSafeInteger(item.read_revision) && item.read_revision > 0 && Number.isSafeInteger(item.revision) &&
    item.revision > item.read_revision ? item.revision - item.read_revision : 0;
}
// A Notebook page read before and revised since wears the count of its new
// revisions as a topic wears its unread count, until the reader opens it; a
// draft page wears a light "draft" after it (docs/notebook-pages.md, "A draft page").
export const DRAFT_TIP = 'A draft: agents do not read this page until the mark is cleared';
export function paintChanged(host, item) {
  const since = changedSince(item);
  if (since) paintCount(host, since, 'unread-count changed', `, changed since you read it, ${since} new revision${since === 1 ? '' : 's'}`);
  if (item.draft === true) {
    const mark = document.createElement('span');
    mark.className = 'draft-mark'; mark.textContent = 'draft';
    host.append(mark);
  }
}
function paintCount(host, count, className, said) {
  const badge = document.createElement('span'), spoken = document.createElement('span');
  badge.className = className;
  badge.textContent = String(count); badge.setAttribute('aria-hidden', 'true');
  spoken.className = 'sr-only';
  spoken.textContent = said;
  // The title's last character (a whole grapheme) and the count never part, so a title that
  // wraps keeps its count on its last line; the rest still wraps anywhere, so
  // a long unbroken ending cannot push the row wider.
  const title = host.lastChild, words = title?.nodeType === 3 ? title.data.trimEnd() : '';
  if (!words) { host.append(badge, spoken); return badge; }
  const last = Array.from(graphemes.segment(words)).at(-1).segment, together = document.createElement('span');
  together.className = 'together'; title.data = words.slice(0, words.length - last.length);
  together.append(last, badge, spoken); host.append(together);
  return badge;
}
