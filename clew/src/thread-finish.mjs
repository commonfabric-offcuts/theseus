import { messageWriter } from '../../web/message-attribution.mjs';
import { messagePreview } from '../../web/message-preview.mjs';
import { faceTone, initials } from './cards.mjs';

function elapsed(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 60000) return 'Less than a minute, ';
  const unit = ms < 3600000 ? 'minute' : ms < 86400000 ? 'hour' : 'day';
  const count = Math.floor(ms / { minute: 60000, hour: 3600000, day: 86400000 }[unit]);
  return count + ' ' + unit + (count === 1 ? ', ' : 's, ');
}

// Only describe the visible exchange. An arbitrary final reply does not
// establish that the requested result was delivered.
export function recap({ thread, cover, size, reader, nameOf }, doneMs) {
  const messages = thread.messages;
  const helpers = new Set(messages.filter(item => !item.removal && !item.withdrawal && !item.withheld && !item.whisper)
    .map(messageWriter).filter(id => id && id !== reader));
  const n = messages.length;
  const opening = messagePreview(messages[0])?.trim();
  return {
    title: thread.title,
    opening: opening && opening !== thread.title.trim()
      ? [messageWriter(messages[0]) === reader ? 'You asked' : 'Began with', opening] : null,
    finished: cover?.payload?.text || 'Marked done',
    took: elapsed(doneMs - messages[0].sent_ms) + n + (n < size ? '+ messages' : n === 1 ? ' message' : ' messages'),
    thanks: Array.from(helpers, id => ({ name: nameOf(id), tone: faceTone(id) })),
  };
}

const green = '#7fd6a4';
const ease = 'cubic-bezier(.3,.9,.3,1)';
const reduced = doc => doc.hidden || doc.defaultView.matchMedia('(prefers-reduced-motion: reduce)').matches;
const draw = { clipPath: ['inset(0 100% 0 0)', 'inset(0)'] };

// Both halves use the confirmation time. Loading the topic page consumes
// part of that interval, and never extends it by replaying the whole finish.
function motion(doc, signal, result) {
  const animations = [];
  const stop = new AbortController();
  const start = result.started;
  const play = (node, frames, duration, delay = 0, fill = 'both') => {
    const offset = delay - (Date.now() - start);
    if (offset + duration <= 0) return;
    animations.push(node.animate(frames, { duration, delay: offset, fill, easing: ease }));
  };
  const finish = () => stop.abort();
  const skip = event => {
    result.started = null;
    if (event.type === 'keydown' && !event.isComposing && !event.repeat &&
        !event.target.closest('input, textarea, select, [contenteditable], [role=textbox], #reply')) {
      if (event.key === 'Enter' && !event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey &&
          (event.target === doc.body || event.target.matches('#thread-title, #mark-done, .message-card'))) result.skip = 'next';
    }
    // Leave native keyboard behavior in place, including editing shortcuts.
    finish();
  };
  const options = { capture: true, signal: stop.signal };
  doc.defaultView.addEventListener('keydown', skip, options);
  doc.addEventListener('visibilitychange', skip, options);
  signal.addEventListener('abort', finish, options);
  const ended = new Promise(resolve => stop.signal.addEventListener('abort', () => {
    for (const a of animations) a.cancel();
    resolve();
  }));
  return { play, finish, ended };
}

export async function playFinish(doc, signal, result) {
  if (signal.aborted || reduced(doc)) return;
  result.started = Date.now();
  const win = doc.defaultView;
  const button = doc.getElementById('mark-done');
  const messages = doc.getElementById('messages');
  const title = doc.getElementById('thread-title').getBoundingClientRect();
  const y = Math.max(26, Math.min(win.innerHeight - 30, title.top + 13));
  const line = doc.createElement('i');
  line.className = 'finish-line';
  line.style.left = Math.max(6, title.left - 26) + 'px';
  line.style.top = y + 'px';
  line.style.height = Math.max(24, Math.min(win.innerHeight, button.getBoundingClientRect().bottom) - y) + 'px';
  const { play, finish, ended } = motion(doc, signal, result);
  const timer = win.setTimeout(finish, 620);
  try {
    doc.body.append(line);
    button.classList.add('finishing');
    play(button, { backgroundColor: green, color: 'var(--own)', borderColor: green }, 200);
    play(button.firstElementChild, draw, 200);
    play(line, [{ transform: 'scaleX(1)', backgroundColor: 'var(--way)' },
      { transform: 'scaleX(2.4)', backgroundColor: green, offset: .35 }, { transform: 'scaleX(1)' }], 300);
    play(line, { scale: ['1 1', '1 0'] }, 460, 280);
    // Do not reflow the feed. The draft and reading anchor must survive Undo.
    const visible = [...messages.querySelectorAll(':scope > .message-card')].filter(node => {
      const rect = node.getBoundingClientRect();
      return rect.height && rect.bottom > 0 && rect.top < win.innerHeight;
    });
    visible.slice(-6).reverse().forEach((card, index) => {
      const delay = 190 + index * 38;
      play(card, { transform: ['none', 'translate(-60px,-40px) scale(.7)'] }, 500, delay);
      play(card, { opacity: [1, 0] }, 320, delay);
    });
    play(messages, { clipPath: ['inset(0)', 'inset(0 0 100% 0)'] }, 520, 190);
    play(button.parentElement, { opacity: [1, 0] }, 320, 190);
    await ended;
  } finally {
    finish();
    win.clearTimeout(timer);
    line.remove();
    button.classList.remove('finishing');
  }
}

