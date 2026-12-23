import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { choiceControls } from '../web/ask-choice-controls.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { configureCoverActions, coverSheet, paintSharedCoverLinks } from '../web/dossier-cover.mjs';
import { TopicSharedLinks } from '../web/topic-shared-links.mjs';

const ctx = { topicId: 'trail', rootId: 'map', viewer: 'ranger', nameOf: id => id };
const example = { owner: 'ranger', by: 'painter', revision: 1, root_id: 'map', waiting: [],
  birth: { nature: 'Build', done_when: 'All tiles are ready.' },
  stands: 'The **map** is ready. Some paths are blocked.' };
const track = '| Step | State |\n| --- | --- |\n| Draw | done |\n| **Check** path | now |\n| Export | next |';
const slot = '| Slot | Work |\n| --- | --- |\n| Now | Paint tiles |\n| Next | Check legend |';
function sheet(patch = {}, context = ctx) {
  const doc = miniDocument(), create = doc.createElement;
  doc.createElement = tag => Object.defineProperties(create(tag), {
    ownerDocument: { value: doc }, childNodes: { get() { return this.children; } },
  });
  return coverSheet(doc, { ...example, ...patch }, context);
}

test('1454 a single switch follows the short status and reveals all section headings in reading order', () => {
  const keys = ['Why', 'What', 'How', 'When', 'Who', 'Where', 'Settled', 'Log'];
  const sections = keys.map(key => ({ key: key.toLowerCase(), text: key === 'How' ? track : key + ' detail', at_ms: 1500000000000 }));
  const card = sheet({ sections: sections.reverse(), payload: { text: 'The map', kind: 'answer' } });
  const header = card.querySelector('.cover-header');
  assert.equal(header.text, 'BuildDelivered');
  assert.equal(header.querySelector('.cover-keeper, .cover-next'), null);
  assert.equal(card.querySelector('.cover-brief').text, 'The map is ready.');
  assert.equal(card.querySelector('.cover-heading').querySelector('.cover-label'), null);
  const button = card.querySelector('.cover-deep-toggle'), body = card.querySelector('.cover-deep-body');
  assert.equal(button.text, 'Deep dive');
  assert.equal(button.getAttribute('aria-controls'), body.id);
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(body.hidden, true);
  assert.equal(card.querySelectorAll('.cover-deep-toggle').length, 1);
  assert.equal(card.querySelector('.cover-deep-row').children[0], button);
  assert.deepEqual(card.children.map(child => child.className), [
    'cover-line cover-header', 'cover-line cover-heading', 'cover-line cover-now', 'cover-deep-row', 'cover-deep-body',
  ]);
  button.onclick({ stopPropagation() {} });
  assert.equal(body.hidden, false);
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.equal(body.querySelector('.cover-keeper').text, 'painter');
  assert.equal(body.querySelector('.cover-full-status').text, 'Where it standsThe map is ready. Some paths are blocked.');
  assert.deepEqual(body.querySelectorAll('.cover-section-label').map(n => n.text), keys);
  const fields = body.querySelectorAll('details.cover-structured-section');
  assert.equal(fields.length, keys.length);
  assert.ok(fields.every(field => !field.open && field.querySelector('.cover-section-written')));
  assert.equal(body.querySelector('.cover-section-count, .cover-section-peek, .cover-shape-progress'), null);
  assert.equal(body.children[2].classList.contains('cover-criterion'), true);
  assert.equal(body.children.at(-2).classList.contains('cover-payload'), true);
  assert.equal(body.children.at(-1).classList.contains('cover-footer'), true);
  assert.equal(card.querySelector('[title]'), null);
});

