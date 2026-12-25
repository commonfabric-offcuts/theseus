// Run in the checkout being served. Arguments: output, chromium|webkit,
// before|after, optional width+look (e.g. 390paper), optional plain|long.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine, before, only, scenario] = process.argv.slice(2);
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const results = [], topic = 'trails';
const question = 'Use `west-trail` for the survey?';
const code = 'route --west\n  check "café"';
const ending = '\n~~~sh\n' + code + '\n~~~';
const caption = scenario === 'plain' ? 'Use blue?' : scenario === 'long'
  ? (question + ' ' + 'Survey notes. '.repeat(20)).slice(0, 281 - ending.length) + ending : question;
const body = scenario === 'plain' ? 'Use `blue`?' : scenario === 'long' ? caption : question + '\n\nTry `ridge` at the junction.\n\n~~~sh\n' + code + '\n~~~\n\nStart at the bridge.';
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const people = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('fixtures/person_pages.py', import.meta.url)), '--ask-code']);
const personFixture = fixtureControl(people);

async function seed({ actor, agent }) {
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Ridge survey', participants: [agent] }] });
  const commit = async args => {
    const receipt = await control({ operation_id: crypto.randomUUID(), ...args });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = (sender, body, extra) => commit({ method: 'agent_message', topic_id: topic, sender, read: true, body, ...extra });
  const root = (await post(actor, 'Plan the bridge survey', { divergence_reason: 'A separate trip.' })).message_id;
  const reply = { reply_to: root, reply_without_quote: 'For the full survey.' };
  const first = (await post(agent, 'Both trails are clear.', { ...reply, join: true })).message_id;
  await commit({ method: 'stack_act', kind: 'stack.birth', sender: agent, message_id: root,
    args: { nature: 'Decision', reply_id: first, stands: 'The `west-trail` is open.', done_when: 'The team has a trail plan.' } });
  const revision = (await control({ method: 'agent_view', actor, name: 'dossier_cover', args: { message_id: root } })).cover_revision;
  const options = ['West', 'South'];
  const { message_id: id } = await post(agent, body, { join: true, whole_topic: true, post_args: {
    ...reply, intent: 'ask', addressees: [actor], go_ahead: false, ask_wait: { root_id: root, cover_revision: revision,
      questions: [{ actor_id: actor, text: caption, options, default: options[1], reason: null }] },
  } });
  return { root, id };
}

async function run(origin, { root, id }, person, width, look) {
  const phone = width === 390, name = [engine, width, look].join('-');
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 940 },
    hasTouch: phone, isMobile: phone, colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
  let page;
  const faults = [], commands = [];
  const openPage = async () => {
    if (page) await page.close();
    page = await context.newPage();
    page.on('pageerror', error => faults.push(error.message));
    page.on('request', request => {
      if (request.url().endsWith('/api/command') && ['message.choose','message.post','stack.aside'].includes(request.postDataJSON().kind))
        commands.push(request.postDataJSON().kind);
    });
    page.setDefaultTimeout(5500);
  };
  const press = locator => phone ? locator.tap() : locator.click();
  const shot = tag => page.screenshot({ path: join(output, name + '-' + tag + '.png') });
  await context.addInitScript(value => {
    localStorage.setItem('theseus-look', value);
    window.writes = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => {
      window.writes.push(text);
      if (window.rejectWrite) throw new Error('Denied');
    } } });
  }, look);
  const visit = async path => {
    await openPage();
    await page.goto(new URL(path, origin).href);
    await page.locator('body[data-ready=true]').waitFor();
    await page.evaluate(() => document.fonts.ready);
  };
  async function check(surface, host, inline, block, toggle) {
    const chip = host.locator('code.md-code').filter({ hasText: inline }).first();
    if (before === 'before' && (surface === 'person' || scenario)) {
      await host.waitFor();
      await host.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await shot(surface);
      return;
    }
    await chip.waitFor();
    const url = page.url(), state = await toggle?.getAttribute('data-state');
    const fence = host.locator('.md-fence > .fence-copy').first();
    const count = await chip.locator('.inline-code-copy').count();
    const details = { name, surface, state, count, fences: await fence.count() };
    results.push(details);
    await chip.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    if (!phone) await chip.hover();
    await shot(surface);
    if (before === 'before') return;
    assert.equal(count, 1, JSON.stringify(details));
    if (block) assert.equal(await host.locator('.md-fence > .md-pre').first().textContent(), block, surface);
    if (!phone) assert.equal(await chip.evaluate(el => getComputedStyle(el).cursor), 'pointer');
    const writes = () => page.evaluate(() => window.writes);
    const expected = await writes();
    for (let i = 0; i < 2; i++) {
      await press(chip);
      expected.push(inline);
      assert.deepEqual(await writes(), expected, surface);
      if (block) {
        if (!phone) await fence.hover();
        await press(fence);
        expected.push(block);
        assert.deepEqual(await writes(), expected, surface);
      }
    }
    if (!phone) {
      await chip.locator('.inline-code-copy').press('Enter');
      expected.push(inline);
      assert.deepEqual(await writes(), expected, surface + ' keyboard');
    }
    if (toggle) assert.equal(await toggle.getAttribute('data-state'), state);
    assert.equal(page.url(), url);
    assert.ok(await host.isVisible());
    assert.equal(await page.locator('#reader[open]').count(), surface === 'choice' ? 1 : 0);
    assert.deepEqual(commands, []);
  }
  async function openForYou() {
    await visit('?workspace=w1');
    if (phone) {
      await press(page.locator('#rail-open'));
      await press(page.locator('#rail .ol-for-you'));
    } else await press(page.locator('.for-you-window .floating-window-title'));
    return page.locator('.for-you-list-row[data-dossier="' + root + '"]');
  }
  try {
    await visit('?topic=' + topic);
    if (scenario) {
      const entry = page.locator('.wh-wait[data-ask="' + id + '"]');
      if (scenario === 'long') {
        await check('long-choice', entry.locator('.wh-question'), 'west-trail', code);
      } else {
        await press(entry.locator('.wh-disclosure'));
        await entry.locator('.wh-content:not([aria-busy])').waitFor({ state: 'attached' });
        await check('plain-wheelhouse', entry.locator('.wh-question'), 'blue');
        if (before !== 'before') assert.equal(await entry.locator('.wh-explanation').count(), 0);
        const row = await openForYou();
        await check('plain-for-you', row.locator('.agent-card-wait-source'), 'blue');
        if (before !== 'before') assert.equal(await row.locator('.for-you-context').count(), 0);
      }
      assert.deepEqual(faults, []);
      return;
    }
    const stack = page.locator('#messages .reply-stack[data-stack="' + root + '"]');
    const toggle = stack.locator(':scope > .stack-toggle');
    const wait = stack.locator('.dossier-cover .cover-wait').filter({ hasText: 'survey' }).first();
    await wait.waitFor();
    if (await toggle.getAttribute('data-state') === 'open') await press(toggle);
    await stack.locator(':scope > .stack-toggle[data-state=folded]').waitFor();
    await check('closed', wait, 'west-trail', code, toggle);
    await press(toggle);
    await stack.locator(':scope > .stack-toggle[data-state=open]').waitFor();
    await check('expanded', wait, 'west-trail', code, toggle);
    const wh = page.locator('.wh-wait').filter({ hasText: 'survey' }).first();
    await press(wh.locator('.wh-disclosure'));
    await wh.locator('.wh-explanation').waitFor();
    await check('wheelhouse', wh, 'west-trail', code);
    await check('explanation', wh.locator('.wh-explanation'), 'ridge', code);
    const row = await openForYou();
    await check('for-you', row, 'west-trail', code);
    await visit('?topic=' + topic + '&message=' + id);
    const choice = page.locator('#reader[open] #reader-ask-choices');
    await check('choice', choice, 'west-trail');
    await visit(person.origin + '/?person=other-reader');
    await press(page.locator('#person-waiting'));
    const personAsk = page.locator('.person-waiting [data-ask="' + person.shared + '"]');
    await press(personAsk.locator('.wh-disclosure'));
    await personAsk.locator('.wh-explanation').waitFor();
    await check('person', personAsk, 'blue', 'paint --blue\n  check "café"');
    if (before !== 'before') {
      await check('person-detail', personAsk.locator('.wh-explanation'), 'blue', 'paint --blue\n  check "café"');
      await page.evaluate(() => { window.rejectWrite = true; });
      await press(personAsk.locator('.wh-question code'));
      await page.locator('.fence-copy-announcement:not(.sr-only)').filter({ hasText: 'Could not copy' }).waitFor();
      assert.ok(await personAsk.locator('.wh-explanation').isVisible());
    }
    assert.deepEqual(faults, []);
  } catch (error) {
    console.log({ name, results, faults, commands });
    await shot('failure');
    console.log(await page.locator('.cover-wait, .for-you-list-row, .stack-toggle').evaluateAll(nodes =>
      nodes.slice(0, 6).map(el => [el.className, el.dataset.state, el.innerText, [...el.querySelectorAll('code,.md-fence')].map(c => c.className)])));
    throw error;
  } finally { await context.close(); }
}

try {
  const facts = await control({ method: 'ready' }), root = await seed(facts);
  const person = await personFixture.control({ method: 'ready' });
  for (const width of [1280, 390]) for (const look of ['paper', 'black']) {
    if (!only || only === String(width) + look) await run(facts.origin, root, person, width, look);
  }
} finally {
  fixture.stdin.end();
  people.stdin.end();
  await Promise.all([exit, personFixture.exit]);
  await writeFile(join(output, engine + '.json'), JSON.stringify({ engine, version: browser.version(), results }, null, 2));
  await browser.close();
}
