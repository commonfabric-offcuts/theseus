// AIM_PLAYWRIGHT_CORE is the Playwright package directory. Run once per engine:
// node tests/inline_image_reveal_1426_native.mjs /absolute/evidence chromium
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const build = pencilBuild(['inline-composer.mjs', 'card-replies.mjs', 'compose-bar.mjs']);
const drivers = await import(pathToFileURL(join(process.env.AIM_PLAYWRIGHT_CORE, 'index.mjs')));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;

// Page-owned image payloads exercise the editor's paste and drop paths without touching the system clipboard.
async function transfer(field, count, type) {
  assert.ok(await field.evaluate(async (node, { count, type }) => {
    const canvas = document.createElement('canvas');
    canvas.width = 48; canvas.height = 32;
    const data = new DataTransfer();
    for (let i = 0; i < count; i++) {
      const context = canvas.getContext('2d');
      context.fillStyle = ['#268081', '#865641', '#ba8d38'][i % 3];
      context.fillRect(0, 0, 48, 32);
      const png = await new Promise(resolve => canvas.toBlob(resolve));
      data.items.add(new File([png], 'trail-' + i + '.png', { type: 'image/png' }));
    }
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, type === 'paste' ? 'clipboardData' : 'dataTransfer', { value: data });
    node.dispatchEvent(event);
    return event.defaultPrevented;
  }, { count, type }));
}

// An open journal in another tab gives Dossier a real Check recovery row.
async function holdWriting(page, origin, token, topic) {
  const holder = await page.context().newPage();
  await holder.route('**/holder', route => route.fulfill({ contentType: 'text/html', body: '<title>Other tab</title>' }));
  await holder.goto(origin + '/holder');
  await holder.evaluate(async ({ token, topic }) => {
    const { Api } = await import('/api.mjs'), { openJournal } = await import('/journal.mjs'), { Editor } = await import('/editor.mjs');
    const api = new Api(token), b = await api.bootstrap(), ref = { kind: 'topic', id: topic };
    const state = await api.view('editor_state', { source_ref: ref, topic_id: topic });
    const journal = window.held = await openJournal({ instanceId: b.instance_id, actor: b.actor });
    const editor = new Editor({ instanceId: b.instance_id, actor: b.actor, kind: 'reply', sourceRef: ref, topicId: topic }, state.draft);
    await journal.save({ ...editor.snapshot(), activeAuthority: b.authority, authorityRecovery: null, attempts: [] });
  }, { token, topic });
  await page.bringToFront();
}

const settle = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));

async function measure(field) {
  return field.evaluate(node => {
    const composer = document.querySelector('#inline-composer');
    const box = composer.getBoundingClientRect();
    const plus = node.closest('.composer').querySelector('.plus-button').getBoundingClientRect();
    const bottom = visualViewport.offsetTop + visualViewport.height;
    return { top: box.top, gap: bottom - box.bottom, fieldGap: bottom - node.getBoundingClientRect().bottom,
      plusGap: bottom - plus.bottom, height: box.height, scroll: scrollY, focused: document.activeElement === node,
      value: node.value, caret: node.selectionStart };
  });
}

