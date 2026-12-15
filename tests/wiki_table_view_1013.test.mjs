import assert from 'node:assert/strict';
import { test } from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { renderView } from '../web/wiki-table-view.mjs';
import { tableOptions } from '../web/wiki-table-controls.mjs';
import { WikiSectionView } from '../web/wiki-section-view.mjs';

function fixture() {
  const doc = miniDocument();
  doc.head = doc.createElement('head');
  const host = doc.byId('wiki-section');
  host.ownerDocument = doc;
  const gear = doc.createElement('button');
  host.append(gear);
  const opened = [];
  const pages = [];
  const render = (columns, items, filter, rows, layout) => renderView({
    host, view: { columns, filter, rows, layout }, items,
    openFact: (id, opener) => opened.push({ id, opener }),
    openPage: id => pages.push(id),
  });
  return { doc, gear, host, opened, pages, render };
}

test('Table follows configured field order and opens the existing sourced fact', () => {
  const { render, opened, pages } = fixture();
  const section = render(['Status', 'Vendor'], [{
    page_id: 'page-patio',
    name: 'Patio option',
    cells: [
      { column: 'Vendor', values: [{ fact_id: 'fact-vendor', value: 'Garden Workshop' }], more: true },
      { column: 'Status', values: [{ fact_id: 'fact-status', value: 'Quote requested' }] },
      { column: 'Private notes', values: [{ fact_id: 'fact-notes', value: 'Outside the configured columns' }] },
    ],
  }], { page_kind: 'Supplier' });
  const header = section.querySelector('thead');
  assert.deepEqual(header.querySelectorAll('th').map(cell => cell.text), ['Supplier', 'Status', 'Vendor']);
  const body = section.querySelector('tbody');
  assert.equal(body.querySelector('th').scope, 'row');
  body.querySelector('.wiki-table-link').onclick();
  assert.deepEqual(pages, ['page-patio']);
  assert.deepEqual(body.querySelectorAll('td').map(cell => cell.text), ['Quote requested', 'Garden WorkshopMore values']);
  assert.equal(body.querySelector('.wiki-table-status').dataset.status, 'quote-requested');
  const vendor = body.querySelector('.wiki-table-fact');
  vendor.onclick();
  assert.deepEqual(opened, [{ id: 'fact-vendor', opener: vendor }]);
});

test('Record Tables open fact cells and group offers by the Core subject key', () => {
  const { render, opened, pages } = fixture();
  const atlas = {
    name: 'Atlas Supply', subject_key: 'atlas supply', fact_id: 'atlas',
    cells: [{ column: 'Status', values: [{ fact_id: 'quote', value: 'Awaiting quote' }] }],
  };
  const view = render(['Status'], [atlas], {}, 'records');
  assert.deepEqual(view.querySelectorAll('th').map(cell => cell.text), ['Record', 'Status', 'Atlas Supply']);
  const record = view.querySelector('.wiki-table-link');
  assert.equal(record.dataset.recordSubject, 'atlas supply');
  record.onclick();
  const status = view.querySelector('.wiki-table-status');
  assert.equal(status.dataset.status, 'quote-requested');
  status.onclick();
  assert.deepEqual(opened.map(({ id }) => id), ['quote', 'quote']);
  assert.deepEqual(pages, []);
  const nextRows = [{ name: 'Birch', subject_key: 'birch', fact_id: 'birch', cells: [] }, atlas];
  const changed = render(['Status'], nextRows, {}, 'records');
  assert.equal(changed.querySelectorAll('.wiki-table-link')[1], record);
  assert.equal(changed.querySelector('.wiki-table-status'), status);
  const birch = changed.querySelector('.wiki-table-link');
  birch.onclick();
  assert.equal(opened.at(-1).id, 'birch');

  const placement = { page_id: 'project', section: 'Quotes', page_title: 'Supplier comparison' };
  const facts = [
    { ...placement, subject: 'Atlas Supply', subject_key: 'atlas supply', fact_id: 'quote' },
    { ...placement, subject: 'ATLAS SUPPLY', subject_key: 'atlas supply', fact_id: 'date' },
    { ...placement, subject: 'Brook Supply', subject_key: 'brook supply', fact_id: 'status' },
  ];
  const options = [...tableOptions(new Map([['offer', { facts }]])).values()];
  assert.deepEqual(options.map(option => [option.title, option.facts.map(fact => fact.fact_id)]),
    [['Atlas Supply', ['quote', 'date']], ['Brook Supply', ['status']]]);
});

