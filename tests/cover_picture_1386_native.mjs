import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: type } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const results = [], errors = [];
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const samples = [
    { shape: 'wide', size: [960, 360], title: 'Garden plan' },
    { shape: 'tall', size: [320, 960], title: 'Gate detail' },
  ];
  for (const sample of samples) {
    const { shape, title, size } = sample;
    const topic = 'cover-' + shape;
    const [created] = await control({ method: 'navigation_topics', topics: [{ id: topic, title, participants: [agent] }] });
    const root = created.result.message_id;
    const commit = async (key, request) => {
      const receipt = await control({ operation_id: topic + '-' + key, sender: agent, ...request });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const reply = await commit('picture', { method: 'agent_message', topic_id: topic, body: title,
      source: 'topic', join: true, reply_to: root, reply_without_quote: 'Send the drawing for review.',
      attachments: [{ name: title + '.png', png: size }] });
    sample.href = origin + '/?topic=' + topic;
    sample.link = origin + '/' + shape;
    await commit('name', { method: 'stack_act', kind: 'stack.name', message_id: root, args: { name: title } });
    await commit('cover', { method: 'stack_act', kind: 'stack.cover', message_id: root,
      args: { nature: 'Design', stands: 'The garden drawings are ready.', payload: {
        kind: 'preview', text: title, link: sample.link, message_id: reply.message_id } } });
    // Cover both a preview awaiting the reader and a regular accepted payload.
    if (shape === 'tall') await commit('accept', { method: 'agent_thumb', sender: actor, message_id: reply.message_id });
  }
  browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390, height = phone ? 844 : 900;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: phone, isMobile: phone,
      reducedMotion: 'reduce', colorScheme: 'light' });
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => errors.push(error.message));
    for (const { shape, size, title, href, link } of samples) {
      const key = [width, look, shape].join('-');
      await page.goto(href);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      const row = page.locator('#messages .cover-payload');
      const image = row.locator('.cover-payload-image img');
      await image.waitFor();
      await image.evaluate(node => node.decode());
      await row.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(out, key + '.png'), animations: 'disabled' });
      const layout = await image.evaluate(node => {
        const row = node.closest('.cover-payload'), css = getComputedStyle(row);
        const box = node.getBoundingClientRect(), style = getComputedStyle(node);
        const available = row.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
        return { available, width: box.width, height: box.height, fit: style.objectFit, position: style.objectPosition,
          border: style.borderTopWidth + ' ' + style.borderTopStyle, overflow: row.scrollWidth - row.clientWidth,
          above: ['.cover-delivery-kind', '.cover-delivery-link', '.cover-payload-text'].every(selector =>
            row.querySelector(selector)?.getBoundingClientRect().bottom <= box.top) };
      });
      results.push({ key, ...layout });
      assert.ok(Math.abs(layout.width - layout.available) < 1, JSON.stringify(layout));
      const expected = Math.min(height / 2, (layout.width - 2) * size[1] / size[0] + 2);
      assert.ok(Math.abs(layout.height - expected) < 1 && layout.overflow <= 1, JSON.stringify(layout));
      assert.equal(layout.fit, 'contain');
      assert.equal(layout.position, '50% 50%');
      assert.equal(layout.border, '1px solid');
      assert.ok(layout.above);
      assert.equal(await row.locator('.cover-delivery-kind').textContent(), 'PREVIEW');
      assert.equal(await row.locator('.cover-delivery-link').getAttribute('href'), link);
      assert.equal(await row.locator('.cover-payload-text').textContent(), title);
      assert.equal(await row.locator('.cover-accept').count(), shape === 'wide' ? 1 : 0);
      if (phone) await image.tap();
      else await image.click();
      const opened = page.locator(phone ? '#image-page img' : '.image-window .floating-window-body img');
      await opened.waitFor();
      assert.deepEqual(await opened.evaluate(async img => { await img.decode(); return [img.naturalWidth, img.naturalHeight]; }), size);
      console.log(key, layout.width, layout.height, 'opened');
    }
    await context.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, results, errors }, null, 2));
}
