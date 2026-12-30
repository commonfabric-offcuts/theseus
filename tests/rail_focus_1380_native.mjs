// Run from a checkout with the native viewport settings and an output directory.
// Use real Tab, arrow, mouse and touch events against the running Outline.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [], failures = [];
let browser;

function outlines(target) {
  const row = target.closest('.ol-row') ?? target;
  const style = el => {
    const css = getComputedStyle(el);
    return [css.outlineStyle, css.outlineWidth, css.outlineOffset, css.outlineColor];
  };
  const probe = document.createElement('span');
  probe.style.color = 'var(--ink)';
  probe.style.background = 'var(--highlight)';
  row.append(probe);
  const { color: ink, backgroundColor: highlight } = getComputedStyle(probe);
  probe.remove();
  const rail = row.closest('#rail').getBoundingClientRect(), rect = row.getBoundingClientRect();
  return { active: target === document.activeElement, focus: document.activeElement.className,
    gap: Math.min(rect.left - rail.left, rail.right - rect.right), border: getComputedStyle(target).borderTopColor,
    borderWidth: getComputedStyle(target).borderTopWidth,
    row: style(row), own: style(target), ink, highlight, fill: getComputedStyle(row).backgroundColor,
    inner: row.querySelector('.ol-name') && style(row.querySelector('.ol-name'))[0] };
}

try {
  const { origin, instance_id: instance, actor, agent } = await control({ method: 'ready' });
  const created = await control({ method: 'folder', kind: 'folder.create', operation_id: 'focus-folder',
    target: { workspace_id: 'w1' }, args: { name: 'Projects' } });
  assert.equal(created.status, 'committed');
  const { conversation } = await control({ method: 'agent_view', actor, name: 'conversation', args: { workspace_id: 'w1' } });
  for (const id of ['t1', conversation.topic_id]) {
    const member = id === conversation.topic_id;
    const reply = await control({ method: 'agent_message', operation_id: 'focus-' + id, sender: agent,
      topic_id: id, join: !member, member, whole_topic: true, body: 'Which page?',
      post_args: { divergence_reason: 'A separate question.', addressees: [actor], intent: 'ask',
        ask_wait: { root_id: null, cover_revision: 0, questions: [
          { actor_id: actor, text: 'Which page?', options: ['First', 'Second'], default: 'First', reason: null },
        ] } } });
    assert.equal(reply.status, 'committed', JSON.stringify(reply));
  }
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const look of ['black', 'paper']) for (const phone of [false, true]) {
    const context = await browser.newContext({ viewport: { width: phone ? 390 : 1280, height: 900 }, hasTouch: phone, isMobile: phone,
      colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    page.on('pageerror', err => failures.push(err.message));
    await page.addInitScript(({ instance, actor, look, phone }) => {
      localStorage.setItem('theseus-look', look);
      localStorage.setItem('theseus-highlight', '2');
      // Only Roomy shows the phone's question cycle button.
      localStorage.setItem('theseus-rail-spacing', phone ? 'roomy' : look === 'black' ? 'compact' : 'regular');
      sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance, actor]), '{"w1":true}');
    }, { instance, actor, look, phone });
    const outcome = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
    const name = outcome.locator('.ol-name'), folder = outcome.locator('.ol-folder-name').first();
    const topic = outcome.locator('a[data-topic-id="t1"]').first();
    const rail = page.locator('#rail');
    const check = async (label, target, kind, current = false) => {
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      const state = await target.evaluate(outlines);
      results.push({ look, label, ...state });
      await rail.screenshot({ path: join(output, look + '-' + label + '.png') });
      const test = (pass, message) => { if (!pass) failures.push([look, label, message]); };
      if (kind !== 'navigation') test(state.active, 'expected focus here, got ' + state.focus);
      if (state.inner) test(state.inner === 'none', 'outcome name has its own outline');
      if (current) test(state.fill === state.highlight, 'expected current highlight');
      if (kind === 'name' || kind === 'row') {
        test(state.gap >= 4, 'rail clips the ring');
        if (kind === 'name') test(state.borderWidth === '0px' || state.border === 'rgba(0, 0, 0, 0)', 'inner border');
        const [style, width, offset, color] = state.row;
        test(style === 'solid' && width === '2px' && offset === '2px' && color === state.ink, 'missing full ring');
      } else test(state.row[0] === 'none', 'stray row ring');
      if (kind === 'control') test(state.own[0] === 'solid', 'missing control ring');
      if (kind === 'name' || kind === 'press' || kind === 'navigation') test(state.own[0] === 'none', 'stray inner ring');
    };
    const tabBack = async () => {
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
    };
    try {
      await page.goto(origin + '/?workspace=w1');
      await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
      if (phone) {
        const opener = page.locator('#rail-open');
        await opener.press('Enter');
        await check('drawer-key', name, 'name');
        await page.keyboard.press('Escape');
        await opener.tap();
        await check('drawer-tap', name, 'press');
        const waiting = outcome.locator('.ol-waiting');
        await waiting.waitFor();
        await waiting.tap();
        await page.locator('#reader[open]').waitFor();
        await page.locator('#reader-close').tap();
        await page.locator('#reader[open]').waitFor({ state: 'hidden' });
        if (!await page.locator('#rail.open').count()) await page.locator('#rail-open').tap();
        await check('waiting-tap', waiting, 'press');
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('ArrowDown');
        await check('waiting-key', waiting, 'control');
        // The coarse-pointer drawer stays open when the wider layout
        // removes the focused question control and restores the name.
        await page.setViewportSize({ width: 1280, height: 900 });
        await waiting.waitFor({ state: 'detached' });
        await check('waiting-repaint', name, 'press');
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowUp');
        await check('after-repaint', name, 'name');
        continue;
      }
      await name.click();
      await outcome.locator('.ol-name[aria-current=page]').waitFor();
      await check('click', name, 'press', true);
      await tabBack();
      await check('tab', name, 'name', true);
      await name.click();
      await check('reclick', name, 'press', true);
      if (await name.getAttribute('aria-expanded') === 'false') await page.keyboard.press('ArrowRight');
      await folder.waitFor();
      await page.keyboard.press('ArrowDown');
      await check('conversation', outcome.locator('.ol-conversation-control'), 'control');
      await page.keyboard.press('ArrowRight');
      await check('pencil', outcome.locator('.ol-row > .ol-new-topic'), 'control');
      await page.keyboard.press('ArrowRight');
      await check('new-folder', outcome.locator('.ol-row > .ol-new-folder'), 'control');
      await folder.locator('.ol-folder-title').click();
      await check('folder-click', folder, 'press');
      await tabBack();
      await check('folder-tab', folder, 'row');
      await topic.locator('.topic-rail-title').click();
      await outcome.locator('a[data-topic-id="t1"][aria-current=page]').first().waitFor();
      // Following a question can put focus in the feed. Press the
      // now-current topic to test the rail's own pointer and Tab behavior.
      await topic.locator('.topic-rail-title').click();
      await check('topic-click', topic, 'press');
      await tabBack();
      await check('topic-tab', topic, 'row');
      await outcome.locator('.ol-conversation-waiting').click();
      await outcome.locator('.ol-conversation-control[aria-current=page]').waitFor();
      await check('badge-click', outcome.locator('.ol-conversation-control'), 'navigation');
    } finally { await context.close(); }
  }
  assert.deepEqual(failures, []);
} finally {
  await writeFile(join(output, 'focus.json'), JSON.stringify({ results, failures }, null, 2));
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
