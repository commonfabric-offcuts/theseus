import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', select = '.'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const browserType = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const commit = async request => {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
const legacyWords = 'The earlier workshop meets in the north room.';

function showLegacyCover(value) {
  if (!value || typeof value !== 'object') return;
  if (value.stands === legacyWords && value.birth) {
    delete value.birth;
    delete value.sections;
    delete value.owner_name;
  }
  for (const child of Object.values(value)) showLegacyCover(child);
}

async function drag(page, x, y, dx, dy) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.mouse.up();
}

async function pinGeometry(panel) {
  return panel.evaluate(window => {
    const row = window.querySelector('.message-window-header');
    const body = window.querySelector('.message-window-body');
    const rowBox = row.getBoundingClientRect(), panelBox = window.getBoundingClientRect();
    const divider = row.closest('.cover-header') ?? row;
    const bandBox = divider.getBoundingClientRect();
    const refresh = row.querySelector('.message-window-update, .cover-refresh-glyph');
    const refreshBox = refresh?.getBoundingClientRect();
    return {
      y: rowBox.top - panelBox.top,
      height: rowBox.height,
      bandTop: bandBox.top - panelBox.top,
      bandWidth: bandBox.width,
      panelWidth: panelBox.width,
      bodyBelowBand: body.getBoundingClientRect().top - bandBox.bottom,
      scroll: body.scrollTop,
      extent: body.scrollHeight - body.clientHeight,
      background: getComputedStyle(divider).backgroundColor,
      line: row.classList.contains('message-window-legacy-open')
        ? getComputedStyle(row, '::after').visibility : getComputedStyle(divider).boxShadow,
      hit: row.contains(document.elementFromPoint(rowBox.x + rowBox.width / 2, rowBox.y + rowBox.height / 2)),
      refreshHit: refreshBox && refresh.contains(document.elementFromPoint(
        refreshBox.x + refreshBox.width / 2, refreshBox.y + refreshBox.height / 2)),
    };
  });
}

