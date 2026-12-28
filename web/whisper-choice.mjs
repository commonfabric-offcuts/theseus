import { nameForId } from './actor-names.mjs';
import { paintAttribute, paintValue } from './repaint.mjs';
// How a message is sent: Whisper, Tell or Ask (docs/whispers.md), and the
// line above Send that says in words who will see it.
import { authorTimeAnchor, detailText } from './card-detail-dom.mjs';
import { questionOf } from './question-state.mjs';
import { parseBlocks, withoutInlineEmphasis } from './message-format.mjs';
import { addressingChoice } from './editor.mjs';

export const chosen = addressingChoice;
//
// The draft holds the person's own choice: `whisper` true when they chose
// Whisper (or held it while a second name made it a Tell), false when they
// chose Tell or Ask, and absent or null while they have not chosen; `intent`
// as ever. With no choice of theirs the default decides (defaultChoice, the
// one place it lives): Ask when someone is named, except a reply to a whisper. Core refuses a
// whisper to more than one name whatever the page sends.

const node = (tag, text, className) => {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
};

export const DEFAULT_REPLY = 'reply_default';

// Keep the acknowledgement pattern in step with aim_next/reply_intent.py.
const acknowledgement = /^(?:thank(?:s| you)(?: (?:very much|so much|a lot|again|for (?:the (?:update|help|explanation)|checking|looking into (?:this|that))))?|(?:this|that) (?:is|was) (?:(?:very|really|super) )?helpful|(?:(?:ah|oh)[,! ]+)?that['’]s (?:probably |prob )?it|i think (?:this|that) is (?:already )?resolved(?: below)?|got it|that makes sense|sounds good|i see|i agree|agreed|ok(?:ay)?|understood|👍|🙏|🙌)[.! ]*$/u;

export function replyChoiceContext(source, topicId, direct = false) {
  const replyDefault = source?.source_ref?.kind === 'message' && topicId === source.topic_id;
  const answeringWhisper = Boolean(source?.whisper);
  const answeringAsk = replyDefault && !answeringWhisper && questionOf(source)?.can_answer_by_reply ? source.author : null;
  return { replyDefault: replyDefault && !direct, answeringWhisper, answeringAsk, direct };
}

function infersReply(draft, names, kindOf, options) {
  const untouched = draft.intent === DEFAULT_REPLY || draft.intent == null && draft.whisper == null;
  return options.replyDefault && untouched && names.length > 0 &&
    (names.includes(options.answeringAsk) || names.every(name => kindOf(name) === 'agent'));
}

function replyWords(draft) {
  const body = draft.body ?? '';
  const parts = /[*_`~]/u.test(body)
    ? parseBlocks(body).filter(block => block.kind !== 'quote').map(({ kind, start, end }) => {
      const written = body.slice(start, end);
      return kind === 'code' ? written : withoutInlineEmphasis(written);
    })
    : body.split(/\r\n|[\r\n]/u).filter(line => !/^ {0,3}>/u.test(line));
  return parts.join(' ').toLowerCase().replace(/[\p{Zs}\t\n\f\r]+/gu, ' ')
    .replace(/^ +| +$/gu, '').replace(/^(?:@[a-z0-9_.-]+[ ,:;]+)+/u, '');
}

const CHOICES = [['ask', 'Ask'], ['tell', 'Tell'], ['whisper', 'Whisper']];
const WORDS = Object.fromEntries(CHOICES);
const WHISPER_NEEDS_ONE = 'Name one person to whisper to them.';
const WHISPER_ONE = 'A whisper goes to one person.';
const WHISPER_TO_ONE = WHISPER_ONE + ' With more than one name, choose Tell or Ask.';
export const CHECKING_WHISPER_RECIPIENT = 'Checking the recipient before sending.';
const ASK_NEEDS_SOMEONE = 'Name someone to ask them.';

// "a", "a and b", "a, b and c".
export function list(names) {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

export const canWhisper = (names, kindOf) => names.length === 1 && ['human', 'agent'].includes(kindOf(names[0]));

// Named writing normally starts as Ask. Direct messages start as Tell.
// With nobody named, the button stays Send. Nothing goes
// private unless the person presses Whisper. A
// reply to a whisper (answeringWhisper), to the other person in it, continues the
// private exchange as a whisper, since a Tell there would put the person's side
// on the record unnoticed.
export function defaultChoice(names, kindOf, { answeringWhisper = false, direct = false } = {}) {
  if (answeringWhisper && canWhisper(names, kindOf)) return 'whisper';
  return names.length && !direct ? 'ask' : 'tell';
}

export function whisperDraft(draft, answeringWhisper = false) {
  return draft.whisper === true || answeringWhisper && draft.whisper == null && draft.intent == null;
}

// A private draft keeps its choice while the person reviews its recipients.
export function choiceOf(draft, names, kindOf, options = {}) {
  if (whisperDraft(draft, options.answeringWhisper)) {
    return canWhisper(names, kindOf) ? { choice: 'whisper', switched: false }
      : { choice: 'whisper', switched: false, waitingForRecipient: true };
  }
  if (!names.length) return { choice: 'tell', switched: false };
  if (!options.answeringWhisper && infersReply(draft, names, kindOf, options)) {
    const words = replyWords(draft);
    const tell = names.includes(options.answeringAsk) ? !words.includes('?')
      : !draft.attachments?.length && acknowledgement.test(words);
    return { choice: tell ? 'tell' : 'ask', switched: false };
  }
  if (draft.intent === 'ask') return { choice: 'ask', switched: false };
  if (draft.whisper === false || draft.intent === 'tell') return { choice: 'tell', switched: false };
  return { choice: defaultChoice(names, kindOf, options), switched: false };
}

// Keep a default Whisper while its recipients are being reviewed.
export function naming(draft, names, kindOf, options = {}) {
  return choiceOf(draft, names, kindOf, options).choice === 'whisper' && draft.whisper !== true ? { whisper: true } : {};
}

// Naming nobody: a message to nobody neither asks, tells nor whispers.
export const unnamed = { whisper: null, intent: null };

// The fields the writing is frozen with when it is sent.
export function sending(draft, names, kindOf, options = {}) {
  const { choice } = choiceOf(draft, names, kindOf, options);
  if (choice === 'whisper') return { whisper: true, intent: null };
  const inferred = !options.answeringWhisper && infersReply(draft, names, kindOf, options);
  return { whisper: false, intent: inferred ? DEFAULT_REPLY : names.length ? choice : null };
}

// [who, what always shows, what a phone leaves out to keep Send in view]
// place: where the writing is posted when that is not the topic being read
// ("the conversation"), or null; its readers are that place's, so this
// topic's people are not named as them.
export function audienceWords({ choice, switched, waitingForRecipient }, names, everyone, { answeringWhisper = false, place = null, wake = null } = {}) {
  if (choice === 'whisper') {
    if (waitingForRecipient) {
      if (!names.length) return ['Whisper', ' ' + WHISPER_NEEDS_ONE, ''];
      if (names.length > 1) return ['Whisper', ' ' + WHISPER_TO_ONE, ''];
      return [`Only you and ${names[0]}`, ' will see this.', ' ' + CHECKING_WHISPER_RECIPIENT];
    }
    return [`Only you and ${names[0]}`, ' will see this.', ` No other agent gets it; ${names[0]} acts on it as on a Tell.`];
  }
  const readers = place ? `Everyone in ${place}` : 'Everyone in this topic';
  const all = !place && everyone.length ? ` That is ${list(everyone)}.` : '';
  if (switched) {
    return [readers, ` will see this. ${WHISPER_ONE} Nothing you wrote is lost.`,
      ` Adding ${names.at(-1)} made this a Tell. To reach ${list(names)} privately, send each a whisper.`];
  }
  if (answeringWhisper && choice === 'tell') return [readers, ' will see this. The whisper itself stays private.', all];
  if (wake) {
    const silent = wake.broadcast ? wake.broadcast_readers : wake.other_readers;
    const others = silent > 0
      ? silent === 1 ? ' One other person or agent here can read it.' : ` The other ${silent} here can read it.` : '';
    if (wake.broadcast) {
      const waits = choice === 'ask' && names.length ? ` It waits on ${list(names)}.` : '';
      return ['Everyone here', ` gets this message.${waits}`, others];
    }
    const notified = [...names, ...(wake.agents ?? []), ...(wake.coordinator ? [wake.coordinator] : [])];
    if (!notified.length) {
      return wake.agents ? ['To no agent', ' · name someone to wake them.', others] : ['Dossier agents', ' · checking who gets it.', ''];
    }
    const waits = choice === 'ask' && names.length ? ` It waits on ${list(names)}.` : '';
    const why = wake.coordinator ? ', because no one is named' : '';
    return [list(notified), ` ${notified.length === 1 ? 'gets' : 'get'} this${why}.${waits}`, others];
  }
  if (!names.length) return [readers, ' will see this.', `${all} It goes to no one by name.`];
  if (choice === 'ask') {
    return [readers, ` will see this, and it waits on ${list(names)} until ${names.length > 1 ? 'each replies' : 'they reply'}.`, all];
  }
  return [readers, ' will see this.', `${all} It goes to ${list(names)} by name; nothing is owed back.`];
}

// The who chip's words (docs/reader.md): what Send does and, from the same
// words as the line above (audienceWords), who sees it, said short.
// "Tell fable · everyone here", "Whisper to fable · only you two",
// "Ask fable and warp · everyone here", or "Everyone here" with nobody named;
// posted elsewhere (place), "Tell fable · in the conversation", or
// "Everyone in the conversation".
function chipParts(state, names, everyone, options) {
  if (options.privateTo && state.choice !== 'whisper' && !state.switched)
    return [state.choice === 'ask' ? 'Ask ' : 'To ', options.privateTo + ' ', '· private'];
  if (options.wake && state.choice !== 'whisper' && !state.switched) {
    const wake = options.wake;
    if (wake.broadcast && (!names.length || state.choice !== 'ask')) return ['Tell everyone here', '', ''];
    if (names.length) return [state.choice === 'ask' ? 'Ask ' : 'Tell ', list(names), ''];
    if (wake.agents?.length > 1) return [`To the ${wake.agents.length} in this dossier`, '', ''];
    const agent = wake.agents?.[0] ?? wake.coordinator;
    return [agent ? `To ${agent}` : wake.agents ? 'To no agent' : 'Dossier agents', '', ''];
  }
  const [who] = audienceWords(state, names, everyone, options);
  const elsewhere = who.replace(/^Everyone in /, '');
  const short = who.startsWith('Only you and ') ? 'only you two' : who === 'Everyone in this topic' ? 'everyone here' : `in ${elsewhere}`;
  if (!names.length) return [who === 'Everyone in this topic' ? 'Everyone here' : who, '', ''];
  const verb = state.choice === 'whisper' ? 'Whisper to' : state.choice === 'ask' ? 'Ask' : 'Tell';
  // Keep the spoken and plain-text separator with the name. Flex drops its
  // trailing whitespace on phones, where the audience owns the visible gap.
  return [`${verb} `, `${list(names)} `, `· ${short}`];
}

export function chipWords(state, names, everyone = [], options = {}) {
  return chipParts(state, names, everyone, options).join('');
}

// Who the message goes to, in the composer's quiet line under the who chip
// (docs/reader.md, "Naming who a message is to"): "To auditor", or with
// nobody named "To everyone here" ("To everyone in the conversation" when
// posted elsewhere). It follows the writing as it is typed, so a leading
// @name shows here before Send.
export function toWords(names, place = null) {
  return names.length ? `To ${list(names)}` : place ? `To everyone in ${place}` : 'To everyone here';
}

function wakeDetail(wake, names) {
  if (wake.broadcast) return wake.everyone === null || wake.everyone === undefined ? '' : `all ${wake.everyone}, this once`;
  if (wake.coordinator) return 'who answers here';
  const count = wake.agents?.length;
  if (names.length) return count ? `and ${count === 1 ? 'one agent' : `the ${count}`} in this dossier` : '';
  if (count === 1) return 'in this dossier';
  if (count > 1) return list(wake.agents);
  return wake.agents ? 'name someone to wake them' : '';
}

// The word on Send: what pressing it does. A message to nobody by name is
// sent to the topic, so it says Send.
export function sendWord(state, names) {
  return state.choice === 'whisper' ? 'Whisper' : state.choice === 'ask' ? 'Ask' : names.length ? 'Tell' : 'Send';
}

function paintClass(element, name, on) {
  if (element.classList.contains(name) !== on) element.classList.toggle(name, on);
}

function paintWake(element, projection) {
  if (projection) paintValue(element.dataset, 'dossierWake', '');
  else if (element.dataset?.dossierWake !== undefined) delete element.dataset.dossierWake;
}

// Paints the choice and its line into row, the Send button's word, the who
// chip's words (chip, when the composer has one) and the writing field's
// dashed line; returns the choice. The choice is three chips
// tapped once (aria-pressed says which is on), never round buttons; an arrow
// key moves the choice along them, as it did on round buttons. The chips are
// made once per row, so a choice that keeps the focus keeps it across paints.
// lineHost: where the sentence saying who sees it goes, when not under the
// chips (the composer's who panel puts it first).
// place: where the writing is posted when that is not the topic being read (audienceWords).
// to: the quiet line that says who it goes to (toWords), when the composer has one.
export function paintChoice(row, { draft, names, kindOf, everyone, send, field, chip = null, lineHost = null, readOnly = false, answeringWhisper = false, replyDefault = false,
  answeringAsk = null, direct = false, place = null, privateTo = null, to = null, recipientPrompt = null, onChoose, nameOf = nameForId, wake = null }) {
  if (!row.querySelector('.intent-choice')) {
    const group = node('div', undefined, 'intent-choice');
    group.setAttribute('role', 'group'); group.setAttribute('aria-label', 'How this is sent');
    for (const [value, words] of CHOICES) {
      const chip = node('button', undefined, 'choice-chip'); chip.type = 'button'; chip.dataset.intent = value;
      chip.onclick = () => {
        if (chip.getAttribute('aria-pressed') !== 'true' || row.provisionalChoice) row.choose?.(value);
      };
      chip.append(words);
      group.append(chip);
    }
    group.addEventListener('keydown', event => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      const chips = [...group.querySelectorAll('button[data-intent]')].filter(chip => !chip.disabled);
      const at = chips.indexOf(event.target?.closest?.('button[data-intent]'));
      if (!step || at < 0) return;
      event.preventDefault();
      const next = chips[(at + step + chips.length) % chips.length];
      next.focus(); next.onclick();
    });
    const line = node('p', undefined, 'audience-line'); line.setAttribute('aria-live', 'polite');
    if (lineHost) { row.replaceChildren(group); lineHost.replaceChildren(line); } else row.replaceChildren(group, line);
  }
  row.choose = onChoose;
  const state = choiceOf(draft, names, kindOf, { answeringWhisper, replyDefault, answeringAsk, direct });
  // A press on the selected chip can confirm a choice the draft has not made.
  row.provisionalChoice = state.switched || (!answeringWhisper && infersReply(draft, names, kindOf, { replyDefault, answeringAsk }));
  const asker = names.includes(answeringAsk) ? nameOf(answeringAsk) : null;
  for (const chip of row.querySelectorAll('button[data-intent]')) {
    const value = chip.dataset.intent;
    const why = value === 'whisper' && !canWhisper(names, kindOf) ? (names.length > 1 ? WHISPER_TO_ONE
      : names.length === 1 && state.waitingForRecipient ? CHECKING_WHISPER_RECIPIENT : WHISPER_NEEDS_ONE)
      : value === 'ask' && !names.length ? ASK_NEEDS_SOMEONE : '';
    paintAttribute(chip, 'aria-pressed', String(value === state.choice));
    paintValue(chip, 'disabled', readOnly || Boolean(why));
    // Why a choice is greyed out is part of its name, as words a screen reader says after it.
    const label = value === 'ask' && asker ? `Ask ${asker} back (keeps the question open)` : WORDS[value];
    if (value === 'ask' && chip.textContent !== label) chip.textContent = label;
    paintAttribute(chip, 'aria-label', why ? `${label}, ${why}` : null);
  }
  const prompt = names.length ? null : recipientPrompt;
  const shownNames = names.map(nameOf), shownEveryone = everyone.map(nameOf);
  const projection = wake && state.choice !== 'whisper' ? { ...wake,
    agents: wake.agents?.map(nameOf), coordinator: wake.coordinator ? nameOf(wake.coordinator) : null } : null;
  const audience = { answeringWhisper, place, privateTo, wake: projection };
  const [who, words, more] = audienceWords(state, shownNames, shownEveryone, audience);
  const line = (lineHost ?? row).querySelector('.audience-line');
  paintClass(line, 'switched', state.switched);
  // Keep the live announcement intact across keystrokes. Compare each part
  // separately since the phone hides the last clause.
  const parts = line.childNodes ?? line.children;
  if (parts.length !== 3 || parts[0].textContent !== who ||
      (parts[1].className === 'switch-words') !== state.switched ||
      (parts[1].textContent ?? parts[1]) !== words || parts[2].textContent !== more) {
    line.replaceChildren(node('strong', who), state.switched ? node('span', words, 'switch-words') : words,
      node('span', more, 'audience-more'));
  }
  if (field) paintClass(field, 'whispering', state.choice === 'whisper');
  if (send && state.waitingForRecipient) paintValue(send, 'disabled', true);
  const word = send?.querySelector('.send-word');
  if (word) {
    const label = sendWord(state, names);
    if (word.textContent !== label) word.textContent = label;
  }
  // Painted on every keystroke: only a change is written, so a screen reader hears it once.
  if (to) { const words = toWords(shownNames, place);
    const label = projection ? wakeDetail(projection, shownNames) : asker && state.choice === 'tell' ? `Answering ${asker}'s question`
      : asker && state.choice === 'ask' ? `Asking ${asker} back · the question stays open` : words;
    const shown = to.firstElementChild;
    if (shown?.className !== 'to-note-words' || shown.textContent !== label) {
      to.replaceChildren(node('span', label, 'to-note-words'));
    }
    paintWake(to, projection);
    // The recipient prompt is already on the button that opens the picker.
    paintValue(to, 'hidden', Boolean(prompt) || Boolean(projection) && !label);
  }
  if (chip) {
    paintClass(chip, 'recipient-prompt', Boolean(prompt));
    const parts = prompt ? [prompt, '', ''] : chipParts(state, shownNames, shownEveryone, audience);
    const words = parts.join('');
    const label = chip.firstElementChild;
    if (label?.classList.contains('who-chip-label')) {
      parts.forEach((part, index) => {
        const word = label.children[index];
        if (word.textContent !== part) word.textContent = part;
      });
    } else if (chip.textContent !== words) chip.textContent = words;
    if (chip.title !== words) chip.title = words;
    paintWake(chip, projection);
    if (projection) {
      const spoken = [words, wakeDetail(projection, shownNames)].filter(Boolean).join(' · ');
      paintAttribute(chip, 'aria-label', spoken);
    } else {
      paintAttribute(chip, 'aria-label', chip.textContent?.trim() ? null : replyDefault ? 'Who sees this reply' : 'Who sees this message');
    }
    paintClass(chip, 'whispering', state.choice === 'whisper');
  }
  return state;
}

// Takes the choice away, as a private note or a closed composer has none.
export function clearChoice(row, field, send, lineHost = null, to = null) {
  row.replaceChildren(); lineHost?.replaceChildren(); row.choose = null;
  if (to) { to.textContent = ''; to.hidden = true; }
  field?.classList.remove('whispering');
  const word = send?.querySelector('.send-word');
  if (word) word.textContent = 'Send';
}

// Whether a message read in the Reader may be where a topic or a pipeline item
// came from: anything but an agent's whisper. A person's whisper counts as
// their Tell; the whole outcome then sees the topic or item, and the whisper
// only as a message they can't open (docs/whispers.md). Core refuses the rest.
export const mayStartFrom = source => !source?.whisper || source.author_kind === 'human';

// A whisper's card, read from the viewer's side: after the author's name,
// "· whisper to aim-ux" or "· whisper to you", and on the viewer's own
// whisper that has no answer yet, a muted "· no answer yet" (not a light).
// Repainting keeps one of each. The card's name says who, to whom, when and
// the marks of what it carries (item 127, docs/topic-reading.md), as the
// words of every other card do, then its words.
export function whisperWords(item, viewer, nameOf = nameForId) {
  return `whisper to ${item.private_to === viewer ? 'you' : nameOf(item.private_to)}`;
}
export function paintWhisperAuthor(author, item, viewer, doc = document, nameOf = nameForId) {
  let label = author.querySelector('.whisper-label'), wait = author.querySelector('.whisper-wait');
  const words = whisperWords(item, viewer, nameOf);
  if (!label) { label = doc.createElement('span'); label.className = 'whisper-label'; }
  detailText(label, ` · ${words}`);
  if (label.parentElement !== author) author.insertBefore(label, authorTimeAnchor(author));
  if (item.no_answer) {
    if (!wait) { wait = doc.createElement('span'); wait.className = 'whisper-wait'; wait.textContent = ' · no answer yet'; author.append(wait); }
  } else wait?.remove();
  const card = author.closest('.message-card');
  const time = author.querySelector('.message-time')?.querySelector('time')?.textContent;
  const carried = [...author.querySelectorAll('.carry')].map(mark => `, ${mark.getAttribute('aria-label')}`).join('');
  const spoken = `${nameOf(item.author_id)}, ${words}${time ? `, ${time}` : ''}${carried}. ${item.body}`;
  if (card && card.getAttribute('aria-label') !== spoken) card.setAttribute('aria-label', spoken);
}
