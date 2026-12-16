import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const observations = [];
// Keep the full edit in the message projection while making the card tall.
const longWords = Array.from({ length: 28 }, (_, index) =>
  `Field report ${index + 1}. Survey notes.`).join('\n\n');
const bounds = (a, b, label) => assert.ok(Math.abs(a - b) <= 2, `${label} (${a} vs ${b})`);
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const look of ['bookends', 'paper']) {
    const label = `${width}-${look}`, topic_id = `window-fit-${label}`;
    const context = await browser.newContext({ viewport: { width, height: 860 }, reducedMotion: 'reduce' });
    await context.addInitScript(({ look, width }) => {
      localStorage.setItem('theseus-look', look);
      // Message pop-outs are a desktop affordance. Exercise the same live
      // layout and pointer handlers at 390px, without changing eligibility.
      if (width === 390) {
        const media = window.matchMedia.bind(window);
        window.matchMedia = query => media(query === '(min-width: 761px) and (any-pointer: fine)'
          ? '(any-pointer: fine)' : query);
      }
    }, { look, width });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(8500);
      const problems = [];
      page.on('pageerror', error => problems.push(error.message));
      await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Creek survey' }] });
      let serial = 0;
      const commit = async request => {
        const result = await control({ topic_id, operation_id: `${topic_id}-${++serial}`, ...request });
        assert.equal(result.status, 'committed', JSON.stringify(result));
        return result.result;
      };
      const post = (body, extra = {}) => commit({ method: 'agent_message', source: 'topic', sender: agent, body, read: true,
        divergence_reason: 'A separate field record.', ...extra });
      const short = await post('Gate opens at noon.', { join: true });
      const own = await post('Pick up the survey notes.', { sender: 'person' });
      const long = await post(longWords);
      const cover = await post('Creek access cover');
      await commit({ method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: cover.message_id,
        args: { nature: 'Build', stands: 'The crossing is open.' } });

      const panelFor = item => page.locator(`[data-window-message="${item.message_id}"]`);
      const open = async item => {
        const card = page.locator(`#messages .message-card[data-id="${item.message_id}"]`);
        const author = card.locator('.message-author');
        if (width === 390) await tearOut(author);
        else {
          await author.hover();
          await card.getByRole('button', { name: 'Pop out message', exact: true }).click();
        }
        const panel = panelFor(item);
        await panel.waitFor();
        return panel;
      };
      const drag = async (source, dx, dy) => {
        await page.mouse.move(source.x, source.y);
        await page.mouse.down();
        await page.mouse.move(source.x + dx, source.y + dy, { steps: 7 });
        await page.mouse.up();
      };
      const tearOut = async header => {
        await header.scrollIntoViewIfNeeded();
        const box = await header.boundingBox();
        await drag({ x: box.x + 3, y: box.y + box.height / 2 }, 0, box.y < 36 ? 24 : -24);
      };
      const resize = async (panel, dx, dy) => {
        const grip = panel.locator('.message-window-resize');
        const box = await grip.boundingBox();
        const source = { x: box.x + 8, y: box.y + 8 };
        assert.ok(await grip.evaluate((element, { x, y }) => document.elementFromPoint(x, y) === element, source),
          `The resize handle is not reachable at ${JSON.stringify(source)}`);
        await drag(source, dx, dy);
      };
      const close = panel => panel.getByRole('button', { name: 'Close (Esc)', exact: true }).click();
      const save = (panel, what) => panel.screenshot({ path: join(out, `${label}-${what}.png`), animations: 'disabled' });
      const geometry = panel => panel.evaluate(window => {
        const body = window.querySelector(':scope > .message-window-body');
        const footer = window.querySelector(':scope > .message-window-footer');
        const first = body.querySelector('[data-floating-root]');
        const card = first?.matches('.message-card') ? first : first?.querySelector('.message-card');
        const later = body.querySelector('[data-floating-entry]:not([data-floating-root]) .message-card, .message-card[data-floating-entry]:not([data-floating-root])');
        const rect = node => node.getBoundingClientRect();
        const panelBox = rect(window), bodyBox = rect(body);
        const cardLook = card && getComputedStyle(card), laterLook = later && getComputedStyle(later);
        return {
          height: panelBox.height, width: panelBox.width, body: bodyBox.height, natural: body.scrollHeight,
          radius: parseFloat(getComputedStyle(window).borderTopLeftRadius),
          surface: getComputedStyle(body).backgroundColor,
          footerLine: getComputedStyle(footer).borderTopWidth,
          cardInset: card && rect(card).x - panelBox.x,
          cardWidth: card && rect(card).width, cardRadius: cardLook?.borderTopLeftRadius,
          cardBorder: cardLook?.borderLeftWidth,
          laterInset: later && rect(later).x - panelBox.x, laterEnd: later && panelBox.right - rect(later).right,
          laterRadius: laterLook?.borderTopLeftRadius,
        };
      });
      await page.goto(`${origin}/?topic=${topic_id}`);
      await page.locator('body[data-ready=true]').waitFor();
      // The closed mobile rail still has a viewport-wide layout box. A
      // desktop-style pop-out ordinarily never measures it as a resize floor.
      const hideMobileRail = () => width === 390 && page.addStyleTag({ content: '#things { display: none !important; }' });
      await hideMobileRail();
      const shortPanel = await open(short);
      const previous = await geometry(shortPanel);
      assert.ok(previous.radius > 0);
      await resize(shortPanel, 0, 280);
      const atLimit = await geometry(shortPanel);
      bounds(atLimit.height, previous.height, 'the corner stops at the content');
      bounds(atLimit.width, previous.width, 'vertical resize keeps the width');
      bounds(atLimit.cardInset, 0, 'first card meets the outside edge');
      bounds(atLimit.cardWidth, atLimit.width, 'author and first card span the panel');
      assert.equal(atLimit.cardRadius, '0px');
      assert.equal(atLimit.cardBorder, '0px');
      assert.equal(atLimit.footerLine, '1px');
      assert.equal(atLimit.surface, 'rgb(8, 9, 9)');
      await save(shortPanel, 'agent');
      await page.evaluate(({ topic, id }) => {
        const key = Object.keys(localStorage).find(key => key.startsWith('theseus-message-windows:'));
        const state = JSON.parse(localStorage.getItem(key));
        const row = state[topic].find(row => row.id === id);
        row.height = 760;
        localStorage.setItem(key, JSON.stringify(state));
      }, { topic: topic_id, id: short.message_id });
      await page.reload();
      await hideMobileRail();
      await shortPanel.waitFor();
      bounds((await geometry(shortPanel)).height, previous.height, 'legacy oversized bounds reopen clamped');
      await close(shortPanel);

      const ownPanel = await open(own);
      const neutral = await geometry(ownPanel);
      assert.ok(neutral.height < 160, `short own window measures ${neutral.height}`);
      await resize(ownPanel, 0, 245);
      bounds((await geometry(ownPanel)).height, neutral.height, 'a short message fits below the resize minimum');
      assert.equal(neutral.cardBorder, '0px');
      assert.equal(neutral.cardRadius, '0px');
      bounds(neutral.cardInset, 0, 'own card is edge to edge');
      await save(ownPanel, 'own');
      await close(ownPanel);

      const longPanel = await open(long);
      const header = longPanel.locator('.message-window-header');
      const headerBox = await header.boundingBox();
      // Position the window before the reply can fold and resize its source card.
      await drag({ x: headerBox.x + 5, y: headerBox.y + 12 }, 0, 30 - headerBox.y);
      const reply = await post('The creek path is clear.', { sender: 'person', reply_to: long.message_id,
        reply_without_quote: 'Another observation for the record.' });
      await longPanel.locator(`.message-card[data-id="${reply.message_id}"]`).waitFor({ state: 'attached' });
      // The reply folds its source for this reader. Restore the long content before resizing.
      const longCard = longPanel.locator(`.message-card[data-id="${long.message_id}"]`);
      const lastParagraph = longCard.locator(':scope > .message-preview .md-p').last()
        .filter({ hasText: longWords.split('\n\n').at(-1) });
      await longCard.locator(':scope > .message-folded').click();
      await lastParagraph.waitFor();
      const multiple = await geometry(longPanel);
      await resize(longPanel, 0, 465 - multiple.height);
      const preferred = await geometry(longPanel);
      bounds(preferred.height, 465, 'chosen height for the long window');
      bounds(preferred.laterInset, preferred.laterEnd, 'the second card has equal gutters');
      assert.ok(preferred.laterInset >= 6 && parseFloat(preferred.laterRadius) > 0, JSON.stringify(preferred));
      const body = longPanel.locator('.message-window-body');
      await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
      assert.ok(await body.evaluate(el => el.scrollTop > 0));
      await longPanel.and(page.locator('[data-window-scrolled]')).waitFor();
      assert.notEqual(await header.evaluate(el => getComputedStyle(el).boxShadow), 'none');
      await save(longPanel, 'two-scrolled');
      const fold = header.locator('.message-window-title');
      await fold.press('Enter');
      assert.ok((await geometry(longPanel)).height < 100, 'the folded window shrinks to its band');
      await longPanel.locator('.message-window-title').press('Enter');
      bounds((await geometry(longPanel)).height, preferred.height, 'unfolding restores the chosen height');

      const edit = (body, revision) => commit({ method: 'agent_edit', sender: agent, message_id: long.message_id, body, revision });
      await edit('The survey is complete.', 1);
      await body.getByText('The survey is complete.', { exact: true }).waitFor();
      // Removed words still occupy space until this reader accepts the edit.
      const accept = longPanel.getByRole('button', { name: 'Accept changes', exact: true });
      if (await accept.count()) {
        await accept.click();
        await body.locator('del.struck-words').waitFor({ state: 'detached' });
      }
      const shorter = await geometry(longPanel);
      assert.ok(shorter.height < preferred.height - 80, JSON.stringify(shorter));
      await resize(longPanel, -50, 0);
      const narrowPanel = await geometry(longPanel);
      await resize(longPanel, 28, 1);
      const widerPanel = await geometry(longPanel);
      bounds(widerPanel.width, narrowPanel.width + 28, 'the corner widens the short window');
      await resize(longPanel, 0, 150);
      bounds((await geometry(longPanel)).height, widerPanel.height, 'the visible corner stops at the short content');
      await edit(longWords, 2);
      await lastParagraph.waitFor();
      bounds((await geometry(longPanel)).height, preferred.height, 'a growing edit stops at the remembered height');
      // Close by keyboard because the forced narrow layout can overlap the pointer target.
      await fold.press('Escape');
      await longPanel.waitFor({ state: 'detached' });

      const coverSource = page.locator(`[data-cover-window-source="${cover.message_id}"]`);
      if (width === 390) await tearOut(coverSource.locator('.cover-header-content'));
      else await coverSource.getByRole('button', { name: 'Pop out cover' }).press('Enter');
      const coverPanel = page.locator(`[data-window-cover="${cover.message_id}"]`);
      const coverBefore = await geometry(coverPanel);
      await resize(coverPanel, 0, 230);
      bounds((await geometry(coverPanel)).height, coverBefore.height, 'cover fits its contents');
      await save(coverPanel, 'cover');
      assert.deepEqual(problems, []);
      observations.push({ width, look, shortHeight: previous.height, preferredHeight: preferred.height, shorterHeight: shorter.height });
      console.log(`${engine} ${label}: content cap, first card, scrolling, fold, edit, stored size, and cover passed`);
    } finally { await context.close(); }
  }
} finally {
  await writeFile(join(out, 'report.json'), JSON.stringify(observations, null, 2) + '\n');
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
