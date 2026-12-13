import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'webkit'] = process.argv.slice(2);
const { [engine]: driver } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const results = [];
let browser;
try {
  const { origin, agent, actor } = await control({ method: 'ready' });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [320, 375, 390, 1280]) {
    const phone = width < 761, topic = 'dossier-reply-' + width, problems = [], errors = [];
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 930 },
      deviceScaleFactor: 1, hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(4500);
    page.on('pageerror', error => errors.push(error.message));
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop notes' }] });
    const post = async (key, body, extra = {}) => {
      const reply = await control({ method: 'agent_message', topic_id: topic, sender: agent, whole_topic: true,
        join: true, body, operation_id: topic + '-' + key,
        post_args: { divergence_reason: 'A separate fixture dossier.', ...extra } });
      assert.equal(reply.status, 'committed', JSON.stringify(reply));
      return reply.result.message_id;
    };
    const head = await post('head', 'The weekday opening time for this workshop is ready for review.');
    const tail = await post('tail', 'A later reply that must keep its own composer.',
      { reply_to: head, reply_without_quote: 'Additional fixture detail.' });
    const shelves = [];
    if (!phone) {
      for (const kept of [false, true]) {
        const label = kept ? 'Kept dossier' : 'Archived dossier';
        const id = await post(label, label + ' with a separate reply target.');
        const view = (name, args) => control({ method: 'agent_view', name, args, actor });
        const source = await view('source', { source_ref: { kind: 'message', id } });
        const position = () => view('stack_positions', { topic_id: topic, message_ids: [id] })
          .then(({ items: [{ stack_position: { through, below, order_key, aside_revision, aside_keep } }] }) =>
            ({ through, below, order_key, aside_revision, aside_keep }));
        const receipt = await control({ method: 'stack_act', sender: actor, message_id: id,
          kind: 'stack.aside', operation_id: topic + '-' + label + '-aside',
          args: { through: source.seq, ...(kept && { keep: true }) } });
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        shelves.push({ id, label, kept, position, before: await position() });
      }
    }
    const stack = page.locator(`#messages .reply-stack[data-dossier="${head}"]`);
    const title = stack.locator('.stack-head:visible').first();
    const tools = stack.locator(':scope > .stack-tools');
    const more = tools.locator('[data-tool=menu]');
    const composer = stack.locator('.card-reply-composer textarea:focus');
    const press = locator => phone ? locator.tap() : locator.click();
    const open = async () => {
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      await title.waitFor();
      if (width === 390) await stack.locator(':scope > .dossier-cover').tap({ position: { x: 8, y: 12 } });
      else if (phone) await title.tap();
      else await title.hover();
    };
    const focusesHead = async () => {
      await composer.waitFor();
      assert.equal(await composer.evaluate(field => field.closest('[data-id]').dataset.id), head);
      assert.equal(await stack.locator(`[data-id="${tail}"] .card-reply-composer:visible`).count(), 0);
    };
    await open();
    if (phone) {
      try {
        const glyph = tools.getByRole('button', { name: 'Reply', exact: true });
        const box = await glyph.boundingBox();
        assert.ok(box, 'Reply should be visible after a touch selects the dossier');
        assert.equal(await glyph.evaluate(button => getComputedStyle(button).opacity), '1');
        const moreBox = await more.boundingBox();
        assert.ok(box.width >= 44 && box.x + box.width <= moreBox.x, 'the two touch targets have separate hit areas');
        const tab = await title.boundingBox();
        assert.ok(tab.x + tab.width <= box.x, 'the title tab leaves room for Reply');
        await page.screenshot({ path: output + '/' + width + '-selected.png' });
        await glyph.tap();
        await focusesHead();
      } catch (error) { problems.push('Reply glyph: ' + error.message); }
    }
    const menu = page.getByRole('menu', { name: 'This message', exact: true });
    try {
      if (phone) await open();
      await press(more);
      const entries = menu.getByRole('menuitem');
      await entries.first().waitFor();
      const keys = await entries.evaluateAll(rows => rows.map(row => row.dataset.menuKey));
      const labels = await entries.evaluateAll(rows => rows.map(row => row.dataset.menuLabel));
      assert.equal(labels[0], 'Reply', labels.join(' | '));
      assert.equal(labels.filter(label => label === 'Reply').length, 1);
      if (phone) {
        const ask = menu.getByRole('menuitem', { name: 'Ask about this dossier', exact: true });
        assert.equal(await ask.locator('svg').getAttribute('data-glyph'), 'waits');
        assert.equal(await entries.first().locator('svg').getAttribute('data-glyph'), 'reply');
      }
      assert.ok(keys.indexOf('mark-done') > 0 && keys.indexOf('aside') === keys.indexOf('mark-done') + 1);
      await page.screenshot({ path: output + '/' + width + '-menu.png' });
      await press(entries.first());
      await focusesHead();
    } catch (error) { problems.push('Reply menu: ' + error.message); }
    for (const { id, label, kept, position, before } of shelves) {
      try {
        if (kept) {
          await page.locator('#open-dossiers-count').click();
          await page.locator(`#open-dossiers-popup[open] [data-open-dossier="${id}"]`).click({ button: 'right' });
        } else {
          await page.locator(`#archive-shelf .shelf-dossier[data-id="${id}"]`).press('Shift+F10');
        }
        const reply = page.getByRole('menu', { name: label, exact: true }).getByRole('menuitem').first();
        await reply.waitFor();
        assert.equal(await reply.getAttribute('aria-label') ?? (await reply.textContent()).trim(), 'Reply');
        await reply.click();
        await page.locator('#reader[open] textarea:focus').waitFor();
        assert.match(await page.locator('#source-body').textContent(), new RegExp(label + ' with a separate reply target'));
        assert.deepEqual(await position(), before, 'opening a reply preserves the saved placement');
      } catch (error) { problems.push(label + ': ' + error.message); }
      const close = page.locator('#reader[open] #reader-close');
      if (await close.isVisible()) await close.click();
    }
    results.push({ width, problems, errors });
    await page.close();
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(output + '/results.json', JSON.stringify({ engine, results }, null, 2) + '\n');
}
assert.deepEqual(results.flatMap(({ width, problems }) => problems.map(problem => `${width}: ${problem}`)), []);
