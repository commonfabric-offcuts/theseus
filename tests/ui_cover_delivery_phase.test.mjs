import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { configureCoverActions, copyOfCover, coverKey, coverPreview, coverSheet, coverSummary } from '../web/dossier-cover.mjs';
import { DOSSIER_KINDS } from '../web/dossier-kind.mjs';
import { makeDossierListRow, paintDossierListRow } from '../web/dossier-list-row.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const context = { viewer: 'owner', nameOf: id => id === 'builder' ? 'Builder' : 'Tony', topicId: 't', rootId: 'm' };
const base = { owner: 'owner', writer: 'builder', waiting: [], stands: 'How do we ship?', birth: { nature: 'question', done_when: 'The release is online.' } };
const fields = [{ key: 'log', text: 'First update' }, { key: 'why', text: 'For readers' }, { key: 'who', text: '  ' }, { key: 'what', text: '| Item | State |\n| --- | --- |\n| Cover | Ready |' }];
const proposal = { kind: 'preview', text: 'Cover preview', link: 'https://example.test/preview', message_id: 'm-delivery', seq: 8 };
const find = (sheet, cls) => [...sheet.descendants()].filter(node => node.classList.contains(cls));
const sheet = (cover, viewContext = context) => {
  const doc = miniDocument();
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { style: { setProperty() {} } });
  return coverSheet(doc, cover, viewContext);
};

