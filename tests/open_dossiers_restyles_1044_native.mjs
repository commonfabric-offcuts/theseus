import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const fixture = fixtureControl(child);
const topic = 'restyle-field-notes';
const evidence = {};
let browser;
try {
  const { origin, agent } = await fixture.control({ method: 'ready' });
  await fixture.control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Field notes' }] });
  let serial = 0;
  const post = async (body, extra = {}) => {
    const receipt = await fixture.control({ method: 'agent_message', source: 'topic', topic_id: topic,
      sender: agent, body, read: true, join: serial === 0, divergence_reason: 'Independent field note.', operation_id: `restyle-${++serial}`, ...extra });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const roots = [];
  for (let i = 0; i < 36; i++) roots.push(await post(`Field note ${i + 1}`));
  const older = roots.at(-4), currentId = roots.at(-1);
  await post('An earlier reply in a nearby dossier', {
    reply_to: older, reply_without_quote: 'A first follow-up for this field note.',
  });

  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  const destination = page.locator(`#ol-topics-w1 a[data-topic-id="${topic}"]`);
  if (!await destination.isVisible()) await page.locator('#outline .ol-disclosure[aria-controls="ol-topics-w1"]').click();
  await destination.click();
  await page.getByRole('heading', { name: 'Field notes', exact: true }).waitFor();

  // A Live reply may reach the new feed before a passive baseline has run.
  const feed = page.locator('#messages');
  const focused = feed.locator(`.message-card[data-id="${currentId}"]`);
  await focused.waitFor();
  await focused.evaluate(card => {
    card.scrollIntoView({ block: 'center', behavior: 'instant' });
    card.focus({ preventScroll: true, focusVisible: true });
  });
  // An unused key tells the feed to hold its keyboard-focused card.
  await page.keyboard.press('q');
  const settle = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await settle();
  const beforeReply = await focused.evaluate(card => card.getBoundingClientRect().top);
  assert.ok(await focused.evaluate(card => {
    const bounds = card.getBoundingClientRect();
    return bounds.top >= 0 && bounds.top < innerHeight;
  }), 'the focused card is in the viewport');
  assert.equal(await focused.evaluate(card => document.activeElement === card), true);
  const reply = await post('A Live reply after the switch', {
    reply_to: older, reply_without_quote: 'A second observation for this field note.',
  });
  await feed.locator(`[data-id="${reply}"]`).first().waitFor({ state: 'attached' });
  await settle();
  assert.equal(await focused.evaluate(card => document.activeElement === card), true);
  const afterReply = await focused.evaluate(card => card.getBoundingClientRect().top);
  evidence.focusedReply = { before: beforeReply, after: afterReply };

  const section = page.locator('#things .things-sec[data-key=dossiers]');
  await section.waitFor();
  if (!await section.evaluate(el => el.open)) await section.locator('summary button.things-disclosure').click();
  const port = section.locator('.open-dossiers-list');
  const rows = port.locator('button[data-open-dossier]');
  await rows.nth(35).waitFor();

  // Allow the first paint with the new rows and their frame-aligned tree refresh.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
  assert.ok(await rows.evaluateAll(nodes => nodes.every(node => node.getAttribute('role') === 'treeitem')));
  const oneStop = async () => assert.equal(await page.locator('#things [role=treeitem][tabindex="0"]').count(), 1);
  await oneStop();

  await port.evaluate(el => { el.style.overflowAnchor = 'none'; });
  // The reader can be looking at the top row even before the first scroll.
  const firstId = await rows.first().getAttribute('data-open-dossier');
  const first = port.locator(`button[data-open-dossier="${firstId}"]`);
  const firstTop = await first.evaluate(node => node.getBoundingClientRect().top);
  assert.equal(await port.evaluate(node => node.scrollTop), 0);
  const arrivedAtTop = await post('New field note while the Dock is at its top');
  await port.locator(`button[data-open-dossier="${arrivedAtTop}"]`).waitFor({ state: 'attached' });
  const heldTop = await first.evaluate(node => node.getBoundingClientRect().top);
  evidence.atTop = { before: firstTop, after: heldTop };
  assert.ok(Math.abs(heldTop - firstTop) <= 1, JSON.stringify(evidence.atTop));

  const bounds = await port.boundingBox();
  assert.ok(bounds && bounds.height > 200);
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 160);
  await page.mouse.wheel(0, 280);
  await page.waitForFunction(() => document.querySelector('#things .open-dossiers-list').scrollTop > 200);
  const before = await port.evaluate(el => {
    const frame = el.getBoundingClientRect();
    const top = frame.top + el.clientTop;
    const row = [...el.querySelectorAll('button[data-open-dossier]')].find(node => node.getBoundingClientRect().top >= top);
    return { id: row.dataset.openDossier, y: row.getBoundingClientRect().top, scroll: el.scrollTop };
  });
  await port.evaluate(el => {
    const initial = new Set(el.querySelectorAll('button[data-open-dossier]'));
    window.newDockTabStops = [];
    const watch = new MutationObserver(() => {
      const added = [...el.querySelectorAll('button[data-open-dossier]')].filter(node => !initial.has(node));
      if (!added.length) return;
      window.newDockTabStops = added.map(node => node.tabIndex);
      watch.disconnect();
    });
    watch.observe(el, { childList: true, subtree: true });
  });
  const added = await post('New field note after the switch');
  await port.locator(`button[data-open-dossier="${added}"]`).waitFor({ state: 'attached' });
  assert.deepEqual(await page.evaluate(() => window.newDockTabStops), [-1],
    'the new row leaves Tab with the tree while its roles are being refreshed');
  assert.equal(await rows.first().getAttribute('data-open-dossier'), added, 'the new dossier came in above the reading position');
  const anchor = port.locator(`button[data-open-dossier="${before.id}"]`);
  const after = await anchor.evaluate(node => ({
    y: node.getBoundingClientRect().top, scroll: node.closest('.open-dossiers-list').scrollTop,
  }));
  evidence.anchor = { before, after };
  assert.ok(after.scroll > before.scroll, 'the inner scrollport compensated for the inserted row');
  assert.ok(Math.abs(after.y - before.y) <= 1, JSON.stringify(evidence.anchor));
  await page.waitForFunction(id => document.querySelector(`#things button[data-open-dossier="${id}"]`)?.getAttribute('role') === 'treeitem', added);
  await oneStop();
  assert.deepEqual(errors, []);
  await page.screenshot({ path: join(output, 'scroll-held.png'), animations: 'disabled' });
} catch (error) {
  evidence.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  child.stdin.end();
  evidence.cleanup = { browserClosed: browser ? !browser.isConnected() : null,
    fixture: await fixture.exit, errors: fixture.errors() };
  await writeFile(join(output, 'report.json'), JSON.stringify(evidence, null, 2) + '\n');
}
