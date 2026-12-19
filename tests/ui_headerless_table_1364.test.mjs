import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { clipboardNodes, formatNodes, parseBlocks, tableSourceSpan } from '../web/message-format.mjs';
import { messagePreview } from '../web/message-preview.mjs';
import { drawBarTable } from '../web/cover-visuals.mjs';

const source = '| |  |\t|\n| :--- | :---: | ---: |\n| East | A\\|B | 10 |\n| West | *Shelves* | 20 |';

function documentForTable() {
  const doc = miniDocument(), create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { style: { setProperty() {} } });
  return doc;
}

test('empty headings omit the band on cards and rich copy, preserving body spans and alignment', () => {
  const doc = documentForTable();
  const [wrap] = formatNodes(source, { doc });
  const [copy] = clipboardNodes(source, { doc });
  for (const table of [wrap.querySelector('table'), copy]) {
    assert.equal(table.querySelector('thead'), null);
    assert.equal(table.querySelector('th'), null);
    assert.equal(table.querySelectorAll('tr').length, 2);
    assert.deepEqual(tableSourceSpan(table), { start: 0, end: source.length });
    const row = table.querySelector('tr'), { start, end } = tableSourceSpan(row);
    assert.equal(source.slice(start, end), '| East | A\\|B | 10 |');
    assert.deepEqual(row.querySelectorAll('td').map(cell => [cell.text, cell.style.textAlign]),
      [['East', 'left'], ['A|B', 'center'], ['10', 'right']]);
    assert.equal(table.querySelector('em').text, 'Shelves');
  }
  const [headed] = formatNodes(source.replace('| |', '| Area |'), { doc });
  assert.deepEqual(headed.querySelectorAll('th').map(cell => cell.text), ['Area', '', '']);
});

test('a folded table starts with the first row that has words', () => {
  assert.equal(messagePreview({ body: source }), 'East | A|B | 10');
  assert.equal(messagePreview({ body: source.replace('| East', '| | | |\n| East') }), 'East | A|B | 10');
  assert.equal(messagePreview({ body: source.replace('| |', '| Area |') }), 'Area');
});

test('a cover bar chart can draw a headerless table without manufacturing a caption', () => {
  const doc = documentForTable(), text = '| | |\n|---|---:|\n|East|8|\n|West|3|';
  const [block] = parseBlocks(text);
  for (const goal of [undefined, '10']) {
    const [node] = formatNodes(text, { doc });
    const chart = drawBarTable(doc, node, block, goal);
    assert.deepEqual(chart.querySelectorAll('li').map(row => row.text), ['East8', 'West3']);
    assert.equal(chart.querySelector('figcaption')?.text, goal ? '10 goal' : undefined);
  }
});
