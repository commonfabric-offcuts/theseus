import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine, mode] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const cases = {};
let browser, serial = 0;
async function commit(request) {
  const receipt = await control({ operation_id: 'phone-rail-' + ++serial, ...request });
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
}

function measure(outcome) {
  const box = selector => {
    const node = outcome.querySelector(selector);
    if (!node && selector === '.ol-waiting') return { height: 0 }; // No cycle control on desktop.
    const { left, right, top, width, height } = node.getBoundingClientRect();
    return { left, right, top, width, height, size: getComputedStyle(node).fontSize };
  };
  const rail = outcome.closest('#rail');
  return {
    layout: getComputedStyle(document.querySelector('.workspace-layout')).gridTemplateColumns,
    overflow: rail.scrollWidth - rail.clientWidth,
    row: box('.ol-row'), name: box('.ol-name'), title: box('.ol-title'), chevron: box('.ol-disclosure'),
    balloon: box('.ol-conversation-control'), folder: box('.ol-new-folder'), pencil: box('.ol-new-topic'),
    waiting: box('.ol-waiting'), status: box('.standing'), folderName: box('.ol-folder-name'),
    topic: box('a[data-topic-id="hike"]'), star: box('.ol-dossier[data-dossier-id]'),
    text: box('a[data-topic-id="hike"] .topic-rail-title'), unread: box('a[data-topic-id="hike"] .unread-count'),
    question: box('a[data-topic-id="hike"] .topic-state.mine'),
    other: box('a[data-topic-id="bus"] .topic-state:not(.mine)'),
    halo: getComputedStyle(outcome.querySelector('.ol-name .outcome-light')).boxShadow,
  };
}

