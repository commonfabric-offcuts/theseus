// Run on both builds with OUT chromium|webkit [--before] [--quick].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before');
const build = pencilBuild(['editor.mjs', 'journal.mjs', 'session.mjs', 'app-session.mjs']);
const driver = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const results = [];
const selector = '#inline-writing-body';
const reflected = (page, words, timeout = 15000) => page.waitForFunction(
  ([selector, words]) => document.querySelector(selector)?.value === words, [selector, words], { timeout });
const requestBody = request => new URL(request.url()).pathname === '/api/command' ? request.postDataJSON() : {};
const save = (page, words) => page.waitForResponse(response => {
  const request = requestBody(response.request());
  return request.kind === 'draft.save' && request.args.body === words;
}).then(response => response.json());
const open = async (page, origin) => {
  if (origin) await page.goto(origin + '/?topic=t1');
  else await page.reload();
  await page.locator('body[data-ready=true]').waitFor();
  if (!await page.locator(selector).isVisible()) await page.locator('#new-message').click();
  await page.locator(selector).waitFor();
};

async function exercise(context, sample, control) {
  const { origin, actor } = await control({ method: 'ready' });
  const state = () => control({ method: 'agent_view', actor, name: 'editor_state',
    args: { source_ref: { kind: 'topic', id: 't1' }, topic_id: 't1' } });
  const a = await context.newPage(), b = await context.newPage();
  for (const page of [a, b]) {
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => sample.errors.push(error.stack));
    page.on('request', request => {
      const cmd = requestBody(request);
      if (cmd.kind) sample.commands.push([page === a ? 'a' : 'b', cmd.kind, cmd.args.body]);
    });
    await open(page, origin);
  }
  sample.served = await verifyPencilBuild(a, build);
  const screenshot = async (page, label) => {
    // Reload can restore the feed's reading line after the first paint.
    // Bring the box into view like a reader scrolling back to the composer.
    // Keep a capture only if the field was visible throughout the shot.
    const field = page.locator(selector);
    const bounds = () => field.evaluate(element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      if (y < 0 || y + height > innerHeight ||
          document.elementFromPoint(x + width/2, y + height/2) !== element) return null;
      return { x, y, width, height };
    });
    let frame;
    for (let i = 0; i < 5; i++) {
      await field.scrollIntoViewIfNeeded();
      await field.click({ trial: true });
      const box = await bounds();
      if (!box) continue;
      const value = await field.inputValue();
      await page.screenshot({ path: out + '/' + sample.label + '-' + label + '.png' });
      const after = await bounds();
      if (after && Math.abs(after.y - box.y) < 1 && await field.inputValue() === value) {
        frame = { value, box };
        break;
      }
    }
    assert.ok(frame, 'The writing box moved while capturing ' + label);
    sample.frames ??= {};
    sample.frames[label] = frame;
    if (!before) assert.equal(await page.locator('#inline-review-versions').isVisible(), false);
  };
  const left = 'Friday at noon', right = 'Friday at two', offline = 'Friday at three, typed offline';
  const sent = save(a, left);
  await a.locator(selector).fill(left);
  assert.equal((await sent).status, 'committed');
  await b.bringToFront();
  sample.followed = await reflected(b, left, before ? 3500 : 15000).then(() => true, () => false);
  await screenshot(b, 'peer');
  const next = save(b, right);
  await b.locator(selector).fill(right);
  const receipt = await next;
  sample.later = receipt.status;
  sample.refusal = receipt.error?.code;
  await a.bringToFront();
  sample.returned = await reflected(a, right, before ? 3000 : 15000).then(() => true, () => false);
  await screenshot(a, 'later');
  if (!before) {
    assert.equal(sample.followed, true);
    assert.equal(sample.later, 'committed');
    assert.equal(sample.returned, true);
    assert.equal((await state()).draft.body, right);
    assert.equal(await a.locator('#inline-send').isEnabled(), true);
  }
  // Drop only the save, so reload can reconnect to the real server. Its
  // response still has the earlier words. Keep blocking until we see input.
  const endpoint = url => url.pathname === '/api/command';
  let disconnected = true;
  await a.route(endpoint, route => disconnected && requestBody(route.request()).kind === 'draft.save'
    ? route.abort('failed') : route.continue());
  const dropped = a.waitForRequest(request => requestBody(request).args?.body === offline);
  await a.locator(selector).fill(offline);
  await dropped;
  assert.notEqual((await state()).draft.body, offline);
  await open(a);
  sample.restored = await a.locator(selector).inputValue();
  await screenshot(a, 'reload');
  disconnected = false;
  if (before) return;
  assert.equal(sample.restored, offline);
  assert.equal(await a.locator('#inline-send').isEnabled(), true);
  const published = a.waitForResponse(response => requestBody(response.request()).kind === 'message.send');
  await a.locator('#inline-send').click();
  const posted = await (await published).json();
  assert.equal(posted.status, 'committed', JSON.stringify(posted));
  const source = await control({ method: 'agent_view', actor, name: 'source', args: { kind: 'message', id: posted.result.message_id } });
  assert.equal(source.body, offline);
  await b.bringToFront(); await reflected(b, '');
  assert.equal(sample.commands.filter(([, kind]) => kind === 'message.send').length, 1);
  assert.deepEqual(sample.errors, []);
}

const browser = await driver[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const width of [1280, 390]) for (const look of ['paper', 'black']) {
    if (flags.includes('--quick') && results.length) continue;
    const sample = { label: [engine, width, look].join('-'), version: browser.version(), errors: [], commands: [] };
    results.push(sample);
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
      isMobile: phone, hasTouch: phone, colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
    const { control, exit, errors } = fixtureControl(child);
    try {
      await exercise(context, sample, control);
      console.log(sample.label, sample.followed, sample.later, sample.returned, sample.restored);
    } catch (error) {
      sample.failure = error.stack;
      for (const [index, page] of context.pages().entries())
        await page.screenshot({ path: out + '/' + sample.label + '-error-' + index + '.png' }).catch(() => {});
      throw error;
    } finally {
      await context.close();
      child.stdin.end();
      assert.deepEqual(await exit, { code: 0, signal: null });
      assert.equal(errors(), '');
    }
  }
} finally {
  await browser.close();
  await writeFile(out + '/summary.json', JSON.stringify(results, null, 2));
}