let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch({ executablePath: engine === 'webkit' ? process.env.AIM_WEBKIT : process.env.AIM_CHROME });
  for (const theme of ['light', 'dark']) for (const width of [288, 400]) for (const kind of ['message', 'cover', 'legacy']) {
    const variant = `${theme}-${width}-${kind}`;
    if (!new RegExp(select).test(variant)) continue;
    const topic = 'pinned-header-' + variant;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop plan' }] });
    const post = (label, body, parent) => commit({
      method: 'agent_message', sender: agent, join: true, topic_id: topic, source: 'topic',
      operation_id: topic + label, body, ...(parent ? {
        reply_to: parent, reply_without_quote: 'Add to the workshop record.', addressees: [actor], intent: 'tell',
      } : { divergence_reason: 'Isolated workshop dossier.' }),
    });
    const { message_id: root } = await post('-root', 'The workshop is ready.');
    if (kind !== 'message') await commit({
      method: 'stack_act', sender: agent, kind: 'stack.cover', message_id: root, operation_id: topic + '-cover',
      args: { nature: 'Build', stands: kind === 'legacy' ? legacyWords : 'The workshop meets in the north room.' },
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: theme,
      reducedMotion: 'reduce' });
    try {
      if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const page = await context.newPage(), problems = [];
      page.setDefaultTimeout(8_000);
      page.on('pageerror', error => problems.push(error.message));
      if (kind === 'legacy') await page.route('**/api/view', async route => {
        const response = await route.fetch();
        const json = await response.json();
        showLegacyCover(json);
        await route.fulfill({ response, json });
      });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      if (kind === 'message') {
        await page.locator(`#messages .message-card[data-id="${root}"] > .message-author`).hover();
        await page.locator(`#messages .message-card[data-id="${root}"]`).getByRole('button', { name: 'Pop out message', exact: true }).click();
      } else {
        await page.locator(`#messages [data-cover-window-source="${root}"]`)
          .getByRole('button', { name: 'Pop out cover' }).press('Enter');
      }
      const panel = page.locator(`[data-window-${kind === 'message' ? 'message' : 'cover'}="${root}"]`);
      await panel.waitFor();
      let last;
      for (let n = 1; n <= 20; n++) {
        last = (await post('-reply-' + n, `Workshop reply ${n}. Please bring a printed agenda.`, root)).message_id;
      }
      const body = panel.locator('.message-window-body');
      await body.locator(`.message-card[data-id="${last}"]`).waitFor({ state: 'attached' });
      assert.equal(await body.locator('[data-floating-entry]').count(), kind === 'message' ? 21 : 20);
      const size = await panel.boundingBox(), resize = await panel.locator('.message-window-resize').boundingBox();
      await drag(page, resize.x + 8, resize.y + 8, width - size.width, 400 - size.height);
      assert.equal(Math.round((await panel.boundingBox()).width), width);
      await body.evaluate(node => { node.scrollTop = 0; });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const top = await pinGeometry(panel);
      assert.equal(top.scroll, 0);
      assert.ok(top.hit);
      assert.equal(top.bandTop, 0, 'the band starts at the panel edge');
      assert.equal(top.bandWidth, top.panelWidth, 'the band spans the panel, including its gutters');
      assert.ok(Math.abs(top.bodyBelowBand) <= 1, 'the scrolling replies are clipped below the band');
      const scrollSamples = panel.evaluate(window => new Promise(resolve => {
        const start = performance.now(), samples = [];
        const row = window.querySelector('.message-window-header');
        const body = window.querySelector('.message-window-body');
        function frame(at) {
          samples.push([body.scrollTop, row.getBoundingClientRect().top - window.getBoundingClientRect().top]);
          if (at - start < 750) requestAnimationFrame(frame);
          else resolve(samples);
        }
        requestAnimationFrame(frame);
      }));
      const bodyBox = await body.boundingBox();
      await page.mouse.move(bodyBox.x + bodyBox.width / 2, bodyBox.y + bodyBox.height / 2);
      for (let flick = 0; flick < 4; flick++) await page.mouse.wheel(0, 750);
      const samples = await scrollSamples;
      assert.ok(samples.some(([scroll]) => scroll > 0), 'native wheels scroll the body');
      assert.ok(samples.every(([, y]) => Math.abs(y - top.y) <= 1), 'the row stays pinned during fast scrolling');
      await writeFile(join(output, variant + '-scroll.json'), JSON.stringify({
        engine, samples: samples.map(([scrollTop, headerTop]) => ({ scrollTop, headerTop })),
      }) + '\n');
      await body.evaluate(node => { node.scrollTop = node.scrollHeight; });
      await page.waitForFunction(panel => panel.querySelector('.message-window-body').scrollTop > 500,
        await panel.elementHandle());
      // The reader can mark newly visible replies and change their heights.
      await page.waitForLoadState('networkidle');
      await body.evaluate(node => { node.scrollTop = node.scrollHeight; });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const bottom = await pinGeometry(panel);
      assert.ok(Math.abs(top.y - bottom.y) <= 1, `${variant}: row follows the window top (top ${top.y}, bottom ${bottom.y})`);
      assert.equal(bottom.height, top.height);
      assert.equal(bottom.background, top.background);
      assert.ok(bottom.hit, 'the header owns its visible pixels at the bottom');
      assert.ok(bottom.refreshHit, 'Refresh can be reached at the bottom');
      assert.notEqual(bottom.line, top.line, 'scrolling exposes the divider');
      const before = await panel.boundingBox();
      await drag(page, before.x + 8, before.y + 2, before.x > 640 ? -30 : 30, 12);
      const moved = await panel.boundingBox();
      assert.equal(Math.round(moved.x - before.x), before.x > 640 ? -30 : 30);
      assert.equal(Math.round(moved.y - before.y), 12);
      const afterDrag = await pinGeometry(panel);
      assert.ok(Math.abs(afterDrag.scroll - afterDrag.extent) <= 1, 'dragging leaves the last reply at the bottom');
      const more = await panel.locator('.message-window-header .message-window-more').boundingBox();
      await page.mouse.click(more.x + more.width / 2, more.y + more.height / 2);
      const menu = page.locator('.message-menu-list');
      await menu.waitFor();
      assert.equal((await pinGeometry(panel)).scroll, afterDrag.scroll, 'opening More does not change the scroll position');
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
      assert.equal((await pinGeometry(panel)).scroll, afterDrag.scroll, 'using More does not change the scroll position');
      await page.screenshot({ path: join(output, variant + '-bottom.png') });
      await panel.locator('.message-window-header .message-window-title').press('Enter');
      const expand = panel.getByRole('button', { name: /Expand .* window/ });
      await expand.waitFor();
      assert.equal(await body.isVisible(), false);
      await expand.press('Enter');
      await body.waitFor();
      const unfolded = await pinGeometry(panel);
      assert.ok(unfolded.hit);
      assert.equal(unfolded.y, top.y, 'folding and opening never displaces the row');
      assert.equal(unfolded.line, unfolded.scroll > 0 ? bottom.line : top.line,
        'the divider follows the scroll position after unfolding');
      await body.evaluate(node => { node.scrollTop = 0; });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const returned = await pinGeometry(panel);
      assert.equal(returned.line, top.line);
      assert.equal(returned.height, top.height);
      await body.evaluate(node => { node.scrollTop = node.scrollHeight; });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const close = await panel.locator('.message-window-close').boundingBox();
      await page.mouse.click(close.x + close.width / 2, close.y + close.height / 2);
      await panel.waitFor({ state: 'detached' });
      assert.deepEqual(problems, []);
      console.log(`PASS ${variant}: 20 replies, pinned row, divider, drag, More and Close`);
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
