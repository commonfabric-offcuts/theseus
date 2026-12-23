import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const release = process.argv.includes('--control');
const filter = new RegExp(process.env.AIM_FILTER ?? '');
const browserType = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
await mkdir(output, { recursive: true });

const codeWords = 'harbor station';
const long = 'LongInlinePassage'.repeat(19);
const prose = [
  'The harbor field guide covers the shore at low tide.',
  '## Morning survey',
  'Bring **water**, a map, and **`' + codeWords + '`**.',
  '- Wait by the east gate.\n- Leave the path clear.',
  '> Bring *water* and see [the map](/?topic=t1).',
  'A long name can wrap here: `' + long + '`.',
  '```\nsurvey --morning\n```',
].join('\n\n');
const report = [];
let browser;

async function committed(message) {
  const receipt = await control(message);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
}

async function open(context, origin, path) {
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(origin + path);
  await page.locator('body[data-ready=true]').waitFor({ state: 'attached' });
  return page;
}

async function checkWords(host, { type = 'system', black = false, wiki = false, expectList = false } = {}) {
  await host.waitFor({ state: 'attached' });
  const actual = await host.evaluate((node, { type, black }) => {
    const values = element => getComputedStyle(element);
    const style = values(node);
    const code = node.querySelector('code.md-code');
    const bold = node.querySelector('strong');
    const heading = node.querySelector('.md-heading');
    const list = node.querySelector('li + li, .md-item + .md-item, .md-list-passage + .md-list-passage');
    const fence = node.querySelector('.md-fence');
    const expectedColor = expression => {
      const color = document.createElement('span');
      color.style.color = expression;
      node.append(color);
      const result = values(color).color;
      color.remove();
      return result;
    };
    const codeStyle = code && values(code);
    const leading = element => {
      const computed = values(element);
      return parseFloat(computed.lineHeight) / parseFloat(computed.fontSize);
    };
    const proseElements = '.md-p, .md-list, .md-list-passage, .md-item, .md-quote, .wiki-prose-sentence, strong, em, a, .md-code';
    const innerLeading = [...node.querySelectorAll(proseElements)]
      .filter(element => !element.closest('.md-fence, .md-pre, .md-box, .md-table, button:not(.message-card), [role=menu]'))
      .map(element => ({ tag: element.tagName, classes: element.className, leading: leading(element) }));
    return {
      ink: expectedColor('var(--ink)'),
      body: style.color,
      bodyExpected: expectedColor('color-mix(in srgb, var(--ink) 90%, transparent)'),
      leading: leading(node),
      innerLeading,
      bold: bold && values(bold).fontWeight,
      boldColor: bold && values(bold).color,
      heading: heading && values(heading).fontWeight,
      listSpacing: list && parseFloat(values(list).marginTop) / parseFloat(values(list).fontSize),
      code: codeStyle && codeStyle.color,
      codeExpected: expectedColor(black ? 'color-mix(in srgb, var(--ink) 76%, transparent)'
        : 'color-mix(in srgb, var(--accent) 40%, var(--ink))'),
      codeWeight: codeStyle && codeStyle.fontWeight,
      codeSize: codeStyle && parseFloat(codeStyle.fontSize) / parseFloat(values(code.parentElement).fontSize),
      padding: codeStyle && codeStyle.padding,
      resting: codeStyle && codeStyle.backgroundColor,
      editable: code?.classList.contains('inline-code-editable') ?? false,
      editableFill: expectedColor('color-mix(in srgb, var(--ink) 8%, transparent)'),
      fence: fence && values(fence).backgroundColor,
      type,
    };
  }, { type, black });
  if (expectList) assert.ok(Number.isFinite(actual.listSpacing), 'the two-bullet fixture must measure the second row');
  if (!release) {
    assert.equal(actual.body, actual.bodyExpected, 'reading text uses the surface’s ink');
    assert.ok(Math.abs(actual.leading - 1.7) < 0.012, 'prose line height: ' + JSON.stringify(actual));
    if (type === 'terminal') {
      const compact = actual.innerLeading.filter(row => Math.abs(row.leading - 1.7) >= .012);
      assert.deepEqual(compact, [], 'Terminal uses the reading line height inside the Markdown too');
    }
    if (actual.bold) {
      assert.equal(actual.bold, '600');
      assert.equal(actual.boldColor, actual.ink);
    }
    if (actual.heading) assert.equal(actual.heading, '600');
    if (actual.listSpacing !== null) {
      assert.ok(Math.abs(actual.listSpacing - .4) < .012, 'list spacing: expected .4em, got ' + actual.listSpacing + 'em');
    }
    if (actual.code) {
      assert.equal(actual.code, actual.codeExpected);
      assert.equal(actual.codeWeight, '400');
      assert.ok(Math.abs(actual.codeSize - .88) < .012, 'inline code keeps its relative size');
      if (!actual.editable) assert.equal(actual.padding, '0px');
      assert.equal(actual.resting, actual.editable ? actual.editableFill : 'rgba(0, 0, 0, 0)');
    }
  }
  if (!wiki) assert.ok(actual.bold || actual.code, 'the fixture contains rich text');
  return actual;
}