test('Refreshing replaces the Table and preserves the frame controls', () => {
  const { doc, gear, host, render } = fixture();
  const section = render(['Status'], [
    { name: 'Option one', cells: [{ column: 'Status', values: [{ fact_id: 'first', value: 'Shortlisted' }] }] },
    { name: 'Option two', cells: [{ column: 'Status', values: [{ fact_id: 'second', value: 'Over budget' }] }] },
    { name: 'Option three', cells: [] },
  ]);
  assert.deepEqual(section.querySelectorAll('.wiki-table-status').map(button => button.dataset.status),
    ['shortlisted', 'over-budget']);
  assert.equal(section.querySelectorAll('td').at(-1).text, '—');
  const empty = render(['Vendor'], []);
  assert.equal(host.querySelectorAll('.wiki-table-view').length, 1);
  assert.equal(empty.querySelector('th').text, 'Page');
  assert.deepEqual(host.children, [gear, empty]);
  assert.equal(doc.head.querySelectorAll('link').length, 1);
  assert.equal(empty.querySelector('td').colSpan, 2);
});

test('More rows cancels the held refresh without losing the displayed page prefix', async () => {
  const released = Promise.withResolvers();
  let held = true, current = true;
  const view = Object.create(WikiSectionView.prototype);
  const pages = ['page one', 'page two'];
  Object.assign(view, {
    host: {},
    dismissal: new AbortController(),
    pressHold: { within: () => held, over: () => released.promise },
    paint: (items, append) => pages.splice(append ? pages.length : 0, append ? 0 : pages.length, ...items),
  });
  view.update(['fresh first page'], false, () => current);
  // The click starts its request and aborts the refresh before its deferred paint.
  current = held = false;
  released.resolve();
  await released.promise;
  view.update(['page three'], true, () => true);
  assert.deepEqual(pages, ['page one', 'page two', 'page three']);
});

test('List rows put the main pin first and open the matching page then Status', () => {
  const { render, opened, pages } = fixture();
  const pier = {
    name: 'Old Pier', subject_key: 'old pier', page_id: 'page-pier', fact_id: 'pier-field',
    main_pin: true, pin_number: 2,
    cells: [
      { column: 'Opens', values: [{ fact_id: 'date', value: 'Spring 2027' }] },
      { column: 'Status', values: [{ fact_id: 'status', value: 'Being built' }] },
      { column: 'Region', values: [{ fact_id: 'place', value: 'East bank' }] },
    ],
    disputed: [
      { words: 'The draft map still lists 2026.', value: '2026' },
      { words: 'The old sign named the west bank.', value: 'West bank' },
    ],
  };
  const ferry = {
    name: 'Ferry', subject_key: 'ferry', fact_id: 'ferry-date', pin_number: 1,
    cells: [{ column: 'Status', values: [{ fact_id: 'ferry-status', value: 'Open' }] }],
  };
  const section = render(['Opens', 'Status', 'Region'], [ferry, pier], {}, 'records', 'list');
  const [first, second] = section.querySelectorAll('.wiki-record-list-row');
  assert.deepEqual([first, second].map(row => row.dataset.recordSubject), ['old pier', 'ferry']);
  assert.equal(first.querySelector('.wiki-record-list-pin').text, '2');
  assert.equal(first.querySelector('.wiki-record-list-detail').text, 'Spring 2027 · East bank');
  assert.deepEqual(first.querySelectorAll('.wiki-record-list-disputed').map(line => line.text),
    ['Disputed: The draft map still lists 2026.', 'Disputed: The old sign named the west bank.']);
  assert.deepEqual(first.querySelectorAll('.wiki-record-list-disputed').map(line => line.querySelector('.sr-only').text),
    ['Disputed: ', 'Disputed: ']);
  assert.deepEqual([first, second].map(row => row.querySelector('.wiki-record-list-chip').dataset.status),
    ['building', 'open']);
  first.onclick();
  second.onclick();
  assert.deepEqual(pages, ['page-pier']);
  assert.deepEqual(opened.map(({ id }) => id), ['ferry-status']);

  assert.equal(render(['Opens', 'Status', 'Region'], [ferry, pier], {}, 'records', 'list')
    .querySelector('.wiki-record-list-row'), first);
  const table = render(['Opens', 'Status', 'Region'], [ferry, pier], {}, 'records', 'table');
  assert.equal(table.querySelector('.wiki-record-list-row'), null);
});

test('A Table in List layout can have fields without a Status column', () => {
  const { render, opened } = fixture();
  const section = render(['Opens'], [{
    name: 'Long steps from the riverside path', subject_key: 'steps', fact_id: 'older-field',
    cells: [{ column: 'Opens', values: [{ fact_id: 'date', value: '2027' }] }],
  }], {}, 'records', 'list');
  const row = section.querySelector('.wiki-record-list-row');
  assert.equal(row.querySelector('.wiki-record-list-chip'), null);
  assert.equal(row.querySelector('.wiki-record-list-detail').text, '2027');
  row.onclick();
  assert.deepEqual(opened.map(({ id }) => id), ['date']);
});
