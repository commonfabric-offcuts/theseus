import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const browserType = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, cases: [] };
let browser;

try {
  const { origin, actor } = await control({ method: 'ready' });
  const topics = ['trash-after-archive', 'trash-after-tags'];
  await control({ method: 'navigation_topics', topics: topics.map(id => ({ id, title: 'Field notes' })) });
  let sequence = 0;
  const commit = async request => {
    const receipt = await control({ sender: actor, operation_id: 'trash-arrows-' + ++sequence, ...request });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = async (topic_id, body) => (await commit({ method: 'agent_message', source: 'topic', topic_id, body,
    divergence_reason: 'An independent survey note.', read: true })).message_id;
  const act = (topic_id, kind, message_id, args) => commit({ method: 'stack_act', topic_id, kind, message_id, args });
  for (const [index, topic] of topics.entries()) {
    const source = await post(topic, 'Current observations');
    const archived = await post(topic, 'Archived observations');
    const { seq } = await control({ method: 'agent_view', actor, name: 'source',
      args: { source_ref: { kind: 'message', id: archived } } });
    await act(topic, 'stack.aside', archived, { through: seq });
    if (index) await act(topic, 'stack.tag', source, { name: 'Survey', applied: true });
    for (let number = 1; number <= (index ? 2 : 25); number++) {
      const id = await post(topic, 'Old field notes ' + number);
      await act(topic, 'stack.trash', id, { trashed: true });
    }
  }

  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme,
      reducedMotion: 'reduce', isMobile: phone, hasTouch: phone });
    try {
      for (const [index, topic] of topics.entries()) {
        const page = await context.newPage(), issues = [];
        page.setDefaultTimeout(8000);
        page.on('pageerror', error => issues.push(error.message));
        await page.goto(origin + '/?topic=' + topic);
        await page.locator('body[data-ready=true]').waitFor();
        if (phone) {
          await page.locator('#things-open').tap();
          await page.keyboard.press('Tab');
        }
        const shelf = page.locator('#things > .archive-shelf');
        const trash = shelf.locator(':scope > .archive-trash');
        const summary = trash.locator(':scope > summary');
        const actions = trash.locator('.archive-trash-action');
        const more = trash.locator(':scope > button');
        const tags = page.locator('#things > .tag-shelf');
        const from = shelf.locator('.archive-shelf-row .shelf-dossier').last();
        await from.and(page.locator('[role=treeitem]')).waitFor();
        await summary.waitFor();
        assert.equal(await trash.evaluate(node => node.open), false);
        assert.equal(await shelf.getAttribute('data-view'), 'grid');
        assert.equal(await trash.evaluate(node => node === node.parentElement.lastElementChild), true);
        const focused = locator => locator.evaluate(node => node === document.activeElement);
        const press = key => page.keyboard.press(key);
        if (index) {
          const tag = tags.locator('.tag-switch, .tag-switch-more:not([hidden])').last();
          await tag.focus();
          await press('ArrowDown');
          assert.equal(await focused(from), true, 'Down from Tags reaches the archived dossier');
          await press('ArrowUp');
          assert.equal(await focused(tag), true, 'Up from Archived returns to the tag switch');
        } else assert.equal(await tags.isHidden(), true, 'An untagged topic hides the Tags panel');
        await from.focus();
        assert.equal(await focused(from), true);
        await press('ArrowDown');
        assert.equal(await focused(summary), true, 'Down from Archived reaches Trash');
        const ring = await summary.evaluate(node => {
          const style = getComputedStyle(node);
          return node.matches(':focus-visible') && style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
        });
        assert.equal(ring, true, 'Trash receives the visible keyboard focus ring');
        if (index === 0) await page.screenshot({ path: join(output, width + '-' + colorScheme + '-trash-focus.png') });
        assert.equal(await summary.getAttribute('role'), 'treeitem');
        await press('ArrowRight');
        assert.equal(await trash.evaluate(node => node.open), true, 'Right opens Trash');
        await actions.first().waitFor();
        assert.equal(await focused(summary), true, 'Right opens the fold at its heading');
        assert.equal(await summary.getAttribute('aria-expanded'), 'true');
        await press('ArrowDown');
        assert.equal(await focused(actions.first()), true, 'Down reaches the first action');
        await press('ArrowDown');
        assert.equal(await focused(actions.nth(1)), true, 'Down reaches the second action');
        await press('ArrowUp');
        assert.equal(await focused(actions.first()), true);
        await press('ArrowUp');
        assert.equal(await focused(summary), true);
        if (index === 0) {
          await actions.nth(23).focus();
          await press('ArrowDown');
          assert.equal(await focused(more), true, 'Down reaches Show more');
          await press('ArrowUp');
          assert.equal(await focused(actions.nth(23)), true, 'Up returns from Show more');
          if (!phone) {
            await press('ArrowLeft');
            assert.equal(await page.evaluate(() => document.activeElement.closest('#main') !== null), true, 'Left reaches the messages');
            await actions.nth(23).focus();
          }
          await press('ArrowDown');
          await press('Enter');
          await actions.nth(24).waitFor();
          assert.equal(await more.isHidden(), true);
        }
        await summary.focus();
        await press('ArrowUp');
        assert.equal(await focused(from), true, 'Up from Trash returns to the preceding stop');
        assert.deepEqual(issues, []);
        report.cases.push({ width, colorScheme, tagsBeforeArchived: Boolean(index), trashPredecessor: 'Archived', ring });
        await page.close();
      }
    } finally {
      await context.close();
    }
  }
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.cleanup = { browserClosed: !browser?.isConnected(), fixture: await exit, errors: errors() };
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
