import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { askPreview, fillAskOpening } from '../web/ask-preview.mjs';
import { askNodes, inlineWords } from '../web/message-format.mjs';

function preview(body, caption, truncated = false) {
  return askPreview(miniDocument(), Object.freeze({ body, revision: 2, truncated }), caption);
}

test('1727 a revision without projected prose leaves the original question intact', () => {
  for (const context of [undefined, { revision: 1 }, { body: '  ', revision: 1 }])
    assert.equal(askPreview(miniDocument(), context, 'Collect the posters?'), null);
});

test('1727 markup enriches the matching word without rewriting a suffix or nesting emphasis', () => {
  const subword = preview('**Reopen? Wait — open?**', '`open`?');
  assert.equal(subword.opening, '**Reopen? Wait — `open`?**');
  assert.ok(subword.repeated);
  const bold = preview('**Ready. Use blue (#00f)?**', 'Use **blue** (`#00f`)?');
  assert.equal(bold.opening, '**Ready. Use blue (`#00f`)?**');
  assert.ok(bold.repeated);
});

test('1727 maps an emphasized question back to its original paragraph before borrowing code', () => {
  for (const body of ['**Ready. Use *blue*?**', '**Ready. _Use_ blue?**', '**Ready. Use   *blue*?**',
    '**Ready. Use\r\n*blue*?**', '**Ready. Use blueish? Use *blue*?**']) {
    const result = preview(body, 'Use `blue`?');
    assert.ok(result.repeated, body);
    const prefix = body.includes('blueish') ? 'Ready. Use blueish?' : 'Ready.';
    assert.equal(result.opening, '**' + prefix + ' Use `blue`?**');
    assert.equal(result.rest, null);
  }
  const linked = preview('**Ready. Use *blue*?**', 'Use [blue](https://example.test/blue)?');
  assert.equal(linked.opening, '**Ready. Use [blue](https://example.test/blue)?**');
  const other = preview('**Ready. Use [blue](https://example.test/old)?**', 'Use `blue`?');
  assert.equal(other.repeated, false);
});

test('1727 crossing emphasis keeps one copyable question and the unselected words', () => {
  for (const [body, expected] of [
    ['Use *blue? Yes*', 'Use *`blue`? Yes*'],
    ['*Ready. Use* blue?', '*Ready. Use* `blue`?'],
    ['**Ready. Use *blue? Yes* and _later_.**', '**Ready. Use *`blue`? Yes* and _later_.**'],
    ['*Ready. Use* _blue? Yes_', '*Ready. Use* _`blue`? Yes_'],
  ]) {
    const result = preview(body, 'Use `blue`?');
    assert.equal(result.repeated, true, body);
    assert.equal(result.opening, expected);
    assert.equal(result.rest, null);
  }
  const link = preview('Use *blue? Yes*', 'Use [blue](https://example.test/map)?');
  assert.ok(link.repeated);
  assert.equal(link.opening, 'Use *[blue](https://example.test/map)? Yes*');
  const conflict = preview('Use *[blue](https://example.test/old)? Yes*', 'Use [blue](https://example.test/new)?');
  assert.equal(conflict.repeated, false);
});

test('1727 compares visible words across paragraphs and leaves the following context intact', () => {
  const decision = preview('**The bridge is ready.**\r\n\r\nUse   `blue`?\r\n\r\nMeet at noon.', 'Use blue?');
  assert.equal(decision.opening, '**The bridge is ready.**');
  assert.equal(decision.caption, 'Use   `blue`?');
  assert.equal(decision.repeated, false);
  assert.deepEqual(decision.rest, { body: 'Meet at noon.', revision: 2, truncated: false });
});

test('1727 can mark up an embedded question without losing its surrounding words', () => {
  const decision = preview('**Both colors work. Use blue?**\n\nUse blue?', 'Use `blue`?');
  assert.ok(decision.repeated);
  assert.equal(decision.opening, '**Both colors work. Use `blue`?**');
  assert.equal(inlineWords(decision.opening), 'Both colors work. Use blue?');
  assert.equal(decision.rest, null);
  assert.equal(preview('**Is that evergreen?**', 'green?').repeated, false);
  assert.equal(preview('**Which trail?**', 'Which route?').repeated, false);
});

test('1727 skips quoted, structured and fenced evidence and keeps different destinations', () => {
  const source = '> Survey west?\n\n**Both routes work.**\n\nSurvey **west**?\n\n~~~sh\nSurvey west?\n~~~\n\n- Survey west?';
  const decision = preview(source, 'Survey west?');
  assert.equal(decision.opening, '**Both routes work.**');
  assert.equal(decision.rest.body.trim().replace(/\n+/g, '\n'), '> Survey west?\n~~~sh\nSurvey west?\n~~~\n- Survey west?');
  const map = '[Map](https://example.test/west)?';
  const other = '[Map](https://example.test/east)?';
  assert.equal(preview('Two maps.\n\n' + other, map).rest.body, other);
  assert.equal(preview('Consult ' + other, map).repeated, false);
  const fenced = 'Try this?\n\n~~~sh\nroute --west\n~~~';
  assert.equal(preview(fenced, fenced).rest, null);
});

test('1727 bounds a cut read at the last complete word and never treats its fragment as a full question', () => {
  const decision = preview('It stops if anything is queu', 'Run now?', true);
  assert.equal(decision.opening, 'It stops if anything is…');
  assert.equal(decision.caption, 'Run now?');
  assert.equal(decision.rest.truncated, true);
  assert.equal(preview('The river is open.\n\nUse the bridge.', null).caption, 'The river is open.');
});

function renderOpening(body, caption) {
  const doc = miniDocument(), opening = doc.createElement('strong');
  const result = preview(body, caption);
  assert.ok(result.repeated);
  fillAskOpening(doc, opening, result, askNodes(result.opening, { doc }));
  return opening;
}

test('1727 clips only context around a matching question, keeping its original emphasis, link and code', () => {
  const context = 'The north trail remains closed until the survey finishes.';
  for (const [before, after] of [[context, ''], ['', context], [context, context]]) {
    const body = '**' + [before, 'Use   [the map](https://example.test/map) or `blue`?', after].filter(Boolean).join(' ') + '**';
    const opening = renderOpening(body, 'Use the map or blue?');
    assert.ok(opening.classList.contains('ask-includes-question'));
    assert.equal(opening.text.replace(/\s+/gu, ' '), [before, 'Use the map or blue?', after].filter(Boolean).join(' '));
    assert.deepEqual(opening.querySelectorAll('.ask-excerpt').map(node => node.text.trim()), [before, after].filter(Boolean));
    for (const node of opening.querySelectorAll('a,code')) {
      assert.ok(node.closest('strong'));
      assert.equal(node.closest('.ask-excerpt'), null);
    }
    assert.equal(opening.querySelector('a').href, 'https://example.test/map');
    assert.equal(opening.querySelector('code').text, 'blue');
  }
});

test('1727 keeps a short trailing question inline and unclipped at any width', () => {
  const body = 'The bridge is open. Use the east trail?';
  const opening = renderOpening(body, 'Use the east trail?');
  assert.equal(opening.text, body);
  assert.ok(opening.classList.contains('ask-includes-question'));
  assert.equal(opening.querySelector('.ask-excerpt'), null);
});
