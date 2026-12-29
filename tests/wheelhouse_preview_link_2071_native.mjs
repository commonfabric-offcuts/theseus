// Run from the checkout with OUTPUT and chromium or webkit.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const build = pencilBuild(['press-hold.mjs', 'wheelhouse.mjs', 'stack-look.css', 'wheelhouse.css', 'ask-preview.mjs']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);

async function check(out, opening) {
  const long = opening !== 'short', hasNotice = opening === 'long';
  await mkdir(out, { recursive: true });
  const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--opaque-people-637']);
  const { control, exit, errors } = fixtureControl(fixture);
  const results = [], failures = [];
  let browser;
  try {
    const { origin, actor, agent } = await control({ method: 'ready' });
    const commit = async args => {
      const result = await control({ operation_id: crypto.randomUUID(), ...args });
      assert.equal(result.status, 'committed', JSON.stringify(result));
      return result.result;
    };
    await control({ method: 'coordinator', coordinator: agent, operation_id: crypto.randomUUID() });
    const topic = 'harbor', map = 'https://example.test/map', workspace = origin + '/?workspace=w1';
    const [seed] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Harbor access', participants: [agent] }] });
    assert.equal(seed.status, 'committed');
    const root = seed.result.message_id;
    const text = 'Use [the map](' + map + ') for the visitor guide?';
    const early = 'https://example.test/early';
    const notice = hasNotice ? '[Notice](' + early + ') ' : '';
    const prefix = long ? notice + 'The harbor trail is closed until Friday. '.repeat(8) + '[late note](https://example.test/late). ' : '@reader, ';
    const { message_id: id } = await commit({ method: 'agent_message', topic_id: topic, sender: agent,
      body: prefix + text.replace(' for', '\nfor') + '\n\nKeep the route details.', read: true, whole_topic: true,
      post_args: { intent: 'ask', addressees: [actor], reply_to: root, reply_without_quote: 'The whole plan.',
        ask_wait: { root_id: root, cover_revision: 0, questions: [
          { actor_id: actor, text, options: ['Use it', 'Not yet'], default: 'Use it', reason: null },
        ] } } });
    await commit({ method: 'agent_outcome_pulse', sender: agent, revision: 0,
      args: { headline: 'Plan the harbor visit.', moves: [] } });

    browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    for (const width of [1280, 390]) {
      const phone = width === 390;
      const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 960 },
        isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
      context.setDefaultTimeout(6500);
      context.on('weberror', error => failures.push(error.error().message));
      await context.route(early, route => route.fulfill({ contentType: 'text/plain', body: 'Notice' }));
      await context.route(map, route => route.fulfill({ contentType: 'text/plain', body: 'Harbor map' }));
      const press = target => phone ? target.tap() : target.click();
      try {
        // A fresh page prevents a previous press from leaving the map
        // focused and masking the movement between pointerdown and mouseup.
        for (const attempt of [1, 2]) {
          const page = await context.newPage();
          await page.goto(workspace);
          await page.locator('body[data-ready=true]').waitFor();
          const row = page.locator('#outcome-wheelhouse .wh-wait[data-ask="' + id + '"]');
          await row.locator('button[data-option="Use it"]').waitFor();
          const close = page.getByRole('button', { name: 'Close For you', exact: true });
          if (await close.isVisible()) await press(close);
          await page.evaluate(() => document.fonts.ready);
          await verifyPencilBuild(page, build);
          await row.evaluate(node => node.scrollIntoView({ block: 'center' }));
          const link = row.locator('a.for-you-link[href="' + map + '"]:visible');
          const dossier = row.locator('a.wh-ask').filter({ hasText: 'Open dossier' });
          assert.equal(await link.getAttribute('href'), map);
          const excerpt = row.locator('.ask-excerpt');
          const reads = [];
          page.on('request', request => {
            if (request.url() === origin + '/api/view') {
              const { name, args } = request.postDataJSON();
              if (['topic_opening', 'topic_messages', 'dossier_cover_revisions', 'source'].includes(name))
                reads.push({ name, args });
            }
          });
          const shot = name => page.screenshot({ path: join(out, [width, attempt, name].join('-') + '.png') });
          const resting = await excerpt.boundingBox();
          if (long) {
            const first = excerpt.locator('a[href="' + early + '"]');
            const late = excerpt.locator('a[href="https://example.test/late"]');
            assert.ok((await late.boundingBox()).y >= resting.y + resting.height);
            await shot('rest');
            if (hasNotice) {
              // Hold a mouse press even at phone width to inspect the frame
              // between down and up. The map below also gets a native tap.
              const box = await first.boundingBox();
              await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
              await page.mouse.down();
              await shot('held');
              assert.deepEqual(await first.boundingBox(), box);
              assert.deepEqual(await excerpt.boundingBox(), resting);
              const [note] = await Promise.all([context.waitForEvent('page'), page.mouse.up()]);
              await note.waitForURL(early);
              await note.close();
              await page.mouse.move(0, 0);
            }
            // Tab beyond line three, then press the map without blurring
            // the late link first. Refolding must wait for release.
            await row.evaluate(el => { el.tabIndex = -1; el.focus({ preventScroll: true }); });
            const tab = engine === 'webkit' ? 'Alt+Tab' : 'Tab';
            if (hasNotice) {
              await page.keyboard.press(tab);
              assert.ok(await first.evaluate(el => el === document.activeElement));
            }
            await page.keyboard.press(tab);
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
            assert.ok(await late.evaluate(el => {
              const host = el.closest('.ask-excerpt'), bounds = host.getBoundingClientRect(), rect = el.getBoundingClientRect();
              return el === document.activeElement && rect.top >= bounds.top && rect.bottom <= bounds.bottom + 1 &&
                host.scrollTop === 0 && host.scrollHeight <= host.clientHeight + 1;
            }));
          } else assert.equal((await excerpt.innerText()).trim(), '@reader,');
          await shot('before');
          // Observe the native targets, without cancelling or synthesizing events.
          await page.evaluate(() => {
            window.presses = [];
            for (const type of ['pointerdown', 'pointerup', 'click']) document.addEventListener(type, event => {
              window.presses.push({ type, href: event.target.closest('a')?.href, x: event.clientX, y: event.clientY });
            }, true);
          });
          const result = { width, attempt, opening };
          results.push(result);
          try {
            if (long && !phone) {
              const box = await link.boundingBox();
              await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
              await page.mouse.down();
              await shot('map-held');
              assert.deepEqual(await link.boundingBox(), box);
            }
            const [resource] = await Promise.all([context.waitForEvent('page'),
              long && !phone ? page.mouse.up() : press(link)]);
            await resource.waitForURL(map);
            assert.equal(await resource.locator('body').innerText(), 'Harbor map');
            await resource.close();
          } finally {
            result.presses = await page.evaluate(() => window.presses);
            result.linkReads = reads.splice(0);
            await shot('after');
          }
          assert.equal(page.url(), workspace);
          assert.deepEqual(result.presses.map(p => p.type), ['pointerdown', 'pointerup', 'click']);
          assert.deepEqual(result.presses.map(p => p.href), [map, map, map]);
          assert.deepEqual(result.linkReads, []);
          if (long) {
            assert.equal(await excerpt.evaluate(el => el.scrollTop), 0);
            assert.equal((await excerpt.boundingBox()).height, resting.height);
          }
          await press(dossier);
          await page.locator('#messages .message-card[data-id="' + id + '"]:focus.waiting-landing').waitFor();
          assert.equal(new URL(page.url()).searchParams.get('topic'), topic);
          assert.equal(context.pages().length, 1);
          await shot('dossier');
          result.dossierReads = reads;
          assert.deepEqual(reads.filter(read => read.name === 'topic_opening').map(read => read.args.message_id), [id]);
          assert.deepEqual(reads.filter(({ name, args }) => name === 'dossier_cover_revisions' || name === 'source' ||
            (name === 'topic_messages' && args.dossier_id === root && args.cursor != null)), []);
          await page.close();
        }
      } finally { await context.close(); }
    }
    assert.deepEqual(failures, []);
  } finally {
    await browser?.close();
    fixture.stdin.end();
    await writeFile(join(out, 'results.json'), JSON.stringify({ engine, build, results, failures }, null, 2));
    assert.equal((await exit).code, 0, errors());
  }
}

await check(out, 'short');
await check(join(out, 'long'), 'long');
// No earlier link to reveal the excerpt before Tab reaches the hidden one.
await check(join(out, 'direct'), 'direct');