export function showRecap(doc, signal, result, undo) {
  const host = doc.getElementById('finished-thread'), summary = result.summary;
  function add(parent, tag, words, name) {
    const node = doc.createElement(tag);
    if (words) node.textContent = words;
    if (name) node.className = name;
    parent.append(node);
    return node;
  }
  const title = add(host, 'h2', summary.title);
  const mark = add(title, 'span', '', 'finish-mark');
  mark.setAttribute('aria-hidden', 'true');
  const disc = add(mark, 'i', '', 'disc'), tick = add(disc, 'i', '', 'tick'), ring = add(mark, 'i', '', 'ring');
  const rows = add(host, 'dl');
  const details = [['Finished', summary.finished], ['Took', summary.took]];
  if (summary.opening) details.unshift(summary.opening);
  for (const [label, value] of details) {
    add(rows, 'dt', label);
    add(rows, 'dd', value);
  }
  add(rows, 'dt', 'Thanks to');
  const helpers = add(rows, 'dd', summary.thanks.length ? '' : '—');
  const hands = summary.thanks.map(({ name, tone }) => {
    const person = add(helpers, 'span', '', 'helper');
    const face = add(person, 'b', initials(name), 'message-face');
    face.dataset.tone = tone;
    face.setAttribute('aria-hidden', 'true');
    person.append(name);
    const hand = add(person, 'i', '🙌');
    hand.setAttribute('aria-hidden', 'true');
    return hand;
  });
  const actions = add(host, 'div');
  const next = add(actions, 'button', 'Next thread');
  next.type = 'button';
  add(next, 'kbd', 'Return');
  const active = doc.getElementById('topic-active');
  const update = () => { next.hidden = !active.querySelector('a'); };
  const observer = new MutationObserver(update);
  observer.observe(active, { childList: true });
  update();
  next.onclick = () => active.querySelector('a')?.click();
  const back = add(actions, 'button', 'Undo');
  back.type = 'button';
  add(back, 'kbd', '⌘Z');
  back.setAttribute('aria-keyshortcuts', 'Meta+Z');
  back.onclick = undo;
  host.hidden = false;
  signal.addEventListener('abort', () => {
    observer.disconnect();
    host.hidden = true;
    host.replaceChildren();
  }, { once: true });

  const focus = () => {
    if (!signal.aborted && !next.hidden && (doc.activeElement === doc.body || doc.activeElement === active.firstElementChild))
      next.focus({ preventScroll: true });
  };
  if (result.skip === 'next' && !next.hidden) next.click();
  else if (!result.started || reduced(doc) || Date.now() - result.started >= 1400) focus();
  else {
    const { play, finish, ended } = motion(doc, signal, result);
    const timer = setTimeout(focus, Math.max(0, 1400 - (Date.now() - result.started)));
    ended.then(() => clearTimeout(timer));
    play(disc, [{ transform: 'scale(.2)', opacity: 0 }, { transform: 'scale(1.35)', opacity: 1, offset: .55 },
      { transform: 'scale(1)', opacity: 1 }], 340, 620);
    play(tick, draw, 200, 770);
    play(ring, { transform: ['scale(1)', 'scale(2.9)'], opacity: [.9, 0] }, 520, 730, 'none');
    [...rows.children, actions].forEach((node, index) => {
      play(node, { transform: ['translateY(9px)', 'none'], opacity: [0, 1] }, 260, 710 + 32 * index);
    });
    hands.forEach((hand, index) => play(hand, [
      { transform: 'scale(.4)', opacity: 0 }, { transform: 'scale(1.65)', opacity: 1, offset: .3 },
      { transform: 'scale(1.4)', opacity: 1, offset: .75 }, { transform: 'scale(1)', opacity: 0 },
    ], 1050, 1040 + 130 * index, 'none'));
    const today = doc.querySelector('#threads .done-today');
    const dots = [...today?.firstElementChild.children ?? []];
    const dot = dots.find(node => node.dataset.operation === result.done.operation_id);
    const rect = dot?.getBoundingClientRect();
    if (rect?.width && rect.bottom > 0 && rect.top < doc.defaultView.innerHeight) {
      const pulse = add(dot, 'i', '', 'ring');
      ended.then(() => pulse.remove());
      play(dot, [{ transform: 'scale(0)' }, { transform: 'scale(1.9)', offset: .32 },
        { transform: 'scale(.86)', offset: .62 }, { transform: 'scale(1)' }], 430, 970);
      play(pulse, { transform: ['scale(.6)', 'scale(3.6)'], borderWidth: ['5px', '1px'], opacity: [1, 0] }, 560, 970, 'none');
      dots.filter(node => node !== dot).reverse().forEach((node, i) => play(node, [
        { transform: 'none' }, { transform: 'translateX(-3px) scale(1.18)', offset: .4 }, { transform: 'none' },
      ], 260, 1040 + 45 * i, 'none'));
      play(today.lastElementChild, { color: [green, 'var(--read)'], transform: ['translateY(5px)', 'none'] }, 900, 970, 'none');
    }
    const end = setTimeout(finish, Math.max(2100 + 130 * hands.length, 1300 + 45 * dots.length));
    ended.then(() => clearTimeout(end));
  }
}