try {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const order = await api.command({ v: 1, instance_id, operation_id: randomUUID(), kind: 'dossier_order.set',
    target: {}, args: { enabled: true }, expected: { order_revision: 0, authority: { authority_id, authority_epoch } } });
  assert.equal(order.status, 'committed');
  browser = await drivers[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) for (const kind of ['recovery', 'message', 'dossier-reply', 'note-card', 'drop', 'drop-reply']) {
    const phone = width === 390, topic = 'trail-' + kind + '-' + width;
    const [seed] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Trail reports', participants: [agent] }] });
    const reply = await control({ method: 'agent_message', operation_id: randomUUID(), topic_id: topic,
      body: 'The lower trail is open.\n\n' + 'More notes from the trail.\n\n'.repeat(20), whole_topic: true,
      post_args: { intent: 'tell', addressees: [actor], reply_to: seed.result.message_id,
        reply_without_quote: 'Another trail report.' } });
    assert.equal(reply.status, 'committed');
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 880 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const faults = [];
    page.on('pageerror', error => faults.push(error.message));
    page.setDefaultTimeout(9000);
    try {
      await page.addInitScript(look => localStorage.setItem('theseus-look', look), phone ? 'paper' : 'black');
      if (kind === 'recovery') await holdWriting(page, origin, token, topic);
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('#inline-center-dossier-reply textarea:visible').waitFor();
      await verifyPencilBuild(page, build);
      const press = locator => phone ? locator.tap() : locator.click();
      const position = async () => {
        await settle(page);
        await page.locator('#inline-composer').evaluate(node =>
          window.scrollBy({ top: node.getBoundingClientRect().bottom - innerHeight + 4, behavior: 'instant' }));
        await settle(page);
      };
      if (kind === 'recovery') {
        const field = page.locator('#inline-writing-body');
        for (let attempt = 1; attempt <= 2; attempt++) {
          if (attempt > 1) await press(page.locator('#inline-kind-dossier-reply'));
          await position();
          const before = await measure(page.locator('#inline-center-dossier-reply textarea:visible'));
          assert.ok(before.gap < 10, JSON.stringify(before));
          await press(page.locator('#inline-kind-message'));
          await page.locator('#inline-review-versions:visible').waitFor();
          assert.equal(await page.locator('#inline-review-versions').textContent(), 'Check recovery');
          assert.equal(await page.locator('#inline-composer .image-choice').count(), 0);
          await settle(page);
          const view = await measure(field);
          console.log(topic, 'switch', attempt, JSON.stringify({ before, view }));
          assert.ok(view.height > before.height);
          results.push({ topic, attempt, ...view });
          await page.screenshot({ path: join(out, topic + '-' + attempt + '.png') });
        }
        await position();
        await press(page.locator('#inline-plus-button'));
        const chooser = page.waitForEvent('filechooser');
        await press(page.locator('#inline-choose-image'));
        await (await chooser).setFiles(join(out, topic + '-2.png'));
        await page.locator('#inline-attachments .image-choice:visible').filter({ hasText: /Ready/ }).first().waitFor();
        await settle(page);
        const attached = await measure(field);
        results.push({ topic, picker: true, ...attached });
        console.log(topic, 'picker', JSON.stringify(attached));
        assert.deepEqual(faults, []);
        continue;
      }
      const drop = kind.startsWith('drop');
      const mode = drop ? (kind === 'drop' ? 'message' : 'dossier-reply') : kind;
      const tab = page.locator('#inline-kind-' + mode);
      if (await tab.getAttribute('aria-selected') !== 'true') await press(tab);
      const host = page.locator(mode === 'dossier-reply' ? '#inline-center-dossier-reply' : '#inline-composer');
      const field = host.locator('textarea[id$="-writing-body"]:visible');
      if (drop) {
        await field.evaluate(node => node.ownerDocument.activeElement.blur());
        await position();
        const before = await measure(field);
        assert.equal(before.focused, false);
        await transfer(field, 1, 'drop');
        await host.locator('.image-choice:visible').filter({ hasText: /Ready/ }).first().waitFor();
        await settle(page);
        const view = await measure(field);
        console.log(topic, 'drop', JSON.stringify({ before, view }));
        assert.ok(view.height > before.height);
        assert.equal(view.focused, false);
        results.push({ topic, drop: true, ...view });
        await page.screenshot({ path: join(out, topic + '.png') });
        assert.deepEqual(faults, []);
        continue;
      }
      const draft = 'Here are the latest pictures.';
      await press(field);
      await field.fill(draft);
      await field.press('End');
      await position();
      const before = await measure(field);
      console.log(topic, 'before', JSON.stringify(before));
      let attached = 0;
      for (const count of [1, 3]) {
        await transfer(field, count, 'paste');
        attached += count;
        await host.locator('.image-strip .image-choice:visible').nth(attached - 1).waitFor();
        await host.locator('.image-strip .image-choice:visible').filter({ hasText: /Ready/ }).nth(attached - 1).waitFor();
        await settle(page);
        const view = await measure(field);
        console.log(topic, attached, JSON.stringify(view));
        results.push({ topic, attached, ...view });
        assert.equal(view.value, draft);
        assert.equal(view.caret, draft.length);
        assert.ok(view.focused);
        await page.screenshot({ path: join(out, topic + '-' + attached + '.png') });
      }
      if (kind === 'message') {
        // Keep focus but deliberately scroll back to the earlier messages.
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        await settle(page);
        const away = await measure(field);
        assert.ok(away.focused && away.top > (phone ? 844 : 880), JSON.stringify(away));
        await field.evaluate(node => {
          node.value += '\nAnother line.\nAnd another.';
          node.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await settle(page);
        const later = await measure(field);
        assert.ok(later.height > away.height);
        assert.equal(later.scroll, away.scroll, 'offscreen growth leaves the reader in place');
      }
      // WebKit already reports one undelivered resize in the hosted phone Reply on the control.
      if (engine === 'webkit' && phone && kind === 'dossier-reply' && faults.length) {
        console.warn(topic, faults);
        assert.deepEqual(faults, ['ResizeObserver loop completed with undelivered notifications.']);
      } else assert.deepEqual(faults, []);
    } catch (error) {
      console.error(topic, faults);
      await page.screenshot({ path: join(out, 'failure.png') });
      throw error;
    } finally { await context.close(); }
  }
  assert.deepEqual(results.filter(r => r.top < 0 || Math.min(r.gap, r.fieldGap, r.plusGap) < 12), []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  const status = await exit;
  await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2));
  assert.deepEqual(status, { code: 0, signal: null }, errors());
}