async function checkWrap(host, phone) {
  const code = host.locator('code.md-code').filter({ hasText: long }).first();
  await code.waitFor({ state: 'attached' });
  const layout = await code.evaluate(node => {
    const boundary = node.closest('.message-preview, #source-body, .notebook-rendered, .cover-section-body, .cover-stands');
    const box = boundary.getBoundingClientRect();
    const fragments = [...node.getClientRects()].filter(rect => rect.width > 0);
    return {
      count: fragments.length,
      fits: fragments.every(rect => rect.left >= box.left - 1 && rect.right <= box.right + 1),
      width: boundary.scrollWidth,
      client: boundary.clientWidth,
    };
  });
  if (!release) {
    assert.ok(layout.count && layout.fits, 'inline code must stay inside the reading surface: ' + JSON.stringify(layout));
    if (phone) assert.ok(layout.count > 1);
  }
  return layout;
}

async function checkCopy(page, host, { phone, feed }) {
  const code = host.locator('code.md-code.inline-code-click').filter({ hasText: codeWords });
  const id = await code.getAttribute('id');
  const button = feed ? page.locator('button[aria-controls="' + id + '"]') : code.locator('.inline-code-copy');
  const rects = () => code.evaluate(node => [...node.getClientRects()].map(rect => rect.toJSON()));
  const appearance = () => code.evaluate(node => getComputedStyle(node).boxShadow);
  await code.scrollIntoViewIfNeeded();
  const before = await rects();
  if (!phone) {
    await code.hover();
    if (!release) assert.notEqual(await appearance(), 'none', 'hover restores the code box');
    assert.deepEqual(await rects(), before, 'hover leaves the text in place');
    await page.mouse.move(4, 4);
  }
  await code[phone ? 'tap' : 'click']();
  await code.evaluate(node => {
    if (node.dataset.copied !== undefined) return;
    return new Promise((resolve, reject) => {
      const observer = new MutationObserver(() => {
        if (node.dataset.copied !== undefined) {
          clearTimeout(timer);
          observer.disconnect();
          resolve();
        }
      });
      const timer = setTimeout(() => {
        observer.disconnect();
        reject(new Error('Copy confirmation did not appear'));
      }, 3000);
      observer.observe(node, { attributes: true, attributeFilter: ['data-copied'] });
    });
  });
  if (!release) assert.notEqual(await appearance(), 'none', 'success restores the code box');
  assert.deepEqual(await rects(), before, 'copy feedback leaves the text in place');
  await host.locator('code.md-code[data-copied]').waitFor({ state: 'detached' });
  if (!phone) {
    await page.keyboard.press('Tab');
    await button.focus();
    assert.ok(await button.evaluate(node => node.matches(':focus-visible')), 'the linked Copy button has keyboard focus');
    if (!release) assert.notEqual(await appearance(), 'none', 'keyboard focus restores the writing surface around the code');
    assert.deepEqual(await rects(), before, 'keyboard focus leaves the text in place');
    await page.keyboard.press('Enter');
  }
  assert.deepEqual(await page.evaluate(() => window.copies),
    Array.from({ length: phone ? 1 : 2 }, () => ({ text: codeWords, activation: true })));
}

