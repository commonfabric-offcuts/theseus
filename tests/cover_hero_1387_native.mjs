// A real cover act, its shared payload and the same picture viewer as other card pictures.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
const browserType = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [];
let browser, page;
try {
  const { origin, actor, agent, instance_id, token } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const topic = 'garden';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Garden' }] });
  const commit = async request => {
    const result = await control({ sender: agent, ...request });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result;
  };
  const post = (id, data) => commit({ method: 'agent_message', operation_id: 'garden-' + id, topic_id: topic,
    source: 'topic', addressees: [actor], intent: 'tell', ...data });
  const { message_id: root } = await post('root', {
    join: true, member: true, divergence_reason: 'Separate garden dossier.', body: 'How should the shed look?',
  });
  const { message_id: reply } = await post('picture', { reply_to: root, sender: 'person', addressees: [agent],
    body: 'A roof with a skylight.', attachments: [{ name: 'Skylight.png', png: [960, 1280] }] });
  const act = (id, args, kind = 'stack.cover') => commit({
    method: 'stack_act', kind, message_id: root, operation_id: 'garden-' + id, args });
  await act('name', { name: 'Garden shed' }, 'stack.name');
  await act('cover', { nature: 'Design', stands: 'The skylight brings daylight to the workbench.',
    hero_from: reply, payload: { text: 'Review the drawing', kind: 'preview', message_id: reply, link: origin + '/preview' } });
  const href = origin + '/?topic=' + topic;
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 950 }, hasTouch: phone,
      isMobile: phone, reducedMotion: 'reduce' });
    const faults = [];
    page = await context.newPage();
    page.on('pageerror', error => faults.push(error.message));
    page.setDefaultTimeout(9000);
    await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
    await page.goto(href);
    const cover = page.locator('#messages .dossier-cover').filter({ hasText: 'Review the drawing' });
    const hero = cover.locator('.cover-header + .cover-hero .image-thumb');
    await hero.waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await cover.locator('.cover-payload-image').count(), 0);
    assert.equal(await cover.locator('.cover-hero-image').count(), 1);
    await cover.locator('.cover-payload a.cover-delivery-link').waitFor();
    const geometry = await hero.evaluate(img => {
      const css = getComputedStyle(img), rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      const box = img.getBoundingClientRect(), header = img.closest('.dossier-cover').querySelector('.cover-header');
      const reference = document.createElement('span');
      reference.style.border = '1px solid var(--line)';
      img.parentElement.append(reference);
      const expected = getComputedStyle(reference).border;
      reference.remove();
      return { border: css.border, expected, fit: css.objectFit, position: css.objectPosition, radius: parseFloat(css.borderRadius) / rem,
        height: box.height / rem, width: box.width, header: header.getBoundingClientRect().width,
        overflow: document.documentElement.scrollWidth > innerWidth };
    });
    assert.equal(geometry.border, geometry.expected);
    assert.match(geometry.border, /^1px solid /);
    assert.equal(geometry.fit, 'cover');
    assert.equal(geometry.position, '50% 0%');
    assert.ok(Math.abs(geometry.radius - .55) < .01 && Math.abs(geometry.height - 13) < .01);
    assert.ok(Math.abs(geometry.header - geometry.width) < 1 && !geometry.overflow);
    if (phone) await cover.evaluate(card => card.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.screenshot({ path: out + '/' + look + '-' + width + '.png' });
    for (let repeat = 0; repeat < 2; repeat++) {
      if (phone) {
        await hero.tap();
        await page.locator('#image-page img').waitFor();
        assert.equal(new URL(page.url()).searchParams.get('message'), reply);
        await page.goto(href);
      } else {
        await hero.click();
        const dock = page.locator('.image-window').filter({ hasText: 'Skylight.png' });
        await dock.locator('.floating-window-body img').waitFor();
        await dock.getByRole('button', { name: 'Close window' }).click();
        await dock.waitFor({ state: 'detached' });
      }
      await hero.waitFor();
    }
    const id = look + width;
    await act(id + '-clear', { hero_from: null });
    await cover.locator('.cover-payload-image img').waitFor();
    assert.equal(await cover.locator('.cover-hero-image').count(), 0);
    await act(id + '-set', { hero_from: reply });
    await hero.waitFor();
    assert.equal(await cover.locator('.cover-payload-image').count(), 0);
    if (phone && look === 'paper') {
      const retracted = await api.command({ v: 1, instance_id, operation_id: 'retract-garden-picture',
        kind: 'message.retract', target: { message_id: reply }, args: {}, expected: { authority: { authority_id, authority_epoch } } });
      assert.equal(retracted.status, 'committed', JSON.stringify(retracted));
      await hero.waitFor({ state: 'detached' });
      assert.equal(await cover.locator('.cover-payload-image').count(), 0);
      assert.equal(await cover.locator('.cover-payload-text').textContent(), 'Review the drawing');
      const { message_id: followUp } = await post('replacement', { reply_to: root, sender: 'person', addressees: [agent],
        body: 'The second drawing.', attachments: [
          { name: 'Roof.png', png: [1200, 600] }, { name: 'Roof.txt', text: 'Sizes' },
          { name: 'Frame.txt', text: 'Plan' }, { name: 'Frame.png', png: [400, 600] },
        ] });
      await act('replacement-cover', { hero_from: followUp, payload: {
        message_id: followUp, text: 'Review the drawing', kind: 'preview' } });
      await hero.waitFor();
      // Only documents can be removed individually. Keep the picture in place
      // while the second attachment becomes a removal notice.
      await control({ method: 'wiki_document_remove', file: 'garden-replacement-media-1', operation: 'garden-remove' });
      const files = cover.locator('.cover-payload-files');
      await files.locator('.attachment-removal').filter({ hasText: 'Roof.txt' }).waitFor();
      await files.locator('img[alt="Frame.png"]').waitFor();
      const [tab] = await Promise.all([
        context.waitForEvent('page', { timeout: 9000 }),
        files.getByRole('button', { name: 'Open Frame.txt in a new tab' }).tap(),
      ]);
      await tab.locator('a[download="Frame.txt"]').waitFor({ timeout: 9000 });
      await tab.close();
      await control({ method: 'wiki_document_remove', file: 'garden-replacement-media-2', operation: 'garden-remove-frame' });
      await files.locator('.attachment-removal').filter({ hasText: 'Frame.txt' }).waitFor();
      assert.equal(await files.locator('.attachment-removal').count(), 2);
      assert.equal(await hero.count(), 1);
      assert.equal(await files.locator('img').count(), 1, 'only the distinct picture remains in the payload');
      await files.locator('img[alt="Frame.png"]').tap();
      await page.locator('#image-page img').waitFor();
      assert.equal(new URL(page.url()).searchParams.get('message'), followUp);
    }
    assert.deepEqual(faults, []);
    report.push({ engine, look, width, geometry, opens: 2, clearedAndRestored: true });
    await context.close();
  }
} catch (error) {
  report.push({ error: error.stack, route: page?.url() });
  await page?.screenshot({ path: out + '/failure.png' }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(out + '/report.json', JSON.stringify({ report, fixtureExit, errors: errors() }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