test('1454 NOW uses only the current How step, for both strip formats', () => {
  for (const [text, expected] of [[track, 'Check path'], [track.replace('now', 'Now').replace('done', 'Done'), 'Check path'], [slot, 'Paint tiles']]) {
    const card = sheet({ sections: [{ key: 'how', text }] });
    const current = card.querySelector('[aria-current="step"]');
    assert.equal(current.querySelector('.cover-track-name, .cover-slot-detail').text, expected);
    assert.equal(card.querySelector('.cover-now-label').text, 'NOW');
    if (text.includes('Done')) assert.equal(card.querySelector('.cover-track-step').dataset.state, 'done');
    assert.equal(card.querySelector('.cover-now-step').text, expected);
    assert.equal(sheet({ sections: [{ key: 'when', text }] }).querySelector('.cover-now'), null);
    assert.equal(sheet({ sections: [{ key: 'how', text: text.replace(/now/i, 'later') }] }).querySelector('.cover-now'), null);
  }
  const tracking = sheet({ birth: { nature: 'Tracking' }, sections: [{ key: 'when', text: 'Friday' }] });
  assert.equal(tracking.querySelector('.cover-header').text, 'Tracking');
  assert.equal(tracking.querySelector('.cover-deep-body').querySelector('.cover-next').text, 'next Friday');
  assert.equal(tracking.querySelector('.cover-now'), null);
});

test('1454 status and current step keep all 300 characters and use bounded lines', () => {
  const long = 'x'.repeat(299) + '.';
  const card = sheet({ stands: long + ' Next.', sections: [{ key: 'how', text: slot.replace('Paint tiles', long) }] });
  assert.equal(card.querySelector('.cover-brief').text, long);
  assert.equal(card.querySelector('.cover-now-step').text, long);
  assert.equal(card.querySelector('.cover-stands').text, long + ' Next.');
  const css = readFileSync(new URL('../web/stack-look.css', import.meta.url), 'utf8');
  assert.match(css, /\.cover-brief\s*\{[^}]*-webkit-line-clamp:\s*2\b/);
  assert.match(css, /\.cover-now-step\s*\{[^}]*white-space:\s*nowrap[^}]*text-overflow:\s*ellipsis/);
});

test('1454 two current questions retain their choices and Reply action without counts or review controls', () => {
  const replies = [];
  const choices = { learn() {}, state() {}, staleState() {}, other: (ask, button) => replies.push([ask.ask_id, button]) };
  const ask = { actor_id: 'ranger', author_id: 'guide', text: 'Which trail?', default: 'East', options: ['East', 'West'],
    can_choose: true, revision: 1, can_close_stale: true, sent_ms: 1700000000000 };
  const waiting = [{ ...ask, ask_id: 'second', ask_seq: 20 }, { ...ask, ask_id: 'first', ask_seq: 10 }];
  const card = sheet({ waiting }, { ...ctx, waitActions: () => ({ choices }) });
  const area = card.querySelector('.cover-reader-waits');
  assert.equal(area.getAttribute('role'), 'group');
  assert.equal(area.querySelector('.cover-wait-block-title, .ask-review-trigger'), null);
  assert.doesNotMatch(area.text, /Waits on you|oldest first|Other…/);
  assert.deepEqual(area.children.map(n => n.dataset.questionSource), ['first', 'second']);
  const row = area.children[0];
  assert.match(row.querySelector('.cover-wait-byline').text, /^guide · /);
  assert.match(row.querySelector('.cover-wait-source').href, /message=first/);
  assert.equal(row.querySelector('.cover-wait-question').text, ask.text);
  assert.deepEqual(row.querySelectorAll('button.ask-choice-chip:not(.ask-choice-close)').map(n => n.text), ['East\u00a0· default', 'West', 'Reply…']);
  const reply = row.querySelector('.ask-choice-other');
  reply.onclick({ stopPropagation() {} });
  assert.deepEqual(replies, [['first', reply]]);
  assert.ok(waiting.every(row => row.can_close_stale));
  assert.deepEqual(area.querySelectorAll('.ask-choice-close').map(n => n.text), ['Close as stale', 'Close as stale']);
});

