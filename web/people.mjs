import { checkedView } from './freshness.mjs';
import { closeOnOutsidePress } from './dismiss.mjs';
import { appendOutside, outsideName } from './outside-agent.mjs';
import { actorChoice as distinctName, actorId, actorName, nameForId, opaquePersonId, paintActorChoice } from './actor-names.mjs';
import { glyph } from './glyphs.mjs';
import { mountToast } from './toast-tray.mjs';

// Who can be named. Two lists feed every input that names someone, as a
// datalist the browser offers while the person types: the instance's
// directory, for teams and participants, and those who can receive a message
// in the open topic, for the composer. Core decides what a name may do; these
// lists only save typing.

const PAGE = 100;

const folded = value => String(value ?? '').trim().toLowerCase();
export function markSeatEnded(node, ended, description = '') {
  if (ended) node.setAttribute('data-seat-ended', '');
  else if (node.hasAttribute?.('data-seat-ended')) node.removeAttribute('data-seat-ended');
  const words = ended ? 'Seat ended' : description;
  if (words) node.setAttribute('aria-description', words);
  else node.removeAttribute('aria-description');
}
// Every enabled person and agent, up to pages * PAGE of them; more says the
// directory went on past what was read.
export async function readDirectory(api, instanceId, { pages = 10, readClass = 'background' } = {}) {
  const items = [];
  let cursor = null;
  for (let n = 0; n < pages; n++) {
    const answer = checkedView(await api.view('actors', { limit: PAGE, ...(cursor === null ? {} : { cursor }) }, { readClass }), instanceId);
    for (const item of answer.items) items.push(item);
    cursor = answer.next_cursor;
    if (cursor === null) break;
  }
  return { items, more: cursor !== null };
}

// Every member of an outcome; the team limit keeps this to a few pages.
export async function readMembers(api, instanceId, workspaceId) {
  const items = [];
  let cursor = null;
  do {
    const answer = checkedView(await api.view('workspace_members', { workspace_id: workspaceId, limit: PAGE, ...(cursor === null ? {} : { cursor }) }, { readClass: 'background' }), instanceId);
    for (const item of answer.items) items.push(item);
    cursor = answer.next_cursor;
  } while (cursor !== null);
  return items;
}

// Native suggestions show their value in the field. Keep the selection's ID
// on the option and put only public names in a person's suggested value.
export function fillNames(list, people, choiceName = distinctName) {
  const seen = new Set(), options = [];
  for (const person of people) {
    if (seen.has(person.id)) continue;
    seen.add(person.id);
    const option = document.createElement('option');
    option.value = choiceName(person, people);
    option.dataset.actorId = person.id;
    option.dataset.personName = actorName(person);
    if (person.outside === true) option.label = outsideName(actorName(person), person);
    else if (person.kind) option.label = person.kind;
    options.push(option);
  }
  list.replaceChildren(...options);
}

const nameSelections = new WeakMap();

// The text field keeps a public label. Bind it to the offered person while
// it is being edited, before a live roster read can paint a new set of names.
export function bindNameField(field) {
  field.addEventListener('input', () => {
    const words = field.value.trim().replace(/^@/, '');
    const id = nameOption(field, words);
    const offered = Array.from(field.list?.options ?? []).some(option => option.dataset.actorId === id);
    restoreNameSelection(field, offered ? { words, id } : null);
  });
}

export const nameSelection = field => nameSelections.get(field) ?? null;

export function restoreNameSelection(field, selection) {
  if (selection) nameSelections.set(field, selection);
  else nameSelections.delete(field);
}

export function nameEntered(field, words) {
  const id = nameOption(field, words);
  const selection = nameSelections.get(field);
  return selection && selection.words === words && selection.id !== id ? null : id;
}

function nameOption(field, words) {
  const options = Array.from(field.list?.options ?? []);
  const exactId = options.find(option => option.dataset.actorId === words);
  if (exactId) return words;
  const match = options.filter(option => folded(option.value) === folded(words));
  if (match.length > 1 || !match.length && options.some(option =>
    option.dataset.personName && folded(option.dataset.personName) === folded(words))) return null;
  return match[0]?.dataset.actorId ?? words;
}

export function nameOnList(field, id) {
  return Array.from(field.list?.options ?? []).find(option => option.dataset.actorId === id)?.value ?? nameForId(id);
}

const element = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children); return node;
};

function reachTip(answer, label) {
  if (answer.disabled) return `${label} is switched off, so a message to them is refused.`;
  return `A message to ${label} is refused until they are in this topic.`;
}

export function visitingAddressTip(name, answer, nameOf = nameForId) {
  return answer?.visiting === true ? `${nameOf(name)} gets this message and answers here.` : '';
}

export const followTopicLabel = name => `Have ${name} follow this topic`;
export const followTopicDescription = 'It reads every message here, which uses more of its allowance.';

