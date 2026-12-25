import { drawnText, literalWords, withoutInlineEmphasis } from './message-format.mjs';
import { railLink } from './rail-links.mjs';
import { readFailure } from './freshness.mjs';
import { goAheadFor } from './wheelhouse.mjs';
import { afterPaint } from './after-paint.mjs';
import { AGENT_PALETTE } from './author-colors.mjs';
import { glyph } from './glyphs.mjs';
import { arrange, routeHref, topicWikiTarget } from './topic-navigation.mjs';
import { choiceControls, noResponseChip, snoozeOwner } from './ask-choice-controls.mjs';
import { snoozeChip } from './ask-snooze.mjs';
import { coverAnswers } from './cover-answers.mjs';

export const personTarget = person => person.dm_topic_id
  ? { kind: 'topic', id: person.dm_topic_id } : { kind: 'person', id: person.id };
export const privatePartner = (topic, participants, reader) => topic.workspace_id === 'w-people'
  ? participants.find(p => p.actor_id !== reader)?.actor_id ?? null : null;
export const personBadge = person => ({ pip: person.new > 0, count: person.asks_waiting || 0 });
export function personInitials(person) {
  const names = person.name.trim().split(/\s+/);
  return person.initials || (Array.from(names[0])[0] + (names.length > 1 ? Array.from(names.at(-1))[0] : '')).toUpperCase();
}
const first = name => name.trim().split(/\s+/)[0];
const number = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
const clock = ms => ms ? new Date(ms).toLocaleTimeString('en-US', { hour:'numeric', minute:'2-digit' }) : '';
export function personDay(ms, now = new Date()) {
  if (!ms) return 'Earlier';
  const day = new Date(ms), yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (day.toDateString() === now.toDateString()) return 'Today';
  if (day.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return day.toLocaleDateString('en-GB', { weekday:'short', day:'numeric', month:'short' }).replace(',', '');
}
export function personAudience(row) {
  if (row.audience === 'reader') return 'to you';
  if (row.audience === 'everyone') return 'everyone';
  return 'to ' + (row.addressees.filter(p => p.name).map(p => first(p.name)).join(', ') || 'others');
}
export const personNudge = (row, id) => ({
  reply_to: row.message_id, body: 'A quick reminder about this question.', intent: 'tell', addressees: [id],
});

function node(doc, tag, cls, ...children) {
  const el = doc.createElement(tag);
  el.className = cls;
  if (tag === 'button') el.type = 'button';
  el.append(...children);
  return el;
}
function button(doc, cls, press, ...children) {
  const el = node(doc, 'button', cls, ...children);
  el.onclick = () => press(el);
  return el;
}

// Cursors are opaque. The server may stop at its scan limit before finding
// a visible row. Only a null cursor means we reached the end.
export class PersonReads {
  constructor(id, read) {
    this.id = id;
    this.read = read;
    this.pages = new Map();
    this.requests = new Map();
    this.depth = new Map();
  }
  forget(part) {
    this.requests.delete(part);
    this.depth.delete(part);
    this.pages.delete(part);
  }
  async load(part, more = false, request = {}) {
    // A click on Older must not cancel an access check or reuse the old
    // cursor. Wait for that check, unless the tab or request was replaced.
    const active = this.requests.get(part);
    if (more && active?.pending) {
      try { await active.pending; } catch { return; } // The original caller reports the failure.
      if (this.requests.get(part) !== active) return;
    }
    const before = this.pages.get(part);
    if (more && before?.next_cursor == null) return;
    this.requests.set(part, request);
    request.pending = this.fetchPages(part, more, before, request);
    try { return await request.pending; }
    finally { request.pending = null; }
  }
  async fetchPages(part, more, before, request) {
    const shared = part === 'person_shared';
    const args = { person_id: this.id, ...(!shared && { part }), ...(more && { cursor: before.next_cursor }) };
    // Recheck each visible page. An unchanged first page says nothing
    // about access to older rows, including an Ask with an open reply.
    const depth = this.depth.get(part) ?? 1;
    let page = more ? before : null;
    let count = more ? depth : 0;
    do {
      let answer;
      try { answer = await this.read(shared ? part : 'person', { ...args }, { retryBusy: false }); }
      catch (error) {
        if (this.requests.get(part) !== request) return;
        throw error;
      }
      if (this.requests.get(part) !== request) return;
      if (answer.person_id !== this.id || (!shared && (answer.part !== part || !Array.isArray(answer.items))))
        throw Error('Could not confirm this person.');
      page = page ? { ...answer, items: page.items.concat(answer.items) } : answer;
      ++count;
      if (more || shared || page.next_cursor == null || count >= depth) break;
      args.cursor = page.next_cursor;
    } while (true);
    this.depth.set(part, count);
    // The Waiting list doesn't include edits below the excerpt. Give open
    // disclosures a chance to recheck the source even on an identical page.
    if (!more && before && JSON.stringify(before) === JSON.stringify(page))
      page = part === 'waiting_on_me' ? before : undefined;
    else this.pages.set(part, page);
    // Publish the confirmed rows before resolving pending. A queued Older
    // can then take the cursor without separating the cache from the DOM.
    request.confirm?.(page, before);
    return page;
  }
}

// Retained by the outline. Never include a reader's people in its local snapshot.
export class PeopleRail {
  constructor(outline) {
    this.outline = outline;
    this.doc = outline.doc;
    this.buttons = new Map();
    this.items = [];
    this.dmWaiting = 0;
    this.wide = node(this.doc, 'section', 'people-wide');
    this.wide.hidden = true;
    this.column = node(this.doc, 'section', 'person-column');
    this.column.hidden = true;
  }
  clear() {
    this.cancel?.();
    this.cancel = null;
    this.job = null;
    this.items = [];
    this.dmWaiting = 0;
    this.buttons.clear();
    this.wide.replaceChildren();
    this.wide.hidden = this.column.hidden = true;
    this.column.replaceChildren();
  }
  refresh(handles) {
    if (handles.bootstrap.actor_kind !== 'human' || this.job?.handles === handles && this.cancel) return;
    this.cancel?.();
    const job = this.job = { handles };
    const current = () => this.job === job && this.outline.handles === handles &&
      !this.outline.sessionFenced?.() && handles.current?.() !== false;
    this.cancel = afterPaint(this.doc.defaultView, () => {
      this.cancel = null;
      if (!current()) return;
      const page = handles.personPage;
      page?.beginRead('profile');
      const people = page ? page.read('people', {}, { retryBusy: false }) : handles.view('people', {}, 'background');
      people.then(answer => {
        if (!current() || answer.instance_id !== handles.bootstrap.instance_id) return;
        this.items = answer.items;
        // People badges also include shared questions, already counted by
        // outcomes. Ask once for the private total, even if the directory
        // reached its 50-person cap and the author might be off the page.
        if (answer.next_cursor != null || this.items.length >= 50 ||
            this.items.some(person => person.dm_topic_id && person.asks_waiting))
          this.refreshPrivateWaiting(handles, current);
        else this.dmWaiting = 0;
        page?.update(this.items.find(p => p.id === page.id));
        this.outline.paint();
      }, error => {
        if (!current()) return;
        if (page && !hardStop(error)) {
          page.failedRead('profile', () => { if (current()) this.refresh(handles); });
          return;
        }
        this.items = [];
        this.dmWaiting = 0;
        handles.personPage?.unavailable();
        this.outline.paint();
      });
    });
  }
  async refreshPrivateWaiting(handles, current) {
    let answer;
    try { answer = await handles.view('for_you', { workspace_id:'w-people' }, 'background', current); }
    catch { return; } // Keep the last total until the next background refresh.
    if (!current() || answer.instance_id !== handles.bootstrap.instance_id ||
        !Number.isSafeInteger(answer.count) || answer.count < 0) return;
    const crossedZero = Boolean(this.dmWaiting) !== Boolean(answer.count);
    this.dmWaiting = answer.count;
    // With no listed outcomes the last private question also controls the
    // empty message. Reconcile it even if the filter was already pressed.
    if (crossedZero && this.outline.filter === 'waiting' && !this.outline.outcomes.size)
      this.outline.paint();
    else this.outline.paintWaitingCount();
  }
  personButton(person, strip) {
    const doc = this.doc, key = (strip ? 'tile:' : 'row:') + person.id;
    let el = this.buttons.get(key);
    if (!el) {
      el = button(doc, strip ? 'ol-tile person-tile' : 'person-row', () => {
        if (this.outline.sessionFenced?.()) return;
        strip?.hideTip();
        const page = this.outline.handles?.personPage;
        if (page?.id === el.person.id) page.show('messages', true);
        else this.outline.open(personTarget(el.person), el.person.name);
      }, node(doc, 'span', 'person-face'), node(doc, 'b', 'person-count'));
      if (!strip) el.firstChild.after(node(doc, 'span', 'person-name'));
      el.dataset.personId = person.id;
      if (strip) {
        el.onmouseenter = el.onfocus = () => strip.showTip(el);
        el.onmouseleave = el.onblur = () => strip.hideTip();
      }
      this.buttons.set(key, el);
    }
    el.person = person;
    railLink(el, routeHref(personTarget(person)));
    const { pip, count } = personBadge(person);
    el.firstChild.textContent = personInitials(person);
    el.firstChild.className = 'person-face' + (AGENT_PALETTE.includes(person.color) ? ' agent-' + person.color : '');
    if (!strip) el.children[1].textContent = person.name;
    el.lastChild.hidden = !count;
    el.lastChild.textContent = String(count);
    el.dataset.tip = person.name;
    el.dataset.dimmed = String(this.outline.filter === 'waiting' && !count);
    el.setAttribute('aria-label', [person.name, ...(pip ? [person.new + ' new'] : []), ...(count ? [count + ' waiting on you'] : [])].join(', '));
    if (this.outline.handles?.personPage?.id === person.id) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
    el.toggleAttribute('data-person-new', pip);
    return el;
  }
  tiles(strip) {
    if (this.strip !== strip) {
      this.buttons.clear();
      this.strip = strip;
    }
    const tiles = this.items.map(person => this.personButton(person, strip));
    tiles.at(-1)?.setAttribute('data-last-person', '');
    for (const tile of tiles.slice(0, -1)) tile.removeAttribute('data-last-person');
    return tiles;
  }
  paint() {
    const { single, handles, host } = this.outline;
    const page = handles?.personPage;
    host.toggleAttribute('data-person', Boolean(page));
    this.wide.hidden = Boolean(single) || !this.items.length;
    if (!this.wide.hidden) {
      this.heading ??= node(this.doc, 'div', 'rail-heading ol-heading', node(this.doc, 'h2', '', 'People'));
      arrange(this.wide, [this.heading, ...this.items.map(p => this.personButton(p))], this.doc.activeElement);
    }
    this.column.hidden = !page || !single;
    if (page && single) {
      if (this.column.previousElementSibling !== single.strip) single.strip.after(this.column);
      page.attachColumn(this.column);
    }
    else this.column.replaceChildren();
  }
}

const tabs = { messages:'conversation', activity:'activity', waiting:'agents', shared:'knowledge' };
const titleCase = text => text[0].toUpperCase() + text.slice(1);
const place = row => row.is_dm ? 'Messages' : row.workspace_title + ' › ' + row.topic_title;
const destination = row => ({ kind:'topic', id:row.topic_id, message:row.message_id });
const waitingCards = new WeakMap();
const activeReply = '.person-reply[data-card-reply],.person-reply[data-opening]';
const parts = { messages:[], activity:['activity'], waiting:['waiting_on_me','waiting_on_them'], shared:['person_shared'] };

const hardStop = error => ['forbidden','authority','reconnect'].includes(readFailure(error).kind);
const retryDelays = [400, 1200, 3000];
const sectionNames = { profile: 'this person', tells: 'tells', person_shared: 'shared items',
  activity: 'activity', waiting_on_me: 'waiting on you', waiting_on_them: 'waiting on them' };

export class PersonPage {
  constructor(options) {
    Object.assign(this, options);
    const { doc, id } = options;
    this.reads = new PersonReads(id, this.read);
    this.attempts = new Map();
    this.stopRecovery = this.live?.listen(event => {
      if (event.state === 'live' && !event.initial) this.retryReads();
    });
    this.tab = 'messages';
    this.tells = node(doc, 'section', 'person-tells');
    this.chip = button(doc, 'chip person-message', el => this.message(el), glyph('pencil', doc, 14), node(doc,'span',''));
    this.chip.disabled = true;
    const title = doc.getElementById('topic-title');
    title.closest('.topic-title-area').after(this.chip);
    this.eyebrow = button(doc, 'person-eyebrow', () => this.people(), 'People');
    doc.getElementById('workspace-name').after(this.eyebrow);
    const header = title.closest('.topic-header');
    this.tabs = node(doc, 'div', 'topic-header-tabs');
    this.tabs.setAttribute('role','tablist');
    this.tabs.setAttribute('aria-label', 'Person view');
    for (const [tab, icon] of Object.entries(tabs)) {
      const tabButton = button(doc, 'topic-header-tab', () => this.show(tab), glyph(icon, doc, 16), titleCase(tab));
      tabButton.dataset.tab = tab;
      tabButton.setAttribute('role','tab');
      tabButton.id = 'person-' + tab;
      tabButton.setAttribute('aria-controls', tab === 'messages' && this.dm ? 'messages' : 'person-content');
      if (tab === 'waiting') {
        this.badge = node(doc, 'span', 'person-count');
        this.badge.hidden = true;
        tabButton.append(this.badge);
      }
      this.tabs.append(tabButton);
    }
    this.tabs.onkeydown = event => {
      const keys = ['ArrowLeft','ArrowRight','Home','End'];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      const buttons = [...this.tabs.children], start = buttons.indexOf(event.target);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : (start + buttons.length + (event.key === 'ArrowRight' ? 1 : -1)) % buttons.length;
      buttons[next].focus();
      buttons[next].click();
    };
    this.wait = button(doc, 'topic-header-wait', () => this.show('waiting', true),
      node(doc, 'span', 'topic-header-wait-mark', '?'), node(doc,'span',''));
    this.wait.hidden = true;
    this.bar = node(doc,'div','topic-header-bar person-bar',this.tabs,this.wait);
    this.phoneWait = button(doc, 'topic-header-wait person-phone-wait', () => this.show('waiting',true),
      node(doc, 'span', 'topic-header-wait-mark', '?'), node(doc,'span',''));
    this.phoneWait.hidden = true;
    this.eyebrow.after(this.phoneWait);
    this.panel = node(doc,'section','person-content');
    this.panel.id = 'person-content';
    this.panel.setAttribute('role','tabpanel');
    this.notice = node(doc, 'div', 'notice person-notice');
    this.notice.setAttribute('role', 'status');
    this.notice.hidden = true;
    this.waitingPanel = node(doc,'section','person-content');
    this.waitingPanel.id = 'person-waiting-panel';
    this.waitingPanel.setAttribute('role','tabpanel');
    this.waitingPanel.setAttribute('aria-labelledby','person-waiting');
    this.tabs.querySelector('[data-tab=waiting]').setAttribute('aria-controls', this.waitingPanel.id);
    header.after(this.bar, this.notice, this.panel, this.waitingPanel);
    doc.body.dataset.personPage = '';
    this.show('messages');
  }
  dispose() {
    this.dead = true;
    this.stopRecovery?.();
    this.cancelReads();
    this.checkConfirmation?.();
    delete this.doc.body.dataset.personPage;
    delete this.doc.body.dataset.personTab;
    this.tells.remove();
    this.column?.replaceChildren();
  }
  say(words) {
    this.notice.textContent = words;
    this.notice.hidden = !words;
  }
  unavailable() {
    this.cancelReads();
    this.person = null;
    this.chip.disabled = true;
    this.reads = new PersonReads(this.id, this.read);
    this.checkConfirmation?.();
    this.panel.replaceChildren();
    this.waitingPanel.replaceChildren();
    this.tells.replaceChildren();
    this.column?.replaceChildren();
    this.say('Could not load this person. ');
    this.notice.append(button(this.doc, 'chip', () => this.refresh(), 'Try again'));
  }
  update(person) {
    if (this.dead || !this.current()) return;
    this.clearFailure('profile');
    if (!person) return this.unavailable();
    if (!this.dm && person.dm_topic_id && this.tab === 'messages' &&
        !this.waitingPanel.querySelector(activeReply) && !this.attempts.has('dm')) {
      this.open(personTarget(person), person.name);
      return;
    }
    const changed = this.person?.name !== person.name;
    this.person = person;
    this.name = first(person.name);
    if (changed && this.dm) this.nameChanged?.(this.name);
    this.chip.disabled = false;
    this.chip.lastChild.textContent = 'Message ' + this.name;
    this.chip.setAttribute('aria-label', 'Message ' + person.name);
    if (!this.dm) this.doc.getElementById('topic-title').textContent = person.name;
    this.badge.textContent = person.asks_waiting;
    this.wait.lastChild.textContent = person.asks_waiting + ' for you';
    this.phoneWait.lastChild.textContent = this.wait.lastChild.textContent;
    this.phoneWait.hidden = this.wait.hidden = this.badge.hidden = !person.asks_waiting;
    this.drawColumn();
    if (changed) { this.say(''); this.render(); }
    const needed = new Set(['person_shared','tells', ...parts[this.tab]]);
    if (this.waitingPanel.querySelector(activeReply)) needed.add('waiting_on_me');
    for (const part of ['activity', ...parts.waiting]) {
      if (!needed.has(part)) {
        this.clearFailure(part);
        this.reads.forget(part);
      }
    }
    if (this.tab !== 'waiting') {
      if (needed.has('waiting_on_me')) this.waitingPanel.querySelector('.outgoing')?.remove();
      else this.waitingPanel.replaceChildren();
    } else this.panel.replaceChildren();
    for (const part of needed) this.load(part);
  }
  // A warning belongs to this Person page, but each section owns its
  // timer and Retry action. A sibling's success cannot dismiss either.
  beginRead(part) {
    const failure = this.failures?.get(part);
    if (!failure) return;
    clearTimeout(failure.timer);
    failure.retry = null;
    if (failure.button) failure.button.disabled = true;
  }
  clearFailure(part) {
    const failure = this.failures?.get(part);
    if (!failure) return;
    this.beginRead(part);
    failure.line?.remove();
    this.failures.delete(part);
    if (!this.failures.size) this.connection?.warning(this, null);
  }
  cancelReads() {
    this.reads.requests.clear();
    for (const part of this.failures?.keys() ?? []) this.clearFailure(part);
  }
  retryReads() {
    for (const failure of this.failures?.values() ?? []) failure.retry?.();
  }
  failedRead(part, retry) {
    if (this.dead || !this.current()) return;
    this.failures ??= new Map();
    const failure = this.failures.get(part) ?? { attempts: 0 };
    this.failures.set(part, failure);
    this.connection?.readWarning(this, 'person', () => this.retryReads());
    const run = failure.retry = () => {
      if (this.dead || !this.current() || failure.retry !== run) return;
      this.beginRead(part);
      return retry();
    };
    if (failure.button) failure.button.disabled = false;
    const delay = retryDelays[failure.attempts];
    if (delay !== undefined) {
      // Only spend a retry when its timer runs. Background refreshes
      // during a brief interruption must not exhaust the budget.
      failure.timer = setTimeout(() => {
        if (failure.retry !== run) return;
        ++failure.attempts;
        run();
      }, delay);
    } else if (!failure.line && (part === 'profile' ? !this.person : !this.reads.pages.has(part))) {
      failure.button = button(this.doc, 'person-link', () => failure.retry?.(), 'Retry');
      failure.line = node(this.doc, 'div', 'person-retry', 'Could not load ' + sectionNames[part] + ' · ', failure.button);
      failure.line.setAttribute('role', 'status');
      if (part === 'profile') this.bar.after(failure.line);
      else if (part === 'tells') this.tells.append(failure.line);
      else if (parts.waiting.includes(part)) this.renderWaiting();
      else if (parts[this.tab].includes(part)) this.panel.append(failure.line);
    }
  }
  async load(part, more = false) {
    const reads = this.reads, request = {};
    const current = () => !this.dead && this.current() && this.reads === reads && reads.requests.get(part) === request;
    this.beginRead(part);
    let confirmed = false;
    request.confirm = (page, before) => {
      confirmed = true;
      if (current()) this.confirmRead(part, page, before);
    };
    try { await reads.load(part, more, request); }
    catch (error) {
      if (confirmed) throw error; // Rendering errors are not read failures.
      if (!current()) return;
      if (hardStop(error)) return this.unavailable();
      return this.failedRead(part, () => this.load(part, more));
    }
  }
  confirmRead(part, page, before) {
    // Even unchanged rows confirm recovery. Superseded reads never commit.
    this.clearFailure(part);
    if (!page) return;
    if (part === 'waiting_on_me' && page === before) {
      for (const entry of this.waitingPanel.querySelectorAll('.wh-wait')) waitingCards.get(entry)?.recheck();
      return;
    }
    if (part === 'tells') this.renderTells();
    else {
      if (part === 'person_shared') this.drawColumn();
      if (parts.waiting.includes(part)) this.renderWaiting();
      else if (part === 'person_shared' || parts[this.tab].includes(part)) this.render();
    }
  }
  async act(key, command, target, args) {
    let request = this.attempts.get(key);
    if (request?.busy) return;
    if (!request) {
      request = { operation: this.doc.defaultView.crypto.randomUUID(), command, target, args };
      this.attempts.set(key, request);
    }
    request.busy = true;
    try {
      const receipt = await this.send(request.command, request.target, request.args, {}, request.operation);
      if (receipt.operation_id !== request.operation || receipt.kind !== request.command ||
          receipt.instance_id !== this.instanceId) throw Error('Unconfirmed receipt');
      if (receipt.recorded === true) this.attempts.delete(key);
      if (!this.current()) return;
      if (receipt.status === 'committed' && receipt.recorded === true) return receipt.result;
      this.say(receipt.error?.message || 'Could not confirm the action. Try again.');
    } catch {
      if (this.current()) this.say('Could not confirm the action. Try again.');
    } finally { request.busy = false; }
  }
  async message(opener) {
    if (!this.person || !this.current()) return;
    const result = await this.act('dm', 'dm.open', {}, { person_id:this.id });
    if (!result?.topic_id || !this.current() || !this.person) return;
    if (this.dm && result.topic_id !== this.dm) return this.say('Could not confirm the private topic.');
    if (this.dm) this.show('messages');
    this.write(result.topic_id, this.person, opener);
  }
  show(tab, land = false) {
    if (tab === 'messages' && !this.dm && this.person?.dm_topic_id)
      return this.open(personTarget(this.person), this.person.name);
    if (this.dm && tab === 'messages' && this.tab !== tab) this.messagesShown?.();
    if (this.tab !== tab) {
      for (const part of parts[this.tab]) {
        if (part === 'waiting_on_me' && this.waitingPanel.querySelector(activeReply)) continue;
        this.reads.requests.delete(part);
        this.clearFailure(part);
      }
    }
    this.tab = tab;
    this.doc.body.dataset.personTab = tab;
    for (const el of this.tabs.children) {
      const active = tab === el.dataset.tab;
      el.setAttribute('aria-selected', String(active));
      el.tabIndex = active ? 0 : -1;
    }
    this.panel.hidden = tab === 'waiting';
    this.waitingPanel.hidden = tab !== 'waiting';
    this.panel.setAttribute('aria-labelledby','person-' + tab);
    if (land) this.land();
    if (this.person) {
      this.render();
      for (const part of parts[tab]) if (!this.reads.pages.has(part)) this.load(part);
    }
  }
  attachColumn(host) {
    if (this.column === host && host.firstChild) return;
    this.column = host;
    this.drawColumn();
  }
  drawColumn() {
    const { doc, column, person } = this;
    if (!column || !person) return;
    const topics = this.reads.pages.get('person_shared')?.topics ?? [];
    const dm = this.counts();
    const signature = JSON.stringify([person.name, person.dm_topic_id, person.asks_waiting, dm, topics]);
    if (this.columnKey === signature && column.firstChild) return;
    this.columnKey = signature;
    const light = node(doc, 'span', 'outcome-light');
    if (person.asks_waiting) light.dataset.light = 'waiting';
    const pencil = button(doc,'person-pencil', el => this.message(el),glyph('pencil',doc,15));
    pencil.setAttribute('aria-label','Message ' + person.name);
    const heading = node(doc,'div','person-column-head',light,node(doc,'strong','',person.name),pencil);
    const row = (data, label, target, press) => {
      const item = button(doc,'nav-item person-topic',press,node(doc,'span','',label));
      railLink(item, routeHref(target));
      if (data.workspace_title) item.append(node(doc,'small','',data.workspace_title));
      if (data.unread) item.append(node(doc,'span','person-new-count',String(data.unread)));
      const waiting = data.wait_counts?.questions ?? data.needs_you;
      if (waiting) {
        item.dataset.waiting = '';
        item.append(node(doc,'span','person-row-wait',waiting + ' ?'));
      }
      return item;
    };
    const messages = row(dm, 'Messages', personTarget(person), () => this.show('messages', true));
    messages.setAttribute('aria-current', 'page');
    column.replaceChildren(heading, messages, node(doc, 'h3', 'wh-label', 'Shared with ' + this.name),
      ...topics.map(t => row(t, t.title, { kind:'topic', id:t.id }, () => this.open({ kind:'topic', id:t.id },t.title))));
  }
  more(part, label) {
    const page = this.reads.pages.get(part);
    if (page?.next_cursor == null) return [];
    return [button(this.doc, 'wh-more', async el => {
      el.disabled = true;
      try { await this.load(part, true); } finally { el.disabled = false; }
    }, label + ' ›')];
  }
  summary(shared) {
    const { doc, name } = this, activity = this.tab === 'activity';
    const head = node(doc,'div','wh-first person-summary', node(doc,'strong','',activity ? 'Everything ' + name + ' posts' : 'Private'),
      activity ? ' in topics you share · @everyone included · newest first' : ' · only you and ' + name + ' read this');
    if (shared) {
      const { topics, outcomes } = shared.totals;
      head.append(' · ', button(doc,'person-link', () => this.show('shared'),
        activity ? number(topics,'topic') + ' · ' + number(outcomes,'outcome') + ' ›' : number(topics,'shared topic') + ' ›'));
    }
    return head;
  }
  render() {
    const { panel, doc, tab } = this, pages = this.reads.pages, shared = pages.get('person_shared');
    if (tab === 'messages') {
      panel.replaceChildren(this.summary(shared));
      if (!this.dm) panel.append(node(doc,'p','muted','No messages yet.'));
    } else if (tab === 'activity') this.renderActivity(pages.get(tab), shared);
    else if (tab === 'shared') this.renderShared(shared);
    else this.renderWaiting();
    if (tab === 'shared' || tab === 'activity') {
      const line = this.failures?.get(parts[tab][0])?.line;
      if (line) panel.append(line);
    }
  }
  renderWaiting() {
    this.checkConfirmation?.();
    const { waitingPanel, reads } = this;
    const sections = parts.waiting.map((part,index) =>
      this.waiting(part, reads.pages.get(part), waitingPanel.children[index]));
    arrange(waitingPanel, sections);
  }
  renderActivity(page, shared) {
    const { doc, panel } = this;
    panel.replaceChildren(this.summary(shared));
    if (!page) return;
    const groups = new Map();
    for (const row of page.items) {
      if (row.is_dm) continue;
      const day = personDay(row.sent_ms);
      if (!groups.has(day)) groups.set(day, []);
      groups.get(day).push(row);
    }
    for (const [day, rows] of groups) {
      panel.append(node(doc,'h4','wh-label person-heading',day + ' · ' + rows.length));
      for (const row of rows) {
        const audience = node(doc,'span','topic-state' + (row.audience === 'reader' ? ' mine' : ''), personAudience(row));
        const message = node(doc,'span','person-excerpt');
        const lead = row.excerpt.match(/^@\S+/u)?.[0];
        if (lead) message.append(node(doc,'strong','',lead));
        message.append(row.excerpt.slice(lead?.length ?? 0) || (lead ? '' : row.dossier_title));
        const entry = button(doc,'person-activity', () => this.open(destination(row),row.topic_title),
          this.dot(row), node(doc,'time','',clock(row.sent_ms)),message,
          node(doc,'span','person-place','in ',node(doc,'span','person-link',place(row))),audience);
        panel.append(entry);
      }
    }
    if (!groups.size && page.next_cursor == null) panel.append(node(doc,'p','muted','No activity yet.'));
    panel.append(...this.more('activity','Older activity'));
  }
  dot(row) {
    const dot = node(this.doc,'span','open-dossier-unread');
    if (!row.read) { dot.dataset.signal = 'new'; dot.setAttribute('aria-label','New'); }
    return dot;
  }
  renderTells() {
    const { doc, tells } = this, page = this.reads.pages.get('tells');
    const title = node(doc,'h3','wh-label person-heading','From ' + this.name, node(doc,'span','',String(page.items.length)));
    tells.replaceChildren(title);
    for (const row of page.items) {
      const words = row.excerpt.split('\n')[0] || row.dossier_title;
      const detail = (row.is_dm ? 'Messages' : row.topic_title + ' · ' + row.workspace_title) + ' · ' + clock(row.sent_ms);
      const entry = button(doc,'open-dossier-row person-tell', () => this.open(destination(row), row.topic_title),
        glyph('dossier-open',doc,14), node(doc,'span','',node(doc,'span','',words),node(doc,'small','',detail)),this.dot(row));
      if (!row.read) entry.dataset.signal = 'new';
      tells.append(entry);
    }
    if (!page.items.length && page.next_cursor == null) tells.append(node(doc,'p','muted','No messages yet.'));
    tells.append(...this.more('tells','Older messages'));
  }
  replyQuestion(messageId, topicId) {
    return this.reads.pages.get('waiting_on_me')?.items.find(row =>
      row.message_id === messageId && row.topic_id === topicId);
  }
  async confirmReply(messageId, topicId, dialog, confirm) {
    const original = this.replyQuestion(messageId, topicId);
    if (!original) return confirm();
    // A close event can already be queued when Waiting refreshes. Invalidate
    // its result too, even if the author later restores the original words.
    let invalid = false;
    const check = () => {
      const row = this.replyQuestion(messageId, topicId);
      if (!invalid && !this.dead && row && row.excerpt === original.excerpt &&
          row.topic_title === original.topic_title && row.dossier_title === original.dossier_title) return true;
      invalid = true;
      if (dialog.open) dialog.close('cancel');
      return false;
    };
    this.checkConfirmation = check;
    try { return await confirm() && check(); }
    finally { if (this.checkConfirmation === check) this.checkConfirmation = null; }
  }
  waiting(part, page, previous) {
    const { doc, viewer, name } = this, incoming = part === 'waiting_on_me';
    const section = previous ?? node(doc, 'section', 'wheelhouse wh-topic person-waiting');
    const heading = 'Waiting on ' + (incoming ? 'you' : name);
    const children = [node(doc,'h3','wh-status', heading + (page ? ' · ' + page.total : ''))];
    const line = this.failures?.get(part)?.line;
    if (line) children.push(line);
    if (!incoming) section.classList.add('outgoing');
    // Only keep the registered composer if its Ask is still in the reader's
    // projection. Do not let one open editor freeze updates to the other rows.
    const writing = new Map([...section.querySelectorAll(activeReply)].map(host => {
      const entry = host.closest('.wh-wait');
      return [entry.dataset.ask, entry];
    }));
    for (const row of page?.items ?? []) {
      const prior = writing.get(row.message_id);
      const kept = prior?.dataset.topic === row.topic_id ? prior : null;
      const card = waitingCards.get(kept);
      if (card && card.row === row && card.author === this.person.name) {
        children.push(kept);
        continue;
      }
      const entry = kept ?? node(doc,'div','wh-wait');
      entry.dataset.ask = row.message_id;
      entry.dataset.topic = row.topic_id;
      const link = () => this.open(destination(row),row.topic_title);
      const detail = node(doc,'div','wh-detail',incoming ? this.person.name : 'You asked ' + name, ' · ',
        clock(row.sent_ms),' · in ',button(doc,'person-link',link,place(row)));
      const actions = node(doc,'div','wh-actions');
      const replyHost = kept?.querySelector('.person-reply') ?? node(doc,'div','person-reply');
      const prompt = node(doc,'div','wh-question');
      const choice = row.question?.choice_rows?.find(c => c.actor_id === (incoming ? viewer : this.id) && c.ask_id === row.message_id);
      // Person excerpts normally omit Markdown. Restore code only when the
      // projected choice or the existing More read matches the visible line.
      const showPrompt = marked => {
        if (marked?.includes('`')) {
          const line = withoutInlineEmphasis(marked.split(/\r?\n/, 1)[0]);
          literalWords(prompt, line, row.revision, { doc, copyCode: true });
          if (prompt.textContent === row.excerpt) return;
        }
        literalWords(prompt, row.excerpt, row.revision, { doc, copyCode: true, partial: true, showFenceMarkers: false });
      };
      showPrompt(choice?.text);
      if (incoming) {
        // The composer can outlive a set of controls, including a pending
        // source or permission read. Each read belongs to its own controls.
        const current = () => this.current() && actions.isConnected;
        const ownsReply = () => this.current() && replyHost.isConnected;
        const reply = async opener => {
          replyHost.dataset.opening = '';
          try { await this.reply(row,replyHost,opener,ownsReply); }
          finally { delete replyHost.dataset.opening; }
        };
        const context = { viewer, current, topicId:row.topic_id, showReason:false, otherReply:(_, opener) => reply(opener),
          committing: () => () => this.refresh(), answering: () => () => this.refresh() };
        const controls = choice?.can_choose ? choiceControls(doc, { ...choice, can_close_stale:false }, context) : null;
        for (const option of controls?.querySelectorAll('button[data-option]') ?? [])
          option.toggleAttribute('data-default', option.dataset.option === choice.default);
        if (controls) actions.append(controls);
        if (!controls && row.go_ahead) {
          // The list excerpt alone is insufficient authority to answer a permission ask.
          this.read('topic_messages', { topic_id:row.topic_id, message_ids:[row.message_id] }).then(answer => {
            if (!current()) return;
            const item = answer.items.find(m => m.id === row.message_id && m.topic_id === row.topic_id);
            const grant = item && goAheadFor(item, item.stack_position?.cover?.waiting?.find(w =>
              w.ask_id === item.id && w.actor_id === viewer), viewer, row.excerpt);
            const answers = grant && coverAnswers(doc, grant, context);
            if (answers) actions.prepend(answers);
          }).catch(() => {}); // The source link remains available.
        }
        if (!controls?.querySelector('.ask-choice-other')) actions.append(button(doc,'wh-reply',reply,'Reply…'));
        const owner = row.question?.can_close_no_response && snoozeOwner();
        if (owner) actions.append(snoozeChip(doc, row.message_id, owner, current), noResponseChip(doc, {
          ask_id: row.message_id, actor_id: viewer, revision: row.revision, can_close_no_response: true,
          no_response_retracted_through: row.question.no_response_retracted_through,
        }, owner, current, entry, context.answering));
        const extra = node(doc,'div','wh-expanded');
        let generation = 0;
        const show = open => {
          extra.hidden = !open;
          more.textContent = open ? 'Less' : 'More';
          more.setAttribute('aria-expanded', String(open));
          if (!open) extra.replaceChildren();
        };
        const reveal = async () => {
          const request = ++generation;
          const live = () => current() && request === generation;
          more.disabled = true;
          try {
            const source = await this.read('source',{source_ref:{kind:'message', id:row.message_id}});
            if (!live()) return;
            if (source.topic_id !== row.topic_id || source.source_ref?.id !== row.message_id ||
                source.removal || source.withdrawal || source.withheld) throw Error();
            if (drawnText(extra.querySelector('.wh-explanation')) !== source.body) {
              showPrompt(source.body);
              const explanation = node(doc,'div','wh-explanation');
              literalWords(explanation, source.body, source.revision, { doc, copyCode: true, showFenceMarkers: false });
              extra.replaceChildren(explanation,button(doc,'person-link',link,'Open question ›'));
            }
            show(true);
          } catch {
            if (!live()) return;
            showPrompt(choice?.text);
            show(false);
            this.say('Could not open that question.');
          } finally { if (live()) more.disabled = false; }
        };
        const more = button(doc,'wh-disclosure',() => extra.hidden ? reveal() : show(false));
        show(false);
        actions.append(more);
        waitingCards.set(entry, {row, author:this.person.name, recheck:() => {
          if (!extra.hidden || more.disabled) return reveal();
        }});
        arrange(entry,[detail,prompt,actions,extra,replyHost],replyHost);
        const label = replyHost.querySelector('.reply-target');
        if (label) this.repaintReply(row, label);
      } else {
        const nudge = button(doc,'chip', async el => {
          el.disabled = true;
          const sent = await this.act(row.message_id,'message.post',{topic_id:row.topic_id},personNudge(row,this.id));
          if (sent?.message_id) this.say('Reminder sent.');
          el.disabled = false;
        },'Nudge ' + name);
        const withdraw = button(doc,'chip', async el => {
          el.disabled = true;
          if (await this.withdraw(row.message_id)) this.refresh();
          el.disabled = false;
        },'Withdraw');
        actions.append(nudge,withdraw);
        entry.append(detail,prompt,actions);
      }
      children.push(entry);
    }
    children.push(...this.more(part,'Older questions'));
    arrange(section,children,doc.activeElement?.closest?.('.wh-wait'));
    return section;
  }
  renderShared(data) {
    const { panel, doc, name } = this;
    panel.replaceChildren();
    if (!data) return;
    const { totals } = data;
    const counts = ['topics','outcomes','wikis'].filter(key => data[key].length)
      .map(key => number(totals[key],key.slice(0,-1)));
    panel.append(node(doc,'h3','wh-label person-heading',['Shared with ' + name, ...counts].join(' · ')));
    const group = (key, title, draw) => {
      const shelf = node(doc,'section','person-shelf person-' + key, node(doc,'h4','wh-label person-heading',title + ' · ' + totals[key]));
      shelf.append(node(doc,'div','knowledge-shelf',...data[key].map(draw)));
      return shelf;
    };
    const sharedRow = (open, icon, title, detail, { state, waiting, keeper } = {}) => {
      const label = node(doc,'span','person-shared-label',title);
      if (detail) label.append(node(doc,'small','',detail));
      const row = button(doc,'person-shared-row',open,icon,label);
      if (keeper) {
        const name = node(doc,'span','',first(keeper));
        name.title = keeper;
        name.setAttribute('aria-label',keeper);
        row.append(node(doc,'small','person-keeper',name,node(doc,'span','','keeps it')));
      } else if (state) row.append(node(doc,'small',waiting ? 'person-gold' : '',state));
      row.title = title;
      row.setAttribute('aria-label',title);
      const description = [detail,keeper ? keeper + ' keeps it' : state].filter(Boolean).join(', ');
      if (description) row.setAttribute('aria-description',description);
      return row;
    };
    if (data.topics.length) panel.append(group('topics','Topics', t => {
      const waits = t.wait_counts?.questions ?? t.needs_you;
      const state = waits ? waits + ' waiting on you' : t.unread ? t.unread + ' new' : '';
      return sharedRow(() => this.open({kind:'topic',id:t.id}, t.title),
        node(doc,'span','muted','#'),t.title,t.workspace_title,
        { state, waiting:waits, keeper:state ? null : t.keeper?.name });
    }));
    const shelves = [];
    if (data.outcomes.length) shelves.push(group('outcomes','Outcomes', w =>
      sharedRow(() => this.open({kind:'workspace',id:w.id},w.title),
        node(doc,'span','person-monogram',personInitials({name:w.title})),w.title)));
    if (data.wikis.length) shelves.push(group('wikis','Wikis', w =>
      sharedRow(() => this.open(topicWikiTarget(w.topic_id,w.id), w.name),glyph('knowledge',doc,22),w.name,
        [w.editor?.name,w.edited_ms && 'edited ' + personDay(w.edited_ms).toLowerCase()].filter(Boolean).join(' · '))));
    if (shelves.length === 2) panel.append(node(doc,'div','person-shelves',...shelves));
    else panel.append(...shelves);
    if (data.dossiers.length) panel.append(group('dossiers','Recent dossiers together', row =>
      sharedRow(() => this.open({kind:'topic',id:row.topic_id,message:row.id,land:'dossier'},row.topic_title),
        glyph('dossier-open',doc,16),row.title,place(row),{ state:clock(row.sent_ms) })));
  }
}
