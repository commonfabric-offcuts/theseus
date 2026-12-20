import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { coverSheet } from '../web/dossier-cover.mjs';

const ctx = { topicId: 'trail', rootId: 'map', viewer: 'ranger', nameOf: id => id };
const example = { owner: 'ranger', by: 'painter', revision: 1, root_id: 'map', waiting: [],
  birth: { nature: 'Build', done_when: 'All tiles are ready.' },
  stands: 'The **map** is ready. Some paths are blocked.' };
const track = '| Step | State |\n| --- | --- |\n| Draw | done |\n| **Check** path | now |\n| Export | next |';
const slot = '| Slot | Work |\n| --- | --- |\n| Now | Paint tiles |\n| Next | Check legend |';
function sheet(patch = {}, context = ctx) {
  const doc = miniDocument(), create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc });
  return coverSheet(doc, { ...example, ...patch }, context);
}

test('1454 a single switch follows the short status and opens every written section in reading order', () => {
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
  assert.deepEqual(card.children.map(child => child.className), [
    'cover-line cover-header', 'cover-line cover-heading', 'cover-line cover-now', 'cover-deep-toggle', 'cover-deep-body',
  ]);
  button.onclick({ stopPropagation() {} });
  assert.equal(body.hidden, false);
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.equal(body.querySelector('.cover-keeper').text, 'painter');
  assert.equal(body.querySelector('.cover-full-status').text, 'Where it standsThe map is ready. Some paths are blocked.');
  assert.deepEqual(body.querySelectorAll('.cover-section-label').map(n => n.text), keys);
  assert.equal(body.querySelector('details.cover-section, .cover-section-count, .cover-section-written, .cover-section-peek, .cover-shape-progress'), null);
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
  assert.equal(area.querySelector('.cover-wait-block-title, .ask-review-trigger, .ask-choice-close'), null);
  assert.doesNotMatch(area.text, /Waits on you|oldest first|Other…/);
  assert.deepEqual(area.children.map(n => n.dataset.questionSource), ['first', 'second']);
  const row = area.children[0];
  assert.match(row.querySelector('.cover-wait-byline').text, /^guide · /);
  assert.match(row.querySelector('.cover-wait-source').href, /message=first/);
  assert.equal(row.querySelector('.cover-wait-question').text, ask.text);
  assert.deepEqual(row.querySelectorAll('button.ask-choice-chip').map(n => n.text), ['East\u00a0· default', 'West', 'Reply…']);
  const reply = row.querySelector('.ask-choice-other');
  reply.onclick({ stopPropagation() {} });
  assert.deepEqual(replies, [['first', reply]]);
  assert.ok(waiting.every(row => row.can_close_stale));
});