// A recipient who cannot see the topic would make the whole send refused.
// reach(name) answers { reachable, add }: the chip says when they are not in
// the topic, and add, given to a reader who may change its participants,
// offers to make them one, which also sends them every later message. answer
// is reach(name), when the caller has already asked.
export function markReach(chip, name, reach, answer = reach?.(name), nameOf = nameForId) {
  if (!answer) return;
  if (answer.reachable) return;
  chip.setAttribute('aria-description', reachTip(answer, nameOf(name)));
  chip.classList.add('unreachable');
  if (answer.disabled) {
    chip.append(element('span', { className: 'reach', textContent: ' · switched off' }));
    return;
  }
  chip.append(element('span', { className: 'reach', textContent: ' · not in this topic' }));
  if (!answer.add) return;
  const add = element('button', { type: 'button', textContent: 'Add to topic (gets all its messages)' });
  const said = element('span', { className: 'reach-notice', hidden: true });
  said.setAttribute('role', 'status');
  // The add belongs to the person, not to this chip: a chip rebuilt while it
  // is out shows it still out and says how it ended. While out the button
  // says so rather than being disabled, which would drop the focus it holds.
  const offer = offerFor(reach, answer.scope, name), view = { add, said };
  offer.views.add(view);
  chip.leave = () => offer.leave(view);
  offer.paint();
  add.onclick = async () => {
    if (offer.out) return;
    offer.out = true; offer.paint();
    let receipt;
    try { receipt = await answer.add(add); } catch (error) { receipt = { error }; }
    offer.out = false;
    offer.notice = receipt?.status === 'committed' ? '' : ` · ${receipt?.error?.message ?? `Adding ${nameOf(name)} was not confirmed.`}`;
    offer.paint(); offer.leave();
  };
  chip.append(add, said);
}

const offers = new WeakMap();
function offerFor(reach, scope, name) {
  let byName = offers.get(reach);
  if (!byName) offers.set(reach, byName = new Map());
  const key = JSON.stringify([scope ?? null, name]);
  let offer = byName.get(key);
  if (!offer) byName.set(key, offer = { out: false, notice: '', views: new Set(), paint() {
    for (const view of this.views) {
      if (this.out) view.add.setAttribute('aria-disabled', 'true'); else view.add.removeAttribute('aria-disabled');
      Object.assign(view.said, { textContent: this.notice, hidden: !this.notice });
    }
  // A chip leaves when replaceChips takes it off the page; a person with no
  // chip left and no add out is forgotten, so their next chip starts afresh.
  }, leave(view) {
    this.views.delete(view);
    if (!this.out && !this.views.size) byName.delete(key);
  } });
  return offer;
}

// A composer's recipient chips, each built with dataset.name, replace those in
// host. A chip's button that held focus hands it to the same button on that
// person's new chip, or to field when there is none (an add took them into the
// topic, or they were removed), so focus stays in the writing.
export function replaceChips(host, field, chips) {
  const at = document.activeElement;
  const held = [...host.children].find(chip => [...chip.children].includes(at))?.dataset.name;
  for (const chip of [...host.children]) if (!chips.includes(chip)) chip.leave?.();
  host.replaceChildren(...chips);
  if (held === undefined) return;
  const next = chips.find(chip => chip.dataset.name === held);
  ([...next?.children ?? []].find(node => node.textContent === at.textContent) ?? field).focus();
}

// chips, in order, become host's children. A chip already there stays the same
// node and is not moved unless the order changed, so a press held on it while
// a repaint runs still clicks, and the focus it holds stays; those not wanted
// leave the page.
function placeChips(host, chips) {
  for (const chip of [...host.children]) if (!chips.includes(chip)) { chip.leave?.(); chip.remove(); }
  chips.forEach((chip, index) => { if (host.children[index] !== chip) host.insertBefore(chip, host.children[index] ?? null); });
}

// Only the label can be clipped. Keep the color dot, OUTSIDE mark and
// remove/add controls outside it, and keep the same nodes across repaints.
function recipientChip(choice) {
  const chip = choice ? element('button', { type: 'button', className: 'choice-chip' })
    : element('span', { className: 'chip' });
  if (!choice) {
    chip.setAttribute('role', 'group');
    chip.actorNode = element('span', { className: 'recipient-actor' });
    chip.append(chip.actorNode);
  }
  chip.nameNode = element('span', { className: 'recipient-name' });
  (chip.actorNode ?? chip).append(chip.nameNode);
  return chip;
}

function paintRecipient(chip, id, label, outside, ended) {
  const actor = chip.actorNode ?? chip;
  paintActorChoice(actor, id, label, chip.nameNode);
  appendOutside(actor, outside);
  markSeatEnded(actor, ended);
  chip.title = label;
  chip.setAttribute('aria-label', outsideName(label, outside));
}

