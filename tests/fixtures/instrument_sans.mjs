import assert from 'node:assert/strict';

// Sample the same rules that lazy Knowledge pages install. Keep the probes
// out of layout, so the display-face sentinel never requests a poster font.
export async function typeSamples(page) {
  return page.evaluate(async () => {
    const base = document.querySelector('link[href*="/look.css"]').href;
    const sheets = ['wiki-page-frame', 'wiki-research-home', 'wiki-table-view'];
    await Promise.all(sheets.map(name => new Promise((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = new URL(name + '.css', base).href;
      link.onload = () => resolve();
      link.onerror = () => reject(Error(link.href));
      document.head.append(link);
    })));
    const holder = document.createElement('div');
    holder.hidden = true;
    holder.className = 'topic-knowledge';
    document.body.append(holder);
    const values = {};
    try {
      for (const name of ['wiki-header-field', 'wiki-proposal-copy', 'wiki-record-list-detail',
        'research-home-source', 'research-home-answer', 'md-code', 'design-poster-word']) {
        const element = document.createElement('span');
        element.className = name;
        holder.append(element);
        const s = getComputedStyle(element);
        values[name] = { family: s.fontFamily, size: s.fontSize, weight: s.fontWeight, line: s.lineHeight,
          spacing: s.letterSpacing, transform: s.textTransform, caps: s.fontVariantCaps };
      }
      return values;
    } finally { holder.remove(); }
  });
}

export function compareType(system, selected) {
  for (const [name, original] of Object.entries(system)) {
    if (['research-home-answer', 'md-code', 'design-poster-word'].includes(name)) {
      assert.deepEqual(selected[name], original, name);
      assert.doesNotMatch(original.family, /Instrument Sans/);
      continue;
    }
    assert.match(selected[name].family, /^["']?Instrument Sans/, name);
    assert.deepEqual({ ...selected[name], family: original.family }, original, name);
  }
}

// Form controls reset word spacing even when they use the page font.
// Preserve the fixed columns in text tables and the spacing in display faces.
export async function checkWordSpacing(page, selected) {
  const { root, controls, exempt, size } = await page.evaluate(() => {
    const host = document.createElement('div');
    host.hidden = true;
    document.body.append(host);
    const sample = (tag, className = '') => {
      const el = document.createElement(tag);
      el.className = className;
      host.append(el);
      return parseFloat(getComputedStyle(el).wordSpacing) || 0;
    };
    try {
      return {
        root: sample('span'),
        size: parseFloat(getComputedStyle(document.documentElement).fontSize),
        controls: ['button', 'input', 'select', 'textarea'].map(tag => sample(tag)),
        exempt: ['md-pre', 'md-code', 'md-table', 'design-poster-word', 'research-home-answer']
          .map(name => sample('span', name)),
      };
    } finally { host.remove(); }
  });
  const expected = selected ? size * .06 : 0;
  for (const value of [root, ...controls]) assert.ok(Math.abs(value - expected) < .02, JSON.stringify({ value, expected }));
  for (const value of exempt) assert.equal(value, 0);
}

// Optional fonts can finish downloading without ever replacing the fallback.
// Check glyph widths in the selected family against its actual fallback stack.
export function paintedFamily() {
  const sample = document.createElement('span');
  sample.style.cssText = 'position:fixed;visibility:hidden;white-space:nowrap;font-size:24px';
  sample.textContent = 'Review 0123456789 WWW iiii Morning Afternoon';
  document.body.append(sample);
  try {
    const selected = sample.getBoundingClientRect().width;
    sample.style.fontFamily = 'system-ui, sans-serif';
    const fallback = sample.getBoundingClientRect().width;
    return { selected, fallback, distinct: Math.abs(selected - fallback) > .25 };
  } finally { sample.remove(); }
}

// A new context per sample prevents selection on a previous page from warming
// the HTTP cache. Measure the page's own cold report and any movement between
// its first painted card and font settlement, without waiting on fonts in app code.
export async function freshOpening(browser, options, origin, type, pass) {
  const context = await browser.newContext(options);
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const fonts = [], external = [];
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.protocol.startsWith('http') && url.origin !== origin) external.push(url.origin);
      if (request.resourceType() === 'font') fonts.push(url.pathname);
    });
    await page.addInitScript(value => {
      if (value) localStorage.setItem('theseus-type', value);
      const measure = node => {
        const { x, y, width, height } = node.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(node);
        const lines = [...range.getClientRects()].map(rect => rect.top - y);
        return { x, y, width, height, lines, at: performance.now() };
      };
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      window.cardStability = (async () => {
        let card;
        while (!(card = document.querySelector('#messages .message-card, #messages .dossier-cover'))) await frame();
        const first = measure(card);
        await document.fonts.ready;
        await frame();
        await frame();
        return { first, final: measure(card), connected: card.isConnected,
          preload: !!document.querySelector('link[rel=preload][as=font][href*="/instrument-sans/"]'),
          loaded: [...document.fonts].filter(face => face.family.includes('Instrument Sans') && face.status === 'loaded').length };
      })();
    }, type);
    const report = page.waitForRequest(request => request.method() === 'POST' &&
      new URL(request.url()).pathname === '/api/command' && request.postDataJSON()?.args?.records?.some(
        row => row.kind === 'topic_open' && row.opening === 'cold' && row.topic_id === 'target'));
    await page.goto(origin + '/?topic=target');
    const row = (await report).postDataJSON().args.records.find(entry => entry.kind === 'topic_open' && entry.topic_id === 'target');
    await page.waitForFunction(() => document.querySelector('#messages .message-card, #messages .dossier-cover'));
    const sample = await page.evaluate(() => window.cardStability);
    const face = await page.evaluate(paintedFamily);
    assert.ok(sample.connected && sample.first.height > 0);
    assert.deepEqual(external, []);
    if (!type) assert.equal(sample.preload, false);
    assert.equal(fonts.some(path => path.includes('/fonts/instrument-sans/')), !!type);
    assert.ok(Number.isFinite(row.first_card_ms));
    const ends = row.reads.filter(read => ['bootstrap', 'topic_opening'].includes(read.view)).map(read => read.end_ms);
    assert.ok(ends.length && ends.every(Number.isFinite));
    const movement = Math.max(...['x', 'y', 'width', 'height'].map(k => Math.abs(sample.first[k] - sample.final[k])));
    assert.equal(movement, 0, 'first card moved before the fonts settled');
    assert.deepEqual(sample.final.lines, sample.first.lines, 'first card rewrapped');
    if (type) assert.ok(face.distinct, 'cold open used the fallback after settling');
    return { type: type || 'system', pass, fonts, face, ...sample, movement, firstCardMs: row.first_card_ms,
      afterReadsMs: row.first_card_ms - Math.max(...ends) };
  } finally { await context.close(); }
}