async function editableBox(host) {
  const code = host.locator('code.md-code.inline-code-editable').first();
  await code.waitFor();
  const values = await code.evaluate(node => {
    const reference = document.createElement('span');
    reference.style.color = 'color-mix(in srgb, var(--ink) 8%, transparent)';
    node.append(reference);
    const expected = getComputedStyle(reference).color;
    reference.remove();
    const button = node.querySelector('.inline-code-copy') ||
      document.querySelector('button[aria-controls="' + node.id + '"]');
    return {
      background: getComputedStyle(node).backgroundColor,
      expected,
      copy: button?.getAttribute('aria-label'),
      slotWidth: button?.getBoundingClientRect().width,
      paddingEnd: parseFloat(getComputedStyle(node).paddingInlineEnd),
    };
  });
  assert.equal(values.copy, 'Copy');
  assert.ok(values.slotWidth > 0);
  assert.ok(values.paddingEnd > 0, 'the box keeps padding around the editable code and its control');
  if (!release) assert.equal(values.background, values.expected, 'the editable Copy slot stays inside the subtle box');
  return values;
}

async function notebookView(page, dialog, mode) {
  const button = dialog.getByRole('group', { name: 'Notebook view' }).getByRole('button', { name: mode, exact: true });
  if (await button.isVisible()) await button.click();
  else {
    await dialog.getByRole('button', { name: 'This page', exact: true }).click();
    await page.getByRole('group', { name: 'View', exact: true }).getByText(mode, { exact: true }).click();
  }
}

