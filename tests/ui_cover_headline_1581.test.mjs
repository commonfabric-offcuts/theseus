import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { coverPreview, coverSheet, coverSummary } from '../web/dossier-cover.mjs';
import { StackFeed } from '../web/stack-feed.mjs';
import { sourcePosition } from '../web/message-format.mjs';

const table = '| Slot | Work |\n| --- | --- |\n| Now | Paint tiles |\n| Next | Check legend |';
const quoted = text => text.split('\n').map(line => '> ' + line).join('\n');
const prose = 'The map is ready. Bring a compass.';
const title = 'Trail **map**';
const context = { viewer: 'owner', topicId: 'trail', rootId: 'root', nameOf: id => id, dossierName: title };
const value = (stands, settled) => ({ root_id: 'root', revision: 1, owner: 'owner', waiting: [],
  birth: { nature: 'Build' }, stands, sections: settled ? [{ key: 'settled', text: settled }] : [] });

function check(cover, expected, ctx = context) {
  const doc = miniDocument();
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { style: { setProperty() {} } });
  doc.getSelection = () => null;
  const sheet = coverSheet(doc, cover, ctx);
  assert.equal(sheet.querySelector('.cover-brief')?.text, expected);
  assert.equal(coverPreview(doc, cover, ctx).querySelector('.stack-cover-lead')?.text, expected);
  assert.equal(coverPreview(doc, cover, ctx, { leadOnly: true })?.text, expected);
  assert.equal(coverSummary(cover, doc, ctx), expected ?? null);
  return sheet;
}

const extra = '| Day | Team |\n| --- | --- |\n| Monday | Blue |';
for (const key of ['stands', 'settled', 'how']) {
  for (const [label, text, expected] of [
    ['table only', table, 'Trail plan'],
    ['table then text', table + '\n\n' + prose, 'The map is ready.'],
    ['two tables then text', [table, extra, prose].join('\n\n'), 'The map is ready.'],
    ['prose first', prose + '\n\n' + table, 'The map is ready.'],
  ]) {
    if (key === 'how' && label !== 'table only') continue;
    test('1581 ' + key + ' with ' + label, () => {
      const cover = { ...value(key === 'stands' ? text : ''), birth: { nature: 'Tracking' },
        sections: key === 'stands' ? [] : [{ key, text }] };
      const sheet = check(cover, expected, { ...context, dossierName: 'Trail plan' });
      const body = sheet.querySelector('.cover-deep-body').text;
      assert.match(body, /Check legend/);
      assert.match(sheet.text, /Paint tiles/);
      if (text.includes(extra)) {
        assert.match(body, /Monday/);
        assert.match(body, /Blue/);
      }
    });
  }
}

for (const [label, stands, settled, expected] of [
  ['table-only Stands falls through to Settled', table, prose, 'The map is ready.'],
  ['table-only Stands and Settled use a literal name', table, table, title],
  ['a quoted table does not hide later prose', quoted(table) + '\n\n' + prose, null, 'The map is ready.'],
  ['prose inside a quote follows the table', null, quoted(table + '\n\n' + prose), 'The map is ready.'],
  ['a list keeps its first item', '- Paint signs\n- Check bearings', null, 'Paint signs'],
  ['a task list keeps its progress', table + '\n\n- [x] Paint signs\n- [ ] Check bearings', null, '1 of 2 done · Check bearings'],
]) {
  test('1581 ' + label, () => {
    const sheet = check(value(stands, settled), expected);
    if (stands?.includes('Paint tiles')) assert.match(sheet.querySelector('.cover-stands').text, /Paint tiles/);
    if (settled?.includes('Paint tiles')) assert.match(sheet.querySelector('.cover-deep-body').text, /Paint tiles/);
  });
}

test('1581 an unnamed table-only cover keeps its body without a blank or synthetic heading', () => {
  const sheet = check(value(table, table), undefined, { ...context, dossierName: '' });
  assert.equal(sheet.querySelector('.cover-heading'), null);
  assert.match(sheet.querySelector('.cover-stands').text, /Check legend/);
});

test('1581 a later Stands paragraph retains the original quote position and emphasis', () => {
  const stands = table + '\n\nThe **trail** is open. Bring a map.';
  const sheet = coverSheet(miniDocument(), value(stands), context);
  assert.equal(sheet.querySelector('.cover-brief').text, 'The trail is open.');
  const strong = sheet.querySelector('.cover-brief').querySelector('strong');
  assert.equal(sourcePosition(strong.children[0], 0), stands.indexOf('trail'));
});

test('1581 a table-only Stands fallback follows a live rename and is never quoted as Stands', () => {
  const doc = miniDocument();
  doc.getSelection = () => null;
  let sheet;
  for (const name of [title, 'Revised name']) {
    sheet = coverSheet(doc, value(table), { ...context, dossierName: name }, sheet);
    const brief = sheet.querySelector('.cover-brief');
    assert.equal(brief.text, name);
    assert.equal(brief.dataset.coverQuotePart, undefined);
  }
});

test('1581 a single unnamed message supplies the Reader fallback even with table-only Stands', () => {
  const cover = value(table);
  const head = { id: 'root', topic_id: 'trail', body: 'Is the trail clear?', acts: { cover } };
  const stack = { id: 'root', head, replies: [], dossier: 'root' };
  const found = StackFeed.prototype.dossierCover.call({ state: { stacks: [stack] } }, 'root', { alone: true });
  assert.equal(found.dossierName, head.body);
  check(cover, head.body, { ...context, dossierName: found.dossierName });
});