// Who a message is to. The topic's people are names tapped once: aria-pressed
// says who it is to, and a second tap takes them off. Anyone else it names
// (typed in the small field beside them) follows with a × to take them off.
// A repaint keeps each person's chip while what it shows is the same, so a
// press held across a commit's repaint is not lost. A chip that held the focus
// and was drawn afresh hands it to the same person's new chip, or to field
// when there is none.
//
// summary, when given ({ host, opener }), is the first step of naming on a
// phone (docs/reader.md): everyone named, each with only a ×, and opener
// (+ Someone) for the rest. It never lists anyone not named, so it is the
// same size however big the team.
export function paintAddress(host, field, { people, named, toggle, remove, reach, summary = null, nameOf = nameForId, seatEnded = () => false, outsidePerson = () => null, topicId }) {
  const at = document.activeElement, holder = [...host.children].find(chip => chip === at || [...chip.children ?? []].includes(at));
  const held = holder ? { name: holder.dataset.name, inner: holder !== at ? at.textContent : null } : null;
  const was = new Map([...host.children].map(chip => [chip.dataset.name, chip]));
  // The chip shown for name as key describes it, the one there if it shows the same.
  const kept = (name, key, build) => {
    const chip = was.get(name);
    if (chip?.addressKey === key) return chip;
    const fresh = build(); fresh.dataset.name = name; fresh.addressKey = key; return fresh;
  };
  const offered = people.filter((id, index) => people.indexOf(id) === index);
  const chips = offered.map(id => {
    const chip = kept(id, 'choice', () => recipientChip(true));
    paintRecipient(chip, id, nameOf(id), outsidePerson(id), seatEnded(id));
    chip.setAttribute('aria-pressed', named.includes(id) ? 'true' : 'false');
    chip.onclick = () => toggle(id, !named.includes(id));
    return chip;
  });
  const answers = new Map();
  for (const name of named.filter(id => !offered.includes(id))) {
    const answer = reach?.(name, topicId); answers.set(name, answer);
    const key = JSON.stringify(['named', answer ? [answer.reachable === true, answer.disabled === true, answer.visiting === true, Boolean(answer.add), answer.scope ?? null] : null]);
    const chip = kept(name, key, () => {
      const fresh = recipientChip(false);
      if (remove) {
        fresh.out = element('button', { type: 'button', textContent: '×' });
        fresh.append(fresh.out);
      }
      markReach(fresh, name, reach, answer, nameOf);
      return fresh;
    });
    const label = nameOf(name);
    paintRecipient(chip, name, label, outsidePerson(name), seatEnded(name));
    chip.out?.setAttribute('aria-label', `Remove ${label}`);
    if (chip.out) chip.out.onclick = () => remove(name);
    chips.push(chip);
  }
  placeChips(host, chips);
  if (summary) paintNamed(summary, named, remove, answers, nameOf, seatEnded, outsidePerson);
  if (!held) return;
  const next = chips.find(chip => chip.dataset.name === held.name);
  // The same button on the new chip (its words say which), or the chip itself.
  const inner = held.inner === null ? next : [...next?.children ?? []].find(node => node.textContent === held.inner);
  (inner ?? field).focus();
}

// Everyone named, each a chip with its ×; one not in the topic is marked so
// (its offer to add them is in the naming sheet). A chip is kept while it
// shows the same, so a press held across a repaint still clicks, and a ×
// that held the focus as its chip went hands it to opener.
function paintNamed({ host, opener }, named, remove, answers, nameOf, seatEnded, outsidePerson) {
  const held = [...host.children].some(chip => chip.contains(document.activeElement));
  const was = new Map([...host.children].map(chip => [chip.dataset.name, chip]));
  const chips = [...new Set(named)].map(name => {
    const answer = answers.get(name), away = Boolean(answer && !answer.reachable);
    let chip = was.get(name);
    if (chip?.away !== away) {
      chip = recipientChip(false);
      if (away) chip.classList.add('unreachable');
      const out = element('button', { type: 'button', textContent: '×' });
      chip.append(out); Object.assign(chip, { out, away }); chip.dataset.name = name;
    }
    const label = nameOf(name);
    paintRecipient(chip, name, label, outsidePerson(name), seatEnded(name));
    chip.out.setAttribute('aria-label', `Remove ${label}`);
    chip.out.onclick = () => remove(name);
    return chip;
  });
  placeChips(host, chips);
  if (held && !chips.some(chip => chip.contains(document.activeElement))) opener.focus();
}

// The people in a team or a topic, for a reader who may change them: each a
// pill with a remove button, then "+ Add", which opens the people not yet in
// (candidates()) as names tapped once to add, with a small filter that narrows
// them; Return adds the person whose id was typed (any case, an @ before it
// or not), or the words as typed, never someone else the filter happens to
// leave, and an empty Return adds nobody. fixed names those no one can remove
// here (an outcome's owner). add and remove return the command's receipt; a refusal is
// shown in plain words beside them, and the filter keeps what was typed. The
// filter is built once and never replaced or disabled, so a repaint from
// someone else's change leaves the person typing in it where they were, and a
// repaint keeps every chip whose person and look are the same, so a press held
// across a commit's repaint still clicks.
//
// pill(person), when given, makes each person one pill filled with the class
// it returns (their colour, or own-pill for the reader), holding the name and,
// for a reader who may manage, the remove button after it.
export class PeoplePanel {
  // read, when given, answers who is here now, read again once when a change
  // is not confirmed, so the panel says what it found.
  constructor({ host, label, fixed = () => [] , add, remove, named = () => null, badge = () => null, light = () => null,
    pill = null, read = null, candidates = () => [], visiting = () => [], choiceName = distinctName,
    opened = () => {}, dismissible = false, trailing = null, topicAdd = null, placement = null }) {
    Object.assign(this, { host, label, fixed, add, remove, named, badge, light, pill, read, candidates, visiting,
      choiceName, opened, trailing, topicAdd, placement });
    if (topicAdd) {
      this.topicChanges = new Map();
      this.topicArrivals = new Set();
    }
    this.busy = false; this.error = ''; this.people = []; this.manage = false; this.mayAdd = false; this.pills = new Map(); this.removers = new Map(); this.namers = new Map();
    this.chips = element('div', { className: 'chips' });
    this.opener = element('button', { type: 'button', className: 'choice-chip add-chip', textContent: '+ Add' });
    this.opener.setAttribute('aria-expanded', 'false');
    this.opener.setAttribute('aria-label', label);
    this.opener.onclick = () => this.toggle();
    if (topicAdd && placement) {
      this.opener.classList.add('topic-empty-seat');
      this.opener.setAttribute('aria-label', 'Add to this topic');
      this.opener.replaceChildren(glyph('person-add', host.ownerDocument, 17));
    } else if (dismissible) {
      this.openerWord = element('span', { textContent: '+ Add' });
      this.opener.replaceChildren(this.openerWord);
    }
    this.choices = element('div', { className: 'state-chips people-chips' });
    this.choices.setAttribute('role', 'group'); this.choices.setAttribute('aria-label', 'People who can be added');
    if (topicAdd) {
      this.heading = element('span', { className: 'topic-add-team' });
      this.followHeading = element('div', { className: 'topic-follow-heading', hidden: true },
        element('strong', { textContent: 'Have an agent follow this topic' }),
        element('small', { textContent: followTopicDescription }));
      this.directory = element('button', { type: 'button', className: 'topic-add-directory', textContent: 'Someone else? All agents ›' });
      this.directory.onclick = () => { this.toggle(false); topicAdd.showAll(this.opener); };
      const hint = element('p', { className: 'topic-add-hint', textContent: 'Press a name to add it. Type its first letters to jump.' });
      this.row = element('div', { className: 'people-add topic-add-row', hidden: true }, this.heading, this.followHeading, this.choices, this.directory, hint);
      if (topicAdd.inviteOutside) {
        this.outsideInvite = element('button', { type: 'button', className: 'topic-add-directory',
          textContent: 'Someone else’s agent…', hidden: true });
        this.outsideInvite.onclick = () => {
          if (!topicAdd.mayInviteOutside()) return;
          this.toggle(false, false);
          topicAdd.inviteOutside(this.opener);
        };
        this.row.append(this.outsideInvite);
      }
      if (placement) {
        this.row.id = 'topic-add-people';
        this.opener.setAttribute('aria-controls', this.row.id);
      }
      host.addEventListener('keydown', event => this.topicKeys(event));
    } else {
      this.input = this.searchInput();
      this.row = element('div', { className: 'people-add', hidden: true }, this.choices, this.input);
    }
    this.notice = element('p', { className: 'notice', hidden: true });
    this.notice.setAttribute('role', 'status');
    host.replaceChildren(this.chips, this.row, this.notice);
    if (dismissible) {
      const doc = host.ownerDocument ?? document;
      const inside = topicAdd ? target => host.contains(target) : target => this.opener.contains(target) || this.row.contains(target);
      closeOnOutsidePress({ doc, inside, isOpen: () => !this.row.hidden, close: () => this.toggle(false, false) });
    }
  }

