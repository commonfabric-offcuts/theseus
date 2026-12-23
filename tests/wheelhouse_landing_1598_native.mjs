// Run from either checkout with OUTPUT, chromium|webkit and optionally "control" or "fresh".
// Each visit uses the real API, the reader's own Dock and the served startup bundle.
import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', mode] = process.argv.slice(2);
const before = mode === 'control', fresh = mode === 'fresh';
await mkdir(out, { recursive: true });
const build = pencilBuild(['wheelhouse.mjs', 'wheelhouse.css', 'fold-motion.mjs', 'pane-keys.mjs']);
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
  let revision = 0;
  const commit = async args => {
    const reply = await control({ operation_id: crypto.randomUUID(), ...args });
    assert.equal(reply.status, 'committed', JSON.stringify(reply.error));
    return reply.result;
  };
  const conversation = await control({ method: 'coordinator', coordinator: agent, operation_id: crypto.randomUUID() });
  const topic_id = 'ridge';
  const [seed] = await control({ method: 'navigation_topics', topics: [
    { id: topic_id, title: 'Trail maintenance', participants: [agent] }] });
  assert.equal(seed.status, 'committed');
  const { message_id } = await commit({ method: 'agent_message', sender: agent, topic_id,
    whole_topic: true, read: true, body: 'The bridge is open again.', post_args: { divergence_reason: 'New report.' } });
  await commit({ method: 'stack_act', sender: agent, kind: 'stack.name', message_id, args: { name: 'Footbridge' } });
  await commit({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id, args: { nature: 'Build',
    sections: { how: '| Slot | Work |\n| --- | --- |\n| Now | Inspect the bridge |\n| Next | Print the trail map |' } } });
  const text = 'Which trail should we mark first?';
  await commit({ method: 'agent_message', sender: agent, topic_id, read: true, whole_topic: true, body: text,
    post_args: { intent: 'ask', addressees: [actor], divergence_reason: 'A separate trail decision.',
      ask_wait: { root_id: null, cover_revision: 0, questions: [
        { actor_id: actor, text, options: ['North', 'South'], default: 'North', reason: null }] } } });
  const moves = [{ root_id: message_id, words: 'Rangers reopened the footbridge.' }];
  if (!fresh) await commit({ method: 'agent_pulse', sender: agent, topic_id,
    args: { headline: 'The west trail is open and the footbridge is ready for inspection.', moves } });
  if (!fresh) await commit({ method: 'agent_outcome_pulse', sender: agent, args: { headline: 'The ridge has reopened.', moves } });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const widths = engine === 'webkit' ? [1440, 390] : [390, 1440];
  for (const width of widths) for (const look of ['paper', 'black']) {
    const key = [engine, width, look].join('-'), phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 1000 },
      isMobile: phone, hasTouch: phone, colorScheme: look === 'black' ? 'dark' : 'light' });
    const result = { key, version: browser.version(), faults: [], steps: [], refused: [] };
    results.push(result);
    page.on('pageerror', error => result.faults.push(error.message));
    page.setDefaultTimeout(8000);
    await page.addInitScript(value => {
      if (location.protocol === 'about:') return;
      localStorage.setItem('theseus-look', value);
      window.motion = [];
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (frames, timing) {
        if (this.matches('.wheelhouse')) window.motion.push(timing.duration);
        return animate.call(this, frames, timing);
      };
    }, look);
    let fail = false;
    await page.route('**/api/view*', async route => {
      const { name } = route.request().postDataJSON();
      if (!fail || !['topic_pulse', 'outcome_pulse'].includes(name)) return route.continue();
      // Return an unconfirmed pulse without disrupting the rest of the page.
      result.refused.push(name);
      await route.fulfill({ json: {} });
    });
    const press = el => phone ? el.tap() : el.click();
    const shot = suffix => page.screenshot({ path: join(out, key + '-' + suffix + '.png') });
    const settle = () => page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations === 1).map(a => a.finished.catch(() => {})));
    });
    const caught = page.locator('#messages .one-dossier-caught-up');
    const open = async id => {
      await page.goto(origin + '/?topic=' + id);
      await page.locator('body[data-ready=true]').waitFor();
      result.assets = await verifyPencilBuild(page, build);
      const dismiss = page.getByRole('button', { name: 'Close For you', exact: true });
      if (await dismiss.isVisible()) await press(dismiss);
    };
    const prefs = () => page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.endsWith('-depth')).sort());
    try {
      revision = await setOrder(true, revision);
      await open(topic_id);
      const close = page.locator('#messages [data-center-dossier]:visible button[data-center-put-away]');
      const landing = page.locator('#messages .wheelhouse');
      await close.or(landing).first().waitFor();
      if (await close.isVisible()) await press(close);
      await landing.locator(fresh ? '.wh-first' : '.wh-headline').waitFor();
      await settle();
      await shot('landing-light');
      if (before) {
        assert.equal(await landing.locator('.wh-depth').count(), 0);
        continue;
      }
      const host = await caught.elementHandle();
      const exercise = async (scope, card, rich) => {
        const depth = card.locator('button.wh-depth');
        const check = async () => {
          await card.locator('.wh-depth[aria-expanded="' + rich + '"]').waitFor();
          await settle();
          assert.equal(await card.count(), 1);
          if (scope === 'landing') {
            assert.ok(await host.evaluate(el => el.isConnected && el.nextElementSibling?.matches('.wheelhouse')));
            const actions = card.locator('.wh-wait .wh-actions');
            assert.equal(await actions.count(), 1);
            for (const selector of ['[data-option="North"]', '[data-option="South"]', '.ask-choice-other:not(.ask-snooze)', '.ask-snooze'])
              assert.ok(await actions.locator(selector).isVisible(), selector);
            if (fresh) {
              await card.locator(rich ? '.wh-empty' : '.wh-first').waitFor();
            } else if (rich) {
              await caught.locator('button').first().waitFor();
              for (const part of ['.wh-step', '.wh-move', '.wh-people']) await card.locator(part).first().waitFor();
            }
          } else if (scope === 'feed') assert.equal(await card.locator('.wh-waits').count(), 1);
          if (rich) {
            assert.equal(await card.getAttribute('aria-label'), 'Wheelhouse');
            assert.equal(await card.locator('.wh-mark, .wh-title').count(), 0);
          }
          const box = await depth.boundingBox();
          assert.ok(box.height >= (phone ? 44 : rich ? 36 : 28) && box.x >= 0 && box.x + box.width <= width);
          assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
          result.steps.push({ scope, rich, box, prefs: await prefs(), scroll: await page.evaluate(() => ({
            y: scrollY, max: document.documentElement.scrollHeight - innerHeight,
          })) });
        };
        await check();
        for (const retry of [false, false, true, true]) {
          const old = await card.elementHandle(), saved = await prefs(), prior = await depth.boundingBox();
          await page.evaluate(() => { window.motion = []; });
          fail = retry;
          if (!phone && retry) await depth.press('Enter');
          else await press(depth);
          if (retry) {
            const summary = scope === 'conversation' ? 'outcome summary' : 'topic summary';
            const target = rich ? summary : 'full Wheelhouse';
            await card.getByRole('button', { name: "Couldn't load the " + target + " · Retry" }).waitFor();
            await settle();
            assert.ok(await old.evaluate(el => el.isConnected));
            assert.ok(await depth.evaluate((el, parent) => document.activeElement === el && el.closest(parent) !== null,
              rich ? '.wh-top' : fresh ? '.wh-first' : '.wh-byline'));
            assert.deepEqual(await prefs(), saved);
            assert.equal(await page.locator('.toast-tray :visible').count(), 0);
            await check();
            await shot(scope + '-retry-' + (rich ? 'fold' : 'expand'));
            fail = false;
            await press(depth);
          }
          rich = !rich;
          await check();
          assert.ok(await depth.evaluate(el => document.activeElement === el));
          assert.ok(await page.evaluate(ms => window.motion.includes(ms), rich ? 300 : 260));
          if (!retry && scope === 'landing') {
            const next = await depth.boundingBox();
            const x = prior.x + prior.width / 2, y = prior.y + prior.height / 2;
            assert.ok(await depth.evaluate((el, { x, y }) => el === document.elementFromPoint(x, y), { x, y }),
              JSON.stringify({ prior, next }));
          }
          if (!retry) await shot(scope + (rich ? '-rich' : '-light-return'));
        }
      };
      await exercise('landing', landing, false);
      await press(landing.locator('.wh-depth'));
      await landing.locator('.wh-top').waitFor();
      await settle();
      // A new visit can also fail before any card exists. Retrying it
      // must leave the same caught-up controls in place and load rich.
      fail = true;
      await open(topic_id);
      const retry = page.getByRole('button', { name: 'Try loading the topic summary again' });
      await close.or(retry).first().waitFor();
      if (await close.isVisible()) await press(close);
      await retry.waitFor();
      await settle();
      await shot('initial-retry');
      const fallback = await caught.elementHandle();
      fail = false;
      if (phone) await press(retry);
      else await retry.press('Enter');
      await landing.locator('.wh-top').waitFor();
      await settle();
      assert.ok(await fallback.evaluate(el => el.isConnected && el.nextElementSibling?.matches('.wheelhouse')));
      assert.ok(await landing.locator('.wh-depth').evaluate(el => document.activeElement === el));
      await landing.locator('.wh-waits').scrollIntoViewIfNeeded();
      await settle();
      await shot('landing-actions');
      if (!fresh) {
        await page.goto('about:blank');
        revision = await setOrder(false, revision);
        const feed = page.locator('#feed-wheelhouse .wheelhouse');
        await open(topic_id);
        await exercise('feed', feed, true);
        await open(conversation.topic_id);
        await exercise('conversation', feed, true);
      }
      // The scenes share one question. Answer it last, by touch in WebKit and mouse in Chromium.
      if (width === widths.at(-1) && look === 'black') {
        await page.goto('about:blank');
        revision = await setOrder(true, revision);
        await open(topic_id);
        await close.or(landing).first().waitFor();
        if (await close.isVisible()) await press(close);
        await landing.locator('.wh-top').waitFor();
        const choice = page.waitForResponse(r => r.url().includes('/api/command') && r.request().postDataJSON().kind === 'message.choose');
        await press(landing.locator('button[data-option="North"]'));
        const receipt = await (await choice).json();
        assert.equal(receipt.status, 'committed');
        assert.ok(receipt.result.choice.reply_id);
        result.answer = receipt.result.choice.reply_id;
        await landing.locator('.wh-waits').waitFor({ state: 'detached' });
        await landing.locator('.wh-top').waitFor();
      }
      assert.deepEqual(result.faults, []);
      console.log('PASS', key);
    } catch (error) {
      await shot('failure');
      console.log(key, result.faults, result.steps.at(-1), result.refused);
      throw error;
    } finally {
      await page.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'report.json'), JSON.stringify(results, null, 2) + '\n');
  assert.equal((await exit).code, 0, errors());
}
