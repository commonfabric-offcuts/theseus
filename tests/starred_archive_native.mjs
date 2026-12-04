import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';
import { readingSeed } from './topic_reading_native.mjs';

const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
const engine = process.argv[3] ?? 'chromium';
const evidence = process.argv[2];
await mkdir(evidence, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const facts = await control({ method: 'ready' });
  const topic = 'starred-archive-control';
  const sender = facts.agent;
  const said = (key, body) => [key, { sender, body, join: true, addressees: [facts.actor], read: true, divergence_reason: 'Separate archive control dossiers.' }];
  const { offPage, starred, plain } = await readingSeed(control)(topic, [
    said('offPage', 'A starred dossier archived before loading the page'),
    said('starred', 'A starred dossier'), said('plain', 'An ordinary dossier'),
  ]);
  let operation = 0;
  const star = async (id, starred) => {
    const receipt = await control({ method: 'stack_act', sender: facts.actor, kind: 'message.star',
      message_id: id, args: { starred }, operation_id: `${topic}-star-${++operation}` });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    assert.equal(receipt.result.brought_back, undefined);
  };
  await star(starred, true);
  await star(offPage, true);
  const source = await control({ method: 'agent_view', actor: facts.actor, name: 'source',
    args: { source_ref: { kind: 'message', id: offPage } } });
  const archiveOffPage = await control({ method: 'stack_act', sender: facts.actor, kind: 'stack.aside',
    message_id: offPage, args: { through: source.seq }, operation_id: `${topic}-archive-before-load` });
  assert.equal(archiveOffPage.status, 'committed', JSON.stringify(archiveOffPage));

  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const wide = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const narrow = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const errors = [];
  for (const page of [wide, narrow]) {
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${facts.origin}/?topic=${topic}`);
    await page.locator('body[data-ready=true]').waitFor();
  }
  const section = id => `#messages .reply-stack[data-stack="${id}"]`;
  const shelf = '#things .archive-shelf:not([hidden]) .shelf-dossier';
  const more = narrow.locator('#messages .stack-more');
  const archive = async id => {
    await wide.locator(section(id)).hover();
    await wide.locator(`${section(id)} [aria-label="Archive"]`).click();
  };
  const ordered = async (page, selector, attribute, ids) => {
    const end = Date.now() + 9000;
    let actual;
    do {
      actual = await page.locator(selector + ':visible').evaluateAll((nodes, attribute) =>
        nodes.map(node => node.getAttribute(attribute)), attribute);
      if (JSON.stringify(actual) === JSON.stringify(ids)) return;
      await setTimeout(50);
    } while (Date.now() < end);
    assert.deepEqual(actual, ids, selector);
  };
  const wideOrder = ids => ordered(wide, shelf, 'data-id', ids);
  const narrowOrder = ids => ordered(narrow, '#messages .stack-controls ~ .reply-stack', 'data-stack', ids);
  const popup = page => page.locator('#open-dossiers-popup');
  const openRow = (page, id) => popup(page).locator(`[data-open-dossier="${id}"]`);
  const showOpen = async page => {
    if (!await popup(page).isVisible()) await page.locator('#open-dossiers-count').click();
  };
  const count = (page, n) => page.locator('#open-dossiers-count').filter({ hasText: `(${n})` }).waitFor();

  const initial = await control({ method: 'agent_view', actor: facts.actor, name: 'topic_dossier_counts', args: { topic_id: topic } });
  const total = initial.counts.open + 1;
  await wide.locator(`${section(starred)} .message-card`).focus();
  await wide.keyboard.press('Meta+ArrowRight');
  await wide.locator(section(starred)).waitFor({ state: 'hidden' });
  await wide.keyboard.press('Meta+z');
  await wide.locator(section(starred)).waitFor();
  await archive(starred);
  await wide.locator(section(starred)).waitFor({ state: 'hidden' });
  await narrow.locator(section(starred)).waitFor({ state: 'hidden' });
  await wideOrder([]);
  for (const page of [wide, narrow]) {
    await count(page, total);
    await showOpen(page);
    await openRow(page, starred).waitFor();
    await page.screenshot({ path: `${evidence}/${page === wide ? 'wide' : 'phone'}-kept.png` });
    await page.keyboard.press('Escape');
  }
  await wide.locator(section(offPage)).waitFor({ state: 'detached' });
  await showOpen(wide);
  await openRow(wide, offPage).click();
  await wide.locator(section(offPage)).waitFor({ state: 'visible' });
  const selection = await control({ method: 'agent_view', actor: facts.actor, name: 'topic_open_dossiers',
    args: { topic_id: topic } });
  assert.equal(selection.items.find(row => row.root_id === offPage).kept, undefined);
  await wide.keyboard.press('Meta+z');
  await wide.locator(section(offPage)).waitFor({ state: 'hidden' });
  await wide.reload();
  await wide.locator('body[data-ready=true]').waitFor();
  await archive(plain);
  await wideOrder([plain]);
  await more.click();
  await narrowOrder([plain]);

  // A later Unstar moves a still-kept dossier into Archived.
  await star(starred, false);
  await wide.locator(section(starred)).waitFor({ state: 'hidden' });
  await wideOrder([plain, starred]);
  await narrowOrder([plain, starred]);
  await count(wide, total - 2);
  await star(plain, true);
  await wideOrder([starred]);
  await narrowOrder([starred]);
  await count(wide, total - 1);

  await wide.locator(`${shelf}[data-id="${starred}"]`).press('Meta+z');
  await wideOrder([starred]);
  await wide.locator(section(plain)).waitFor();
  await archive(plain);
  await wideOrder([starred]);
  await wide.locator(section(plain)).waitFor({ state: 'hidden' });

  const returned = await control({ method: 'agent_message', sender, source: 'topic', topic_id: topic,
    operation_id: `${topic}-visible-return`, body: 'A newer visible reply returns the starred dossier.',
    reply_to: plain, reply_without_quote: 'A later reply.', addressees: [facts.actor] });
  assert.equal(returned.status, 'committed', JSON.stringify(returned));
  await wideOrder([starred]);
  await narrowOrder([starred]);
  await wide.locator(section(plain)).waitFor();
  await narrow.locator(section(plain)).waitFor();
  await wide.locator(section(offPage)).waitFor({ state: 'detached' });
  await star(offPage, false);
  await wideOrder([starred, offPage]);
  await count(wide, total - 2);
  await count(narrow, total - 2);
  assert.deepEqual(errors, []);
  console.log('Wide and narrow kept rows, Archived and Open dossiers counts, cross-tab stars, Undo, and a newer visible reply passed.');
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
