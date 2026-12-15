import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

// In Read, a person can discuss any fact from its card, sees "💬 1" once there's a message,
// and keeps an open thread and its draft while the words around it are drawn again.
const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);

function paperContrast(node) {
  const style = getComputedStyle(node);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const pixel = canvas.getContext('2d');
  const light = () => {
    const [red, green, blue] = Array.from(pixel.getImageData(0, 0, 1, 1).data).slice(0, 3).map(value => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return red * 0.2126 + green * 0.7152 + blue * 0.0722;
  };
  pixel.fillStyle = style.getPropertyValue('--knowledge-paper').trim();
  pixel.fillRect(0, 0, 1, 1);
  const paper = light();
  pixel.fillStyle = style.color;
  pixel.globalAlpha = Number(style.opacity);
  pixel.fillRect(0, 0, 1, 1);
  const ink = light();
  return (Math.max(paper, ink) + 0.05) / (Math.min(paper, ink) + 0.05);
}

let browser;
try {
  const { origin, actor } = await control({ method: 'ready' });
  const seeded = await control({ method: 'wiki_frame_setup', discussions: true });
  const contents = await control({ method: 'agent_view', actor, name: 'knowledge_wiki_contents', args: { wiki_id: seeded.wiki } });
  const project = contents.items.find(item => item.name === seeded.project_name).id;
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  let round = 0;
  for (const [width, look] of [[1280, 'black'], [390, 'paper']]) {
    round += 1;
    const touch = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: touch, hasTouch: touch,
      colorScheme: look === 'black' ? 'dark' : 'light' });
    page.setDefaultTimeout(15000);
    const pageErrors = [];
    const cardCounts = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    page.on('request', request => {
      if (new URL(request.url()).pathname !== '/api/view') return;
      const { name, args } = request.postDataJSON();
      if (name === 'knowledge_subject_messages' && args.limit === 1) cardCounts.push(args.ref);
    });
    await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
    const press = node => touch ? node.tap() : node.click();
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await press(page.getByRole('tab', { name: /^Knowledge/ }));
    await press(page.getByRole('button', { name: 'Harbor Field Guide Learns' }));
    const frame = page.locator('.wiki-page-frame');
    await press(frame.getByRole('button', { name: new RegExp('^' + seeded.project_name) }).first());
    await frame.getByRole('tab', { name: 'About', exact: true }).waitFor();

    const field = 'Project observation ' + round;
    const prose = frame.locator('.wiki-section-prose');
    const sentence = prose.locator('.wiki-prose-sentence').filter({ hasText: field });
    await sentence.waitFor();
    const inline = prose.locator(`.wiki-discussion-button[aria-label="Discuss ${field}"]`);
    assert.equal(await inline.isVisible(), false, 'a fact with no messages has no mark in the text');
    const before = await sentence.elementHandle();
    const factId = await sentence.getAttribute('data-fact-id');
    assert.deepEqual(cardCounts, [], 'rendering Read does not read individual threads');

    // Start from the card.
    const openedCount = page.waitForResponse(response => {
      const request = response.request();
      if (new URL(request.url()).pathname !== '/api/view') return false;
      const { name, args } = request.postDataJSON();
      return name === 'knowledge_subject_messages' && args.limit === 1 && args.ref === factId;
    });
    await press(sentence);
    const card = frame.getByRole('dialog', { name: 'Fact card' });
    const discuss = card.getByRole('button', { name: 'Discuss ' + field, exact: true });
    await discuss.waitFor();
    await openedCount;
    assert.deepEqual(cardCounts, [factId], 'opening the fact card reads one scoped count');
    assert.equal(await card.locator('.knowledge-card-actions > button').first().getAttribute('aria-label'), 'Discuss ' + field);
    assert.ok(await discuss.evaluate(paperContrast) >= 4.5, 'Discuss has readable contrast on the card');
    await page.screenshot({ path: join(output, `card-${width}-${look}.png`) });
    await press(discuss);
    const first = card.getByRole('textbox', { name: 'Reply about ' + field + '…' });
    await first.fill('Which pier is this about?');
    await first.press('Meta+Enter');
    await card.getByText('Which pier is this about?', { exact: true }).waitFor();
    await inline.filter({ hasText: '💬 1' }).waitFor({ state: 'attached' });
    assert.equal(await before.evaluate(node => node.isConnected), true, 'the first message marks the sentence without redrawing it');
    await press(card.getByRole('button', { name: 'Close', exact: true }));
    await card.waitFor({ state: 'hidden' });

    // Opened again, the card shows the message too: in a Timeline it's the only place that does.
    await press(sentence);
    await discuss.filter({ hasText: '💬 1' }).waitFor();
    await press(card.getByRole('button', { name: 'Close', exact: true }));
    await card.waitFor({ state: 'hidden' });

    // Open it from the text, under its paragraph.
    await inline.waitFor();
    assert.ok(await inline.evaluate(paperContrast) >= 4.5, 'the inline count has readable contrast');
    if (touch) {
      const box = await inline.boundingBox();
      assert.ok(box.width >= 44 && box.height >= 44, JSON.stringify(box));
    }
    const place = await sentence.boundingBox();
    await press(inline);
    const thread = prose.getByRole('region', { name: 'Discussion about ' + field });
    const composer = thread.getByRole('textbox', { name: 'Reply about ' + field + '…' });
    await composer.waitFor();
    await thread.getByText('Which pier is this about?', { exact: true }).waitFor();
    assert.deepEqual(await sentence.boundingBox(), place, 'opening a thread moves nothing above it');
    const draft = 'These words stay while the page changes.';
    await composer.fill(draft);
    const held = await composer.elementHandle();

    // A new fact redraws the paragraph around the open thread.
    const words = 'A new lamp was fitted in round ' + round + '.';
    assert.equal((await control({ method: 'wiki_panels_neighbor', key: `${engine}-read-${round}`, place: 'prose', section: 'About',
      words, page: project })).status, 'committed');
    await prose.getByRole('button', { name: words, exact: true }).waitFor();
    assert.equal(await composer.evaluate((node, was) => node === was, held), true, 'the open reply box is the same one');
    assert.equal(await composer.inputValue(), draft);
    assert.equal(await inline.getAttribute('aria-expanded'), 'true');
    assert.equal(await prose.evaluate((node, label) => {
      let above = node.querySelector('.wiki-discussion').parentElement;
      do above = above.previousElementSibling; while (above?.matches('.wiki-prose-thread'));
      return Boolean(above?.querySelector(`[aria-label="Discuss ${label}"]`)) && !node.querySelector('[data-held]');
    }, field), true, 'the thread is still under the paragraph that holds its fact');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    await page.screenshot({ path: join(output, `read-${width}-${look}.png`) });

    // The same button folds it, and focus returns to it.
    await composer.fill('');
    await press(inline);
    await thread.waitFor({ state: 'detached' });
    await inline.filter({ hasText: '💬 1' }).waitFor();

    const movedTopic = `wiki-read-moved-${round}`;
    await control({ method: 'navigation_topics', topics: [{ id: movedTopic, title: 'Moved Wiki discussion' }] });
    const source = await control({ method: 'agent_view', actor, name: 'knowledge_subject_messages',
      args: { topic_id: 't1', kind: 'fact', ref: factId } });
    const root = source.items[0].message_id;
    const move = await control({ method: 'stack_act', sender: actor, kind: 'stack.move', message_id: root,
      operation_id: `wiki-read-move-${round}`, args: { topic_id: movedTopic } });
    assert.equal(move.status, 'committed', JSON.stringify(move));
    await press(inline);
    await thread.getByText('Which pier is this about?', { exact: true }).waitFor();
    await inline.filter({ hasText: '💬 1' }).waitFor();
    const afterMove = await control({ method: 'agent_message', sender: actor, topic_id: movedTopic,
      operation_id: `wiki-read-moved-reply-${round}`, reply_to: root, body: 'This arrived in the new topic.' });
    assert.equal(afterMove.status, 'committed', JSON.stringify(afterMove));
    await thread.getByText('This arrived in the new topic.', { exact: true }).waitFor();
    await press(inline);
    await thread.waitFor({ state: 'detached' });

    const section = 'Draft boundary ' + round;
    const addFact = async index => {
      const words = `Pier marker ${round}.${index}.`;
      assert.equal((await control({ method: 'wiki_panels_neighbor', key: `read-boundary-${round}-${index}`,
        place: 'prose', section, words, page: project })).status, 'committed');
      return words;
    };
    for (let index = 1; index <= 20; index++) await addFact(index);
    const pageFacts = await control({ method: 'agent_view', actor, name: 'knowledge_page',
      args: { wiki_id: seeded.wiki, page_id: project, section } });
    assert.equal(pageFacts.items.length, 20);
    assert.equal(pageFacts.next_cursor, null);
    const oldest = pageFacts.items.at(-1);
    await press(frame.getByRole('tab', { name: section, exact: true }));
    await prose.getByRole('button', { name: oldest.words, exact: true }).waitFor();

    // The empty fact starts its discussion in the card. Post once so it also has an inline button.
    await press(prose.getByRole('button', { name: oldest.words, exact: true }));
    await press(card.getByRole('button', { name: 'Discuss Neighbor', exact: true }));
    const cardEditor = card.getByRole('textbox', { name: 'Reply about Neighbor…', exact: true });
    await cardEditor.fill('Was this marker surveyed?');
    await cardEditor.press('Meta+Enter');
    await card.getByText('Was this marker surveyed?', { exact: true }).waitFor();
    await press(card.getByRole('button', { name: 'Close', exact: true }));
    await card.waitFor({ state: 'hidden' });
    const oldestButton = prose.locator(`[data-fact-id="${oldest.fact_id}"] + .wiki-discussion-button`);
    await press(oldestButton);
    const heldEditor = prose.getByRole('textbox', { name: 'Reply about Neighbor…', exact: true });
    await heldEditor.waitFor();
    const boundaryDraft = 'Keep this reply when the fact moves to page two.';
    const saved = page.waitForResponse(response => {
      if (!response.url().endsWith('/api/command')) return false;
      const request = response.request().postDataJSON();
      return request.kind === 'draft.save' && request.args.body === boundaryDraft;
    });
    await heldEditor.fill(boundaryDraft);
    assert.equal((await (await saved).json()).status, 'committed');
    const beforeBoundary = await heldEditor.elementHandle();
    const newest = await addFact(21);
    await prose.getByRole('button', { name: newest, exact: true }).waitFor();
    await oldestButton.waitFor({ state: 'detached' });
    const moreFacts = frame.getByRole('button', { name: 'More facts', exact: true });
    await moreFacts.waitFor();
    assert.equal(await beforeBoundary.evaluate(node => node.isConnected), true, 'refresh keeps the saved reply editor across the page boundary');
    assert.equal(await heldEditor.inputValue(), boundaryDraft);
    await prose.getByRole('button', { name: 'Close discussion', exact: true }).waitFor();
    await press(moreFacts);
    await oldestButton.waitFor();
    assert.equal(await heldEditor.evaluate((node, before) => node === before, beforeBoundary), true);
    assert.equal(await oldestButton.getAttribute('aria-expanded'), 'true');

    assert.deepEqual(pageErrors, []);
    console.log(`${engine} ${width} ${look} passed`);
    await page.close();
  }
} finally {
  await browser?.close();
  await control({ method: 'stop' }).catch(() => fixture.stdin.end());
  await exit;
  if (errors()) process.stderr.write(errors());
}
