import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', selected] = process.argv.slice(2);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(child);
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const kind of ['message', 'dossier', 'cover']) {
    if (selected && selected !== kind) continue;
    const topic = 'window-badge-' + kind;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop notes' }] });
    const commit = async (method, key, args) => {
      const receipt = await control({ method, operation_id: topic + '-' + key, topic_id: topic, ...args });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const excerpt = 'Workshop planning and notes from the registration team '.repeat(8).trim();
    const { message_id: root } = await commit('agent_message', 'root', {
      sender: 'person', whole_topic: true, body: excerpt,
    });
    const reply = async (key, body, read = false) => (await commit('agent_message', key, {
      sender: agent, join: true, reply_to: root, addressees: [actor], body, read,
      reply_without_quote: 'An update for the whole workshop.',
    })).message_id;
    if (kind === 'dossier') await reply('history', 'The registration desk is open.', true);
    if (kind === 'cover') await commit('stack_act', 'cover', {
      sender: actor, kind: 'stack.cover', message_id: root, args: { nature: 'Build', stands: 'Review the workshop plan.' },
    });

    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 }, colorScheme: kind === 'message' ? 'light' : 'dark', reducedMotion: 'reduce',
    });
    const page = await context.newPage(), faults = [];
    page.on('pageerror', error => faults.push(error.message));
    page.setDefaultTimeout(9000);
    try {
      await page.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const source = page.locator(`#messages .message-card[data-id="${root}"]`);
      const stack = page.locator(`#messages .reply-stack[data-dossier="${root}"]`);
      const anchor = kind === 'message' ? source : stack;
      await anchor.hover();
      const pop = anchor.getByRole('button', { name: 'Pop out ' + kind, exact: true });
      if (kind === 'cover') await pop.press('Enter');
      else await pop.click();
      const panel = page.locator(`.message-window[data-window-${kind}="${root}"]`);
      const title = panel.locator('.message-window-title');
      const badge = panel.locator('.message-window-new');
      const folded = panel.and(page.locator('[data-folded=true]'));
      await title.press('Enter');
      await folded.waitFor();
      await badge.waitFor({ state: 'hidden' });

      const arrivals = [await reply('first', 'Bring the printed agenda.')];
      await badge.filter({ hasText: /^1 new$/ }).waitFor();
      arrivals.push(await reply('second', 'The projector is ready.'));
      arrivals.push(await reply('third', 'Move the signup sheet to the door.'));
      await badge.filter({ hasText: /^3 new$/ }).waitFor();
      assert.equal(await title.getAttribute('aria-label'), `Expand ${kind} window · 3 new`);
      assert.equal(await badge.getAttribute('aria-hidden'), 'true');
      const geometry = await badge.evaluate(node => {
        const style = getComputedStyle(node);
        const swatch = document.createElement('span');
        swatch.style.cssText = 'color: var(--highlight-ink); background-color: var(--highlight)';
        node.parentElement.append(swatch);
        const expected = getComputedStyle(swatch);
        const colors = [style.color, style.backgroundColor, expected.color, expected.backgroundColor];
        swatch.remove();
        const bar = node.closest('.message-window-controls');
        const more = bar.querySelector('.message-window-more');
        const close = bar.querySelector('.message-window-close');
        const preview = bar.querySelector('.message-window-preview');
        const box = node.getBoundingClientRect();
        return {
          colors, fontSize: style.fontSize, weight: style.fontWeight, padding: style.paddingInline, height: box.height,
          fits: node.scrollWidth <= node.clientWidth, ellipsis: getComputedStyle(preview).textOverflow,
          clipped: preview.scrollWidth > preview.clientWidth,
          ordered: preview.getBoundingClientRect().right <= box.left + 1 &&
            box.right <= (more?.getClientRects().length ? more : close).getBoundingClientRect().left,
        };
      });
      assert.deepEqual(geometry.colors.slice(0, 2), geometry.colors.slice(2));
      assert.deepEqual([geometry.fontSize, geometry.weight, geometry.padding, geometry.height], ['11px', '600', '7px', 18]);
      assert.ok(geometry.fits && geometry.ordered);
      if (kind === 'message') assert.ok(geometry.clipped && geometry.ellipsis === 'ellipsis');
      await panel.screenshot({ path: join(output, engine + '-' + kind + '-folded.png') });

      await title.press('Enter');
      await folded.waitFor({ state: 'hidden' });
      await badge.waitFor({ state: 'hidden' });
      for (const id of arrivals) {
        const entry = panel.locator(`[data-floating-entry][data-id="${id}"]`);
        await entry.scrollIntoViewIfNeeded();
        await entry.locator('.cover-window-new-label:not([hidden])').waitFor({ state: 'hidden' });
      }
      await title.press('Enter');
      await folded.waitFor();
      await badge.waitFor({ state: 'hidden' });
      assert.equal(await title.getAttribute('aria-label'), `Expand ${kind} window`);
      assert.deepEqual(faults, []);
      console.log(`PASS ${engine} ${kind}: 1 new → 3 new → read, with an intact yellow badge and accessible title`);
    } catch (error) {
      await page.screenshot({ path: join(output, engine + '-' + kind + '-failure.png') }).catch(() => {});
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
