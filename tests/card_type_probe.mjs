import assert from 'node:assert/strict';

// Reuse the card scroll fixture. The wider comparison adds cases to the same
// gate, so selecting it can never drop the standing phone and mouse checks.
export function* cardTypeCases(full = false) {
  const standard = [
    [320, 'touch', 'black', 'system', 'dark'],
    [390, 'touch', 'black', 'editorial', 'light'],
    [390, 'mouse', 'paper', 'system', 'light'],
    [320, 'touch', 'paper', 'editorial', 'dark'],
  ];
  const cases = full ? [] : standard;
  if (full) {
    for (const [width, pointer] of [[320, 'touch'], [390, 'touch'], [390, 'mouse'], [1280, 'mouse']]) {
      for (const look of ['black', 'paper']) for (const type of ['system', 'editorial']) {
        for (const theme of ['light', 'dark']) cases.push([width, pointer, look, type, theme]);
      }
    }
  }
  for (const [width, pointer, look, type, theme] of cases) {
    yield {width, pointer, look, type, theme, surface: 'sheet', state: theme === 'light' ? 'normal' : 'error'};
  }
}

// Serialized into the native browser. Use the text's own Range, not the
// containing card. The same words may span text nodes and wrap into two lines.
export function startCardTypeProbe(selector, inserted = 'Kept words', listTitle = null) {
  const sheet = document.querySelector(selector);
  const samples = [];
  function read() {
    const card = sheet.querySelector('.deck-card');
    const field = card?.querySelector('.deck-editor');
    const body = field || card?.querySelector('.deck-words');
    if (sheet !== document.querySelector(selector) || !body?.getClientRects().length) return {missing: true};
    const {fontFamily, fontSize, lineHeight} = getComputedStyle(body);
    const nodes = [];
    let text = '', node;
    for (const part of field ? [field] : [card.querySelector(':scope > .deck-title'), body]) {
      if (!part) return {missing: true};
      const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
      while ((node = walker.nextNode())) {
        nodes.push({node, start: text.length});
        text += node.data;
      }
    }
    const original = text.replace(inserted, '');
    const at = text.indexOf(inserted);
    let visible = true;
    const rects = words => {
      const source = words === inserted ? text : original;
      const offset = source.indexOf(words);
      if (offset < 0 || offset !== source.lastIndexOf(words)) return [];
      // The press can insert into a numbered line. Include the new text
      // when it splits a line, and also measure it as a separate Range.
      const shift = pos => source === original && at >= 0 && pos >= at ? inserted.length : 0;
      const first = offset + shift(offset);
      const last = offset + words.length + shift(offset + words.length - 1);
      const a = nodes.find(n => n.start + n.node.length > first);
      const b = nodes.find(n => n.start + n.node.length >= last);
      const r = new Range();
      r.setStart(a.node, first - a.start);
      r.setEnd(b.node, last - b.start);
      const boxes = [...r.getClientRects()].filter(box => box.width && box.height);
      if (words === inserted || words === listTitle || (listTitle && words.startsWith('Line 1 '))) {
        const region = field || a.node.parentElement.closest('.deck-title, .deck-words');
        visible &&= boxes.every(box => region?.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)));
      }
      return boxes.map(box => [box.left, box.top, box.right, box.bottom]);
    };
    return {editing: Boolean(field), fontFamily, fontSize, lineHeight,
      cardTop: card.getBoundingClientRect().top, portTop: sheet.getBoundingClientRect().top,
      title: rects(listTitle ?? 'Long card'), inserted: rects(inserted), visible, lines: Array.from({length: 36}, (_, i) => rects('Line ' + (i+1) + ' stays where it was.'))};
  }
  let frame;
  const tick = () => { samples.push(read()); frame = requestAnimationFrame(tick); };
  tick();
  const stop = () => { cancelAnimationFrame(frame); samples.push(read()); return samples; };
  stop.first = samples[0];
  return stop;
}

function compare(key, startRects, currentRects, i) {
  assert.ok(startRects.length, 'missing reference text for ' + key);
  assert.equal(currentRects.length, startRects.length, key + ' rewrapped on frame ' + i);
  for (const [j, rect] of currentRects.entries()) {
    const start = startRects[j];
    assert.ok(rect.length === 4 && rect.every((v, n) => Math.abs(v - start[n]) <= 1),
      `${key} fragment ${j} at frame ${i} moved from ${start} to ${rect}`);
  }
}

// Type in a later bullet. The first bullet and the entire title must stay
// visible and fixed even during the switch from reading to writing.
export function assertListOpening(samples, titleLines) {
  const resting = samples[0];
  assert.equal(resting.editing, false);
  assert.ok(samples.some(s => s.editing));
  assert.equal(samples.at(-1).editing, false);
  assert.equal(new Set(resting.title.map(r => r[1])).size, titleLines, 'initial title line count');
  for (const [i, sample] of samples.entries()) {
    assert.ok(sample.visible, 'list title and first bullet remain visible on frame ' + i);
    compare('List title', resting.title, sample.title, i);
    compare('Line 1', resting.lines[0], sample.lines[0], i);
  }
}

export function assertCardTypeHeld(samples, {phone = true, restingTitle, opening = []} = {}) {
  const first = samples[0];
  // Moving the port or the card can shift text without changing scrollTop.
  const start = opening[0] ?? first;
  for (const [i, sample] of [...opening, ...samples].entries()) {
    for (const key of ['portTop', 'cardTop']) {
      assert.ok(Math.abs(sample[key] - start[key]) <= 1, key + ' changed on frame ' + i);
    }
  }
  assert.equal(first.editing, true, 'starts with the typed card');
  assert.equal(samples.at(-1).editing, false, 'ends with the rendered card');
  assert.ok(samples.filter(s => s.editing === false).length >= 3, 'at least two rendered frames before the final read');
  assert.ok(parseFloat(first.fontSize) > 0 && parseFloat(first.lineHeight) > 0, 'measurable type');
  if (phone) assert.ok(parseFloat(first.fontSize) >= 16, 'avoid phone zoom');
  for (const [i, sample] of samples.entries()) {
    assert.ok(!sample.missing, 'visible card and same open sheet on frame ' + i);
    assert.equal(sample.visible, true, 'each inserted fragment is visible and hit-testable on frame ' + i);
    for (const key of ['fontFamily', 'fontSize', 'lineHeight']) {
      assert.equal(sample[key], first[key], key + ' changed on frame ' + i);
    }
    assert.equal(sample.lines.length, 36);
    compare('Long card', restingTitle ?? first.title, sample.title, i);
    compare('Kept words', first.inserted, sample.inserted, i);
    sample.lines.forEach((rects, n) => compare('Line ' + (n+1), first.lines[n], rects, i));
  }
}