// The four-way switch is the only text control with two rows on phones.
// Measure rendered label ink as well as boxes: overflow:hidden can mask a cut-off label.
export async function typeGrid(controls, width) {
  const geometry = await controls.evaluate(async group => {
    await document.fonts.ready;
    const box = el => {
      const { left, right, top, bottom, width, height } = el.getBoundingClientRect();
      return { left, right, top, bottom, width, height };
    };
    const style = getComputedStyle(group);
    const buttons = [...group.querySelectorAll('button')].map(button => {
      const range = document.createRange();
      range.selectNodeContents(button);
      const label = [...range.getClientRects()].map(rect => rect.toJSON());
      return { ...box(button), text: button.textContent, label };
    });
    return { ...box(group), borders: ['Left', 'Right', 'Top', 'Bottom'].map(side =>
      parseFloat(style['border' + side + 'Width'])), buttons };
  });
  const { buttons, borders, left, right, top, bottom } = geometry;
  const grid = width <= 440;
  const detail = JSON.stringify({ width, geometry });
  assert.deepEqual(buttons.map(b => b.text), ['System', 'Instrument Sans', 'Terminal', 'Editorial']);
  assert.ok(left >= 0 && right <= width + .5 && borders.every(value => value > 0), detail);
  for (const [i, b] of buttons.entries()) {
    assert.ok(b.left >= left + borders[0] - .5 && b.right <= right - borders[1] + .5 &&
      b.top >= top + borders[2] - .5 && b.bottom <= bottom - borders[3] + .5, detail);
    if (width <= 760) assert.ok(b.height >= 44 && b.width >= 44, detail);
    assert.ok(b.label.length && b.label.every(r => Math.abs(r.top - b.label[0].top) < .5 &&
      r.left >= b.left - .5 && r.right <= b.right + .5 && r.top >= b.top - .5 && r.bottom <= b.bottom + .5), detail);
    if (grid) assert.ok(Math.abs(b.width - buttons[0].width) <= .5, detail);
    if (grid && i >= 2) {
      assert.ok(b.top >= buttons[i - 2].bottom && Math.abs(b.left - buttons[i - 2].left) <= .5, detail);
    } else assert.equal(b.top, buttons[0].top, detail);
    if (i && !(grid && i === 2)) assert.ok(b.left >= buttons[i - 1].right && b.top === buttons[i - 1].top, detail);
  }
  return geometry;
}