  searchInput() {
    const input = element('input', { type: 'text', autocomplete: 'off', placeholder: 'Find a name', enterKeyHint: 'done' });
    input.setAttribute('aria-label', 'Find someone to add');
    // An added name leaves the field only if the field still holds it; a name
    // typed while the add was out is the person's next one.
    const go = () => {
      const typed = input.value, words = typed.trim().replace(/^@/, '');
      const candidates = this.candidates().filter(person => person?.id);
      const exact = candidates.find(person => folded(person.id) === folded(words));
      const names = candidates.filter(person => folded(actorName(person)) === folded(words));
      if (!exact && new Set(names.map(person => person.id)).size > 1) {
        this.error = 'More than one person has that name. Choose their button.';
        this.paint(); return;
      }
      const id = exact?.id ?? names[0]?.id ?? words;
      if (id) return this.submit(() => this.add(id), () => { if (input.value === typed) input.value = ''; this.paintChoices(); });
    };
    input.oninput = () => this.paintChoices();
    input.onkeydown = event => {
      if (event.isComposing) return;
      if (event.key === 'Enter') { event.preventDefault(); if (!event.repeat) go(); }
      else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.toggle(false); }
    };
    return input;
  }

  topicKeys(event) {
    if (this.row.hidden || event.isComposing || event.defaultPrevented) return;
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); this.toggle(false); return;
    }
    if (this.topicFilter && event.target === this.topicFilter) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.repeat || !/^\p{L}$/u.test(event.key)) return;
    const key = folded(event.key);
    this.typed = event.timeStamp - this.lastTyped < 800 ? this.typed + key : key;
    this.lastTyped = event.timeStamp;
    const chip = [...this.choices.children].find(chip => chip.dataset.id && !chip.disabled && folded(chip.dataset.choiceName ?? chip.textContent).startsWith(this.typed));
    event.preventDefault(); event.stopPropagation();
    chip?.focus();
  }

  // open: show or hide the people who can be added; closing gives the focus back to "+ Add".
  toggle(open = this.row.hidden, restoreFocus = true) {
    const changed = open === this.row.hidden;
    const inBar = this.placement?.active;
    if (this.topicAdd && changed) {
      this.lastTyped = -Infinity;
      if (this.topicFilter) this.topicFilter.value = '';
      if (inBar) this.placement.pickerChanged(open);
      // The old inline row shares its width with the subtitle.
      const inlineWidth = open && !inBar ? `${this.host.getBoundingClientRect().width}px` : '';
      this.host.style.setProperty('--topic-add-width', inlineWidth);
      this.host.classList.toggle('topic-add-open', open);
    }
    this.row.hidden = !open; this.opener.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (!open) this.closed?.();
    if (changed && this.topicAdd && this.placement) {
      const label = open ? 'Done' : 'Add to this topic';
      this.opener.setAttribute('aria-label', label);
      this.opener.replaceChildren(glyph(open ? 'seat-done' : 'person-add', this.host.ownerDocument, 17));
    }
    if (this.openerWord) {
      this.openerWord.textContent = open ? 'Done' : '+ Add';
      this.opener.setAttribute('aria-label', open ? 'Done' : this.label);
    }
    if (this.topicAdd && changed && this.mayAdd) this.paint();
    if (open) {
      this.opened();
      this.paintChoices();
      const target = this.topicAdd ? this.choiceField() ?? this.opener : this.mayAdd ? this.input : this.beforeChoice ?? this.input;
      target.focus();
    }
    else if (restoreFocus) this.opener.focus();
  }

  choiceField() { return this.placement?.active ? this.topicFilter : this.input; }

  // The people not yet in, narrowed by what the filter holds.
  addable() {
    const here = new Set(this.presentPeople().map(person => person.actor_id)), typed = this.choiceField()?.value.trim().replace(/^@/, '').toLowerCase();
    return this.candidates().filter(person => person?.id && !here.has(person.id) &&
      (!this.topicAdd || !person.seat_ended && !this.topicChanges.has(person.id)) &&
      (!typed || person.id.toLowerCase().includes(typed) || String(person.name ?? '').toLowerCase().includes(typed)));
  }

  paintChoices() {
    if (this.row.hidden) return;
    if (this.topicAdd && this.placement?.active && this.mayAdd && !this.topicFilter) {
      this.topicFilter = element('input', { type: 'text', autocomplete: 'off', placeholder: 'Find a name' });
      this.topicFilter.setAttribute('aria-label', 'Find someone to add');
      this.topicFilter.oninput = () => this.paintChoices();
      this.row.insertBefore(this.topicFilter, this.choices);
    }
    const field = this.choiceField();
    const addable = this.mayAdd ? this.addable() : [], typed = Boolean(field?.value.trim());
    if (this.input) this.input.hidden = !this.mayAdd;
    if (this.topicFilter) this.topicFilter.hidden = field !== this.topicFilter || !this.mayAdd;
    const hasTeam = this.topicAdd?.hasTeam?.() !== false;
    if (this.heading) this.heading.textContent = hasTeam ? `On ${this.topicAdd.title()}` : 'People and agents';
    if (this.directory) this.directory.hidden = !hasTeam;
    if (this.outsideInvite) this.outsideInvite.hidden = !this.topicAdd.mayInviteOutside();
    if (this.followHeading) this.followHeading.hidden = !addable.some(person => person.kind === 'agent');
    const was = new Map([...this.choices.children].filter(chip => chip.dataset?.id !== undefined).map(chip => [chip.dataset.id, chip]));
    const at = document.activeElement, held = this.choices.contains(at) ? at.dataset?.id : undefined;
    // A name still offered keeps its button, so a press is never lost to a
    // repaint between its down and up; only whether it can be pressed changes.
    const chips = addable.map(person => {
      let chip = was.get(person.id);
      if (!chip) {
        chip = element('button', { type: 'button', className: 'choice-chip' });
        chip.dataset.id = person.id; chip.setAttribute('aria-pressed', 'false');
        chip.onclick = () => {
          if (this.placement?.active && this.topicAdd) {
            // The selected button is disabled during the write and leaves when it succeeds.
            this.topicFilter.focus({ preventScroll: true });
            return this.changeTopic(person, true);
          }
          const settled = () => {
            if (this.topicAdd && (this.row.hidden || document.activeElement && document.activeElement !== document.body &&
                !this.row.contains(document.activeElement))) return;
            const next = this.topicAdd ? [...this.choices.children].find(choice => choice.dataset.id) : this.choices.children[0];
            (next ?? this.input ?? (this.directory.hidden ? this.opener : this.directory)).focus();
          };
          if (this.topicAdd) return this.changeTopic(person, true, { settled });
          return this.submit(() => this.add(person.id), () => this.paintChoices(), settled);
        };
      }
      if (this.topicAdd) chip.className = ['choice-chip', 'topic-add-person', this.pill?.({ ...person, actor_id: person.id })].filter(Boolean).join(' ');
      const label = this.choiceName(person, this.candidates());
      if (this.topicAdd) chip.dataset.choiceName = label;
      paintActorChoice(chip, person.id, label);
      if (this.topicAdd && person.kind === 'agent') chip.setAttribute('aria-label', followTopicLabel(label));
      markSeatEnded(chip, person.seat_ended, person.name && actorName(person) !== person.id ? actorName(person) : '');
      chip.disabled = this.busy;
      return chip;
    });
    if (this.mayAdd && !addable.length) {
      this.none ??= element('span', { className: 'muted' });
      this.none.textContent = this.topicAdd && hasTeam
        ? (typed ? 'No matching team members.' : 'No other team members to add.')
        : this.topicAdd ? (typed ? 'No matching names.' : 'No one else to add.')
        : typed ? 'No one by that name yet. Return adds it as typed.' : 'Everyone is already here.';
      chips.push(this.none);
    }
    if (this.beforeChoice) chips.push(this.beforeChoice);
    for (const choice of this.extraChoices ?? []) chips.push(choice);
    if (this.extraChoice) chips.push(this.extraChoice);
    placeChips(this.choices, chips);
    if (held !== undefined) (chips.find(chip => chip.dataset?.id === held) ?? field ?? (this.directory?.hidden ? this.opener : this.directory)).focus();
  }

  // Team callers supply one permission for both actions. Topics supply Add separately.
  paint(people = this.people, manage, revision = this.revision, mayAdd = manage) {
    this.people = people; this.revision = revision;
    this.manage = manage ?? this.manage;
    this.mayAdd = mayAdd ?? this.mayAdd;
    for (const [id, change] of this.topicChanges ?? []) {
      if (revision >= change.version) this.topicChanges.delete(id);
    }
    this.paintPeople();
    // "+ Add" stays the same node after the pills, so a repaint never takes its focus.
    if (this.placement?.active) {
      if (!this.mayAdd && !this.row.hidden) this.toggle(false, false);
    } else if (this.mayAdd || this.beforeChoice && !this.beforeChoice.hidden) {
      if (this.opener.parentNode !== this.chips) this.chips.insertBefore(this.opener, this.trailing);
    }
    else { this.opener.remove(); this.toggle(false, false); }
    this.paintChoices();
    this.notice.textContent = this.error; this.notice.hidden = !this.error;
    this.host.hidden = false;
  }

  // The directory can update names without changing team access or notices.
  paintPeople() {
    const { manage } = this;
    const fixed = new Set(this.fixed());
    // What each chip shows. A name may be a control of its own (named), such as
    // an agent's color; the light says whether this agent's wakes are getting
    // through, when they are not.
    const present = this.presentPeople();
    const here = new Set(present.map(person => person.actor_id));
    const names = [...present, ...this.visiting().filter(person => !here.has(person.actor_id))];
    const shown = names.map(person => {
      const id = person.actor_id, label = this.choiceName(person, names), visiting = !here.has(id);
      const named = this.named(person, label, visiting);
      return { id, label, named, visiting, badge: this.badge(named), className: this.pill ? ['person-pill', this.pill(person)].filter(Boolean).join(' ') : 'chip',
        ended: person.seat_ended, light: this.light(person),
        removable: manage && here.has(id) && (!this.topicAdd || !this.row.hidden) && !fixed.has(id) };
    });
    this.paintChips(shown, present);
  }

  // A person whose chip would look the same keeps it, as after a commit that
  // changed nothing it shows: a press on a button that a repaint replaced
  // between its down and up would click nothing. Busy only disables the
  // remove buttons. A chip drawn afresh whose remove button held focus hands it
  // to the same person's new button, or to "+ Add" when they have gone.
  paintChips(shown, present = null) {
    const at = document.activeElement;
    const held = [...this.removers].find(([, out]) => out === at)?.[0];
    const heldName = [...this.namers].find(([, name]) => name === at)?.[0];
    const was = this.pills;
    this.pills = new Map(); this.removers = new Map(); this.namers = new Map();
    const pills = shown.map(({ id, label, named, badge, className, ended, light, removable, visiting }) => {
      const key = JSON.stringify([className, this.placement?.active ? null : light, removable]);
      let pill = was.get(id);
      let reused = true;
      if (pill?.key !== key || pill.named !== named || pill.badge !== badge) {
        pill = { key, named, badge, chip: this.drawPill(id, named, badge, className, light, removable) };
        reused = false;
      }
      if (reused && this.placement?.active) this.paintPillLight(pill.chip, light);
      if (!named || opaquePersonId(id)) paintActorChoice(pill.chip.nameNode, id, label);
      markSeatEnded(pill.chip, ended);
      if (visiting && !pill.visiting) pill.chip.setAttribute('data-visiting', '');
      else if (!visiting && pill.visiting) pill.chip.removeAttribute('data-visiting');
      pill.visiting = visiting;
      pill.out = pill.chip.out;
      if (pill.out) { pill.out.setAttribute('aria-label', `Remove ${label}`); pill.out.disabled = this.busy; this.removers.set(id, pill.out); }
      if (named) this.namers.set(id, named);
      this.pills.set(id, pill);
      return pill.chip;
    });
    // "+ Add", when shown, stays after the pills, the same node.
    if (this.opener.parentNode === this.chips) pills.push(this.opener);
    if (!this.placement?.place(this.pills, this.chips, present ?? this.presentPeople(), this.mayAdd ? this.opener : null)) {
      if (this.trailing) pills.push(this.trailing);
      placeChips(this.chips, pills);
    }
    for (const id of this.topicArrivals ?? []) {
      this.pills.get(id)?.chip.classList.add('pill-arrive');
      this.topicArrivals.delete(id);
    }
    if (held !== undefined && this.manage) (this.removers.get(held) ?? this.opener).focus();
    else if (heldName !== undefined) this.namers.get(heldName)?.focus();
  }

  paintPillLight(chip, light) {
    if (!light) { chip.lightNode?.remove(); chip.lightNode = null; return; }
    const words = ` · ${light}`;
    if (!chip.lightNode) {
      chip.lightNode = element('span', { className: 'wake-light' });
      chip.insertBefore(chip.lightNode, chip.nameNode.nextSibling ?? null);
    }
    if (chip.lightNode.textContent !== words) chip.lightNode.textContent = words;
  }

  drawPill(id, named, badge, className, light, removable) {
    const nameNode = named ?? element('span', { ...(this.pill ? { className: 'pill-name' } : {}), textContent: id });
    const chip = element('span', { className }, nameNode);
    chip.nameNode = nameNode;
    this.paintPillLight(chip, light);
    if (badge) chip.append(badge);
    if (removable) {
      const out = element('button', { type: 'button', textContent: '×', ...(this.pill ? { className: 'pill-remove' } : {}) });
      out.setAttribute('aria-label', `Remove ${id}`);
      // The chip goes with its person; the focus goes to "+ Add".
      out.onclick = () => {
        this.opener.focus();
        const settled = () => this.opener.focus();
        if (this.topicAdd) return this.changeTopic(this.presentPeople().find(person => person.actor_id === id), false, { settled });
        return this.submit(() => this.remove(id), () => {}, settled);
      };
      chip.out = out; chip.append(out);
    }
    return chip;
  }

  presentPeople() {
    if (!this.topicChanges?.size) return this.people;
    const people = new Map(this.people.map(person => [person.actor_id, person]));
    for (const [id, change] of this.topicChanges) {
      if (!change.present) people.delete(id);
      else if (!people.has(id)) people.set(id, change.person);
    }
    return [...people.values()];
  }

  // Both topic add surfaces submit through this action. A receipt bridges
  // the gap before the next topic read, and that read resumes ownership.
  async changeTopic(person, present, { settled = () => {}, undo = {}, dialog = null, refused = null } = {}) {
    const id = person && actorId(person);
    if (!id || !this.topicAdd || this.busy || this.topicAdd.current?.() === false) return false;
    if (!(present ? this.mayAdd : this.manage)) return false;
    if (this.presentPeople().some(person => person.actor_id === id) === present) return false;
    const changing = { ...person, actor_id: id };
    const revision = Math.max(this.revision ?? 0, ...Array.from(this.topicChanges.values(), change => change.version));
    let applied = false;
    const action = this.submit(() => present ? this.add(id, revision) : this.remove(id, revision), receipt => {
      if (this.topicAdd.current?.() === false) return;
      const version = receipt.result?.version;
      if (!Number.isSafeInteger(version)) return;
      applied = true;
      this.topicChanges.set(id, { person: changing, present, version });
      if (present) this.topicArrivals.add(id);
      if (undo && (present ? this.manage : this.mayAdd)) this.showTopicUndo(changing, present, dialog, undo);
      this.topicAdd.arrived?.(id, present);
    }, settled, refused);
    this.topicAdd.changed?.();
    await action;
    if (this.topicAdd.current?.() !== false) this.topicAdd.changed?.();
    void this.applyTopicUndo();
    return applied;
  }

  clearTopicUndo() {
    const undo = this.topicUndo;
    this.topicUndo = null;
    undo?.toast.dismiss();
  }

  showTopicUndo(person, present, dialog, { duration = 5000, words } = {}) {
    const undo = { person, present, dialog, words, deadline: Date.now() + duration };
    if (this.requestedTopicUndo) this.requestedTopicUndo.next = undo;
    else this.paintTopicUndo(undo);
  }

  paintTopicUndo(undo) {
    this.clearTopicUndo();
    const remaining = undo.deadline - Date.now();
    if (remaining <= 0) return;
    const { person, present, dialog } = undo;
    const label = this.choiceName(person, [...this.people, ...this.candidates()]);
    const words = element('span', { textContent: undo.words ?? (present ? `Added ${label}` : `Removed ${label}`) });
    words.setAttribute('role', 'status');
    const button = element('button', { type: 'button', textContent: 'Undo' });
    button.onclick = () => {
      if (this.requestedTopicUndo || this.topicUndo !== undo) return;
      this.requestedTopicUndo = undo;
      undo.toast.pause();
      words.textContent = 'Undoing…';
      button.setAttribute('aria-disabled', 'true');
      return this.applyTopicUndo();
    };
    const notice = element('div', { className: 'release-toast topic-participation-undo' }, words, button);
    this.topicUndo = undo;
    undo.toast = mountToast(this.host.ownerDocument, notice, {
      host: dialog?.isConnected && dialog.open ? dialog : this.host.ownerDocument.body,
      duration: remaining, undo: true,
      expire: () => { if (this.topicUndo === undo) this.topicUndo = null; },
    });
  }

  async applyTopicUndo() {
    const undo = this.requestedTopicUndo;
    if (!undo || this.busy || undo.running) return;
    undo.running = true;
    try {
      await this.changeTopic(undo.person, !undo.present, { undo: false });
    } finally {
      this.requestedTopicUndo = null;
      this.clearTopicUndo();
      if (undo.next && this.topicAdd.current?.() !== false) this.paintTopicUndo(undo.next);
    }
  }

  // One read of who is here, never a second send. A refusal keeps its own
  // words; an unconfirmed change says who is here now, or that the read failed.
  async readAgain(refusal) {
    let people = null;
    try { people = this.read ? await this.read() : null; } catch { people = null; }
    if (Array.isArray(people)) this.people = people;
    if (refusal) return refusal;
    return people ? `The change was not confirmed. Here now: ${listWords(people.map(actorName))}.`
      : 'The change was not confirmed, and reading who is here again failed too.';
  }

  async submit(action, committed = () => {}, settled = () => {}, refused = null) {
    if (this.busy) return;
    this.busy = true; this.error = ''; this.paint();
    try {
      let receipt;
      try { receipt = await action(); } catch (error) { receipt = { error: { message: error.message } }; }
      if (receipt?.status === 'committed') committed(receipt);
      else if (this.topicAdd?.current?.() !== false) {
        const message = await this.readAgain(receipt?.error?.message ?? null);
        if (refused) refused({ ...receipt?.error, message });
        else this.error = message;
      }
    } finally {
      this.busy = false;
      if (this.topicAdd?.current?.() !== false) { this.paint(); settled(); }
    }
  }
}