function mountedLinks(t) {
  const doc = miniDocument(), host = doc.byId('host');
  doc.querySelectorAll = selector => host.querySelectorAll(selector);
  const data = { ...example, payload: { kind: 'answer', text: 'Guide', link: 'https://example.org/guide' } };
  let items = [], fullPaint = false, failure;
  const links = new TopicSharedLinks({
    topicId: ctx.topicId, limit: 10, current: () => true,
    read: async () => {
      if (failure) {
        const error = failure;
        failure = null;
        throw error;
      }
      return { topic_id: ctx.topicId, items, next_cursor: null };
    },
    changed: options => {
      if (fullPaint) coverSheet(doc, data, ctx, sheet);
      else paintSharedCoverLinks(doc, options);
    },
  });
  configureCoverActions({ sharedLinks: root => links.dossiers.get(root) });
  t.after(() => configureCoverActions(null));
  const sheet = coverSheet(doc, data, ctx);
  host.append(sheet);
  const toggle = sheet.querySelector('.cover-deep-toggle');
  return {
    links, failNext(error = { status: 503 }) { failure = error; },
    sheet, toggle, repaint: () => coverSheet(doc, data, ctx, sheet),
    mount() {
      const copy = coverSheet(doc, data, ctx);
      host.append(copy);
      return copy;
    },
    gap(rows) {
      items = rows;
      return links.refresh({ clear: true });
    },
    update(rows, full = false) {
      items = rows;
      fullPaint = full;
      return links.armed ? links.refresh() : links.start();
    },
    check(expected, count) {
      assert.equal(sheet.querySelectorAll('.cover-link-row').length, count);
      assert.equal(toggle.getAttribute('data-news') !== null, expected);
      assert.equal(toggle.getAttribute('aria-description'), expected ? 'Details updated' : null);
    },
    press() { toggle.onclick({ stopPropagation() {} }); },
  };
}

const link = (seq, root = ctx.rootId) => ({
  seq, root_id: root, author_id: 'guide', message_id: 'link-' + seq, sent_ms: 1000 + seq, position: 0,
  url: 'https://example.org/trail/' + seq, title: 'Trail ' + seq, kind: 'WEB', topic_first: true,
});

test('1454 a shared link marks its own closed dossier once, until opened', async t => {
  const f = mountedLinks(t);
  const a = link(1), b = link(2), other = link(3, 'elsewhere');
  await f.update([a]);
  f.check(false, 1);
  await f.update([b, a]);
  f.check(true, 2);
  f.repaint();
  f.check(true, 2);
  f.press();
  f.check(false, 2);
  f.press();
  await f.update([b, a]);
  await f.update([other, b, a]);
  await f.update([{ ...link(4), url: 'https://example.org/guide' }, other, { ...b, title: 'Better title' }, a]);
  f.check(false, 2);
  await f.update([link(5), b, a], true);
  f.check(true, 3);
  f.press();
  await f.update([link(6), link(5), b, a]);
  f.press();
  f.check(false, 4);
});

test('1454 a change gap clears links immediately and announces only new targets on return', async t => {
  const f = mountedLinks(t), a = link(1), b = link(2);
  await f.update([a]);
  f.check(false, 1);
  const restoring = f.gap([a]);
  f.check(false, 0);
  await restoring;
  f.check(false, 1);
  assert.equal(f.sheet.querySelector('.cover-link-arrived'), null);
  const overlapping = f.gap([b, a]);
  await f.gap([{ ...a, title: 'Trail map' }]);
  await overlapping;
  f.repaint();
  f.check(false, 1);
  await f.gap([b, a]);
  f.check(true, 2);
  assert.equal(f.sheet.querySelectorAll('.cover-link-arrived').length, 1);
  f.press();
  f.press();
  await f.gap([]);
  f.check(false, 0);
  await f.update([a]);
  f.check(true, 1);
});

test('1454 a cover mounted during a gap gets a quiet initial snapshot alongside an existing cover', async t => {
  const f = mountedLinks(t), a = link(1), b = link(2);
  await f.update([a]);
  const restoring = f.gap([a]);
  const copy = f.mount();
  await restoring;
  f.check(false, 1);
  assert.equal(copy.querySelectorAll('.cover-link-row').length, 1);
  assert.equal(copy.querySelector('.cover-deep-toggle').getAttribute('data-news'), null);
  await f.update([b, a]);
  f.check(true, 2);
  assert.equal(copy.querySelector('.cover-deep-toggle').getAttribute('aria-description'), 'Details updated');
});

test('1454 a change gap distinguishes an empty mounted cover from a newly mounted one', async t => {
  const f = mountedLinks(t);
  await f.update([]);
  const restoring = f.gap([link(1)]);
  const copy = f.mount();
  await restoring;
  f.check(true, 1);
  assert.equal(copy.querySelectorAll('.cover-link-row').length, 1);
  assert.equal(copy.querySelector('.cover-deep-toggle').getAttribute('data-news'), null);
});

function retryFixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = mountedLinks(t);
  return {
    ...f,
    async advance(ms = 300) {
      t.mock.timers.tick(ms);
      assert.ok(f.links.pending, 'automatic retry started');
      await f.links.pending;
    },
  };
}

test('1454 automatic retry marks the first link after an empty snapshot only on existing views', async t => {
  const f = retryFixture(t), a = link(1);
  await f.update([]);
  f.failNext();
  await f.update([a]);
  f.check(false, 0);
  const copy = f.mount();
  await f.advance();
  f.check(true, 1);
  assert.equal(copy.querySelectorAll('.cover-link-row').length, 1);
  assert.equal(copy.querySelector('.cover-deep-toggle').getAttribute('data-news'), null);
  await f.update([a]);
  f.repaint();
  f.check(true, 1);
  f.press();
  f.check(false, 1);
});

test('1454 a gap across automatic retries compares the last confirmed links and keeps new views quiet', async t => {
  const f = retryFixture(t), a = link(1), b = link(2);
  await f.update([a]);
  f.failNext();
  await f.gap([b, a]);
  f.check(false, 0);
  const copy = f.mount();
  await f.advance();
  f.check(true, 2);
  assert.equal(f.sheet.querySelectorAll('.cover-link-arrived').length, 1);
  assert.equal(copy.querySelectorAll('.cover-link-row').length, 2);
  assert.equal(copy.querySelector('.cover-deep-toggle').getAttribute('data-news'), null);
  f.press();
  f.press();
  f.failNext();
  await f.gap([b, a]);
  f.failNext();
  await f.advance();
  f.check(false, 0);
  await f.advance(600);
  f.check(false, 2);
  assert.equal(f.sheet.querySelector('.cover-link-arrived'), null);
});

test('1454 an initial retry is quiet and an ordinary retry distinguishes two populated views', async t => {
  const f = retryFixture(t), a = link(1), b = link(2);
  f.failNext();
  await f.update([a]);
  await f.advance();
  f.check(false, 1);
  f.failNext();
  await f.update([b, a]);
  f.check(false, 1);
  const copy = f.mount();
  await f.advance();
  f.check(true, 2);
  assert.equal(copy.querySelectorAll('.cover-link-row').length, 2);
  assert.equal(copy.querySelector('.cover-deep-toggle').getAttribute('data-news'), null);
  assert.equal(copy.querySelector('.cover-link-arrived'), null);
});

test('1454 a further gap during retry keeps the original comparison until a confirmed empty result', async t => {
  const f = retryFixture(t), a = link(1), b = link(2);
  await f.update([a]);
  f.failNext();
  await f.update([b, a]);
  f.failNext();
  await f.gap([b, a]);
  f.check(false, 0);
  await f.advance();
  f.check(true, 2);
  f.press();
  f.press();
  f.failNext();
  await f.gap([]);
  await f.advance();
  f.check(false, 0);
  await f.update([a]);
  f.check(true, 1);
});

test('1454 losing authority during retry discards the prior targets on the same mounted cover', async t => {
  const f = retryFixture(t), a = link(1), b = link(2);
  await f.update([a]);
  for (const code of ['AUTHORITY_CHANGED', 'FORBIDDEN']) {
    f.failNext();
    await f.gap([b, a]);
    f.failNext({ code });
    await f.advance();
    f.check(false, 0);
    assert.equal(f.links.dossiers.size, 0);
    f.failNext();
    await f.update([b]);
    await f.advance();
    f.check(false, 1);
    await f.update([b, a]);
    f.check(true, 2);
    f.press();
    f.press();
    await f.update([a]);
  }
});

test('1454 the first shared link after an empty snapshot is news even when it creates the Links section', async t => {
  const f = mountedLinks(t);
  await f.update([]);
  f.check(false, 0);
  await f.update([link(1)]);
  f.check(true, 1);
  f.press();
  f.check(false, 1);
});

const check = { can_check: true, author_id: 'guide', reader_id: 'ranger', sent_ms: 1700000000000 };
const question = { actor_id: 'ranger', author_id: 'guide', ask_id: 'q1', text: 'Which trail?',
  sent_ms: check.sent_ms, default: 'East', options: ['East', 'West'], revision: 1,
  can_choose: true, can_close_stale: true, stale_generation: 0, check };

