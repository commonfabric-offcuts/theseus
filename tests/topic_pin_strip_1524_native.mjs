// Run from each checkout with OUT chromium|webkit [label regex] [--before].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, filter = '.'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const build = pencilBuild(['topic-pins.mjs', 'stack-look.css']);
const launcher = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};

async function check(origin, count, width, look, type, label) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'no-preference', colorScheme: look === 'black' ? 'dark' : 'light' });
  const facts = { label, before, browser: browser.version(), errors: [] };
  const path = name => join(out, label + '-' + name);
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => facts.errors.push(error.message));
  try {
    await page.addInitScript(([look, type]) => {
      localStorage.setItem('theseus-look', look);
      localStorage.setItem('theseus-type', type === 'system' ? '' : type);
    }, [look, type]);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    const strip = page.locator('#topic-pins');
    const tile = strip.locator('.topic-pin[data-kind=picture]');
    const open = tile.locator('.topic-pin-open');
    const panel = tile.locator('.topic-pin-panel');
    const fold = panel.locator('.topic-pin-fold');
    const action = button => phone ? button.tap() : button.press('Enter');
    await strip.locator('.topic-pin-open').nth(count - 1).waitFor();
    await open.locator('img[data-pin-picture-ready]:visible').evaluate(img => img.decode());
    await page.evaluate(() => document.fonts.ready);
    facts.assets = await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.type || 'system'), type);
    const tiles = () => strip.locator('.topic-pin-line:visible').evaluateAll(lines => lines.map(line => {
      const tile = line.getBoundingClientRect(), list = line.closest('.topic-pins-list').getBoundingClientRect();
      return { kind: line.parentElement.dataset.kind, x: tile.left - list.left, y: tile.top - list.top };
    }));
    facts.closed = await tiles();
    assert.equal(facts.closed.length, count);
    assert.equal(facts.closed[0].kind, 'picture');
    // Sample the actual animation in the opening task, before a slow frame can finish it.
    await open.evaluate(button => {
      window.openings = [];
      new MutationObserver(changes => {
        if (!changes.some(c => c.oldValue === 'false') || button.getAttribute('aria-expanded') !== 'true') return;
        const line = button.parentElement;
        window.openings.push({ hidden: line.hidden, inert: line.inert,
          animations: line.getAnimations().map(({ effect }) => ({
            duration: effect.getTiming().duration, opacity: effect.getKeyframes().map(k => Number(k.opacity)),
          })) });
      }).observe(button, { attributeOldValue: true, attributeFilter: ['aria-expanded'] });
    });
    await action(open);
    await panel.locator('.topic-pin-picture img:visible').evaluate(img => img.decode());
    if (!before) await open.waitFor({ state: 'hidden' });
    if (!phone) assert.equal(await (before ? open : fold).evaluate(el => el === document.activeElement), true);
    facts.open = await tiles();
    assert.deepEqual(facts.open.map(t => t.kind), facts.closed.slice(before ? 0 : 1).map(t => t.kind));
    if (facts.open.length) assert.equal(facts.open[0].x, facts.closed[0].x, 'no gap in the strip');
    const lead = strip.locator('.topic-pins-lead .glyph');
    const glyph = await lead.boundingBox();
    assert.ok(glyph?.width && glyph.height && glyph.y + glyph.height <= (await panel.boundingBox()).y);
    await strip.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: path('open.png'), animations: 'disabled' });
    await action(fold);
    await open.waitFor();
    assert.equal(await open.evaluate(el => el === document.activeElement), true);
    assert.deepEqual(await tiles(), facts.closed);
    await page.screenshot({ path: path('folded.png'), animations: 'disabled' });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await action(open);
    await fold.waitFor();
    assert.deepEqual(await tiles(), facts.open);
    facts.openings = await page.evaluate(() => window.openings);
    if (!before) assert.deepEqual(facts.openings, [
      { hidden: false, inert: true, animations: [{ duration: 120, opacity: [1, 0] }] },
      { hidden: true, inert: true, animations: [] },
    ]);
    await action(fold);
    assert.deepEqual(await tiles(), facts.closed);
    assert.deepEqual(facts.errors, []);
  } catch (error) {
    facts.error = String(error);
    await page.screenshot({ path: path('failure.png') }).catch(() => {});
    throw error;
  } finally {
    await writeFile(path('result.json'), JSON.stringify(facts, null, 2));
    await page.close();
  }
}

try {
  await mkdir(out, { recursive: true });
  const { origin, token, instance_id, actor } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const topic_id = 't1';
  const post = async (body, extra) => committed(await control({ method: 'agent_message', topic_id,
    operation_id: crypto.randomUUID(), source: 'topic', sender: actor, body, divergence_reason: 'Trail notes.', ...extra })).message_id;
  const map = await post('Waterfront trail map', { attachments: [{ name: 'Coast trail.png', png: [540, 280] }] });
  const note = await post('Meet by the south gate at nine.');
  const source = await api.view('source', { source_ref: { kind: 'message', id: map } });
  const seed = (kind, target) => api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(), kind: 'topic_pin.set',
    target: { topic_id, ...target }, args: { kind, pinned: true }, expected: { authority: { authority_id, authority_epoch } } }).then(committed);
  await seed('picture', { message_id: map, attachment_id: source.attachments[0].id });
  for (const count of [1, 2]) {
    if (count === 2) await seed('message', { message_id: note });
    for (const width of [1280, 390]) for (const look of ['black', 'paper']) for (const type of ['system', 'editorial', 'terminal']) {
      const label = [engine, width, look, type, count].join('-');
      if (!new RegExp(filter).test(label)) continue;
      await check(origin, count, width, look, type, label);
      console.log(label, before ? 'before' : 'after', 'passed');
    }
  }
} finally {
  await browser.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
