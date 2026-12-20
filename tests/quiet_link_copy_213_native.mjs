import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const browsers = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), cases: [] };
const workspace = 'copy-links-outcome', topic = 'copy-links-topic', notebook = 'copy-links-notebook';

let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  await control({ method: 'light_outcome', outcome: workspace, title: 'Garden notes', topic: { id: topic, title: 'What to plant' } });
  const first = await control({ method: 'agent_message', operation_id: '213-dossier', topic_id: topic,
    sender: 'person', whole_topic: true, body: 'Plant quince along the south wall.' });
  assert.equal(first.status, 'committed');
  const root = first.result.message_id;
  const child = await control({ method: 'agent_message', operation_id: '213-message', topic_id: topic,
    sender: agent, join: true, reply_to: root, reply_without_quote: 'Fixture reply for link copying.',
    body: 'Leave a path beside the quince.' });
  assert.equal(child.status, 'committed');
  const message = child.result.message_id;
  const star = await control({ method: 'stack_act', kind: 'message.star', operation_id: '213-star',
    sender: actor, message_id: root, args: { starred: true } });
  assert.equal(star.status, 'committed');
  assert.equal((await control({ method: 'agent_page', operation_id: '213-page', item_id: notebook, topic_id: topic,
    title: 'Garden calendar', body: 'Plant in late winter.' })).status, 'committed');
  const source = await control({ method: 'agent_view', actor, name: 'memory_current', args: { item_id: notebook } });
  const revision = source.source_ref.revision;
  const url = query => origin + '/?' + query;
  const outcomeLink = url('workspace=' + workspace), topicLink = url('topic=' + topic);
  const messageLink = id => topicLink + '&message=' + id;
  const pageLink = topicLink + '&page=' + notebook, revisionLink = pageLink + '&revision=' + revision;
  browser = await browsers[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const phone = width === 390, key = width + '-' + colorScheme, checks = [];
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme,
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    try {
      let page;
      const faults = [];
      await context.addInitScript(() => {
        window.linkCopies = [];
        Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async link => {
          window.linkCopies.push(link);
          if (window.refuseLinkCopy) throw new DOMException('Clipboard refused', 'NotAllowedError');
        } });
      });
      const press = locator => phone ? locator.tap() : locator.click();
      const open = async link => {
        page = await context.newPage();
        page.setDefaultTimeout(7000);
        page.on('pageerror', error => faults.push(error.message));
        await page.goto(link);
        await page.locator('body[data-ready=true]').waitFor();
      };
      const menuItem = (label = 'Copy Link') => page.getByRole('menuitem', { name: new RegExp('^' + label + '$', 'i') });
      const banner = () => page.locator('.notice:visible').filter({ hasText: /^Link copied\./ });
      const copy = async (name, link, label, opener) => {
        const count = await page.evaluate(() => window.linkCopies.length);
        await press(menuItem(label));
        await page.waitForFunction(n => window.linkCopies.length === n, count + 1);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
        const host = opener ? '#reader' : 'body';
        await page.locator(host + ' > .toast-tray > .copy-toast').last().filter({ hasText: /^Link copied$/ }).waitFor();
        if (opener) {
          await opener.waitFor();
          assert.equal((await opener.textContent()).trim(), '⋯');
        }
        assert.equal(await page.evaluate(() => window.linkCopies.at(-1)), link);
        assert.equal(await banner().count(), 0, name + ' must not display a success banner');
        checks.push({ name, link, toastHost: host });
      };

      await open(outcomeLink);
      const outcomeMenu = page.getByRole('button', { name: 'More for this outcome' });
      await press(outcomeMenu);
      await copy('outcome', outcomeLink);
      await page.screenshot({ path: join(output, key + '-outcome-copy.png') });
      await page.evaluate(() => { window.refuseLinkCopy = true; });
      await press(outcomeMenu);
      await press(menuItem());
      const refusal = await page.locator('#app-status:visible').evaluate(node =>
        [...node.childNodes].find(child => child.nodeType === Node.TEXT_NODE)?.textContent);
      assert.equal(refusal, 'The link could not be copied here. Select it to copy it: ' + outcomeLink);
      checks.push({ name: 'clipboard refusal', link: outcomeLink, refusal });
      await page.evaluate(() => { window.refuseLinkCopy = false; });
      await press(outcomeMenu);
      await copy('outcome retry', outcomeLink);
      assert.equal(await page.locator('#app-status').isVisible(), false, 'successful outcome retry clears its refusal');

      await open(topicLink);
      if (phone) await press(page.locator('#rail-open'));
      const rail = page.locator(`#outline .ol-outcome[data-workspace-id="${workspace}"]`);
      const disclosure = rail.locator('.ol-disclosure');
      await disclosure.waitFor();
      if (await disclosure.getAttribute('aria-expanded') === 'false') await press(disclosure);
      const railLinks = [
        ['outcome rail', '.ol-name', outcomeLink],
        ['topic rail', `a[data-topic-id="${topic}"]`, topicLink],
        ['dossier rail', `.ol-dossier[data-dossier-id="${root}"]`, messageLink(root)],
      ];
      const openRailMenu = async selector => {
        const row = rail.locator(selector);
        await row.waitFor();
        await row.focus();
        await page.keyboard.press('Shift+F10');
      };
      for (const [name, selector, link] of railLinks) {
        await openRailMenu(selector);
        await copy(name, link);
      }
      const railRefusal = page.locator('#outline .notice:visible').filter({ hasText: /The link could not be copied here/ });
      await page.evaluate(() => { window.refuseLinkCopy = true; });
      await openRailMenu('.ol-name');
      await press(menuItem());
      await railRefusal.waitFor();
      const refused = await railRefusal.textContent();
      assert.ok(refused.endsWith(outcomeLink));
      await page.evaluate(() => { window.refuseLinkCopy = false; });
      await openRailMenu(railLinks[1][1]);
      await copy('other URL leaves the refusal', topicLink);
      assert.equal(await railRefusal.textContent(), refused);
      await openRailMenu('.ol-name');
      await copy('Outline retry', outcomeLink);
      assert.equal(await railRefusal.count(), 0, 'successful Outline retry clears its refusal');

      const readerMenu = () => page.locator('#reader-menu');
      await open(messageLink(message));
      await press(readerMenu());
      await copy('message', messageLink(message), 'Copy Link', readerMenu());
      await page.screenshot({ path: join(output, key + '-reader-copy.png') });
      await open(revisionLink);
      await press(readerMenu());
      await copy('Notebook page', pageLink, 'Copy Link', readerMenu());
      const revisionChoice = 'Copy Link to Revision ' + revision;
      await page.evaluate(() => { window.refuseLinkCopy = true; });
      await press(readerMenu());
      await press(menuItem(revisionChoice));
      const recovery = page.locator('#reader[open] #reader-notice');
      await recovery.waitFor();
      assert.ok((await recovery.innerText()).endsWith(revisionLink));
      assert.equal(await page.locator('#app-status').isVisible(), false);
      await page.locator('#reader > .toast-tray > .copy-toast[data-tone=trouble]').waitFor();
      await page.evaluate(() => { window.refuseLinkCopy = false; });
      await press(readerMenu());
      await copy('Notebook revision', revisionLink, revisionChoice, readerMenu());
      assert.equal(await recovery.isVisible(), false);
      assert.deepEqual(faults, []);
      report.cases.push({ width, colorScheme, checks });
      console.log('PASS', engine, key);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixtureExit = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(output, 'quiet-link-checks.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.equal(report.cases.length, 4);
assert.deepEqual(report.fixtureExit, { code: 0, signal: null });
assert.equal(report.fixtureErrors, '');
