// Run from either checkout with OUTPUT, chromium|webkit and optionally "control".
// Each visit uses the real API, the reader's own Dock and the served startup bundle.
import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', mode] = process.argv.slice(2);
const before = mode === 'control';
await mkdir(out, { recursive: true });
const build = pencilBuild(['wheelhouse.mjs', 'wheelhouse.css', ...(before ? [] : ['wheelhouse-question.mjs'])]);
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--opaque-people-637']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;
try {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const setOrder = async (enabled, order_revision) => {
    const receipt = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
      kind: 'dossier_order.set', target: {}, args: { enabled },
      expected: { order_revision, authority: { authority_id, authority_epoch } } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    return receipt.result.revision;
  };
  const revision = await setOrder(true, 0);
  const commit = async args => {
    const reply = await control({ operation_id: crypto.randomUUID(), ...args });
    assert.equal(reply.status, 'committed', JSON.stringify(reply.error));
    return reply.result;
  };
  await control({ method: 'coordinator', coordinator: agent, operation_id: crypto.randomUUID() });
  const headline = 'The west trail is open and repairs are underway on the east bridge.';
  const titles = ['Signage at Oak Hill', 'River crossing', 'First aid kits', 'Bridge decking',
    'Volunteer training', 'Campsite map', 'Ranger handover', 'Winter trail survey'];
  async function seed(topic_id) {
    const [seeded] = await control({ method: 'navigation_topics',
      topics: [{ id: topic_id, title: 'Trail maintenance', participants: [agent] }] });
    assert.equal(seeded.status, 'committed');

    for (const [i, body] of [...titles, 'Camp permits', 'Ridge map'].entries()) {
      const { message_id } = await commit({ method: 'agent_message', sender: 'person', topic_id,
        at_ms: Date.now() - [21, 19, 13, 13, 12, 11, 6, 5, 5, 3][i] * 3600000, whole_topic: true, read: true, body });
      if (i >= titles.length) continue;
      await commit({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id,
        args: { nature: 'Tracking', stands: 'Preparing for winter',
          sections: { how: '| Slot | Work |\n| --- | --- |\n| Now | Check near the lodge |\n| Next | Walk the trail |' }, waiting: [] } });
    }
    const image = await commit({ method: 'agent_message', sender: agent, topic_id, source: 'topic',
      body: 'Trail map for review', divergence_reason: 'Map source.', read: true, attachments: [{ name: 'Map.png', png: [176, 102] }] });
    const { attachments } = await api.view('source', { kind: 'message', id: image.message_id });
    const ask = async (text, options = [], go_ahead = false, extra = '', files = []) => {
      const result = await commit({ method: 'agent_message', sender: agent, topic_id, read: true, whole_topic: true,
        body: text + extra, post_args: { intent: 'ask', addressees: [actor], go_ahead,
          attachments: files.map(({ id }) => ({ id })), divergence_reason: 'A separate trail decision.',
          ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text, options,
            default: options[0] ?? null, reason: options.length ? null : 'Please confirm the plan.' }] } } });
      return result.message_id;
    };
    const choice = await ask('Which **trail** should reopen first?', ['North', 'South'], false,
      '\n\nThe *bridge* is clear. Read [the survey](https://example.test/survey) before choosing.', attachments);
    const permit = await ask('Send the *updated* `map.pdf` to [the rangers](https://example.test/park)?', [], true);
    const question = 'What time should we meet at the trailhead?';
    const open = await ask(question);
    const pulse = (revision, headline) => commit({ method: 'agent_pulse', topic_id, revision, sender: agent,
      args: { headline, moves: [] } });
    await pulse(0, headline);
    return { choice, permit, question, open, pulse };
  }

  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  async function run(width, look, feed) {
    const phone = width === 390;
    const key = [engine, width, look, feed ? 'feed' : 'center'].join('-');
    const topic = 'trail-' + key;
    const { choice, permit, question, open, pulse } = await seed(topic);
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 1000 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
    page.setDefaultTimeout(10000);
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const result = { key, version: browser.version(), steps: [], faults: [], reads: [], actions: [] };
    results.push(result);
    page.on('pageerror', e => result.faults.push({ message: e.message, step: result.steps.at(-1), stack: e.stack }));
    // A navigation can interrupt the reads and commands from the last action.
    const pending = new Set();
    let generation = 0;
    for (const event of ['requestfinished', 'requestfailed']) page.on(event, req => pending.delete(req));
    const settled = async () => {
      for (let turn = 0; turn < 100; turn++) {
        const previous = generation;
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        if (!pending.size && previous === generation) return;
      }
      assert.fail('Topic reads and commands did not settle');
    };
    page.on('request', req => {
      const path = new URL(req.url()).pathname;
      if (path === '/api/view' || path === '/api/command') { pending.add(req); generation++; }
      if (path === '/api/view') {
        const { name, args } = req.postDataJSON();
        if (['source', 'topic_messages', 'topic_pulse', 'topic_open_dossiers'].includes(name))
          result.reads.push([name, args]);
      }
      if (path === '/api/command') result.actions.push(req.postDataJSON().kind);
    });
    const press = locator => phone ? locator.tap() : locator.click();
    const card = page.locator((feed ? '#feed-wheelhouse' : '#messages') + ' .wh-topic');
    const row = id => card.locator('.wh-wait[data-ask="' + id + '"]');
    const status = card.locator('.wh-status');
    const close = page.locator('#messages [data-center-dossier]:visible button[data-center-put-away]');
    const count = n => status.filter({ hasText: n + (n === 1 ? ' question for you' : ' questions for you') }).waitFor();
    const shot = suffix => page.screenshot({ path: join(out, key + '-' + suffix + '.png'), animations: 'disabled' });
    const top = async (navigate = false) => {
      if (navigate) {
        if (page.url() !== 'about:blank') await settled();
        await page.goto(origin + '/?topic=' + topic);
        result.assets = await verifyPencilBuild(page, build);
      }
      for (let i = 0; !feed && i < 4; i++) {
        await close.or(card).first().waitFor();
        if (await card.isVisible()) break;
        const old = await close.elementHandle();
        await press(close);
        await old.waitForElementState('hidden');
      }
      await card.waitFor();
      const dismiss = page.getByRole('button', { name: 'Close For you', exact: true });
      if (await dismiss.isVisible()) await press(dismiss);
      await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0); });
    };
    let release;
    try {
      await top(true);
      await count(3);
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      const first = row(choice), more = first.locator('.wh-disclosure');
      const geometry = async () => {
        const measure = await card.evaluate(el => ({
          overflow: Math.max(...[el, ...el.querySelectorAll('.wh-wait,.wh-actions,.wh-expanded,.wh-question')].map(n => n.scrollWidth - n.clientWidth)),
          tips: el.querySelectorAll('[title]').length,
          heights: [...el.querySelectorAll('.wh-wait button, .wh-wait a')].filter(b => b.getClientRects().length)
            .map(b => [b.innerText, b.getBoundingClientRect().height]),
        }));
        assert.ok(measure.overflow <= 1 && !measure.tips, JSON.stringify(measure));
        if (phone) assert.ok(measure.heights.every(([, height]) => height >= 44), JSON.stringify(measure));
        return measure;
      };
      await shot('busy');
      if (before) {
        assert.equal(await more.count(), 0);
        await commit({ method: 'agent_message', sender: 'person', topic_id: topic, reply_to: open, body: 'At ten.' });
      } else {
        result.collapsed = await geometry();
        assert.equal(await card.locator('.wh-face,.wh-open').count(), 0);
        assert.equal(await first.locator('.wh-question').innerText(), 'Which trail should reopen first?');
        assert.equal(await first.locator('.wh-question strong').innerText(), 'trail');
        assert.match(await first.locator('[data-option=North]').innerText(), /North\s*· default/);
        assert.equal(await row(permit).locator('.wh-question em').innerText(), 'updated');
        assert.equal(await row(permit).locator('.wh-question code').innerText(), 'map.pdf');
        assert.equal(await row(permit).locator('.wh-question a').getAttribute('href'), 'https://example.test/park');
        assert.equal(await card.getByRole('button', { name: 'Reply…', exact: true }).count(), 3);
        assert.equal(await more.getAttribute('aria-expanded'), 'false');
        const detailReads = () => result.reads.filter(([name, args]) =>
          name === 'source' && args.kind === 'message' && args.id === choice).length;
        assert.equal(detailReads(), 0);
        await more.press('Enter');
        assert.equal(await more.getAttribute('aria-expanded'), 'true');
        await first.locator('.wh-files img').waitFor();
        assert.equal(await first.locator('.wh-explanation a').getAttribute('href'), 'https://example.test/survey');
        assert.equal(await first.locator('.wh-explanation em').innerText(), 'bridge');
        assert.match(await first.locator('.wh-dossier').getAttribute('href'), new RegExp(choice));
        result.expanded = await geometry();
        await shot('more');
        await first.screenshot({ path: join(out, key + '-detail.png'), animations: 'disabled' });
        const refreshed = 'The west trail reopened this morning.';
        await pulse(1, refreshed);
        await card.locator('.wh-headline').filter({ hasText: refreshed }).waitFor();
        assert.equal(await more.evaluate(el => el === document.activeElement), true);
        assert.equal(await more.getAttribute('aria-expanded'), 'true');
        assert.equal(await more.innerText(), 'Less');
        assert.equal(detailReads(), 1);
        result.steps.push('More kept focus and details over the live update');
        await page.keyboard.press('Enter');
        assert.equal(await more.getAttribute('aria-expanded'), 'false');
        assert.equal(await more.evaluate(el => el === document.activeElement), true);
        await press(more);
        await settled();
        await press(first.locator('.wh-files img'));
        if (phone) {
          await page.locator('#image-page img[alt="Map.png"]').waitFor();
          await top(true);
          await press(more);
        } else {
          const viewer = page.locator('.image-window');
          await viewer.locator('.floating-window-body img').waitFor();
          await press(viewer.getByRole('button', { name: 'Close window' }));
        }
        result.steps.push('opened the attached image');
        await settled();
        await press(first.locator('.wh-dossier'));
        await page.locator('[data-dossier="' + choice + '"]:visible, .message-card[data-id="' + choice + '"]:visible').first().waitFor();
        result.steps.push('opened the question dossier');
        await top();
        await press(row(open).getByRole('button', { name: 'Reply…', exact: true }));
        await page.locator('#reader[open]').waitFor();
        const field = page.locator('#writing-body');
        await field.waitFor();
        const draft = await field.inputValue();
        assert.ok(draft.includes(question), draft);
        await field.fill(draft + '\nAt ten.');
        await press(page.locator('#send-reply'));
        await page.locator('#reader[open]').waitFor({ state: 'hidden' });
        await page.locator('#messages').getByText('At ten.').first().waitFor();
        await settled();
        result.steps.push('replied in words to the open question');
        // A sent reply opens its dossier. Return to the summary to check the remaining questions.
        await top();
      }
      await count(2);
      if (!before) {
        const gate = new Promise(resolve => { release = resolve; });
        await page.route('**/api/command*', async route => {
          if (route.request().postDataJSON().kind === 'message.choose') await gate;
          await route.continue();
        });
      }
      await press(first.locator('button[data-option=North]'));
      if (!before) {
        const mark = first.locator('.answer-mark[data-answer-mark=sending]');
        await mark.waitFor();
        await pulse(2, 'The bridge is clear and both trails are ready.');
        await first.getByText('Saving…', { exact: true }).waitFor();
        await mark.waitFor();
        release();
        await first.locator('.answer-mark[data-answer-mark=saved]').waitFor();
        result.steps.push('sending and saved feedback during a refresh');
      }
      await count(1);
      await press(row(permit).locator('button[data-answer=yes]'));
      await card.locator('.wh-clear').waitFor();
      await page.locator('.topic-header-wait:visible, #phone-for-you:visible').waitFor({ state: 'hidden' });
      assert.equal(await card.locator('.wh-wait').count(), 0);
      assert.equal((await status.innerText()).replace(/\s+/g, ' '), '✓ All clear');
      await shot('clear');
      result.steps.push('3 → 2 → 1 → All clear');
      await settled();
      assert.deepEqual(result.faults, []);
      console.log(key, result.steps.join(', '));
    } catch (error) {
      await shot('error');
      console.error(key, result.faults, result.steps, (await card.allTextContents()).join('').slice(-500));
      throw error;
    } finally { release?.(); await page.close(); }
  }
  for (const width of [390, 1280]) for (const look of ['black', 'paper']) await run(width, look, false);
  await setOrder(false, revision);
  for (const width of [390, 1280]) for (const look of ['black', 'paper']) await run(width, look, true);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, engine + '-results.json'), JSON.stringify(results, null, 2));
  assert.equal((await exit).code, 0, errors());
}
