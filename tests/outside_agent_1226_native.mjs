// Isolated outside credentials, real Core receipts and Chromium/WebKit surfaces.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_BROWSER ?? 'chromium';
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
const filter = new RegExp(process.argv[3] ?? '');
await mkdir(output, { recursive: true });
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
let browser;
const evidence = [];

async function contrast(locator) {
  return locator.evaluate(element => {
    const style = getComputedStyle(element);
    const luminance = color => {
      const rgb = color.match(/[\d.]+/g).slice(0, 3).map(channel => Number(channel) / 255);
      return rgb.map(value => value <= 0.04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
        .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
    };
    const channels = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => a - b);
    return (channels[1] + .05) / (channels[0] + .05);
  });
}

try {
  browser = await playwright[engine].launch({
    headless: true,
    ...(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {}),
  });
  let serial = 0;
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) for (const appearance of ['light', 'dark']) {
    const key = `${width}-${look}-${appearance}`;
    if (!filter.test(key)) continue;
    serial += 1;
    const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/outside_agent_1226.py']);
    const { control, exit } = fixtureControl(fixture);
    const errors = [];
    const outcome = { key, errors };
    evidence.push(outcome);
    let context, page;
    try {
      const facts = await control({ method: 'ready' });
      const invited = await control({ method: 'outside_invite', serial });
      const agent = invited.id, name = `Gideon agent ${serial}`;
      context = await browser.newContext({ viewport: { width, height: 844 }, colorScheme: appearance,
      hasTouch: width === 390, isMobile: width === 390 });
      await context.addInitScript(look => {
        localStorage.setItem('theseus-look', look);
        document.hasFocus = () => false;
        window.testNotifications = [];
        window.Notification = class {
          static permission = 'granted';
          constructor(title, details) { window.testNotifications.push({ title, details }); }
        };
      }, look);
      const openPage = async () => {
        const page = await context.newPage();
        page.setDefaultTimeout(8000);
        page.on('pageerror', error => errors.push(error.message));
        return page;
      };
      page = await openPage();
      const press = locator => width === 390 ? locator.tap() : locator.click();
      await page.goto(facts.origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      const warning = page.locator('#outside-topic-warning');
      const card = page.locator('.outside-agent-card');
      const cutOff = card.getByRole('button', { name: 'Cut off now', exact: true });
      const people = page.locator('.person-pill button.pill-name').filter({ hasText: name, visible: true });
      await page.locator('.person-pill button.pill-name').filter({ hasText: name }).first().waitFor({ state: 'attached' });
      await warning.getByText('Gideon’s agent reads this topic.', { exact: true }).waitFor();
      assert.equal(await warning.getByRole('button').count(), 1);
      const more = page.locator('.topic-header-more').filter({ visible: true });
      await people.or(more).first().waitFor();
      if (!await people.count()) await press(more.first());
      await people.first().locator('.outside-tag').waitFor();
      await press(people.first());
      await card.getByText('Waiting for Gideon’s agent', { exact: true }).waitFor();
      await card.getByText('Read here, and nothing else', { exact: true }).waitFor();
      await card.getByText('You', { exact: true }).waitFor();
      if (look === 'black') {
        assert.equal(await card.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(23, 22, 18)');
        assert.equal(await warning.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(36, 25, 9)');
      }
      const bounds = await cutOff.boundingBox();
      assert.ok(bounds.height >= 44 && bounds.y >= 0 && bounds.y + bounds.height <= 844, JSON.stringify(bounds));
      outcome.contrast = await Promise.all([card.locator('.outside-tag'), warning, card, cutOff].map(contrast));
      assert.ok(outcome.contrast.every(value => value >= 4.5), JSON.stringify(outcome.contrast));
      await page.screenshot({ path: join(output, key + '-waiting.png') });
      await page.keyboard.press('Escape');
      await card.waitFor({ state: 'hidden' });
      if (await page.locator('#topic-header-more-people').isVisible()) await page.keyboard.press('Escape');
      await warning.waitFor();
      page.removeAllListeners('pageerror');
      await page.close();
      await control({ method: 'outside_connect', agent_id: agent });
      const body = `Can you review the fixture photos ${serial}?`;
      const question = await control({ method: 'outside_ask', agent_id: agent, operation_id: 'outside-1226-ask-' + serial, body });
      const id = question.message_id;
      page = await openPage();
      await page.goto(facts.origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(question.cover_wait?.outside, true, 'the cover carries provenance independently of the directory');
      assert.equal(question.cover_wait.outside_owner, 'Gideon’s');
      assert.equal(question.notification?.message?.outside, true, 'Core supplies provenance before the delivery is read');
      outcome.notification = await page.evaluate(async ({ notification, name }) => {
        const { Attention } = await import('/attention.mjs');
        const attention = new Attention({ nameOf: () => name });
        attention.notify(notification);
        return window.testNotifications.at(-1);
      }, { notification: question.notification, name });
      assert.ok(outcome.notification.title.includes(name) && outcome.notification.title.includes('OUTSIDE · Gideon’s agent'));
      assert.equal(outcome.notification.details.body, body);
      const message = page.locator(`.message-card[data-id="${id}"]`);
      const activeWarning = page.locator('#outside-topic-warning');
      const activeCard = page.locator('.outside-agent-card');
      await message.locator('.message-author .outside-tag').waitFor({ state: 'attached' });
      const dossier = page.locator(`#messages .reply-stack[data-stack="${id}"]`);
      // A live repaint can replace the badge between a locator wait and a
      // later measurement. Sample one attached heading in a single page turn.
      await page.waitForFunction(messageId => {
        const author = document.querySelector(`#messages .reply-stack[data-stack="${CSS.escape(messageId)}"] .stack-who`);
        const tag = author?.querySelector('.outside-tag');
        if (!tag?.getClientRects().length) return false;
        const mark = tag.getBoundingClientRect(), line = author.getBoundingClientRect();
        return line.left <= mark.left && mark.right <= line.right + 1;
      }, id);
      await dossier.locator('.dossier-cover .cover-wait-byline .outside-tag').waitFor();
      outcome.coverAndHeading = true;
      assert.equal(await message.evaluate(node => [...node.classList].some(name => name.startsWith('agent-'))), false);

      const dock = page.locator(`.open-dossier-row[data-open-dossier="${id}"] .outside-tag`);
      await page.locator('#open-dossiers-count').waitFor({ state: 'attached' });
      if (!await dock.first().isVisible()) await press(page.locator('#open-dossiers-count'));
      await dock.filter({ visible: true }).first().waitFor();
      outcome.dock = true;
      await page.keyboard.press('Escape');
      const forYou = width === 390 ? page.locator('#phone-for-you') : page.locator('.topic-header-wait').filter({ visible: true }).first();
      const forYouRow = page.locator(`.for-you-list-row[data-dossier="${id}"] .outside-tag`).filter({ visible: true }).first();
      if (!await forYouRow.isVisible()) await press(forYou);
      await forYouRow.waitFor();
      outcome.forYou = true;
      const closeForYou = page.getByRole('button', { name: 'Close For you', exact: true }).filter({ visible: true }).first();
      if (await closeForYou.isVisible()) await press(closeForYou);
      await press(page.locator('#new-message'));
      const field = page.locator('#inline-writing-body');
      await field.waitFor();
      await page.locator('.outside-writing-hint:visible').getByText('Gideon’s agent can read this').waitFor();
      await press(page.locator('#inline-who-chip'));
      const naming = page.locator('#inline-recipient-open');
      if (await naming.isVisible()) await press(naming);
      await page.locator('#inline-recipient-chips button').filter({ hasText: name }).locator('.outside-tag').waitFor();
      const namesDone = page.locator('#inline-recipient-done');
      if (await namesDone.isVisible()) await press(namesDone);
      const whoDone = page.locator('#inline-who-done');
      if (await whoDone.isVisible()) await press(whoDone);
      await field.pressSequentially('@gideon');
      await page.getByRole('listbox', { name: 'People to mention' }).getByRole('option').locator('.outside-tag').waitFor();
      await page.keyboard.press('Escape');
      await field.fill('');
      await page.keyboard.press('Escape');
      await press(activeWarning.getByRole('button', { name: 'Manage' }));
      await activeCard.locator('dd time').waitFor();
      await press(activeCard.getByRole('button', { name: 'Cut off now', exact: true }));
      await activeCard.getByText(/Cut off at .+\. Letting it back in needs a new key\./).waitFor();
      assert.equal(await activeCard.getByRole('button').count(), 0);
      await activeWarning.waitFor({ state: 'hidden' });
      const status = await control({ method: 'outside_status', agent_id: agent });
      assert.equal(status.key_valid, false);
      assert.ok(Number.isSafeInteger(status.revoked_at));
      await message.locator('.message-author .outside-tag').waitFor({ state: 'attached' });
      await page.screenshot({ path: join(output, key + '-cut-off.png') });
      page = await openPage();
      await page.goto(facts.origin + '/?topic=t1&message=' + id);
      const readerName = page.locator('#reader[open] .outside-reader-author');
      await readerName.locator('.outside-tag').waitFor();
      await press(readerName);
      await page.locator('.outside-agent-card').getByText(/Cut off at .+\. Letting it back in needs a new key\./).waitFor();
      assert.deepEqual(errors, []);
      outcome.passed = true;
    } catch (error) {
      outcome.failure = error.message;
      if (page && !page.isClosed()) {
        outcome.notifications = await page.evaluate(() => window.testNotifications).catch(() => null);
        await page.screenshot({ path: join(output, key + '-failed.png') }).catch(() => {});
      }
    } finally {
      try { await context?.close(); }
      finally {
        fixture.stdin.end();
        outcome.fixture = await exit;
      }
    }
  }
  assert.ok(evidence.length && evidence.every(item => item.passed && item.fixture.code === 0),
    evidence.filter(item => !item.passed).map(item => `${item.key}: ${item.failure}`).join('\n'));
} finally {
  try { await browser?.close(); }
  finally { await writeFile(join(output, 'results.json'), JSON.stringify({ head, engine, evidence }, null, 2)); }
}
