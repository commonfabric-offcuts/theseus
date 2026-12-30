import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_BROWSER ?? 'chromium';
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
const filter = new RegExp(process.argv[3] ?? '');
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const results = [];
await mkdir(output, { recursive: true });

async function showRail(page, phone) {
  await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
  if (phone && await page.locator('#rail-open').getAttribute('aria-expanded') === 'false') await page.locator('#rail-open').tap();
}

function balloonGeometry(row) {
  const title = row.querySelector('.ol-title');
  const balloon = row.querySelector('.ol-conversation-control');
  const nameBox = row.querySelector('.ol-name').getBoundingClientRect();
  const box = balloon.getBoundingClientRect();
  return {
    height: box.height,
    width: box.width,
    sameRow: box.top < nameBox.bottom && nameBox.top < box.bottom,
    afterName: box.left >= nameBox.right - 1,
    inside: box.right <= row.getBoundingClientRect().right + 1,
    truncated: title.scrollWidth > title.clientWidth && getComputedStyle(title).textOverflow === 'ellipsis',
  };
}

const browser = await playwright[engine].launch({ headless: true,
  ...(engine === 'chromium' && process.env.AIM_CHROME ? { executablePath: process.env.AIM_CHROME } : {}) });
try {
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) for (const scheme of ['light', 'dark']) {
    const key = `${width}-${look}-${scheme}`;
    if (!filter.test(key)) continue;
    const phone = width === 390;
    const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/outcome_balloon_1239.py']);
    const { control, exit } = fixtureControl(child);
    const context = await browser.newContext({ viewport: { width, height: 890 }, colorScheme: scheme,
      hasTouch: phone, isMobile: phone });
    const summary = { key, errors: [] };
    results.push(summary);
    try {
      const facts = await control({ method: 'ready' });
      await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
      const page = await context.newPage();
      page.setDefaultTimeout(15_000);
      page.on('pageerror', error => summary.errors.push(error.message));
      const outcome = id => page.locator(`.ol-outcome[data-workspace-id="${id}"]`);
      const wide = outcome('wide');
      const row = wide.locator('.ol-row');
      const name = row.locator('.ol-name');
      const balloon = row.locator('.ol-conversation-control');
      const badge = name.locator('.rail-need');
      const expandedBadge = balloon.locator('.ol-conversation-waiting');
      const open = locator => phone ? locator.tap() : locator.click();
      const topicUrl = facts.origin + '/?topic=t1';

      const wideUnread = key === '1440-black-dark';
      await control({ method: 'asks', wideUnread });
      await page.goto(topicUrl);
      await showRail(page, phone);
      await balloon.waitFor();
      assert.equal(await wide.getAttribute('data-open'), null);
      assert.equal(await balloon.getAttribute('title'), null);
      const shortRow = outcome('short').locator('.ol-row');
      const shortUnread = shortRow.locator('.ol-outcome-unread .rail-pip[data-lands=unread]');
      await shortUnread.waitFor();
      assert.match(await shortRow.locator('.ol-outcome-unread .sr-only').textContent(), /^, 12 unread\b/);
      const shortTitle = shortRow.locator('.ol-title');
      assert.equal(await shortTitle.textContent(), 'Theseus Design');
      summary.shortTitleFits = await shortTitle.evaluate(title => title.scrollWidth <= title.clientWidth);
      assert.equal(summary.shortTitleFits, true, 'the short outcome name fits next to the balloon and unread count');
      const creation = wide.locator('.ol-row > :is(.ol-new-folder,.ol-new-topic)');
      if (phone) {
        assert.equal(await creation.filter({ visible: true }).count(), 0);
      } else {
        const [pip, rail] = await Promise.all([shortUnread.boundingBox(), page.locator('#rail').boundingBox()]);
        assert.ok(Math.abs(pip.x - rail.x) <= 8 && pip.width === 4 && pip.height === 8, 'unread dot lines up at the left edge');
      }
      assert.equal(await wide.locator('.ol-topic-foot .ol-conversation-control').count(), 0);

      await balloon.and(page.locator('[aria-label$=", 2 Asks waiting on you"]')).waitFor();
      await badge.waitFor();
      assert.equal(await expandedBadge.isVisible(), false);
      assert.equal(await badge.getAttribute('title'), '2 Asks waiting on you');
      assert.equal(await badge.textContent(), '2 Asks');
      assert.equal(await balloon.getAttribute('aria-label'), `${facts.title}, its page, 2 Asks waiting on you`);
      assert.equal(facts.title.length, 300);
      summary.geometry = await row.evaluate(balloonGeometry);
      assert.ok(summary.geometry.afterName && summary.geometry.sameRow && summary.geometry.inside && summary.geometry.truncated,
        JSON.stringify(summary.geometry));
      if (phone) assert.ok(summary.geometry.height >= 44 && summary.geometry.width >= 44, JSON.stringify(summary.geometry));
      const unread = name.locator('.rail-pip[data-lands=unread]');
      await unread.waitFor();
      if (wideUnread) {
        const words = await name.locator('.ol-outcome-unread .sr-only').textContent();
        assert.ok(Number(/^, (\d+) unread\b/.exec(words)?.[1]) >= 100, words);
        const [badgeBox, penBox] = await Promise.all([badge.boundingBox(), wide.locator('.ol-new-topic').boundingBox()]);
        summary.unreadPencilGap = penBox.x - (badgeBox.x + badgeBox.width);
        assert.ok(summary.unreadPencilGap >= 0, `the outlined count clears the create control by ${summary.unreadPencilGap}px`);
      }
      assert.equal(await unread.evaluate(node => {
        const box = node.getBoundingClientRect();
        return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest('.rail-pip') === node;
      }), true);
      await page.locator('#rail').screenshot({ path: join(output, `${key}-waiting.png`) });

      await name.focus();
      await page.keyboard.press('ArrowDown');
      assert.equal(await balloon.evaluate(el => document.activeElement === el), true);
      await page.keyboard.press('ArrowLeft');
      assert.equal(await name.evaluate(el => document.activeElement === el), true);
      const disclosure = row.locator('.ol-disclosure');
      const toggleState = async expanded => {
        await disclosure.and(page.locator(`[aria-expanded="${expanded}"]`)).waitFor();
        assert.equal(await wide.evaluate(el => el.hasAttribute('data-open')), expanded);
        if (phone) {
          assert.equal(await page.locator('#rail-open').getAttribute('aria-expanded'), 'true');
          assert.equal(await creation.filter({ visible: true }).count(), expanded ? 2 : 0);
        }
      };
      const navigated = async id => {
        await page.waitForURL(url => url.searchParams.get('topic') === id);
        await page.locator('body[data-ready=true]').waitFor();
        if (phone) await page.locator('#rail-open[aria-expanded=false]').waitFor();
        await showRail(page, phone);
      };
      // An unread dot still jumps to a topic. A name press even from
      // that outcome's own ordinary topic must take us to its page.
      await open(unread);
      await navigated('wide-topic');
      await open(name.locator('.ol-title'));
      await navigated(facts.conversation);
      await toggleState(true);
      await wide.locator('a[data-topic-id="wide-topic"] .rail-need').waitFor();
      await expandedBadge.waitFor();
      assert.equal(await expandedBadge.textContent(), 'Ask');
      assert.equal(await expandedBadge.getAttribute('title'), '1 Ask waiting on you');
      assert.equal(await badge.count(), 0);
      summary.openedFromChild = true;

      // Go between outcomes in the same document. Repeated full reloads can
      // interrupt pending rail reads in WebKit and hide state across moves.
      const empty = outcome('empty').locator('.ol-row > .ol-conversation-control');
      const leaveWide = async () => {
        await open(empty);
        await navigated(facts.empty_conversation);
        await name.and(page.locator(':not([aria-current])')).waitFor();
      };
      summary.namePresses = [];
      for (const keyboard of [false, true]) for (const expanded of [false, true]) {
        await leaveWide();
        const before = page.url();
        if ((await disclosure.getAttribute('aria-expanded') === 'true') !== expanded) await open(disclosure);
        await toggleState(expanded);
        assert.equal(page.url(), before);
        assert.equal(await name.getAttribute('title'), null);
        const destination = await name.getAttribute('data-href');
        assert.ok(destination);
        assert.equal(destination, await balloon.getAttribute('data-href'));
        const activate = async () => {
          if (!keyboard) return open(name.locator('.ol-title'));
          // Move the keyboard ring onto the name. A pointer-opened drawer
          // can have DOM focus without a keyboard selection.
          await balloon.focus();
          await page.keyboard.press('ArrowLeft');
          assert.equal(await name.evaluate(el => el === document.activeElement), true);
          await page.keyboard.press('Enter');
        };
        await activate();
        await navigated(facts.conversation);
        await name.and(page.locator('[aria-current=page]')).waitFor();
        await toggleState(true);
        const arrived = page.url();
        if (!summary.namePresses.length) await page.locator('#rail').screenshot({ path: join(output, `${key}-opened.png`) });
        for (const nowOpen of [false, true]) {
          await activate();
          await toggleState(nowOpen);
          assert.equal(page.url(), arrived, 'folding stays on the same outcome page');
        }
        summary.namePresses.push({ keyboard, expanded });
      }
      await leaveWide();
      const beforeChevron = page.url();
      await open(disclosure);
      await toggleState(false);
      assert.equal(page.url(), beforeChevron);
      await badge.waitFor();
      assert.equal(await expandedBadge.isVisible(), false);
      assert.equal(await badge.textContent(), '2 Asks');

      const write = key === '1440-black-dark';
      if (write) {
        await balloon.focus();
        await page.keyboard.press('Meta+Enter');
      } else await open(balloon);
      await page.waitForURL(url => url.searchParams.get('topic') === facts.conversation);
      if (write) {
        await page.locator('#new-message-sheet[open]').waitFor();
        await page.keyboard.press('Escape');
      }
      await showRail(page, phone);
      await balloon.and(page.locator('[aria-current=page]')).waitFor();

      assert.equal(await empty.getAttribute('aria-label'), 'Empty outcome, its page');
      assert.equal(await empty.locator('.ol-conversation-waiting').isVisible(), false);
      await open(empty);
      await page.waitForURL(url => url.searchParams.get('topic') === facts.empty_conversation);
      await showRail(page, phone);

      const old = outcome('legacy').locator('.ol-row > .ol-conversation-control');
      assert.equal(await old.getAttribute('aria-label'), 'Legacy outcome, its page');
      await open(old);
      await page.waitForURL(url => url.searchParams.get('workspace') === 'legacy');
      await page.locator('body[data-ready=true] #outcome-page:visible').waitFor();

      const legacyLink = await context.newPage();
      legacyLink.on('pageerror', error => summary.errors.push(error.message));
      await legacyLink.goto(facts.origin + '/?conversation=legacy');
      await legacyLink.waitForURL(url => url.searchParams.get('workspace') === 'legacy');
      await legacyLink.locator('body[data-ready=true] #outcome-page:visible').waitFor();
      summary.outside = await control({ method: 'outside_isolation' });
      assert.deepEqual(summary.outside, { shared_topic: 't1', workspaces: 'FORBIDDEN',
        workspace_topics: 'FORBIDDEN', conversation: 'FORBIDDEN' });
      assert.deepEqual(summary.errors, []);
      summary.passed = true;
    } catch (error) {
      summary.failure = String(error);
      console.error(`${engine} ${key}`, error);
      summary.passed = false;
    } finally {
      await context.close();
      child.stdin.end();
      summary.fixture = await exit;
    }
  }
} finally {
  await browser.close();
  await writeFile(join(output, 'results.json'), JSON.stringify({ head, engine, results }, null, 2));
}
assert.ok(results.length && results.every(row => row.passed && row.fixture.code === 0));
