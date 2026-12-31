// Run once per width, look and target. The fixture is served from the working
// directory so the same driver can also exercise an untouched control tree.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, size, look, target, input = size === '390' ? 'touch' : 'mouse'] = process.argv.slice(2);
const width = Number(size), phone = width === 390, touch = input === 'touch';
assert.ok(input === 'mouse' || (phone && touch));
assert.ok(out && [390, 1280].includes(width) && ['black', 'paper'].includes(look) && ['words', 'link'].includes(target));
await mkdir(out, { recursive: true });
const { webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { width, look, target, input, errors: [] };
let browser, page;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic = 'star-press', title = 'Garden plan';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Orchard notes' }] });
  const post = async (body, replyTo) => {
    const receipt = await control({ method: 'agent_message', sender: agent, join: true, topic_id: topic,
      source: 'topic', body, addressees: [actor], intent: 'tell', operation_id: replyTo ? 'press-reply' : 'press-root',
      ...(replyTo ? { reply_to: replyTo, reply_without_quote: 'A fixture reply.' }
        : { read: true, divergence_reason: 'A fixture dossier.' }) });
    assert.equal(receipt.status, 'committed');
    return receipt.result.message_id;
  };
  const root = await post('Plan the new orchard.'), oldest = await post('Plant pears along the path.', root);
  assert.equal((await control({ method: 'stack_act', sender: agent, kind: 'stack.name', message_id: root,
    operation_id: 'press-name', args: { name: title } })).status, 'committed');
  assert.equal((await control({ method: 'stack_act', sender: actor, kind: 'message.star', message_id: root,
    operation_id: 'press-star', args: { starred: true } })).status, 'committed');
  report.ids = { root, oldest };
  const projection = await control({ method: 'agent_view', actor, name: 'stars', args: { topic_id: topic } });
  const { dossier } = projection.items.find(star => star.dossier.id === root);
  assert.equal(dossier.unread, 1);
  assert.equal(dossier.oldest_unread.id, oldest);
  browser = await webkit.launch();
  report.webkit = browser.version();
  page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: touch, hasTouch: touch,
    colorScheme: look === 'black' ? 'dark' : 'light' });
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => report.errors.push(error.message));
  await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  assert.equal(await page.locator('html').getAttribute('data-look'), look);
  if (phone) await page.locator('#rail-open')[touch ? 'tap' : 'click']();
  const disclosure = page.getByRole('button', { name: 'Open topics in Isolated wiring', exact: true });
  if (await disclosure.isVisible()) await (touch ? disclosure.tap() : disclosure.click());
  const row = page.locator('#outline .ol-dossier[data-dossier-id="' + root + '"]');
  await row.locator('.unread-count').waitFor();
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({ path: out + '/before.png' });
  report.point = await row.evaluate(async (link, { target, topic }) => {
    // Use the mounted outline from this page's build, including its bundled modules.
    const app = document.querySelector('script[type=module][src$="/app.mjs"]');
    const { panes } = await import(new URL('./panes.mjs', app.src).href);
    const dossiers = panes.outline.dossiers, state = dossiers.states.get(topic);
    if (state.links.get(link.dataset.dossierId) !== link) throw Error('Expected the mounted star');
    const paint = (next = state) => dossiers.paint(next);
    const words = link.querySelector('.ol-dossier-words');
    const snapshot = () => ({
      badges: [...link.querySelectorAll('.unread-count')].map(n => n.textContent),
      spoken: [...link.querySelectorAll('.sr-only')].map(n => n.textContent),
      label: link.getAttribute('aria-label'), unread: link.unreadTarget?.message ?? null,
    });
    const trace = window.pressTrace = { counts: [snapshot()], events: [] };
    paint();
    trace.counts.push(snapshot());
    paint({ ...state, stars: state.stars.map(star => ({ ...star,
      dossier: { ...star.dossier, unread: 0, addressed: 0, oldest_unread: null } })) });
    trace.counts.push(snapshot());
    paint();
    const star = link.firstChild, text = words.firstChild, badge = link.querySelector('.unread-count');
    const name = node => node === words ? 'words' : node === link ? 'link' : node?.nodeName;
    const hit = (x, y) => name(document.elementFromPoint(x, y));
    const rect = words.getBoundingClientRect();
    const x = Math.round(target === 'words' ? rect.left + rect.width / 2 : (link.getBoundingClientRect().left + rect.left) / 2);
    const y = Math.round(rect.top + rect.height / 2);
    for (const type of ['pointerdown', 'pointerup', 'click']) {
      window.addEventListener(type, event => {
        trace.events.push({ type, trusted: event.isTrusted, pointer: event.pointerType,
          target: name(event.target), hit: hit(event.clientX, event.clientY) });
        if (type !== 'pointerdown') return;
        const observer = new MutationObserver(() => {});
        observer.observe(state.box, { subtree: true, childList: true, characterData: true });
        trace.before = snapshot();
        paint();
        trace.mutations = observer.takeRecords().map(m => ({ type: m.type, target: name(m.target),
          removed: [...m.removedNodes].map(name), added: [...m.addedNodes].map(name) }));
        observer.disconnect();
        trace.after = snapshot();
        trace.stable = link === state.links.get(link.dataset.dossierId) && link.firstChild === star &&
          words.firstChild === text && words.parentNode === link && badge === link.querySelector('.unread-count') &&
          [link, star, words, text, badge].every(node => node.isConnected);
        trace.hitAfter = hit(x, y);
      }, { capture: true, once: true });
    }
    return { x, y, hit: hit(x, y) };
  }, { target, topic });
  const { x, y, hit } = report.point;
  assert.equal(hit, target);
  if (touch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y, { delay: 60 });
  await page.waitForFunction(({ root, oldest }) => document.activeElement?.dataset.id === oldest &&
    document.activeElement.closest('#messages .reply-stack')?.dataset.stack === root, { root, oldest });
  report.landed = { url: page.url(), focus: await page.evaluate(() => document.activeElement.dataset.id) };
  await page.screenshot({ path: out + '/landed.png' });
  const trace = report.trace = await page.evaluate(() => window.pressTrace);
  assert.deepEqual(trace.events.map(e => [e.type, e.trusted]), [['pointerdown', true], ['pointerup', true], ['click', true]]);
  assert.equal(trace.events[0].pointer, input);
  assert.equal(trace.events[0].target, target);
  assert.equal(trace.events[0].hit, target);
  assert.equal(trace.hitAfter, target);
  const positive = { badges: ['1'], spoken: [', 1 unread'],
    label: 'Starred dossier: ' + title + ', 1 unread. Return shows the waiting Ask or oldest unread message', unread: oldest };
  assert.deepEqual(trace.counts, [positive, positive, {
    badges: [], spoken: [], label: 'Starred dossier: ' + title, unread: null }]);
  assert.deepEqual(trace.before, positive);
  assert.deepEqual(trace.after, positive);
  assert.deepEqual(trace.mutations, []);
  assert.ok(trace.stable);
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = error.stack;
  report.trace ??= await page?.evaluate(() => window.pressTrace).catch(() => null);
  await page?.screenshot({ path: out + '/failure.png' }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  report.fixtureErrors = errors();
  await writeFile(out + '/report.json', JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.fixture, { code: 0, signal: null });
  assert.equal(report.fixtureErrors, '');
}