async function screenshot(page, name) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' });
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic = 'reading-text-demo';
  const ownTopic = 'reading-own';
  await control({ method: 'navigation_topics', topics: [
    { id: topic, title: 'Harbor field guide' },
    { id: ownTopic, title: 'My note about the harbor' },
  ] });
  const post = (operation, sender, body, args = {}) => committed({
    method: 'agent_message', topic_id: topic, operation_id: 'reading-' + operation, sender, body, ...args,
  });
  const first = await post('agent', agent, prose, { join: true, divergence_reason: 'Open the sample reading thread.' });
  const own = await post('own', 'person', 'Meet at the `east gate` before you take the path.',
    { topic_id: ownTopic, divergence_reason: 'Open the editable code example.' });
  const root = await post('root', actor, 'Harbor field guide', { divergence_reason: 'Seed the fixture dossier.' });
  const reply = await post('cover-reply', agent, 'The field guide is ready for review.',
    { reply_to: root.message_id, reply_without_quote: 'Prepare the sample cover.' });
  const cover = (kind, operation, args) => committed({ method: 'stack_act', kind,
    operation_id: 'reading-' + operation, sender: agent, message_id: root.message_id, args });
  await cover('stack.birth', 'birth', { reply_id: reply.message_id, nature: 'Build',
    stands: 'The **field notes** are ready to read.', done_when: 'The team reads the notes.' });
  await cover('stack.cover', 'cover', { sections: { what: 'Read **the field guide** and check `the tide`.' } });
  await committed({ method: 'outcome_reference', operation_id: 'reading-notebook', item_id: 'reading-notebook',
    title: 'Harbor Notebook', body: prose });
  await control({ method: 'wiki_frame_setup' });

  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const look of ['bookends', 'paper', 'black']) {
    for (const scheme of ['light', 'dark']) {
      const name = [engine, width, look, scheme].join('-');
      if (!filter.test(name)) continue;
      console.log(name);
      const phone = width === 390, black = look === 'black';
      const frames = scheme === (look === 'paper' ? 'light' : 'dark');
      const context = await browser.newContext({
        viewport: { width, height: phone ? 844 : 920 }, colorScheme: scheme, isMobile: phone, hasTouch: phone,
        reducedMotion: 'reduce',
      });
      await context.addInitScript(look => {
        localStorage.setItem('theseus-look', look === 'bookends' ? '' : look);
        window.copies = [];
        navigator.clipboard.writeText = async text => {
          window.copies.push({ text, activation: navigator.userActivation.isActive });
        };
      }, look);
      try {
        const feed = await open(context, origin, '/?topic=' + topic);
        const card = feed.locator('#messages .message-card[data-id="' + first.message_id + '"]');
        const preview = card.locator('.message-preview');
        await preview.locator('code.md-code').first().waitFor();
        const wasRead = await card.getAttribute('data-read') !== null;
        const geometry = await checkWrap(preview, phone);
        for (const type of ['system', 'editorial', 'terminal']) {
          await feed.evaluate(value => { document.documentElement.dataset.type = value; }, type);
          for (const tint of ['color', 'grey']) {
            await feed.evaluate(value => { document.documentElement.dataset.agentCards = value; }, tint === 'grey' ? tint : '');
            for (const read of [false, true]) {
              await card.evaluate((element, state) => { element.toggleAttribute('data-read', state); }, read);
              const values = await checkWords(preview, { type, black, expectList: true });
              report.push({ name, type, tint, read, surface: 'Feed', geometry, values });
            }
          }
        }
        await card.evaluate((element, state) => { element.toggleAttribute('data-read', state); }, wasRead);
        await feed.evaluate(() => { document.documentElement.dataset.type = ''; document.documentElement.dataset.agentCards = ''; });
        if (frames) {
          await screenshot(feed, name + '-feed');
          await checkCopy(feed, preview, { phone, feed: true });
          const sheet = feed.locator('#messages .reply-stack[data-stack="' + root.message_id + '"] .dossier-cover');
          const lead = sheet.locator('.cover-stands').first();
          report.push({ name, surface: 'Cover', values: await checkWords(lead, { black }) });
          const detail = sheet.locator('.cover-structured-section').first();
          report.push({ name, surface: 'Cover section', values: await checkWords(detail.locator('.cover-section-body'), { black }) });
        }
        await feed.close();

        const reader = await open(context, origin, '/?topic=' + topic + '&message=' + first.message_id);
        await reader.locator('#source-body code.md-code').first().waitFor();
        const source = reader.locator('#source-body');
        for (const type of ['system', 'editorial', 'terminal']) {
          await reader.evaluate(value => { document.documentElement.dataset.type = value; }, type);
          report.push({ name, type, surface: 'Reader', values: await checkWords(source, { type, black, expectList: true }) });
        }
        await reader.evaluate(() => { document.documentElement.dataset.type = ''; });
        await checkWrap(source, phone);
        if (frames) {
          await screenshot(reader, name + '-reader');
          await checkCopy(reader, source, { phone, feed: false });
        }
        await reader.close();

        const notebook = await open(context, origin, '/?cards=reading-notebook&view=text');
        const notebookText = notebook.locator('#deck-page .notebook-text.notebook-rendered');
        await notebookText.locator('code.md-code').first().waitFor();
        for (const type of ['system', 'editorial', 'terminal']) {
          await notebook.evaluate(value => { document.documentElement.dataset.type = value; }, type);
          report.push({ name, type, surface: 'Notebook Text', values: await checkWords(notebookText, { type, black, expectList: true }) });
        }
        await notebook.evaluate(() => { document.documentElement.dataset.type = ''; });
        await checkWrap(notebookText, phone);
        await notebook.close();

        if (frames) {
          const sheet = await open(context, origin, '/?workspace=w1&page=reading-notebook');
          const dialog = sheet.locator('#notebook-sheet-dialog[open]');
          await dialog.waitFor();
          const rendered = dialog.locator('.notebook-text.notebook-rendered');
          if (!await rendered.isVisible()) await notebookView(sheet, dialog, 'Text');
          await rendered.locator('code.md-code').first().waitFor({ state: 'attached' });
          report.push({ name, surface: 'Notebook sheet', values: await checkWords(rendered, { black, expectList: true }) });
          await screenshot(sheet, name + '-notebook');
          if (!phone) {
            const dock = dialog.getByRole('button', { name: 'Side by side', exact: true });
            if (await dock.getAttribute('aria-pressed') !== 'true') await dock.click();
            assert.ok(await dialog.evaluate(node => node.classList.contains('notebook-docked')));
            report.push({ name, surface: 'Notebook side by side', values: await checkWords(rendered, { black, expectList: true }) });
          }
          await notebookView(sheet, dialog, 'Cards');
          const cards = dialog.locator('.deck-cards');
          const opening = dialog.locator('.deck-opening');
          const cardWords = cards.locator('.deck-words').filter({ has: sheet.locator('.inline-code-editable') }).first();
          const box = await editableBox(cardWords);
          const intro = await opening.evaluate(element => {
            const swatch = document.createElement('span');
            swatch.style.color = 'var(--muted)';
            element.append(swatch);
            const muted = getComputedStyle(swatch).color;
            swatch.remove();
            return { rendered: getComputedStyle(element).color, muted };
          });
          assert.equal(intro.rendered, intro.muted, 'the Notebook intro stays muted');
          const cardInk = await cardWords.evaluate(element => getComputedStyle(element).color);
          if (look === 'paper') assert.equal(cardInk, 'rgb(74, 70, 62)', 'Paper cards retain their warm ink');
          report.push({ name, surface: 'Notebook Cards', box, intro, cardInk });
          await screenshot(sheet, name + '-cards');
          await sheet.close();

          const ownFeed = await open(context, origin, '/?topic=' + ownTopic);
          const ownPreview = ownFeed.locator('#messages .message-card[data-id="' + own.message_id + '"] .message-preview');
          report.push({ name, surface: 'Own Feed', box: await editableBox(ownPreview) });
          await screenshot(ownFeed, name + '-own-feed');
          await ownFeed.close();

          const ownReader = await open(context, origin, '/?topic=' + ownTopic + '&message=' + own.message_id);
          report.push({ name, surface: 'Own Reader', box: await editableBox(ownReader.locator('#source-body')) });
          await ownReader.close();

          const pageHere = await open(context, origin, '/?workspace=w1&page=reading-notebook&revision=1');
          const here = pageHere.locator('#page-here .page-here-body');
          await here.locator('code.md-code').first().waitFor({ state: 'attached' });
          report.push({ name, surface: 'Notebook page in Reader', values: await checkWords(here, { black, expectList: true }) });
          await pageHere.close();
        }

        if (frames) {
          const reading = await open(context, origin, '/?topic=t1');
          await reading.getByRole('tab', { name: /^Knowledge/ }).click();
          await reading.getByRole('button', { name: 'Harbor Field Guide Learns' }).click();
          const frame = reading.locator('.wiki-page-frame');
          if (phone) await frame.getByRole('button', { name: /^Contents/ }).click();
          await frame.getByRole('link', { name: 'Harbor ' + 'F'.repeat(293) }).click();
          const paragraph = frame.locator('.wiki-prose-paragraph').first();
          report.push({ name, surface: 'Wiki', values: await checkWords(paragraph, { black, wiki: true }) });
          await reading.close();
        }
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await writeFile(join(output, 'results.json'), JSON.stringify(report, null, 2) + '\n');
  await browser?.close();
  fixture.stdin.end();
  await exit;
  if (errors()) process.stderr.write(errors());
}
