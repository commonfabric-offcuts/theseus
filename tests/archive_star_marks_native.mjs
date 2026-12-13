import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fixtureControl } from './fixture_control.mjs';

const [folder, widthArg = '1280', scheme = 'light', look = 'bookends', mode = 'candidate'] = process.argv.slice(2);
const width = +widthArg, phone = width < 760;
await mkdir(folder, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const report = { width, scheme, look, mode, openingReads: [] };
let browser, page;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const workspace = 'synthetic-archive-stars';
  let topic = workspace;
  if (phone) {
    // Conversation still draws archived stars in More.
    await control({ method: 'navigation_workspaces', workspaces: [
      { id: workspace, title: 'Archive star marks', team: [agent], coordinator: agent },
    ] });
    const { conversation } = await control({ method: 'agent_view', actor, name: 'conversation',
      args: { workspace_id: workspace } });
    topic = conversation.topic_id;
  } else {
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Archive star marks' }] });
  }
  const roots = { active: 'Active checklist', starred: 'Starred plans', reply: 'Starred reply', plain: 'Ordinary notes' };
  const say = async (key, body, replyTo) => {
    const result = await control({ method: 'agent_message', operation_id: workspace + '-' + key,
      topic_id: topic, sender: agent, source: 'topic', body, addressees: [actor], read: true,
      ...(replyTo ? { reply_to: replyTo, reply_without_quote: 'Synthetic supporting note.' }
        : phone ? { whole_topic: true, post_args: { addressees: [actor], intent: 'tell',
          divergence_reason: 'Synthetic archive star example.' } }
        : { join: true, divergence_reason: 'Synthetic archive star example.' }) });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result.message_id;
  };
  const ids = {};
  for (const [key, body] of Object.entries(roots)) {
    ids[key] = await say(key, body);
    ids[key + 'child'] = await say(key + '-child', 'A supporting note.', ids[key]);
  }
  const source = async id => control({ method: 'agent_view', actor, name: 'source', args: { source_ref: { kind: 'message', id } } });
  const act = async (kind, key, args) => {
    const result = await control({ method: 'stack_act', sender: actor, kind, message_id: ids[key],
      operation_id: topic + '-' + kind + '-' + key, args });
    assert.equal(result.status, 'committed', JSON.stringify(result));
  };
  for (const key of ['starred', 'reply', 'plain']) await act('stack.aside', key, { through: (await source(ids[key + 'child'])).seq });
  for (const key of ['active', 'starred', 'replychild']) await act('message.star', key, { starred: true });

  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const context = await browser.newContext({ viewport: { width, height: 940 }, colorScheme: scheme, isMobile: phone, hasTouch: phone });
  await context.addInitScript(paper => { if (paper) localStorage.setItem('theseus-look', 'paper'); }, look === 'paper');
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  const pageErrors = [];
  let watching = false;
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    if (watching && new URL(request.url()).pathname === '/api/view') report.openingReads.push(request.postDataJSON().name);
  });
  await page.goto(origin + (phone ? '/?conversation=' : '/?topic=') + workspace);
  await page.locator('body[data-ready=true]').waitFor();
  const stack = id => page.locator(`#messages .reply-stack[data-stack="${id}"]`);
  const active = stack(ids.active).locator('.stack-star[data-starred=true], .stack-star[aria-pressed=true]');
  await active.waitFor();
  const colour = await active.evaluate(node => getComputedStyle(node).color);
  const more = page.locator('#messages .stack-more');
  const popup = page.locator('#open-dossiers-popup');
  const openRow = key => popup.locator(`[data-open-dossier="${ids[key]}"]`);
  const shelf = page.locator('#things .archive-shelf');
  const replica = key => shelf.locator(`.shelf-dossier[data-id="${ids[key]}"]`);
  await (phone ? more : replica('plain')).waitFor();
  await page.waitForTimeout(200);
  watching = true;
  if (phone) {
    await more.tap();
    await stack(ids.starred).waitFor();
    await stack(ids.reply).waitFor();
  } else {
    await page.locator('#open-dossiers-count').click();
    await openRow('starred').waitFor();
    await openRow('reply').waitFor();
  }
  await page.waitForTimeout(250);
  watching = false;
  if (mode === 'candidate') {
    if (phone) {
      for (const key of ['starred', 'reply']) {
        const mark = stack(ids[key]).locator('.stack-tab-details .stack-star[data-starred=true]');
        await mark.waitFor();
        assert.equal(await mark.textContent(), '★︎');
        assert.equal(await mark.evaluate(node => getComputedStyle(node).color), colour);
        assert.equal(await mark.evaluate(node => {
          const a = node.getBoundingClientRect(), b = node.parentElement.querySelector('.stack-who').getBoundingClientRect();
          return a.left >= b.right && Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) < 5;
        }), true);
      }
      assert.equal(await stack(ids.plain).locator('.stack-star[data-starred=true]').count(), 0);
      await stack(ids.starred).scrollIntoViewIfNeeded();
    } else {
      for (const key of ['starred', 'reply']) {
        assert.match(await openRow(key).getAttribute('aria-label'), /, starred/);
        const glyph = await openRow(key).locator('.open-dossier-title').evaluate(node => getComputedStyle(node, '::before').content);
        assert.match(glyph, /★/);
        assert.equal(await replica(key).count(), 0);
      }
      assert.equal(await openRow('plain').count(), 0);
    }
    await page.screenshot({ path: folder + '/archived-stars.png' });
  }
  report.colour = colour;
  report.served = {};
  for (const file of ['archive-shelf.mjs', 'archive-shelf.css', 'reply-stacks.mjs', 'stack-look.css']) {
    const response = await context.request.get(origin + '/' + file);
    assert.ok(response.ok(), file);
    const bytes = await response.body();
    assert.deepEqual(bytes, await readFile('web/' + file));
    report.served[file] = createHash('sha256').update(bytes).digest('hex');
  }
  assert.deepEqual(pageErrors, []);
} catch (error) {
  report.failure = error.stack;
  if (page) await page.screenshot({ path: folder + '/failure.png' }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  report.fixtureErrors = errors();
  await writeFile(folder + '/report.json', JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.fixture, { code: 0, signal: null });
  assert.equal(report.fixtureErrors, '');
}
