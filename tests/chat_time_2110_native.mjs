// Run from the checkout under test with OUT chromium|webkit [--before].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before');
const build = pencilBuild(['stack-look.css', 'reply-stacks.mjs', 'times.mjs']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const reports = [];
let browser;

async function seed() {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic_id = 'morning';
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Morning notes', participants: [agent] }] });
  const other = await control({ method: 'emoji_reactor', topic_id, register: true });
  const commit = async args => {
    const receipt = await control({ operation_id: crypto.randomUUID(), ...args });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };

  const post = (sender, body, at_ms, parent) => commit({ method: 'agent_message', topic_id, sender,
    body, at_ms, read: true, whole_topic: true, post_args: !parent ? {} : sender === 'person'
      ? { reply_to: parent } : { reply_to: parent, reply_without_quote: 'About the whole crossing.' } });
  const act = (message_id, kind, args) => commit({ method: 'stack_act', sender: actor, message_id, kind, args });
  const at = (day, hour, minute = 0) => Date.UTC(2026, 11, day, hour, minute);
  const root = await post(other, 'Morning crossing', at(26, 11));
  const first = await post(agent, 'Meet near the gate.', at(27, 15, 10), root);
  await act(first, 'message.star', { starred: true });
  const hidden = await post(agent, 'Bring the tickets.', at(27, 15, 40), root);
  const next = await post(agent, 'The boat is on time.', at(27, 16, 10), root);
  await post(agent, 'I will bring snacks.', at(27, 17, 10) - 1, root);
  const linked = await post('person', 'Thank you.', at(27, 18, 10) - 1, next);
  const yesterday = await post(agent, 'Forecast looks good.', at(28, 16, 10), root);
  await post(agent, 'No need for a coat.', at(28, 16, 26), root);
  const today = await post(agent, 'We are at the pier.', at(29, 9, 41), root);
  await post('person', 'I see you!', at(29, 9, 52), root);
  await act(root, 'stack.level', { level: 'open', view: 'chat' });
  return { url: origin + '/?topic=' + topic_id, root, first, hidden, next, linked, yesterday, today };
}

function inspect(stamp) {
  const style = getComputedStyle(stamp);
  const box = stamp.getBoundingClientRect(), folder = stamp.parentElement.getBoundingClientRect();
  const below = stamp.nextElementSibling, echo = below.matches('.reply-echo');
  const row = echo ? below.nextElementSibling : below;
  const author = row.querySelector('.message-author').getBoundingClientRect();
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
  const layers = [];
  for (let node = stamp.parentElement; node; node = node.parentElement) layers.unshift(getComputedStyle(node).backgroundColor);
  const luminance = color => {
    ctx.clearRect(0, 0, 1, 1);
    for (const fill of layers) { ctx.fillStyle = fill; ctx.fillRect(0, 0, 1, 1); }
    ctx.globalAlpha = Number(style.opacity);
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    ctx.globalAlpha = 1;
    return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
      .map(value => value / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
      .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  };
  const bg = luminance(style.backgroundColor), fg = luminance(style.color);
  return { text: stamp.textContent, id: row.dataset.id, echo, side: below.dataset.chatSide,
    weight: style.fontWeight, align: style.textAlign,
    size: parseFloat(style.fontSize) / rem, above: parseFloat(style.marginTop) / rem,
    gap: (below.getBoundingClientRect().top - box.bottom) / rem,
    clear: !author.width || box.bottom <= author.top, center: (box.left + box.right - folder.left - folder.right) / 2,
    contrast: (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05) };
}

async function scene({ url, root, first, hidden, next, linked, yesterday, today }, width, look, colorScheme) {
  const key = [engine, width, look, colorScheme].join('-'), phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme, timezoneId: 'UTC' });
  const report = { key, errors: [] };
  reports.push(report);
  page.on('pageerror', e => report.errors.push(e.message));
  page.setDefaultTimeout(30000);
  const shot = name => page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
  const folder = page.locator('#messages .reply-stack[data-stack="' + root + '"]');
  const row = id => folder.locator('.stack-replies > [data-id="' + id + '"]');
  const stamps = folder.locator('.chat-time-break');
  const read = async () => {
    const rows = [];
    for (const stamp of await stamps.all()) rows.push(await stamp.evaluate(inspect));
    return rows;
  };
  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.clock.setFixedTime(new Date(Date.UTC(2026, 11, 29, 13)));
    await page.goto(url);
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
    report.served = await verifyPencilBuild(page, build);
    await page.evaluate(() => document.fonts.ready);
    await row(linked).waitFor();
    await row(first).waitFor();
    const earlier = folder.locator('button.stack-earlier').filter({ hasText: 'earlier' });
    await earlier.waitFor();
    assert.equal(await row(hidden).isVisible(), false);
    await row(linked).evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await shot('tail');
    const expected = before ? [] : [[next, 'Dec 27, 4:10 PM'], [linked, 'Dec 27, 6:09 PM'],
      [yesterday, 'Yesterday 4:10 PM'], [today, 'Today 9:41 AM']];
    report.tail = await read();
    assert.deepEqual(report.tail.map(r => [r.id, r.text]), expected);
    for (const stamp of report.tail) {
      // The referenced reply stays a Card with its own parent echo.
      assert.equal(stamp.echo, stamp.id === linked || stamp.id === next);
      assert.equal(stamp.side, stamp.id === linked ? 'own' : undefined);
      assert.equal(stamp.weight, '600');
      assert.equal(stamp.align, 'center');
      assert.ok(stamp.clear && Math.abs(stamp.center) < 1);
      assert.ok(Math.abs(stamp.size - .74) < .01 && Math.abs(stamp.above - .9) < .01);
      assert.ok(Math.abs(stamp.gap - .3) < .03, 'gap below ' + stamp.gap);
      assert.ok(stamp.contrast >= 4.5, 'contrast ' + stamp.contrast);
    }
    await (phone ? earlier.tap() : earlier.click());
    await row(hidden).waitFor();
    report.expanded = await read();
    assert.deepEqual(report.expanded.map(r => [r.id, r.text]), expected.slice(1));
    await row(today).evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await shot('expanded');
    assert.deepEqual(report.errors, []);
    report.passed = true;
  } catch (error) {
    report.error = error.stack;
    console.error(key, error.message.slice(0, 200));
    await shot('failure').catch(e => console.error(key, 'failure screenshot', e.message));
  } finally { await page.close(); }
}
try {
  const seedData = await seed();
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const look of ['paper', 'black'])
    for (const scheme of ['light', 'dark']) await scene(seedData, width, look, scheme);
  console.log(engine, browser.version(), reports.filter(r => r.passed).length, 'of', reports.length, 'passed');
  if (reports.some(r => !r.passed)) process.exitCode = 1;
} finally {
  await writeFile(join(out, 'reports.json'), JSON.stringify(reports, null, 2));
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