test('Core and the page list the same kinds and render only approved labels', () => {
  const kinds = execFileSync('/usr/bin/python3', ['-B', '-c',
    'import json; from aim_next.cover_values import COVER_NATURES; print(json.dumps(COVER_NATURES))'],
  { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8' });
  assert.deepEqual(DOSSIER_KINDS, JSON.parse(kinds));
  const docs = miniDocument();
  const labels = [...DOSSIER_KINDS.map(kind => [kind, kind]), ['feature', 'Build'], ['Research', 'Question'],
    ['Needs someone to check the chart.', null], ['Other', null], [undefined, null]];
  for (const [nature, label] of labels) {
    const cover = { ...base, birth: { nature } };
    assert.deepEqual(find(sheet(cover), 'cover-nature').map(node => node.text), label ? [label] : []);
    assert.deepEqual(find(coverPreview(docs, cover, context), 'cover-nature').map(node => node.text), label ? [label] : []);
    const controls = makeDossierListRow(docs, 'button');
    paintDossierListRow(controls, { title: 'Test card', kind: nature, stage: 'Open' });
    assert.equal(controls.detail.textContent, label ? label + ' · Open' : 'Open');
    assert.equal(cover.birth.nature, nature);
  }
});

test('the shared cover puts the payload after the open authored fields and keeps the words and the delivery link', () => {
  const cover = { ...base, owner_name: 'Tony', sections: fields, payload: proposal };
  const view = sheet(cover, { ...context, viewer: 'reader' });
  assert.match(view.children[1].className, /cover-heading/);
  const body = view.querySelector('.cover-deep-body');
  assert.ok(body.children.indexOf(view.querySelector('.cover-payload')) > body.children.indexOf(find(view, 'cover-field').at(-1)));
  assert.equal(find(view, 'cover-payload-acceptance')[0].text, 'Waiting for Tony');
  assert.equal(find(view, 'cover-src')[0].href, '?topic=t&message=m-delivery');
  assert.equal(coverSummary(cover, miniDocument()), 'How do we ship?');
  assert.deepEqual(find(view, 'cover-section-label').map(node => node.text), ['Why', 'What', 'Log']);
  assert.equal(find(view, 'cover-section-peek').length, 0);
  assert.deepEqual(find(view, 'cover-structured-section').map(node => node.tagName), ['DETAILS', 'DETAILS', 'DETAILS']);
  assert.match(body.text, /For readers/);
  assert.equal(find(view, 'cover-state-pill')[0].text, 'Ready');
  assert.equal(find(view, 'md-table').length, 1);
  assert.match(copyOfCover(view)(), /^Payload: Cover preview.*\n\nHow do we ship\?/);
  assert.match(copyOfCover(view)(), /\n\nLog\nFirst update$/);
  assert.notEqual(coverKey(cover, context), coverKey({ ...cover, owner_name: 'Tonia' }, context));
  assert.notEqual(coverKey(cover, context), coverKey({ ...cover, sections: [] }, context));
});

test('1386 a cover picture follows the kind and linked title for the owner and other readers', t => {
  const doc = miniDocument();
  configureCoverActions({ payloadImage: () => doc.createElement('img') });
  t.after(() => configureCoverActions(null));
  const payload = { ...proposal, image: { id: 'photo' } };
  for (const viewer of ['reader', 'owner']) {
    const view = sheet({ ...base, payload }, { ...context, viewer });
    const row = find(view, 'cover-payload')[0];
    const kind = find(row, 'cover-delivery-kind')[0], link = find(row, 'cover-delivery-link')[0];
    assert.equal(kind?.text, 'PREVIEW');
    assert.equal(link.href, proposal.link);
    assert.equal(find(link, 'cover-payload-text')[0].text, proposal.text);
    const parts = [...row.descendants()];
    assert.ok(parts.indexOf(kind) < parts.indexOf(link));
    assert.ok(parts.indexOf(link) < parts.indexOf(row.querySelector('img')));
    assert.equal(find(row, 'cover-accept').length, viewer === 'owner' ? 1 : 0);
  }
});

test('Deep dive shows all field content without section peeks or counts', () => {
  const view = sheet({ ...base, sections: [
    { key: 'why', text: 'Preserve this sentence. The rest stays folded.' },
    { key: 'what', text: '- [x] Measure the path\n- [ ] Add the route\n- [ ] Print the guide\n- [x] Check the scale' },
    { key: 'how', text: '1. Check the legend\n2. Update the map' },
    { key: 'log', text: '- [x] Checked the scale\n- [x] Printed the guide' },
  ] });
  assert.equal(find(view, 'cover-section-peek').length, 0);
  assert.equal(find(view, 'cover-shape-progress').length, 0);
  assert.match(view.text, /The rest stays folded/);
  assert.match(view.text, /Add the route/);
  assert.match(view.text, /Update the map/);
  assert.match(view.text, /Printed the guide/);
});

test('a section-only cover uses the same plain peek in the closed row and Reader', () => {
  const cover = { ...base, stands: null, sections: fields };
  const doc = miniDocument();
  const onlyTable = { ...cover, sections: [fields[3]] };
  assert.equal(coverPreview(doc, onlyTable, context).querySelector('.stack-cover-lead'), null);
  assert.equal(coverSummary(onlyTable, doc), null);
  assert.match(sheet(onlyTable).querySelector('.cover-deep-body').text, /Ready/);
  const followed = { ...cover, sections: [{ key: 'what', text: fields[3].text + '\n\nThe map is ready. Check it.' }] };
  assert.equal(coverPreview(doc, followed, context).querySelector('.stack-cover-lead').text, 'The map is ready.');
  assert.equal(coverSummary(followed, doc), 'The map is ready.');
});

test('phase follows persisted evidence, and tracking reads its checkpoint without phase bars', () => {
  const working = { ...base, sections: fields };
  const delivered = { ...working, owner_name: 'Tony', payload: proposal };
  const accepted = { ...delivered, accepted_by_name: 'Ana', payload: { ...proposal, done: { by: 'ana', how: 'word', at_ms: 1, message_id: 'm-word', seq: 9 } } };
  assert.deepEqual([base, working, delivered, accepted].map(cover => find(sheet(cover), 'cover-phase')[0].text), ['Open', 'Working', 'Delivered', 'Accepted']);
  const acceptedView = sheet(accepted);
  const acceptance = find(acceptedView, 'cover-payload-acceptance')[0];
  assert.equal(acceptance.dataset.state, 'done');
  assert.match(acceptance.text, /Accepted · .+/);
  assert.equal(find(acceptedView, 'cover-payload-accepted')[0].href, '?topic=t&message=m-word');
  assert.equal(find(acceptedView, 'cover-src')[0].href, '?topic=t&message=m-delivery');
  const tracking = sheet({ ...working, birth: { nature: 'tracking' }, sections: [{ key: 'when', text: '4:00 PM\nToday' }] });
  assert.equal(find(tracking, 'cover-phase').length, 0);
  assert.equal(find(tracking, 'cover-next')[0].text, 'next 4:00 PM');
  assert.equal(find(sheet({ ...working, birth: { nature: 'none' } }), 'cover-phase').length, 0);
});

test('an answered preview keeps its own link and links the acceptance to the answer or Ask', () => {
  const cases = [
    [{ message_id: 'm-answer', option: 'Build it as shown' }, 'done · your answer “Build it as shown”', 'm-answer'],
    [{ ask_id: 'm-ask', thumb: true }, 'done · your 👍 on the question', 'm-ask'],
    [{ message_id: 'm-answer' }, 'done · your reply', 'm-answer'],
    [{ message_id: 'm-stale', stale: true }, 'done · you closed the question', 'm-stale'],
  ];
  for (const [evidence, words, target] of cases) {
    const done = { by: 'owner', how: 'answer', at_ms: 1, ...evidence };
    const view = sheet({ ...base, owner_name: 'Tony', payload: { ...proposal, done } });
    const accepted = find(view, 'cover-payload-accepted')[0];
    assert.ok(accepted.text.includes(words), accepted.text);
    assert.equal(accepted.href, '?topic=t&message=' + target);
    assert.equal(find(view, 'cover-src')[0].href, '?topic=t&message=m-delivery');
  }
});

test('a shipped preview keeps a separate answer link beside the release', () => {
  const payload = {
    ...proposal,
    done: { by: 'owner', how: 'answer', message_id: 'm-answer', option: 'Second' },
    shipment: { how: 'release', release: 9, topic_id: 'releases', message_id: 'm-live' },
  };
  const view = sheet({ ...base, owner_name: 'Tony', payload });
  const [release, answer] = find(view, 'cover-payload-accepted');
  assert.match(release.text, /Live in Release 9/);
  assert.equal(release.href, '?topic=releases&message=m-live');
  assert.match(answer.text, /done · your answer “Second”/);
  assert.equal(answer.href, '?topic=t&message=m-answer');
  assert.match(find(view, 'cover-shipped-answer')[0]?.text ?? '', /^·\s*done · your answer/);
  assert.equal(find(view, 'cover-payload-acceptance')[0].text.match(/Live in Release 9\s*·\s*done/g)?.length, 1);
  assert.equal(find(view, 'cover-src')[0].href, '?topic=t&message=m-delivery');
});

test('908 designed cover leads and closed previews share the first sentence', () => {
  const cover = { ...base, stands: 'The **map** is ready. The crew gets it next.' };
  const rendered = sheet(cover);
  const heading = rendered.querySelector('.cover-heading');
  assert.equal(heading.querySelector('.cover-label'), null);
  assert.equal(heading.querySelector('[data-cover-stands-title]').text, 'The map is ready.');
  assert.equal(rendered.querySelector('.cover-stands').text, 'The map is ready. The crew gets it next.');
  const doc = miniDocument();
  const create = doc.createElement;
  doc.createElement = tag => {
    const node = create(tag);
    let words = '';
    Object.defineProperty(node, 'textContent', {
      get: () => words + node.children.map(child => typeof child === 'string' ? child : child.textContent).join(''),
      set: value => { words = value; },
    });
    return node;
  };
  assert.equal(coverPreview(doc, cover, context).querySelector('.stack-cover-lead').textContent, 'The map is ready.');
  assert.equal(coverSummary(cover, doc), 'The map is ready.');
  assert.equal(sheet({ ...cover, birth: { nature: 'Research' } }).querySelector('.cover-heading').querySelector('.cover-label'), null);
});

test('908 a long first sentence has a bounded preview and its full text on hover', () => {
  const lead = 'Map ' + '🌲'.repeat(310) + '.';
  const cover = { ...base, stands: lead + ' The crew is ready.' };
  const doc = miniDocument();
  const preview = coverPreview(doc, cover, context).querySelector('.stack-cover-lead');
  assert.equal(preview.getAttribute('title'), null);
  assert.equal([...preview.textContent].length, 160);
  assert.ok(preview.textContent.endsWith('🌲…'));

});

test('1454 settled words stay in Deep dive and no status is invented for unwritten covers', () => {
  const empty = { ...base, stands: null };
  const settled = { ...empty, sections: [{ key: 'settled', text: 'The team chose the north route. The map is final.' }] };
  assert.equal(sheet(empty).querySelector('.cover-heading'), null);
  assert.equal(sheet(settled).querySelector('.cover-heading'), null);
  assert.equal(coverSummary(settled, miniDocument()), 'The team chose the north route.');
});