test('1688 cover actions use the card operations, with a text close after Snooze in the arrow loop', async () => {
  const calls = [];
  const choices = { learn() {}, state() {}, staleState() {},
    changeStale: row => calls.push(['close', row.ask_id, row.stale_generation]),
    review: (_, kind, target) => calls.push([kind, target.ask_id]) };
  const context = { ...ctx, choices };
  const row = sheet({ waiting: [question] }, context).querySelector('.cover-reader-wait');
  const buttons = row.querySelectorAll('button.ask-choice-chip, button.ask-choice-close');
  assert.deepEqual(buttons.map(b => b.text), ['East\u00a0· default', 'West', 'Reply…', 'Snooze', 'Close as stale', 'Still needed?']);
  const event = { stopPropagation() {}, preventDefault() {} };
  for (const [index, button] of buttons.entries()) {
    button.onkeydown({ ...event, key: 'ArrowRight' });
    assert.equal(row.ownerDocument.activeElement, buttons[(index + 1) % buttons.length]);
  }
  await buttons[4].onclick(event);
  await buttons[5].onclick(event);
  assert.deepEqual(calls, [['close', 'q1', 0], ['for_you.check', 'q1']]);
  const cardClose = choiceControls(row.ownerDocument, question, context).querySelector('.ask-choice-close');
  assert.equal(cardClose.text, '×');
  assert.equal(cardClose.getAttribute('aria-label'), 'Close as stale');
});

test('1688 cover honors snooze, read-only, independent permissions and the go-ahead button order', () => {
  const choices = { learn() {}, state() {}, staleState() {} };
  const paint = (changes, context = {}) => sheet({ waiting: [{ ...question, ...changes }] },
    { ...ctx, choices, ...context }).querySelector('.cover-reader-wait');
  assert.equal(paint({}, { readOnly: true }).querySelector('.ask-choice-close,.ask-review-trigger'), null);
  assert.equal(paint({ snoozed: [{ actor_id: 'ranger', until_ms: Date.now() + 3600000 }] }).querySelector('.ask-review-trigger'), null);
  assert.equal(paint({ check: { ...check, can_check: false } }).querySelector('.ask-review-trigger'), null);
  const open = paint({ can_choose: false, can_close_stale: false, default: null, options: [] });
  assert.equal(open.querySelector('.ask-choice-close'), null);
  assert.equal(open.querySelectorAll('.ask-review-trigger').length, 1);
  assert.ok(open.querySelector('.cover-wait-reply'));
  const go = paint({ go_ahead: true, answer_revision: 1, options: [], default: 'Go ahead', can_choose: false },
    { answerWait() {} });
  const buttons = go.querySelectorAll('button.cover-answer, .ask-snooze, .ask-choice-close, .ask-review-trigger');
  assert.deepEqual(buttons.map(b => b.dataset.answer || b.text), ['yes', 'no', 'Snooze', 'Close as stale', 'Still needed?']);
  buttons[2].onkeydown({ key: 'ArrowLeft', preventDefault() {}, stopPropagation() {} });
  assert.equal(go.ownerDocument.activeElement, buttons[1]);
});

test('1688 a retained question ages with its message and keeps only one review trigger', t => {
  t.mock.timers.enable({ apis: ['Date'], now: check.sent_ms });
  const context = { ...ctx, choices: { learn() {}, state() {}, staleState() {} } };
  const data = { ...example, waiting: [question] };
  const cover = sheet(data, context);
  const trigger = () => cover.querySelector('.ask-review-trigger');
  assert.equal(trigger().getAttribute('aria-label'), 'Ask if still needed');
  for (const hours of [4, 24]) {
    t.mock.timers.setTime(check.sent_ms + hours * 3600000);
    coverSheet(cover.ownerDocument, data, context, cover);
    assert.equal(cover.querySelectorAll('.ask-review-trigger').length, 1);
    assert.equal(trigger().text, 'Still needed?');
    assert.equal(trigger().classList.contains('for-you-still-needed-aged'), hours === 24);
  }
});
