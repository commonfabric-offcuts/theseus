import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const build = pencilBuild(['wheelhouse.mjs', 'wheelhouse-map.mjs', 'wheelhouse.css', 'team-page.css', 'app.mjs']);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const order = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
    kind: 'dossier_order.set', target: {}, args: { enabled: true },
    expected: { order_revision: 0, authority: { authority_id, authority_epoch } } });
  assert.equal(order.status, 'committed');
  const target = 'The trail map reaches every ranger before the morning briefing.';
  for (const [kind, args] of [['target.propose', { text: target + '\nCheck again on Friday.' }],
    ['check.define', { check: { check_id: 'map', name: 'Map delivery', kind: 'pass', source: 'reported', position: 1, group_name: 'Checks' } }]]) {
    const receipt = await control({ method: 'targets', kind, args, operation_id: crypto.randomUUID() });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  }
  await control({ method: 'targets', kind: 'release', operation_id: 'trail-release', record: {
    release: 127, commit: 'a'.repeat(40), items: [], source: 'backfill',
    deployed_at: new Date(Date.now() - 7 * 3600000).toISOString().replace(/\.\d{3}Z$/, '+00:00') } });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390, topic = `trail-${look}-${width}`;
    const [seed] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Trail plans', participants: [agent] }] });
    assert.equal(seed.status, 'committed');

    const commit = async args => {
      const receipt = await control({ operation_id: crypto.randomUUID(), ...args });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const posts = [];
    for (const body of ['Camping permits', 'Road closures', 'First aid', 'Base camp', 'Signage',
      'Fire watch', 'Maintenance', 'Volunteer training', 'Trail surveys', 'Bridge repairs', 'Ranger schedule']) {
      const post = await commit({ method: 'agent_message', sender: 'person', topic_id: topic, whole_topic: true,
        at_ms: Date.now() - (90 - posts.length * 6) * 60_000, read: true, body });
      posts.push(post);
    }
    // The topic also has a conversation. Keep the first of our eleven
    // dossiers in the rail as a closed star, outside the open map count.
    const closed = posts[0];
    await commit({ method: 'stack_act', sender: actor, kind: 'message.star', message_id: closed.message_id, args: { starred: true } });
    await commit({ method: 'stack_act', sender: actor, kind: 'stack.aside', message_id: closed.message_id,
      args: { through: closed.seq, clear_new: true } });
    const working = posts.at(-2).message_id;
    const reply = await commit({ method: 'agent_message', sender: agent, topic_id: topic, read: true,
      at_ms: Date.now() - 6 * 60_000, body: 'The new decking arrived.', reply_to: working, reply_without_quote: 'A delivery update.' });
    const status = 'Checking the eastern approach before reopening the footbridge';
    await commit({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id: working,
      args: { nature: 'Tracking', stands: 'Repairing the bridge',
        sections: { how: `| Slot | Work |\n| --- | --- |\n| Now | ${status} |\n| Next | Reopen the trail |` }, waiting: [] } });
    await commit({ method: 'agent_pulse', sender: agent, topic_id: topic, revision: 0, args: {
      headline: 'Trail crews are replacing the footbridge before the weekend.',
      moves: [{ root_id: working, words: 'The new decking arrived.' }] } });
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 1100 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    const errors = [], reads = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/view') reads.push(request.postDataJSON());
    });
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(9000);
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const caught = page.locator('#messages .one-dossier-caught-up'), card = page.locator('#messages .wheelhouse');
    const center = id => page.locator(`#messages [data-center-dossier][data-dossier="${id}"]`);
    const press = button => phone ? button.tap() : button.click();
    const shot = phase => page.screenshot({ path: join(out, `${topic}-${phase}.png`), animations: 'disabled' });

    const grid = card.locator('.wh-map'), tiles = grid.locator('a.wh-tile');
    const tile = id => grid.locator('[data-wh-focus="tile-' + id + '"]');
    const more = grid.locator('.wh-more');
    try {
      await page.goto(origin + '/?topic=' + topic);
      await grid.waitFor();
      await verifyPencilBuild(page, build);
      assert.equal(await tiles.count(), 9);
      assert.match(await card.locator('.wh-byline').textContent(), /11 open dossiers$/);
      assert.equal(await more.textContent(), '+2 in Dossiers');
      // The summary has no asks. Neither the titles nor the statuses
      // should require looking up messages for individual tiles.
      assert.ok(reads.some(read => read.name === 'topic_pulse'));
      assert.deepEqual(reads.filter(read => read.name === 'topic_messages' && read.args.message_ids), []);
      const line = tile(working).locator('.wh-tile-stage');
      assert.equal(await line.textContent(), status);
      assert.equal(await tile(working).locator('.wh-tile-meta').textContent(), '1 · 6 min');
      assert.match(await tile(working).getAttribute('aria-label'), /1 reply · Last activity 6 min ago/);
      assert.match(await tile(posts.at(-1).message_id).locator('.wh-tile-meta').textContent(), /^0 · 30 min$/);
      assert.notEqual(await tile(working).evaluate(el => getComputedStyle(el).boxShadow), 'none');
      await tile(working).focus();
      await commit({ method: 'stack_act', kind: 'stack.name', sender: actor, message_id: working, args: { name: 'Footbridge repair' } });
      await tile(working).getByText('Footbridge repair', { exact: true }).waitFor();
      assert.equal(await tile(working).evaluate(el => el === document.activeElement), true);
      if (phone) await press(tile(working));
      else await tile(working).press('Enter');
      await center(working).waitFor();
      assert.equal(await card.count(), 0);
      await press(center(working).locator('button[data-center-put-away]'));
      await grid.waitFor();

      // Read marks from another device at the next Dossiers refill.
      const mark = async marked => {
        await control({ method: 'mark', operation_id: crypto.randomUUID(), message_ids: [reply.message_id], marked });
        await commit({ method: 'stack_act', kind: 'stack.name', sender: actor, message_id: posts.at(-1).message_id,
          args: { name: marked ? 'Ranger shifts' : 'Patrol schedule' } });
      };
      await mark(true);
      await tile(working).locator('.wh-tile-dot').waitFor();
      assert.equal(await tile(working).locator('.wh-tile-meta').textContent(), '1 · 6 min');
      assert.match(await tile(working).getAttribute('aria-label'), /1 unread/);
      const text = 'Which trail should reopen first?';
      const question = await commit({ method: 'agent_message', sender: agent, topic_id: topic, body: text,
        whole_topic: true, read: false, post_args: { intent: 'ask', addressees: [actor],
          divergence_reason: 'Separate trail decision.', ask_wait: { root_id: null, cover_revision: 0,
            questions: [{ actor_id: actor, text, options: ['North', 'South'], default: 'North', reason: null }] } } });
      await press(caught.locator('[data-dossier-arrival]'));
      await center(question.message_id).waitFor();
      await press(center(question.message_id).locator('button[data-center-put-away]'));
      const waiting = tile(question.message_id);
      await waiting.locator('.wh-tile-waits').waitFor();
      assert.equal(await waiting.locator('.wh-tile-waits').textContent(), '1 ?');
      assert.equal(await more.textContent(), '+3 in Dossiers');
      assert.equal(await tiles.count(), 9);
      assert.equal(await grid.locator('[data-size=large]').count(), 1);
      // Live refills replace the map. Read the mounted tiles together so
      // WebKit never measures an old element after it has been detached.
      const layout = await page.evaluate(({ working, waiting }) => {
        const one = (root, selector) => {
          const matches = root.querySelectorAll(selector);
          if (matches.length !== 1) throw new Error(`Expected one ${selector}, found ${matches.length}`);
          return matches[0];
        };
        const map = one(document, '#messages .wheelhouse .wh-map');
        const find = id => one(map, '[data-wh-focus="tile-' + id + '"]');
        const work = find(working), ask = find(waiting);
        const stage = one(work, '.wh-tile-stage'), style = getComputedStyle(stage);
        return {
          work: getComputedStyle(work).backgroundColor, ask: getComputedStyle(ask).backgroundColor,
          columns: getComputedStyle(map).gridTemplateColumns.split(' ').length,
          fits: [map, map.closest('.wheelhouse')].every(box => box.scrollWidth <= box.clientWidth + 1),
          stage: { size: style.fontSize, clamp: style.webkitLineClamp,
            lines: Math.round(stage.getBoundingClientRect().height / parseFloat(style.lineHeight)) },
          question: getComputedStyle(one(ask, '.wh-tile-stage')).whiteSpace,
        };
      }, { working, waiting: question.message_id });
      assert.notEqual(layout.ask, layout.work);
      if (look === 'black') assert.equal(layout.work, 'rgb(11, 11, 11)');
      assert.equal(layout.columns, phone ? 4 : 6);
      assert.ok(layout.fits);
      assert.deepEqual(layout.stage, { size: '12px', clamp: '2', lines: 2 });
      assert.equal(layout.question, 'nowrap');
      // Sticky positioning takes effect before the pin observer runs. Sample
      // in the scroll task itself, even if the next screenshot catches up.
      const pinned = page.locator('.topic-header-bar[data-phone][data-pinned]');
      if (phone) {
        // Let the return from the question dossier finish before scrolling.
        await page.evaluate(async () => {
          window.scrollTo({ top: 0, behavior: 'instant' });
          for (let i = 0; i < 5; ++i) await new Promise(requestAnimationFrame);
        });
        await pinned.waitFor({ state: 'detached' });
      }
      const firstFrame = await card.evaluate(el => {
        el.scrollIntoView({ block: 'end' });
        const bar = document.querySelector('.topic-header-bar[data-phone]');
        return bar && getComputedStyle(bar).backgroundColor;
      });
      await shot('map');
      if (phone) {
        assert.match(firstFrame, /^rgb\(/, 'the sticky phone bar is opaque on the first map frame');
        await pinned.waitFor();
        assert.match(await pinned.evaluate(el => getComputedStyle(el).backgroundColor), /^rgb\(/, 'the settled bar stays opaque');
        await shot('pinned');
        const wait = card.locator('.wh-wait');
        await wait.evaluate(el => el.scrollIntoView({ block: 'start' }));
        const header = await pinned.boundingBox();
        assert.ok(Math.abs(header.y) <= 1, 'phone bar stays at the top');
        const prompt = await wait.locator('.wh-question').boundingBox();
        assert.ok(prompt.y >= header.y + header.height, 'question clears the pinned bar');
        const answers = wait.locator('.wh-actions').getByRole('button');
        assert.equal(await answers.count(), 3);
        for (const button of await answers.all()) {
          const box = await button.boundingBox();
          assert.ok(box.y >= header.y + header.height && box.y + box.height <= page.viewportSize().height);
          await button.tap({ trial: true });
        }
        assert.ok((await grid.boundingBox()).y < page.viewportSize().height, 'map in view with the answers');
        await shot('answers');
      }
      await mark(false);
      await tile(working).locator('.wh-tile-dot').waitFor({ state: 'detached' });
      assert.equal(await tile(working).locator('.wh-tile-meta').textContent(), '1 · 6 min');
      assert.doesNotMatch(await tile(working).getAttribute('aria-label'), /unread/);
      assert.doesNotMatch(await grid.innerText(), /\b0 unread\b/);
      await press(more);
      await page.locator('#open-dossiers-popup[open]').waitFor();
      await commit({ method: 'stack_act', kind: 'stack.name', sender: actor, message_id: working, args: { name: 'East footbridge' } });
      await tile(working).getByText('East footbridge', { exact: true }).waitFor();
      await page.keyboard.press('Escape');
      await page.locator('#open-dossiers-popup[open]').waitFor({ state: 'hidden' });
      assert.equal(await more.evaluate(el => el === document.activeElement), true);
      await press(waiting);
      await center(question.message_id).waitFor();
      assert.deepEqual(errors, []);
      console.log(topic, 'passed');
    } catch (error) {
      await shot('failed');
      console.error(topic, await caught.allTextContents(), await card.allTextContents(), errors);
      throw error;
    } finally { await page.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
