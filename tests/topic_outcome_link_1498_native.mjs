// From the checkout to serve, run with OUTPUT chromium|webkit [control].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, mode] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const report = { engine, build: pencilBuild(['topic-header-bar.mjs', 'topic-navigation.mjs', 'topic-dense.css']),
  cases: [], errors: [] };
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return receipt.result;
};
const shortTitle = 'Community garden';
const longTitle = 'Spring projects for the community garden, school orchard and the north river footpath from Laurel Street to the old town hall';
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const [garden] = (await control({ method: 'navigation_workspaces', workspaces: [
    { id: 'garden', title: shortTitle }, { id: 'north', title: longTitle },
  ] })).map(committed);
  const topics = [{ id: 'seeds', workspace_id: 'garden', title: 'Seed exchange' },
    { id: 'maps', workspace_id: 'north', title: 'New walking routes' }];
  (await control({ method: 'navigation_topics', topics })).forEach(committed);
  await control({ method: 'tools_seed' });
  committed(await control({ method: 'pipeline', kind: 'pipeline.configure', operation_id: randomUUID(),
    target: { workspace_id: 'w1' }, args: { enabled: true, ships_in_releases: true } }));
  committed(await control({ method: 'agent_page', operation_id: randomUUID(), item_id: 'garden-plan',
    topic_id: 't1', title: 'Planting notes', body: 'We begin in March.' }));
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390, label = width + '-' + look;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
    context.setDefaultTimeout(8000);
    const info = { label, shared: {}, links: [] };
    report.cases.push(info);
    const visit = async query => {
      const page = await context.newPage();
      page.on('pageerror', e => report.errors.push([label, query, e.message]));
      await page.goto(origin + '/?' + query);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      return page;
    };
    const shot = (page, name) => page.screenshot({ path: join(out, label + '-' + name + '.png'), animations: 'disabled' });
    const land = async (page, id, title) => {
      await page.waitForURL(origin + '/?workspace=' + id);
      await page.locator('body[data-ready=true] #outcome-page').waitFor();
      assert.equal(await page.locator('#topic-title').textContent(), title);
      assert.ok(await page.locator('#workspace-name').isHidden());
    };
    try {
      for (const [id, workspace, title] of [['seeds', 'garden', shortTitle], ['maps', 'north', longTitle]]) {
        const page = await visit('topic=' + id);
        const long = id === 'maps';
        if (!long) await verifyPencilBuild(page, report.build);
        const eyebrow = page.locator('#workspace-name'), link = eyebrow.locator('a');
        await eyebrow.filter({ hasText: title }).waitFor();
        await page.evaluate(() => document.fonts.ready);
        const geometry = await eyebrow.evaluate(node => {
          const link = node.querySelector('a'), el = link ?? node;
          const box = el.getBoundingClientRect(), heading = document.querySelector('#topic-title').getBoundingClientRect();
          const style = getComputedStyle(el), label = link?.querySelector('span') ?? el;
          const row = node.getBoundingClientRect();
          return { x: box.left, right: box.right, h: box.height, gap: heading.top - row.bottom,
            titleTop: heading.top, rowHeight: row.height, lineHeight: parseFloat(getComputedStyle(node).lineHeight),
            clipped: label.scrollWidth > label.clientWidth, overflow: document.documentElement.scrollWidth - innerWidth,
            ellipsis: getComputedStyle(label).textOverflow, decoration: style.textDecorationLine, color: style.color, parentColor: getComputedStyle(node).color };
        });
        info.links.push({ id, geometry });
        assert.ok(geometry.x >= 0 && geometry.right <= width + 1 && geometry.gap >= -1 && geometry.overflow <= 1, JSON.stringify(geometry));
        await shot(page, long ? 'long' : 'rest');
        if (mode === 'control') {
          assert.equal(await link.count(), 0);
          await page.close();
          continue;
        }
        assert.equal(await link.getAttribute('href'), '?workspace=' + workspace);
        assert.equal(await eyebrow.textContent(), title);
        assert.equal(geometry.decoration, 'none');
        assert.equal(geometry.color, geometry.parentColor);
        if (long) assert.ok(geometry.clipped && geometry.ellipsis === 'ellipsis');
        if (!phone) {
          await link.hover();
          assert.equal(await link.evaluate(el => getComputedStyle(el).textDecorationLine), 'underline');
          if (!long) await shot(page, 'hover');
          await page.mouse.move(10, 10);
        }
        await page.keyboard.press('Tab');
        await link.focus();
        assert.ok(await link.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el.querySelector('span')).outlineStyle === 'solid'));
        if (phone) {
          assert.ok(geometry.h >= 44 && Math.abs(geometry.rowHeight - geometry.lineHeight) < 1, JSON.stringify(geometry));
          const hits = await link.evaluate(el => {
            const box = el.getBoundingClientRect(), x = box.left + box.width / 2;
            const owns = (node, x, y) => node.contains(document.elementFromPoint(x, y));
            const controls = ['#rail-open', '#phone-note', '#things-open', '#topic-menu', '#topic-title'].map(selector => {
              const node = document.querySelector(selector), b = node.getBoundingClientRect();
              return owns(node, b.left + b.width / 2, selector.startsWith('#topic-') ? b.top + 2 : b.bottom - 2);
            });
            return { top: owns(el, x, box.top + 1), bottom: owns(el, x, box.bottom - 1), controls };
          });
          assert.deepEqual(hits, { top: true, bottom: true, controls: [true, true, true, true, true] });
          info.links.at(-1).hits = hits;
        }
        await shot(page, long ? 'long-focus' : 'focus');
        const marker = randomUUID();
        await page.evaluate(value => { document.outcomeLinkTest = value; }, marker);
        if (long) {
          await page.keyboard.press('Enter');
        } else {
          if (!phone) {
            const gestures = [{ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] }];
            if (engine === 'chromium') gestures.push({ button: 'middle' });
            for (const options of gestures) {
              const [tab] = await Promise.all([context.waitForEvent('page'), link.click(options)]);
              await land(tab, workspace, title);
              assert.equal(new URL(page.url()).search, '?topic=' + id);
              await tab.close();
            }
            info.newTabs = gestures;
            if (engine === 'webkit') {
              // Playwright WebKit follows a middle press in the same page on macOS.
              const probe = await visit('topic=' + id);
              const source = probe.locator('#workspace-name a');
              await source.evaluate(el => window.addEventListener('auxclick', event => {
                if (el.contains(event.target) && event.button === 1 && !event.defaultPrevented)
                  sessionStorage.setItem('middleHref', el.getAttribute('href'));
              }));
              await probe.waitForLoadState('networkidle');
              await source.click({ button: 'middle' });
              await land(probe, workspace, title);
              assert.equal(await probe.evaluate(() => sessionStorage.getItem('middleHref')), '?workspace=' + workspace);
              info.nativeMiddle = true;
              await probe.close();
            }
            const menu = await visit('topic=' + id);
            const menuLink = menu.locator('#workspace-name a');
            await menuLink.evaluate(el => window.addEventListener('contextmenu', event => {
              if (el.contains(event.target) && !event.defaultPrevented) el.dataset.menu = 'native';
            }));
            await menuLink.click({ button: 'right' });
            assert.equal(await menuLink.getAttribute('data-menu'), 'native');
            await menu.close();
          }
          if (phone) {
            const box = await link.boundingBox();
            await link.tap({ position: { x: box.width / 2, y: 2 } });
          } else await link.click();
        }
        await land(page, workspace, title);
        assert.equal(await page.evaluate(() => document.outcomeLinkTest), marker);
        await page.close();
      }
      for (const [query, selector, hidden, words] of [
        ['topic=' + garden.conversation_id, 'body[data-outcome-conversation]', true],
        ['workspace=garden', '#outcome-page', true],
        ['team=garden', '#team-page', true],
        ['pipeline=w1', '#pipeline-page', false, 'Isolated wiring'],
        ['cards=garden-plan', '#deck-page', false, '← Read here'],
        ['measurements=w1', '#measurements-page', false, 'w1'],
        ['workspace=kites&tool=spool-winder', '#tool-page', false, 'Tool'],
      ]) {
        const page = await visit(query);
        await page.locator(selector).waitFor();
        const eyebrow = page.locator('#workspace-name');
        if (words) await eyebrow.filter({ hasText: words }).waitFor();
        if (words) assert.equal(await eyebrow.textContent(), words);
        assert.equal(await eyebrow.isHidden(), hidden, query);
        assert.equal(await eyebrow.locator('.topic-outcome-link').count(), 0);
        if (query.startsWith('cards')) assert.equal(await eyebrow.locator('a').getAttribute('href'), '?topic=t1&page=garden-plan');
        info.shared[query] = await eyebrow.evaluate(el => ({ hidden: el.hidden, text: el.textContent }));
        await page.close();
      }
      if (mode !== 'control') {
        const topicId = 'guard-' + label;
        committed((await control({ method: 'navigation_topics', topics: [
          { id: topicId, workspace_id: 'garden', title: 'Plot assignments' },
        ] }))[0]);
        const page = await visit('topic=' + topicId);
        const field = page.locator('#inline-writing-body');
        const link = page.locator('#workspace-name a');
        const words = 'Reserve the west plot for the school. ' + label;
        const release = Promise.withResolvers();
        const saving = r => r.url().endsWith('/api/command') && r.postDataJSON().kind === 'draft.save';
        await page.route('**/api/command', async route => {
          if (saving(route.request())) await release.promise;
          await route.continue();
        });
        const save = page.waitForRequest(saving);
        try {
          await field.fill(words);
          if (phone) await link.tap();
          else await link.click();
          const request = await save;
          assert.equal(request.postDataJSON().args.body, words);
          assert.equal(new URL(page.url()).search, '?topic=' + topicId);
          assert.equal(await field.inputValue(), words);
          await shot(page, 'save-pending');
        } finally { release.resolve(); }
        await land(page, 'garden', shortTitle);
        // The outcome link reappears before draft recovery finishes. Activate it
        // immediately and confirm the shell honors the choice after recovery.
        await page.evaluate(() => {
          const observer = new MutationObserver(() => {
            const link = document.querySelector('#workspace-name a.topic-outcome-link');
            if (!link) return;
            observer.disconnect();
            window.earlyOutcome = { ready: document.body.dataset.ready === 'true', href: link.getAttribute('href') };
            link.click();
          });
          observer.observe(document.body, { childList: true, subtree: true });
        });
        await page.goBack();
        await land(page, 'garden', shortTitle);
        info.early = await page.evaluate(() => window.earlyOutcome);
        assert.deepEqual(info.early, { ready: false, href: '?workspace=garden' });
        await page.goBack();
        await link.waitFor();
        const until = Date.now() + 8000;
        while (await field.inputValue() !== words && Date.now() < until) await page.waitForTimeout(50);
        assert.equal(await field.inputValue(), words);
        info.draftRestored = true;
        if (phone) {
          const box = await link.boundingBox();
          await link.tap({ position: { x: box.width / 2, y: box.height - 2 } });
        } else await link.click();
        await land(page, 'garden', shortTitle);
        info.repeated = true;
        await page.close();
      }
      info.passed = true;
      console.log(engine, label, mode ?? 'candidate', 'passed');
    } catch (error) {
      await Promise.all(context.pages().map((page, i) => shot(page, 'failure-' + i).catch(() => {})));
      console.error(label, context.pages().map(page => page.url()));
      throw error;
    } finally { await context.close(); }
  }
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'results.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}
