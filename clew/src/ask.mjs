// A public Ask on a single Clew card. The visit owns the confirmed Ask,
// authority and reply writer. This component needs no opening or history read.
import { formatNodes, withoutInlineEmphasis } from '../../web/message-format.mjs';

const minute = 60_000;
const day = 24 * 60 * minute;
const staleAsk = new Set(['QUESTION_CHANGED', 'QUESTION_WITHDRAWN', 'QUESTION_CLOSED', 'CHOICE_REVISION_STALE',
  'QUESTION_NOT_WAITING', 'NOT_WAITING', 'REVISION_CONFLICT', 'AUTHORITY_CHANGED', 'AUTHORITY_MISMATCH']);
const mounted = new WeakMap();

function node(doc, tag, className, text = '') {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  el.textContent = text;
  if (tag === 'button') el.type = 'button';
  return el;
}

// The stored prompt is the question the choices answer. Recover its original
// markup where possible, leaving the other paragraphs in authored order.
export function askWords(body, prompt, reader) {
  const address = /^@([\p{L}\p{N}_.-]+)[,:]?(?:\s+|$)/u;
  const clean = text => (text || '').trim().replace(address, (full, name) => name === reader ? '' : full);
  const unquote = text => text?.trim().replace(/^(?:>[^\n]*\n)+\s*\n/u, '');
  const words = clean(unquote(body));
  const question = clean(unquote(prompt));
  if (!words) return { question, description: '' };

  const lines = words.split(/\r?\n/u);
  function headline(start, end) {
    const original = lines.slice(start, end).join('\n');
    const before = lines.slice(0, start).join('\n').trimEnd();
    const after = lines.slice(end).join('\n').trimStart();
    return { question: clean(original) || question, description: [before, after].filter(Boolean).join('\n\n') };
  }
  const boundary = line => !line.trim() || line.trimStart().startsWith('>');
  const firstBreak = lines.findIndex(boundary);
  const firstEnd = firstBreak < 0 ? lines.length : firstBreak;
  if (!question) return headline(0, firstEnd);

  const fold = text => text.trim().replace(/\s+/gu, ' ');
  const linkLabels = !question.includes('](');
  const plain = text => withoutInlineEmphasis(text, { linkLabels });
  const wanted = fold(question), label = plain(wanted);
  function same(text, prompt) {
    return text === prompt || (prompt.length > 1 &&
      (prompt.endsWith('…') && text.startsWith(prompt.slice(0, -1)) ||
       prompt.startsWith('…') && text.endsWith(prompt.slice(1))));
  }
  function matches(text) {
    const folded = fold(text);
    // Compare the original first. A cutoff can split a pair of bold marks.
    return same(folded, wanted) || same(plain(folded), label);
  }
  // The CLI selects the last matching paragraph. It omits initial names
  // from each line, but only the reader's plain address may be hidden.
  const unaddressed = line => line.trim().replace(/^(?:@[\p{L}\p{N}_.-]+[,:]?(?:\s+|$))+/u, '');
  for (let end = lines.length; end > 0;) {
    if (boundary(lines[end - 1])) { end--; continue; }
    let start = end - 1;
    while (start && !boundary(lines[start - 1])) start--;
    const paragraph = lines.slice(start, end);
    if (matches(paragraph.join(' '))) return headline(start, end);
    if (paragraph.some(line => line.trimStart().startsWith('@')) && matches(paragraph.map(unaddressed).join(' ')))
      return headline(start, end);
    end = start;
  }
  // Without a question mark the CLI can store just the first line. A
  // topic wait instead stores a body prefix, sometimes across paragraphs.
  if (matches(lines[0]) || matches(unaddressed(lines[0]))) return headline(0, 1);
  const full = fold(words);
  // Team caps the prompt at 280 characters and topic waits at 300.
  const clipped = [280, 300].includes(Array.from(prompt).length);
  if (full === wanted || (clipped && full.startsWith(wanted)) || plain(full) === label) return headline(0, firstEnd);
  return { question, description: words };
}