try {
  const { actor, agent, origin, instance_id, token } = await control({ method: 'ready' });
  const titles = ['Backcountry hiking and camping along the Pacific Crest Trail', 'Food and water',
    'Campsites', 'Permits', 'Gear', 'Travel plans', 'Trail maps', 'Weather', 'Photos', 'Trip notes'];
  for (const receipt of await control({ method: 'navigation_workspaces', workspaces: titles.map((title, i) =>
    ({ id: 'trails-' + i, title, team: [agent], coordinator: agent })) })) assert.equal(receipt.status, 'committed');
  const workspace_id = 'trails-0';
  for (const receipt of await control({ method: 'navigation_topics', topics: [
    { id: 'hike', title: 'Plan the first hike and arrange transportation to the trailhead' },
    { id: 'bus', title: 'Shuttle schedule' }, { id: 'filed', title: 'Packing list' }, { id: 'today', title: 'This week' },
  ].map(topic => ({ ...topic, workspace_id, participants: [agent] })) })) assert.equal(receipt.status, 'committed');
  await commit({ method: 'topic_state', topic_id: 'bus', args: { state: 'waiting', waiting_on: [agent] } });
  await commit({ method: 'folder', kind: 'folder.create', target: { workspace_id },
    args: { name: 'Seasonal plans', topic_ids: ['filed'] } });
  const { message_id } = await commit({ method: 'agent_message', topic_id: 'hike', sender: agent,
    whole_topic: true, body: 'Which route?', post_args: { divergence_reason: 'Different route choice.',
      addressees: [actor], intent: 'ask', ask_wait: { root_id: null, cover_revision: 0, questions: [
        { actor_id: actor, text: 'Which route?', options: ['North', 'South'], default: 'North', reason: null },
      ] } } });
  const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
  const { authority: { authority_id, authority_epoch } } = await (await fetch(origin + '/api/bootstrap', { headers })).json();
  const star = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
    v: 1, instance_id, operation_id: 'star-route', kind: 'message.star', target: { message_id },
    args: { starred: true }, expected: { authority: { authority_id, authority_epoch }, star_revision: 0 },
  }) })).json();
  assert.equal(star.status, 'committed', JSON.stringify(star));

  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, touch] of [[1440, false], [760, false], [1280, true], [320, true], [390, true]]) {
    for (const look of width === 390 ? ['black', 'paper'] : ['black']) {
      for (const spacing of ['compact', 'roomy', 'regular']) {
        const key = [width, look, spacing].join('-');
        const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: touch,
          isMobile: touch, colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
        let page;
        try {
          await context.addInitScript(({ look, spacing }) => {
            localStorage.setItem('theseus-look', look);
            localStorage.setItem('theseus-rail-spacing', spacing);
          }, { look, spacing });
          page = await context.newPage();
          page.setDefaultTimeout(7000);
          const failures = [];
          page.on('pageerror', error => failures.push(error.message));
          const press = locator => touch ? locator.tap() : locator.click();
          await page.goto(origin + '/?topic=today');
          await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
          const rail = page.locator('#rail');
          if (width <= 760) assert.equal(await rail.evaluate(node => node.getBoundingClientRect().height), 0, key);
          const opener = page.locator('#rail-open');
          if (await opener.isVisible() && await opener.getAttribute('aria-expanded') === 'false') await press(opener);
          const outcome = page.locator('#outline .ol-outcome[data-workspace-id="trails-0"]');
          const disclosure = outcome.locator('.ol-disclosure').first();
          await disclosure.waitFor();
          if (await disclosure.getAttribute('aria-expanded') === 'false') await press(disclosure);
          await outcome.locator('a[data-topic-id="hike"] .topic-state.mine').waitFor();
          await outcome.locator('a[data-topic-id="hike"] .unread-count').waitFor();
          await outcome.locator('.ol-dossier[data-dossier-id]').first().waitFor();
          await outcome.locator('.ol-name .outcome-light[data-light=waiting]').waitFor();
          await page.evaluate(async () => {
            await document.fonts.ready;
            document.querySelector('#rail').scrollTop = 0;
          });
          const g = cases[key] = await outcome.evaluate(measure);
          assert.equal(await page.locator('html').getAttribute('data-look'), look);
          assert.ok(await page.locator('#outline .ol-outcome').count() >= titles.length);
          assert.ok(await page.locator('#outline-only-waiting').isVisible());
          if (touch) assert.ok((await rail.locator('.person-account.rail-tile').boundingBox()).height >= 44, key + ' monogram');
          if (width === 390) await page.screenshot({ path: join(output, key + '.png') });
          if (mode !== '--control' && (touch || width <= 760) && spacing !== 'roomy') {
            assert.equal(g.row.height, 44, key);
            for (const field of ['name', 'chevron', 'balloon', 'folderName', 'topic', 'star']) {
              assert.ok(g[field].height >= 44, key + ' ' + field);
            }
            assert.equal(g.chevron.width, 28);
            for (const button of [g.folder, g.pencil]) {
              assert.equal(button.width, 40);
              assert.equal(button.height, 36);
              assert.equal(button.top, g.row.top + 4);
            }
            assert.ok(g.title.width > 0 && g.title.right <= g.balloon.left && g.balloon.right <= g.folder.left);
            assert.ok(g.folder.right <= g.pencil.left && g.pencil.right <= g.row.right);
            assert.ok(g.text.width > 0 && g.text.right <= g.unread.left && g.unread.right <= g.question.left);
            assert.equal(g.other.size, '0px', 'only the ellipsis is visible for a wait on someone else');
            assert.equal(g.other.height, g.other.width);
            assert.equal(g.overflow, 0);
            assert.equal(g.status.height + g.waiting.height, 0);
            assert.notEqual(g.halo, 'none');
          }
          if (width <= 760 && spacing === 'roomy') assert.ok(g.row.height >= 88);
          if (width === 390) {
            await press(disclosure);
            await outcome.locator('.ol-row .ol-new-topic').waitFor({ state: 'hidden' });
            assert.ok((await disclosure.boundingBox()).height >= 44);
            if (look === 'black') await page.screenshot({ path: join(output, key + '-closed.png') });
            await press(disclosure);
            await outcome.locator('.ol-row .ol-new-topic').waitFor();
          }
          // New folder immediately creates a folder, even if the rename is cancelled.
          // Exercise both controls twice after the last capture so all cases share the same data.
          if (key === '390-paper-regular') for (const button of ['.ol-new-topic', '.ol-new-folder']) {
            for (let n = 0; n < 2; n++) {
              await press(outcome.locator('.ol-row > ' + button));
              const input = outcome.locator('input:visible').first();
              await input.waitFor();
              assert.ok((await input.boundingBox()).height >= 44);
              await input.press('Escape');
              await input.waitFor({ state: 'hidden' });
            }
          }
          assert.deepEqual(failures, []);
        } catch (error) {
          await page?.screenshot({ path: join(output, key + '-failure.png') }).catch(() => {});
          throw error;
        } finally {
          await context.close();
        }
      }
    }
  }
  if (mode !== '--control') for (const [key, g] of Object.entries(cases)) {
    const spacing = key.split('-').at(-1);
    if (spacing === 'roomy') continue;
    const desktop = cases['1440-black-' + spacing];
    for (const field of ['title', 'topic', 'folderName', 'star']) assert.equal(g[field].size, desktop[field].size, key + ' ' + field);
  }
  console.log(engine, Object.keys(cases).length, 'cases passed');
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(output, 'geometry.json'), JSON.stringify(cases, null, 2));
  assert.equal((await exit).code, 0, errors());
}
