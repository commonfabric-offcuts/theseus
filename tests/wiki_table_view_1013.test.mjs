import assert from 'node:assert/strict';
import { test } from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { renderView } from '../web/wiki-table-view.mjs';

function fixture() {
  const doc = miniDocument();
  doc.head = doc.createElement('head');
  const host = doc.byId('wiki-section');
  host.ownerDocument = doc;
  const gear = doc.createElement('button');
  host.append(gear);
  const opened = [];
  const render = (columns, items) => renderView({
    host, view: { columns }, items,
    openFact: (id, opener) => opened.push({ id, opener }),
  });
  return { doc, gear, host, opened, render };
}

test('Table follows configured field order and opens the existing sourced fact', () => {
  const { render, opened } = fixture();
  const section = render(['Status', 'Vendor'], [{
    name: 'Patio option',
    cells: [
      { column: 'Vendor', values: [{ fact_id: 'fact-vendor', value: 'Garden Workshop' }], more: true },
      { column: 'Status', values: [{ fact_id: 'fact-status', value: 'Quote requested' }] },
      { column: 'Private notes', values: [{ fact_id: 'fact-notes', value: 'Outside the configured columns' }] },
    ],
  }]);
  const header = section.querySelector('thead');
  assert.deepEqual(header.querySelectorAll('th').map(cell => cell.text), ['Page', 'Status', 'Vendor']);
  const body = section.querySelector('tbody');
  assert.equal(body.querySelector('th').scope, 'row');
  assert.deepEqual(body.querySelectorAll('td').map(cell => cell.text), ['Quote requested', 'Garden WorkshopMore values']);
  assert.equal(body.querySelector('.wiki-table-status').dataset.status, 'quote-requested');
  const vendor = body.querySelector('.wiki-table-fact');
  vendor.onclick();
  assert.deepEqual(opened, [{ id: 'fact-vendor', opener: vendor }]);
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
  assert.deepEqual(host.children, [gear, empty]);
  assert.equal(doc.head.querySelectorAll('link').length, 1);
  assert.equal(empty.querySelector('td').colSpan, 2);
});