export function paintAskWords(host, { question, description }) {
  const doc = host.ownerDocument;
  for (const [name, text] of [['question', question], ['description', description]]) {
    if (!text) continue;
    const block = node(doc, name === 'question' ? 'h2' : 'div', 'clew-ask-' + name);
    block.append(...formatNodes(text, { doc }));
    for (const marker of block.querySelectorAll('.md-marker')) {
      if (marker.textContent === '•') marker.classList.add('md-bullet');
    }
    // Keep the current Ask and any unsent reply mounted for local links too.
    for (const link of block.querySelectorAll('a[href]')) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
    host.append(block);
  }
}

// Keep the original button identities, ordinals and handlers in both
// renderers. Expanding the choices is entirely local.
export function showSuggested(buttons, preferred) {
  if (buttons.length <= 3 || !buttons[preferred]) return;
  const alternatives = buttons.filter((_, index) => index !== preferred);
  const group = buttons[0].parentElement;
  buttons[0].before(buttons[preferred]);
  for (const el of alternatives) el.hidden = true;
  const more = node(buttons[0].ownerDocument, 'button', 'clew-ask-link clew-ask-alternatives',
    'Show ' + alternatives.length + ' more options');
  more.onclick = event => {
    if (more.getAttribute('aria-disabled') === 'true') return;
    // The first alternative takes the place of the disclosure. A second
    // click at that point can target a different button and reset detail to 1.
    if (event.detail) group.addEventListener('click', next => {
      if (next.detail && next.timeStamp - event.timeStamp < 600 &&
          Math.hypot(next.clientX - event.clientX, next.clientY - event.clientY) <= 8) {
        next.preventDefault();
        next.stopImmediatePropagation();
        // WebKit blurs the focused choice on the second mouse down.
        alternatives[0].focus({ preventScroll: true });
      }
    }, { capture: true, once: true });
    for (const el of alternatives) el.hidden = false;
    more.remove();
    alternatives[0].focus();
  };
  alternatives.at(-1).after(more);
}

export function askRequest({ instanceId, authority, ask }, action, operationId) {
  const expected = { authority: {
    authority_id: authority.authority_id, authority_epoch: authority.authority_epoch,
  } };
  const { kind, args } = action;
  if (kind === 'message.choose' || kind === 'message.answer') {
    expected.message_revision = ask.revision;
  }
  if (kind === 'message.answer') expected.answer_revision = ask.answerRevision ?? 0;
  return { v: 1, instance_id: instanceId, operation_id: operationId, kind,
    target: { message_id: ask.id }, expected, args };
}

export function askResult(receipt, request, ask, firstAttempt = false) {
  if (!receipt || receipt.instance_id !== request.instance_id ||
      receipt.operation_id !== request.operation_id || receipt.kind !== request.kind) return null;
  if (receipt.status === 'rejected' && staleAsk.has(receipt.error?.code) &&
      (receipt.recorded === true || firstAttempt)) return { state: 'stale' };
  if (receipt.recorded !== true) return null;
  if (receipt.status === 'rejected') return { state: 'refused' };
  const result = receipt.result;
  if (receipt.status !== 'committed' || receipt.error || result?.message_id !== ask.id) return null;
  const { args } = request;
  switch (request.kind) {
    case 'message.choose':
      if (result.choice?.ordinal !== args.ordinal || result.choice.option !== ask.options[args.ordinal] ||
          typeof result.choice.reply_id !== 'string' || !result.choice.reply_id) return null;
      break;
    case 'message.answer': {
      const revision = request.expected.answer_revision;
      if (result.answer !== args.answer || !Number.isSafeInteger(result.answer_revision)) return null;
      if (result.changed === false) {
        if (result.answer_revision !== revision || Object.hasOwn(result, 'reply_id')) return null;
      } else if (result.changed !== true || result.answer_revision !== revision + 1 ||
          typeof result.reply_id !== 'string' || !result.reply_id) return null;
      break;
    }
    case 'ask.snooze':
      if (result.until_ms !== args.until_ms) return null;
      break;
    default:
      return null;
  }
  return { state: 'saved', result };
}

