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
  const workspace = 'pane-focus';
  const topics = [
    { id: 'pane-focus-empty', title: 'Archived field notes' },
    { id: 'pane-focus-messages', title: 'Current field notes' },
    { id: 'pane-focus-next', title: 'Next field notes' },
  ].map(topic => ({ ...topic, workspace_id: workspace }));
  await control({ method: 'navigation_workspaces', workspaces: [{ id: workspace, title: 'Field survey', purpose: 'Field records' }] });
  await control({ method: 'navigation_topics', topics });
  let sequence = 0;
  const commit = async request => {
    const receipt = await control({ sender: actor, operation_id: 'pane-focus-' + ++sequence, ...request });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = async (topic_id, body) => (await commit({ method: 'agent_message', source: 'topic', topic_id, body,
    divergence_reason: 'An independent survey note.', read: true })).message_id;
  const act = (topic_id, kind, message_id, args) => commit({ method: 'stack_act', topic_id, kind, message_id, args });
  const archive = async (topic, id) => {
    const { seq } = await control({ method: 'agent_view', actor, name: 'source', args: { source_ref: { kind: 'message', id } } });
    await act(topic, 'stack.aside', id, { through: seq });
  };
  for (const { id: topic } of topics.slice(0, 2)) {
    const archived = await post(topic, 'Previous observations');
    await act(topic, 'stack.tag', archived, { name: 'Survey', applied: true });
    const trashed = await post(topic, 'Discarded observations');
    await act(topic, 'stack.trash', trashed, { trashed: true });
    if (topic === topics[0].id) {
      const page = await control({ method: 'agent_view', actor, name: 'topic_messages', args: { topic_id: topic, direction: 'before', limit: 20 } });
      const opener = page.items.find(item => item.body === 'Fixture conversation ' + topic);
      assert.ok(opener, 'the normal topic opener exists');
      await archive(topic, opener.id);
    } else {
      for (const title of ['River level', 'Trail route', 'Bridge crossing']) await post(topic, title);
    }
    await archive(topic, archived);
  }

  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme,
      reducedMotion: 'reduce', isMobile: phone, hasTouch: phone });
    try {
      for (const { id: topic } of topics.slice(0, 2)) {
        const empty = topic === topics[0].id;
        const page = await context.newPage(), pageErrors = [], trace = [];
        page.setDefaultTimeout(8000);
        page.on('pageerror', error => pageErrors.push(error.message));
        await page.goto(origin + '/?topic=' + topic);
        await page.locator('body[data-ready=true]').waitFor();
        const current = page.locator(`#outline a[data-topic-id="${topic}"][aria-current=page]`);
        const rail = page.locator('#things');
        const active = async (phase) => {
          const state = await page.evaluate(() => {
            const at = document.activeElement, rect = at.getBoundingClientRect(), style = getComputedStyle(at);
            const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
            return {
              id: at.id, className: at.className, role: at.getAttribute('role'),
              topic: at.closest('#outline a[data-topic-id]')?.dataset.topicId,
              message: at.closest('#messages [data-id]')?.dataset.id,
              ring: at.matches(':focus-visible') && style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0 ||
                at.matches('#messages .lit, #messages .lit *') && style.boxShadow !== 'none',
              onScreen: !!hit && at.contains(hit),
              inHeader: !!at.closest('#main > .topic-header'),
              railOpen: document.documentElement.hasAttribute('data-things-open'),
              outlineOpen: document.getElementById('rail').classList.contains('open'),
            };
          });
          trace.push({ phase, ...state });
          return state;
        };
        const press = key => page.keyboard.press(key);
        const snap = name => page.screenshot({ path: join(output, width + '-' + colorScheme + '-' + name + '.png') });
        const openRail = async () => {
          if (!phone || await page.locator('html').getAttribute('data-things-open') !== null) return;
          await page.locator('#things-open').tap();
          await press('Tab');
        };
        const messageCards = page.locator('#messages .message-card:visible');
        let kept, next;
        if (empty) {
          await openRail();
          await rail.locator('.shelf-dossier').first().waitFor();
          assert.equal(await messageCards.count(), 0, 'the feed has no shown message cards');
        } else {
          const target = messageCards.filter({ hasText: 'Bridge crossing' });
          await target.waitFor();
          const ids = await messageCards.evaluateAll(cards => cards.map(card => card.dataset.id));
          assert.ok(ids.length >= 3);
          if (phone) await press('Tab');
          await messageCards.nth(0).focus();
          await press('ArrowDown');
          kept = ids[1];
          next = ids[2];
          assert.equal((await active('select the second message')).message, kept);
        }
        const sources = [
          ['section', '.things-sec[data-key=dossiers] > summary'],
          ['Archived', '.shelf-dossier'],
          ['tag', '.tag-fold-summary'],
          ['Trash', '.archive-trash > summary'],
        ];
        if (!empty) sources.splice(1, 0, ['Open dossiers', '[data-open-dossier]']);
        for (const [name, selector] of sources) {
          if (!empty && name !== 'section') {
            await messageCards.nth(0).focus();
            await press('ArrowDown');
            assert.equal((await active('keep the second message')).message, kept);
          }
          await openRail();
          const from = rail.locator(selector).and(rail.locator('[role=treeitem]')).first();
          await from.waitFor();
          await from.focus();
          assert.equal(await from.evaluate(node => node === document.activeElement), true, name + ' is focused');
          await press('ArrowLeft');
          const landing = await active('Left from ' + name);
          if (!empty) {
            assert.equal(landing.message, kept, JSON.stringify(landing));
            assert.equal(landing.ring && landing.onScreen, true, JSON.stringify(landing));
            await press('ArrowDown');
            assert.equal((await active('Down in the messages')).message, next);
          } else if (phone) {
            assert.equal(landing.inHeader && !landing.railOpen && !landing.outlineOpen, true, JSON.stringify(landing));
            assert.equal(landing.ring && landing.onScreen, true, JSON.stringify(landing));
            if (name === 'section') await snap('empty-header-focus');
            await press('ArrowDown');
            const down = await active('Down after landing on the header');
            assert.ok(down.id !== landing.id && down.id !== 'main' && down.ring && down.onScreen, JSON.stringify(down));
          } else {
            assert.equal(landing.topic, topic, JSON.stringify(landing));
            assert.equal(landing.ring && landing.onScreen, true, JSON.stringify(landing));
            if (name === 'section') await snap('empty-outline-focus');
            await press('ArrowRight');
            assert.equal(await from.evaluate(node => node === document.activeElement), true, 'Right returns to ' + name);
            await press('ArrowLeft');
            await press('ArrowDown');
            const down = await active('Down in the outline');
            assert.ok(down.topic && down.topic !== topic && down.ring && down.onScreen, JSON.stringify(down));
          }
        }
        assert.deepEqual(pageErrors, []);
        report.cases.push({ width, colorScheme, empty, trace });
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
