import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine] = process.argv.slice(2);
const playwright = await import(pathToFileURL(join(process.env.AIM_PLAYWRIGHT_CORE, 'index.mjs')));
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = {
  head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  engine, runs: [],
};
const surfaces = ['#rail', '.rail-resize', '#things', '#open-dossiers-count', '#open-dossiers-popup',
  '.for-you-window', '#for-you-sheet', '#phone-for-you'];
const titlesInSurfaces = surfaces.flatMap(selector => [selector + '[title]', selector + ' [title]']).join(', ');
const failures = [];
let browser;
try {
  const { origin, agent, actor } = await control({ method: 'ready' });
  const fileName = 'Site notes.txt';
  const file = await control({ method: 'agent_message', source: 'topic', sender: agent, member: true, topic_id: 't1',
    operation_id: '1246-file', body: 'A file in the right rail.',
    divergence_reason: 'A separate dossier for the Files fixture.',
    attachments: [{ name: fileName, text: 'Site notes.' }] });
  assert.equal(file.status, 'committed', JSON.stringify(file));
  const ask = await control({ method: 'agent_message', topic_id: 't1', sender: agent, operation_id: '1246-choice',
    whole_topic: true, body: 'Which plan should we use? [Site notes](https://example.com/site-notes)',
    post_args: { intent: 'ask', go_ahead: false, addressees: [actor],
      ask_wait: { root_id: null, cover_revision: 0, questions: [{
        actor_id: actor, text: 'Which plan should we use?', options: ['Use the first plan', 'Use the second plan'],
        default: 'Use the first plan', reason: 'The first plan is already drafted.',
      }] }, divergence_reason: 'A separate question for the For you fixture.' } });
  assert.equal(ask.status, 'committed', JSON.stringify(ask));
  await control({ method: 'light_outcome', outcome: 'rail-light-1246', title: 'Rail light check',
    topic: { id: 'rail-light-topic-1246', title: 'Rail light topic' } });
  const seats = new Map();
  for (const width of [1440, 390]) {
    seats.set(width, await control({ method: 'mention_seat_1246', operation_id: `1246-seat-${width}`,
      name: `Rail Mention ${width}` }));
  }
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [1440, 390]) {
    const phone = width === 390;
    const page = await browser.newPage({
      viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(9000);
    const run = { width, checks: [], pageErrors: [] };
    report.runs.push(run);
    page.on('pageerror', error => run.pageErrors.push(error.message));
    const left = page.locator('#rail'), right = page.locator('#things');
    const press = locator => phone ? locator.tap() : locator.click();
    const openLeft = async () => {
      if (phone && !await left.evaluate(element => element.classList.contains('open'))) await press(page.locator('#rail-open'));
    };
    const openRight = async () => {
      if (phone && await page.locator('html').getAttribute('data-things-open') === null) {
        await press(page.locator('#things-open'));
      }
    };
    const check = async (name, shown) => {
      const titles = await page.locator(titlesInSurfaces).evaluateAll(nodes => nodes.map(node => ({
        node: node.localName, classes: node.getAttribute('class'), title: node.getAttribute('title'),
      })));
      const snapshot = (await Promise.all(shown.map(rail => rail.ariaSnapshot()))).join('\n');
      const unnamed = snapshot.split('\n').filter(line => /^\s*- (?:button|link|treeitem)(?:\s*\[[^\]]+\])*\s*:?\s*$/.test(line));
      run.checks.push({ name, titles, snapshot, unnamed });
      if (titles.length) failures.push(`${width} ${name}: ${titles.length} title attributes`);
      if (unnamed.length) failures.push(`${width} ${name}: ${unnamed.length} unnamed controls`);
      assert.match(snapshot, /- ['"]?(button|link|treeitem) "[^"]+"/, `${name}: surfaces expose named controls`);
      return snapshot;
    };
    try {
      // The creation page lists outcomes in the left rail, including their colored light.
      await page.goto(origin + '/?new=outcome&intent=1246');
      await openLeft();
      const railOutcome = left.locator('#workspaces a[data-workspace-id="rail-light-1246"]');
      const light = railOutcome.locator('.outcome-light');
      await light.waitFor();
      await check('creation page left rail', [left]);
      if (!phone) {
        await light.hover();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        run.lightPeekVisible = await page.locator('#light-tip').isVisible();
        if (run.lightPeekVisible) failures.push(`${width}: a rail light opened LightPeek`);
      }

      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      const forYou = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
      const bar = phone ? page.locator('#phone-for-you') : forYou.locator('.floating-window-title');
      await bar.waitFor();
      await check('For you closed', [bar]);
      for (let repeat = 0; repeat < 2; repeat++) {
        await press(bar);
        const choices = forYou.getByRole('group', { name: /Which plan should we use/ });
        const first = choices.getByRole('button', { name: /Use the first plan/ });
        const second = choices.getByRole('button', { name: 'Use the second plan', exact: true });
        await first.waitFor();
        const snapshot = await check('For you choices open', [forYou]);
        assert.match(snapshot, /Use the first plan.*default/i);
        assert.match(snapshot, /Use the second plan/);
        await first.focus();
        await first.press('ArrowRight');
        await second.and(page.locator(':focus')).waitFor();
        const other = choices.getByRole('button', { name: 'Reply…', exact: true });
        await press(other);
        const composer = forYou.locator('.card-reply-composer');
        await composer.waitFor();
        await check('For you reply open', [forYou]);
        const taller = composer.getByRole('button', { name: 'Double reply height', exact: true });
        if (await taller.isVisible()) {
          await press(taller);
          await composer.getByRole('button', { name: 'Restore reply height', exact: true }).waitFor();
          await check('For you reply resized', [forYou]);
        }
        const reply = composer.getByRole('textbox', { name: 'Reply', exact: true });
        const seat = seats.get(width);
        await reply.pressSequentially(`@${seat.agent_id}`);
        const mentions = composer.getByRole('listbox', { name: 'People to mention' });
        const option = mentions.getByRole('option').and(page.locator(`[data-actor-id="${seat.agent_id}"]`));
        await option.waitFor();
        if (repeat === 0) {
          assert.equal(await option.getAttribute('data-seat-ended'), null);
          const retired = await control({ method: 'mention_seat_end_1246', operation_id: `1246-end-${width}`,
            seat_request_id: seat.id });
          assert.equal(retired.state, 'ended');
        }
        await option.and(page.locator('[data-seat-ended]')).waitFor();
        const label = repeat === 0 ? 'For you open mention refreshed after seat ends' : 'For you opened mention for ended seat';
        await check(label, [forYou]);
        assert.equal(await option.getAttribute('aria-description'), 'Seat ended');
        await reply.press('Escape');
        await mentions.waitFor({ state: 'hidden' });
        await reply.fill('');
        await reply.press('Escape');
        await composer.waitFor({ state: 'hidden' });
        await press(phone ? forYou.locator('.for-you-sheet-close') : bar);
      }
      await openLeft();
      const outcome = left.locator('.ol-outcome[data-workspace-id="w1"]');
      const name = outcome.locator(':scope > .ol-row > .ol-name');
      const disclosure = outcome.locator(':scope > .ol-row > .ol-disclosure');
      await name.waitFor();
      await check('loaded', phone ? [left] : [left, right]);
      if (await disclosure.getAttribute('aria-expanded') === 'true') await press(disclosure);
      await press(disclosure);
      assert.equal(await disclosure.getAttribute('aria-expanded'), 'true');
      await check('outcome expanded', [left]);
      if (phone) await page.keyboard.press('Escape');
      await openRight();
      const dock = right.locator('details[data-key="dossiers"]');
      const dockButton = dock.getByRole('button', { name: 'Open Dock', exact: true });
      if (await dock.getAttribute('open') === null) await press(dockButton);
      assert.notEqual(await dock.getAttribute('open'), null);
      const files = right.locator('details[data-key="images"]');
      await files.locator('summary').waitFor();
      if (await files.getAttribute('open') === null) await press(files.locator('summary .things-disclosure'));
      await files.locator('[data-rail-file]').waitFor();
      assert.match(await check('Dock and Files open', [right]), /(?:treeitem|link) "Site notes\.txt"/);
      if (phone) await press(page.locator('#things-close'));
      const dockCount = page.locator('#open-dossiers-count');
      const dockPopup = page.locator('#open-dossiers-popup');
      if (await dockCount.isVisible()) {
        await press(dockCount);
        await dockPopup.waitFor();
        await check('Dock popup open', [dockPopup]);
        await page.keyboard.press('Escape');
        await dockPopup.waitFor({ state: 'hidden' });
      }
      await press(page.getByRole('tab', { name: 'Agents', exact: true }));
      const agentRow = page.locator(`[data-team-actor="${agent}"] button[data-team-action="agent"]`);
      await press(agentRow);
      await page.locator(`[data-agent-view="${agent}"]`).waitFor();
      await openRight();
      await check('agent row opened', (await right.isVisible()) ? [right] : [left]);

      assert.deepEqual(run.pageErrors, []);
    } catch (error) {
      run.error = error.message;
      run.railsAtFailure = await page.evaluate(() => [...document.querySelectorAll(
        '#rail, #things, #things details, #things [data-rail-file], #for-you-sheet, .for-you-window'
      )].map(element => [element.id || element.getAttribute('class'), element.getAttribute('open'),
        element.getAttribute('role'), element.getAttribute('aria-label'), element.hidden]));
      throw error;
    } finally {
      await page.close();
    }
  }
  assert.deepEqual(failures, []);
} finally {
  if (failures.length) report.failures = failures;
  await browser?.close();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
