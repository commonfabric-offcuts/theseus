import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
const engine = process.env.AIM_ENGINE;
const toolset = process.env.AIM_PLAYWRIGHT_CORE;
const { [engine]: browserType } = await import(pathToFileURL(toolset.endsWith('.mjs') ? toolset : join(toolset, 'index.mjs')));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const failures = [];
const report = { engine, widths: [] };
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  await control({ method: 'wiki_photos', action: 'setup' });
  await control({ method: 'light_outcome', outcome: 'no-peek-1251', title: 'Outcomes preview check',
    topic: { id: 'no-peek-topic-1251', title: 'Topic for Outcomes preview check' } });
  const ask = await control({ method: 'agent_message', topic_id: 't1', sender: agent, member: true, whole_topic: true, operation_id: '1251-choice',
    body: 'Can you pick an order?\n\n```text\nWrite the first draft\n```',
    post_args: { intent: 'ask', go_ahead: false, addressees: [actor],
      ask_wait: { root_id: null, cover_revision: 0, questions: [{
        actor_id: actor, text: 'Can you pick an order?', options: ['First draft', 'Outline first'], default: 'First draft', reason: 'The draft has a starting point.',
      }] }, divergence_reason: 'A question for the tooltip test.' } });
  assert.equal(ask.status, 'committed', JSON.stringify(ask));
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();

  for (const width of [1440, 390]) {
    const phone = width < 760;
    const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone,
      reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    const run = { width, checks: [], pageErrors: [] };
    report.widths.push(run);
    page.on('pageerror', error => run.pageErrors.push(error.message));
    const press = node => phone ? node.tap() : node.click();
    const open = async search => {
      await page.goto(origin + '/' + search);
      await page.locator('body[data-ready=true]').waitFor();
    };
    const checked = async name => {
      const titles = await page.locator('[title]').evaluateAll(nodes => nodes.map(node => node.outerHTML.slice(0, 240)));
      const snapshot = await page.locator('body').ariaSnapshot();
      const unnamed = await page.getByRole('button', { name: /^\s*$/ })
        .or(page.getByRole('link', { name: /^\s*$/ }))
        .evaluateAll(nodes => nodes.map(node => node.outerHTML.slice(0, 240)));
      assert.match(snapshot, /- (?:button|link) "[^"]+"/, `${name} exposes named controls`);
      run.checks.push({ name, titles, unnamed, snapshot });
      if (titles.length || unnamed.length) failures.push({ width, name, titles, unnamed });
    };
    const hover = async target => {
      if (phone) return;
      const layers = page.locator('dialog:visible, [role=tooltip]:visible, [role=dialog]:visible, [popover]:popover-open');
      const before = await layers.count();
      await target.hover();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await layers.count(), before, 'moving the pointer leaves the visible panels alone');
    };
    try {
      await open('');
      const outcome = page.locator('a[data-workspace-id="no-peek-1251"]').filter({ visible: true }).first();
      await outcome.waitFor();
      if (phone) {
        const standing = outcome.locator('small.standing');
        await standing.getByText('Worked on', { exact: true }).waitFor();
        assert.match(await standing.textContent(), /^Worked on at \d{1,2}:\d{2} [AP]M$/);
        assert.ok(await standing.evaluate(node => {
          const box = node.getBoundingClientRect();
          return box.width > 0 && box.height > 0 && box.left >= 0 && box.right <= innerWidth;
        }), 'the status words are visible within the phone viewport');
      }
      await hover(outcome.locator('.outcome-light'));
      await checked('Outcomes');

      await open('?topic=t1');
      await page.locator('#messages').getByText('Can you pick an order?', { exact: true }).first().waitFor();
      await checked('Topic feed');
      const forYou = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
      const forYouOpen = phone ? page.locator('#phone-for-you') : forYou.locator('.floating-window-title');
      const choices = forYou.getByText('Can you pick an order?', { exact: true }).first();
      if (!await choices.isVisible()) await press(forYouOpen);
      await choices.waitFor();
      await checked('For you');
      await press(phone ? forYou.locator('.for-you-sheet-close') : forYouOpen);

      if (await page.locator('#things-open').isVisible()) await press(page.locator('#things-open'));
      await press(page.locator('#new-message'));
      const pencil = page.locator('#new-message-sheet[open]');
      await pencil.waitFor();
      await checked('New message sheet');
      await press(pencil.locator('#new-message-close'));

      await press(page.getByRole('tab', { name: /^Knowledge/ }));
      await page.getByRole('button', { name: 'Photo Field Guide', exact: true }).waitFor();
      await checked('Knowledge');
      await press(page.getByRole('button', { name: 'Photo Field Guide', exact: true }));
      const wiki = page.locator('.wiki-page-frame');
      const westPier = wiki.locator('.wiki-contents-row').filter({ has: page.getByText('West Pier', { exact: true }) });
      const westPierURL = await westPier.getAttribute('href');
      await open(westPierURL);
      const hero = wiki.getByRole('button', { name: 'Open photo of West Pier', exact: true });
      await hero.waitFor();
      await hover(hero);
      await checked('Wiki page');
      await press(hero);
      const reader = page.locator('#reader[open]');
      await reader.getByText('Notes from the pier.').waitFor();
      await checked('Reader');
      await press(reader.getByRole('button', { name: 'Close reader', exact: true }));
      await press(wiki.getByRole('tab', { name: 'Photos', exact: true }));
      const photo = wiki.getByRole('button', { name: 'Low tide at the west pier from Files', exact: true });
      await hover(photo);
      await press(photo);
      const fact = page.getByRole('dialog', { name: 'Fact card' });
      await fact.getByText('The tide exposed the new pier footings', { exact: true }).waitFor();
      await checked('Wiki source card');

      await open('?topic=t1');
      await press(page.getByRole('tab', { name: 'Agents', exact: true }));
      const agentRow = page.locator(`[data-team-actor="${agent}"] button[data-team-action="agent"]`);
      await agentRow.waitFor();
      await checked('Agents');
      await hover(agentRow);
      await press(agentRow);
      await page.locator(`[data-agent-view="${agent}"]`).waitFor();
      await checked('Agent page');

      await open('?cards=fixture-notebook');
      await page.locator('#deck-page').waitFor();
      await checked('Notebook');

      assert.deepEqual(run.pageErrors.filter(message =>
        !/\/api\/(?:command|view) due to access control checks\.$/.test(message)), []);
    } catch (error) {
      run.error = error.stack;
      run.lastSnapshot = await page.locator('body').ariaSnapshot();
      run.pageStatus = await page.locator('#app-status').textContent();
      run.teamStatus = await page.locator('#team-page').textContent();
      failures.push({ width, error: error.message });
    } finally {
      await page.close();
    }
  }
  assert.deepEqual(failures, [], 'all surfaces keep accessible names and render without tooltips');
} finally {
  report.failures = failures;
  await writeFile(join(output, engine + '.json'), JSON.stringify(report, null, 2) + '\n');
  await browser?.close();
  fixture.stdin.end();
  await exit;
  if (errors()) process.stderr.write(errors());
}