// "tony", "tony and fable", "tony, fable and aim-core".
export function listWords(names) {
  if (names.length < 2) return names.join('') || 'nobody';
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

// Item899: choosing one member for an existing outcome role. The page owns
// the command adapter and its refresh; this row owns only the pending pick
// and presentation, using the same team names as PeoplePanel.
export class CoordinatorChoice {
  constructor({ panel, instanceId, send, binding, current = () => true, failed = () => {} }) {
    Object.assign(this, { panel, instanceId, send, binding, current, failed });
    this.workspace = null; this.members = []; this.available = false; this.busy = false; this.epoch = 0;
    this.opener = element('button', { type: 'button', className: 'choice-chip coordinator-choice', hidden: true });
    this.opener.setAttribute('aria-expanded', 'false');
    this.opener.onclick = () => this.toggle();
    this.list = element('div', { className: 'state-chips coordinator-choices', hidden: true });
    this.list.setAttribute('role', 'group'); this.list.setAttribute('aria-label', 'Choose coordinator');
    this.notice = element('p', { className: 'notice coordinator-notice', hidden: true }); this.notice.setAttribute('role', 'status');
    panel.beforeChoice = this.opener; panel.row.append(this.list); panel.host.append(this.notice);
    this.opener.onkeydown = event => {
      if (event.isComposing) return;
      if (event.key === 'ArrowDown') { event.preventDefault(); event.stopPropagation(); this.toggle(true); }
      else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); panel.toggle(false); }
    };
    this.list.onkeydown = event => {
      if (event.isComposing) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.toggle(false); return; }
      const buttons = [...this.list.children].filter(button => !button.disabled), index = buttons.indexOf(document.activeElement);
      const next = event.key === 'ArrowDown' ? Math.min(index + 1, buttons.length - 1) : event.key === 'ArrowUp' ? Math.max(0, index - 1)
        : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : null;
      if (next !== null) { event.preventDefault(); event.stopPropagation(); buttons[next]?.focus(); }
    };
  }
  paint(workspace = this.workspace, members = this.members, available = this.available) {
    const binding = this.binding();
    if (workspace?.id !== this.workspace?.id || binding !== this.paintedBinding) { this.epoch++; this.pending = null; this.busy = false; this.toggle(false, false); this.say(''); }
    this.paintedBinding = binding;
    Object.assign(this, { workspace, members, available });
    const person = members.find(person => person.actor_id === workspace.coordinator_id);
    const coordinator = workspace.coordinator_id ? person ? this.panel.choiceName(person, members) : nameForId(workspace.coordinator_id) : 'Nobody';
    // The words stay one phrase; data-name lets the panel set the name apart at the row's end (topic-dense.css).
    this.opener.textContent = `Coordinator: ${coordinator}`; this.opener.dataset.name = coordinator;
    this.opener.hidden = !available; this.opener.disabled = this.busy;
    if (!available) this.toggle(false, false);
    const old = new Map([...this.list.children].map(button => [button.dataset.coordinator, button]));
    const choices = available ? [{ actor_id: '', name: 'Nobody' }, ...members] : [];
    placeChips(this.list, choices.map(person => {
      const id = person.actor_id;
      let button = old.get(id);
      if (!button) { button = element('button', { type: 'button', className: 'choice-chip' }); button.dataset.coordinator = id; button.onclick = () => this.choose(id || null); }
      paintActorChoice(button, id, id ? this.panel.choiceName(person, members) : 'Nobody'); button.disabled = this.busy;
      button.setAttribute('aria-pressed', String((workspace.coordinator_id ?? '') === id));
      return button;
    }));
  }
  toggle(open = this.list.hidden, focus = true) {
    if (open && (!this.available || this.busy || !this.current())) return;
    this.list.hidden = !open; this.opener.setAttribute('aria-expanded', String(open));
    if (focus) (open ? this.list.firstElementChild : this.opener)?.focus();
  }
  say(words) { this.notice.textContent = words; this.notice.hidden = !words; }
  async choose(id) {
    if (this.busy || !this.available || !this.current() || id !== null && !this.members.some(person => person.actor_id === id)) return;
    const binding = this.binding(), epoch = this.epoch, workspace = this.workspace;
    const current = () => this.current() && epoch === this.epoch && binding === this.binding() && workspace.id === this.workspace?.id;
    if (!this.pending || this.pending.id !== id || this.pending.binding !== binding) this.pending = { id, binding, workspace: { id: workspace.id, version: workspace.version }, operation: crypto.randomUUID() };
    // Disabling the focused choice can move focus to the body before we settle.
    const request = this.pending, heldFocus = this.list.contains(document.activeElement);
    this.busy = true; this.say('Changing coordinator…'); this.paint();
    let words = '', committed = false;
    try {
      const receipt = await this.send(request.workspace, id, request.operation);
      if (!current()) return;
      const exact = receipt?.instance_id === this.instanceId && receipt.operation_id === request.operation && receipt.kind === 'workspace.coordinator_set';
      committed = exact && receipt.recorded === true && receipt.status === 'committed' &&
        receipt.result?.workspace_id === request.workspace.id && receipt.result.coordinator_id === id && Number.isSafeInteger(receipt.result.version);
      if (committed || exact && receipt.recorded === true && receipt.status === 'rejected') this.pending = null;
      if (!committed) words = exact && receipt.recorded === true && receipt.status === 'rejected' && receipt.error?.code === 'REVISION_CONFLICT'
        ? 'Someone else changed this at the same moment. Try again.'
        : exact && receipt?.error?.message || 'The coordinator change was not confirmed. Choose again to retry.';
    } catch (error) { if (!current()) return; words = `The coordinator change was not confirmed: ${error.message}`; }
    finally {
      if (current()) {
        try { await this.refresh(); }
        catch (error) { words += `${words ? ' ' : ''}The current coordinator could not be read: ${error.message}`; }
        if (current()) {
          this.busy = false; this.paint(); this.say(words);
          if (words) this.failed(words);
          const returnFocus = this.available && !this.panel.row.hidden &&
            (this.list.contains(document.activeElement) || heldFocus && document.activeElement === document.body);
          if (committed && !words) this.toggle(false, returnFocus);
          else if (returnFocus) (this.list.hidden ? this.opener :
            [...this.list.children].find(button => !button.disabled) ?? this.opener).focus();
        }
      }
    }
  }
}
