import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fixtureControl } from './fixture_control.mjs';

const [evidence] = process.argv.slice(2);
assert.ok(evidence, 'Provide an evidence directory.');
await mkdir(evidence, { recursive: true });
const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  async function seed(topic, deep) {
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'The beds and the fence' }] });
    async function post(key, body, parent) {
      const receipt = await control({ method: 'agent_message', operation_id: topic + '-' + key,
        topic_id: topic, sender: parent ? agent : 'person', join: key === 'sibling', body,
        whole_topic: true, read: true,
        ...(parent && { post_args: { reply_to: parent, reply_without_quote: 'Independent disclosure fixture reply.',
          intent: 'tell', addressees: [actor] } }) });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result.message_id;
    }
    const root = await post('root', 'A plan for the spring beds');
    const sibling = await post('sibling', 'Set the pots on the west bench.', root);
    if (deep) for (let n = 0; n < 34; n++) await post('older-' + n, 'Earlier note ' + n, root);
    const target = await post('target', 'The tomatoes go in the south bed, by the fence.', root);
    let latest = await post('latest', 'Bring the spade after lunch.', root);
    if (deep) for (let n = 0; n < 13; n++) latest = await post('newer-' + n, 'Newer note ' + n, root);
    if (deep) for (let n = 0; n < 35; n++) await post('other-' + n, 'Separate note ' + n);
    const receipt = await control({ method: 'stack_act', sender: actor, kind: 'stack.level', message_id: root,
      operation_id: topic + '-close', args: { level: 'folded' } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return { root, sibling, target, latest };
  }
  for (const [width, engine] of [[1280, chromium], [390, webkit]]) {
    const phone = width === 390;
    const browser = await engine.launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
    try {
      for (const route of ['message link', 'card jump', 'unread badge', 'old card jump', 'old Reader return']) {
        const deep = route.startsWith('old ');
        const opensReader = route === 'message link' || route === 'old Reader return';
        const topic = 'jump802-' + width + '-' + route.replaceAll(' ', '-').toLowerCase();
        const { root, sibling, target, latest } = await seed(topic, deep);
        let page;
        try {
          const levelWrites = [], pageErrors = [];
          const captureError = error => pageErrors.push(error.message);
          let section, toggle;
          const navigate = async url => {
            // A fresh document discards the previous visit's peek. Check
            // errors on that visit before disposing of its subscriptions.
            if (page) {
              assert.deepEqual(pageErrors, []);
              page.off('pageerror', captureError);
              await page.close();
            }
            page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone });
            page.setDefaultTimeout(10000);
            page.on('pageerror', captureError);
            page.on('request', request => {
              if (new URL(request.url()).pathname !== '/api/command') return;
              const command = request.postDataJSON();
              if (command?.kind === 'stack.level') levelWrites.push(command);
            });
            section = page.locator('#messages .reply-stack[data-stack="' + root + '"]');
            toggle = section.locator(':scope > .stack-toggle');
            await page.goto(url);
          };
          const base = origin + '/?topic=' + topic;
          const member = id => section.locator('.message-card[data-id="' + id + '"]');
          const press = locator => phone ? locator.tap() : locator.click();
          const visibleMembers = () => section.locator('.message-card[data-id]:visible')
            .evaluateAll(cards => cards.map(card => card.dataset.id));
          await navigate(base);
          if (deep) {
            await page.locator('#messages .message-card').first().waitFor({ state: 'attached' });
            assert.equal(await section.count(), 0, 'the earlier dossier root is outside the feed window');
          } else {
            await toggle.waitFor();
            assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
          }
          assert.equal(await member(sibling).isVisible(), false);
          assert.equal(await member(target).isVisible(), false);
          const initialMembers = await visibleMembers();

          if (route === 'unread badge') {
            const mark = await control({ method: 'mark', operation_id: topic + '-unread', message_ids: [target], marked: true });
            assert.equal(mark.find(row => row.message_id === target)?.marked, true, JSON.stringify(mark));
            await navigate(origin + '/?topic=t1');
            await page.locator('body[data-ready=true]').waitFor();
            if (phone) await press(page.locator('#rail-open'));
            const disclosure = page.locator('#outline .ol-disclosure[aria-controls="ol-topics-w1"]');
            await disclosure.waitFor({ state: 'visible' });
            if (await disclosure.getAttribute('aria-expanded') === 'false') await press(disclosure);
            await press(page.locator('#outline a.nav-item[data-topic-id="' + topic + '"] .unread-count'));
          } else {
            await navigate(base + '&message=' + target + (opensReader ? '' : '&land=only'));
          }
          if (opensReader) {
            const reader = page.locator('#reader[open]');
            await reader.waitFor();
            await press(page.locator('#reader-parent'));
            await reader.waitFor({ state: 'hidden' });
          }
          await member(target).waitFor();
          assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
          assert.equal(await member(sibling).isVisible(), false);
          const others = (await visibleMembers()).filter(id => id !== target);
          if (deep) assert.ok(others.every(id => id === root || id === latest),
            'only the ordinary closed-dossier rows accompany the target');
          else assert.deepEqual(others, initialMembers);
          assert.deepEqual(levelWrites, []);
          await page.screenshot({ path: evidence + '/' + topic + '.png' });

          if (!phone && route === 'card jump') {
            const folded = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
              response.request().postDataJSON()?.kind === 'message.fold');
            await member(target).press('x');
            assert.equal((await (await folded).json()).status, 'committed');
            await member(target).and(page.locator('[data-folded=true]')).waitFor();
            assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
          }
          if (!deep) {
            // A fresh topic visit has no navigation peek.
            await navigate(base);
            await toggle.waitFor();
            assert.equal(await member(target).isVisible(), false);
            assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
            assert.deepEqual(levelWrites, []);
            await navigate(base + '&message=' + target + '&land=only');
            await member(target).waitFor();
            assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
          }
          // Explicit disclosure still opens the whole dossier and writes one
          // choice. A deep landing must also leave its older pages reachable.
          const settled = page.waitForResponse(response =>
            new URL(response.url()).pathname === '/api/command' && response.request().postDataJSON()?.kind === 'stack.level');
          await press(toggle);
          assert.equal((await (await settled).json()).status, 'committed');
          assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
          if (deep) {
            const countMembers = () => section.locator('.message-card[data-id]').count();
            const earlier = section.getByRole('button', { name: /earlier replies/i }).first();
            const more = section.getByRole('button', { name: 'Load earlier replies', exact: true });
            for (let pageNumber = 0; pageNumber < 5 && !await member(sibling).count(); pageNumber++) {
              const before = await countMembers();
              await press(await more.isVisible() ? more : earlier);
              await page.waitForFunction(({ root, before }) =>
                document.querySelector('#messages .reply-stack[data-stack="' + root + '"]')
                  ?.querySelectorAll('.message-card[data-id]').length > before, { root, before });
            }
            await member(sibling).waitFor({ state: 'attached' });
          } else {
            if (!await member(sibling).isVisible()) {
              await press(section.getByRole('button', { name: /earlier replies/i }).first());
            }
            await member(sibling).waitFor();
          }
          await member(target).waitFor();
          assert.deepEqual(levelWrites.map(({ args, target }) => [args.level, target.message_id]), [['open', root]]);
          assert.deepEqual(pageErrors, []);
          console.log(JSON.stringify({ width, route, result: 'passed' }));
        } catch (error) {
          await page?.screenshot({ path: evidence + '/' + topic + '-failure.png' }).catch(() => {});
          throw error;
        } finally { await page?.close(); }
      }
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
  assert.equal(errors(), '');
}