function dayAt(now, offset, hour) {
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset, hour).getTime();
}

function snoozeTime(until, weekday = true) {
  return new Intl.DateTimeFormat('en-US', {
    ...(weekday && { weekday: 'short' }),
    hour: 'numeric', minute: '2-digit',
  }).format(until).replace(',', '');
}

function localTimeValue(date) {
  const pad = number => String(number).padStart(2, '0');
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-') +
    'T' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

export function snoozeDeadline(value, now) {
  const date = new Date(value);
  const until = date.getTime();
  return Number.isFinite(until) && localTimeValue(date) === value && until > now && until <= now + 365 * day
    ? until : null;
}

export function laterMenu(opener, now, select, signal) {
  const doc = opener.ownerDocument;
  const button = (label, run, time = null) => {
    const el = node(doc, 'button', 'clew-ask-link', label);
    if (time) {
      el.classList.add('clew-ask-preset');
      el.append(' ', node(doc, 'span', 'clew-ask-preset-time', time));
    }
    el.addEventListener('click', run, { signal });
    return el;
  };
  const dialog = node(doc, 'dialog', 'clew-ask-later');
  dialog.setAttribute('aria-label', 'Snooze until');
  const pick = node(doc, 'input');
  pick.type = 'datetime-local';
  pick.value = localTimeValue(new Date(dayAt(now, 1, 9)));
  const label = node(doc, 'label', '', 'Pick a time');
  label.append(pick);
  const notice = node(doc, 'p', 'clew-ask-status');
  notice.setAttribute('role', 'status');
  const choose = until => {
    dialog.close();
    select(until);
  };
  const today = new Date(now);
  const evening = today.getHours() < 17;
  const weekday = today.getDay();
  const monday = (8 - weekday) % 7 || 7;
  const presets = [
    ['In 1 hour', now + 60 * minute, false],
    [evening ? 'This evening' : 'Tomorrow evening', dayAt(now, evening ? 0 : 1, 18), !evening],
    ['Tomorrow', dayAt(now, 1, 9), true],
    [weekday >= 5 || !weekday ? 'Monday' : 'Next Monday', dayAt(now, monday, 9), true],
  ];
  dialog.append(
    node(doc, 'h3', '', 'Snooze until'),
    ...presets.map(([label, until, withDay]) => button(label, () => choose(until), snoozeTime(until, withDay))),
    label,
    button('Snooze', () => {
      const until = snoozeDeadline(pick.value, Date.now());
      if (until !== null) choose(until);
      else notice.textContent = 'Choose a valid time within the next 365 days.';
    }),
    notice,
    button('Cancel', () => dialog.close()),
  );
  const dispose = () => {
    dialog.remove();
    opener.setAttribute('aria-expanded', 'false');
  };
  signal.addEventListener('abort', dispose, { once: true });
  dialog.addEventListener('close', () => {
    signal.removeEventListener('abort', dispose);
    const restore = doc.activeElement === doc.body || dialog.contains(doc.activeElement);
    dispose();
    if (restore && opener.isConnected) opener.focus({ preventScroll: true });
  }, { once: true });
  doc.body.append(dialog);
  opener.setAttribute('aria-expanded', 'true');
  dialog.showModal();
}

export function mountAsk(host, { ask: item, stamp, api, instanceId, authority, signal: visit, openReply, settled, refreshAsk, showReceipt }) {
  visit.throwIfAborted();
  mounted.get(host)?.abort();
  const life = new AbortController();
  mounted.set(host, life);
  const signal = AbortSignal.any([visit, life.signal]);
  const doc = host.ownerDocument, win = doc.defaultView;
  const ask = { ...item, options: [...(item.options ?? [])], goAhead: item.goAhead && { ...item.goAhead } };
  const { authority_id, authority_epoch } = authority();
  const pinned = { authority_id, authority_epoch };
  const alive = () => {
    if (signal.aborted || card.parentNode !== host) return false;
    const active = authority();
    return active.authority_id === pinned.authority_id && active.authority_epoch === pinned.authority_epoch;
  };
  const card = node(doc, 'article', 'clew-ask');
  card.setAttribute('aria-label', 'Ask from ' + ask.author);
  const choices = node(doc, 'div', 'clew-ask-options');
  const links = node(doc, 'div', 'clew-ask-links');
  const status = node(doc, 'p', 'clew-ask-status');
  status.setAttribute('role', 'status');
  status.tabIndex = -1;
  const footer = node(doc, 'div', 'clew-ask-feedback');
  footer.append(status);
  const optionButtons = [];
  let pending, busy = false, finished = false;

  function button(parent, label, className, act) {
    const el = node(doc, 'button', className, label);
    el.addEventListener('click', () => {
      if (alive() && el.getAttribute('aria-disabled') !== 'true') act(el);
    }, { signal });
    parent.append(el);
    return el;
  }

  const retry = button(footer, 'Check and retry', 'clew-ask-link', () => void submit(true));
  retry.hidden = true;
  function paintControls() {
    for (const el of card.querySelectorAll('button')) {
      const blocked = busy || (el === retry ? !pending : finished || Boolean(pending));
      el.setAttribute('aria-disabled', String(blocked));
    }
    card.setAttribute('aria-busy', String(busy));
  }
  function start(kind, args, pressed) {
    const request = askRequest({ instanceId, authority: pinned, ask }, { kind, args }, win.crypto.randomUUID());
    pending = { request, pressed };
    pressed.classList.add('clew-ask-pressed');
    if (optionButtons.includes(pressed)) pressed.setAttribute('aria-pressed', 'true');
    void submit(false);
  }

  function finish(result, label, until) {
    if (!alive()) return;
    const ownsFocus = card.contains(doc.activeElement);
    const bottom = host.getBoundingClientRect().bottom;
    const above = bottom <= (win.visualViewport?.offsetTop ?? 0);
    function receipt() {
      status.className = 'clew-ask-result';
      if (label) {
        status.replaceChildren('You chose ', node(doc, 'span', '', label));
      } else {
        status.textContent = until === undefined ? 'You answered' : 'Snoozed until ' + snoozeTime(until);
      }
      status.title = status.textContent;
      return status;
    }
    let focus;
    if (showReceipt) focus = showReceipt(receipt);
    else host.replaceChildren(receipt());
    settled?.(result);
    // A change above the viewport must move scroll by the same delta as
    // the following text. If native anchoring already did that, delta is 0.
    if (above && host.isConnected) {
      const delta = host.getBoundingClientRect().bottom - bottom;
      if (delta) {
        const desired = win.scrollY + delta;
        const scroll = Math.max(0, Math.ceil(desired));
        const fraction = scroll - desired;
        // Browsers round viewport scrolling to whole CSS pixels. Leave
        // the fractional part in the saved row's block end.
        if (fraction > 0 && fraction < 1) status.style.paddingBlockEnd = fraction + 'px';
        win.scrollTo({ top: scroll, behavior: 'instant' });
      }
    }
    if (ownsFocus && status.isConnected) (focus || status).focus({ preventScroll: true });
  }

  // A lost response keeps the exact request. Check its receipt before
  // attempting the same operation again, including after a failed check.
  async function submit(rechecking) {
    if (!alive() || busy || !pending) return;
    const { request, pressed } = pending;
    busy = true;
    if (!rechecking) status.textContent = '';
    paintControls();
    const lookup = async () => {
      try {
        const receipt = await api.view('operation', { operation_id: request.operation_id }, {
          signal, readClass: 'foreground',
        });
        return askResult(receipt, request, ask);
      } catch {
        return null;
      }
    };
    let outcome = rechecking ? await lookup() : null;
    if (!outcome && alive()) {
      try {
        const receipt = await api.command(request, { signal, beforeCommand() {
          if (!alive()) throw new DOMException('The Ask was closed.', 'AbortError');
        } });
        outcome = askResult(receipt, request, ask, !rechecking);
      } catch (error) {
        // Api may wrap an HTTP refusal in an AttemptError.
        outcome = askResult(error?.details, request, ask, !rechecking);
      }
      if (!outcome && alive()) outcome = await lookup();
    }
    if (!alive()) return;
    const ownsFocus = card.contains(doc.activeElement);
    busy = false;
    if (!outcome) {
      status.textContent = 'Couldn’t confirm this update.';
      retry.hidden = false;
      paintControls();
      if (ownsFocus) retry.focus({ preventScroll: true });
      return;
    }
    pending = null;
    if (outcome.state !== 'saved') retry.hidden = true;
    pressed.classList.remove('clew-ask-pressed');
    if (optionButtons.includes(pressed)) pressed.setAttribute('aria-pressed', 'false');
    if (outcome.state === 'stale') {
      finished = true;
      status.textContent = 'This Ask changed. Open it again to review it.';
      paintControls();
      if (ownsFocus) status.focus({ preventScroll: true });
      refreshAsk?.(ask.id);
      return;
    }
    if (outcome.state === 'refused') {
      status.textContent = request.kind === 'ask.snooze' ? 'Couldn’t snooze this Ask. Try again.'
        : 'Couldn’t save your answer. Try again.';
      paintControls();
      if (ownsFocus) pressed.focus({ preventScroll: true });
      return;
    }
    const until = request.kind === 'ask.snooze' ? outcome.result.until_ms : undefined;
    paintControls();
    finish(outcome.result, until === undefined ? pressed.textContent : null, until);
  }

  const author = node(doc, 'p', 'clew-ask-author', ask.author + ' asks you');
  if (stamp) {
    const meta = node(doc, 'header', 'message-meta');
    const clock = node(doc, 'span', 'clew-ask-time');
    clock.append(stamp.time);
    meta.append(clock, author);
    card.append(stamp.day, meta);
  } else card.append(author);
  paintAskWords(card, ask);
  if (ask.canChoose) {
    if (ask.goAhead) {
      choices.classList.add('clew-ask-permission');
      for (const [answer, label] of [['yes', ask.goAhead.yes || 'Go ahead'], ['no', ask.goAhead.no || 'Skip']]) {
        optionButtons.push(button(choices, label, answer === 'yes' ? 'clew-ask-choice' : 'clew-ask-link',
          el => start('message.answer', { answer }, el)));
      }
    } else {
      ask.options.forEach((label, ordinal) => optionButtons.push(button(choices, label, 'clew-ask-choice',
        el => start('message.choose', { ordinal }, el))));
    }
  }
  for (const option of optionButtons) option.setAttribute('aria-pressed', 'false');
  if (optionButtons.length) card.append(choices);
  if (!ask.goAhead) showSuggested(optionButtons, ask.options.indexOf(ask.compactDefault));
  if (ask.canWrite) {
    button(links, 'Answer in your own words', 'clew-ask-link', async el => {
      busy = true;
      status.textContent = '';
      paintControls();
      try {
        await openReply(ask.id, result => {
          // The writer calls back only after Core confirms the exact reply.
          if (result?.answered_ask?.id === ask.id) finish(result);
        });
      } catch {
        if (alive()) status.textContent = 'Couldn’t open your reply. Try again.';
      }
      if (alive()) {
        busy = false;
        paintControls();
        if (status.textContent && card.contains(doc.activeElement)) el.focus({ preventScroll: true });
      }
    });
  }
  if (ask.canSnooze && (optionButtons.length || ask.snoozeWithoutChoices)) {
    const later = button(links, 'Remind me later', 'clew-ask-link', el => laterMenu(el, Date.now(),
      until => { if (alive()) start('ask.snooze', { until_ms: until }, el); }, signal));
    later.setAttribute('aria-haspopup', 'dialog');
    later.setAttribute('aria-expanded', 'false');
  }
  if (links.childElementCount) card.append(links);
  if (ask.otherwise) card.append(node(doc, 'p', 'clew-ask-otherwise', ask.otherwise));
  card.append(footer);
  signal.addEventListener('abort', () => {
    card.remove();
    status.remove();
    if (mounted.get(host) === life) mounted.delete(host);
  }, { once: true });
  host.replaceChildren(card);
}
