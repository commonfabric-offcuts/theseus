import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const evidence = process.argv[2];
await mkdir(evidence, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit } = fixtureControl(fixture);

let browser;
try {
  const { actor: reader, agent, origin } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME, headless: true });
  for (const width of [390, 1280]) {
    for (const scheme of ['light', 'dark']) {
      const mobile = width === 390;
      const label = width + '-' + scheme;
      const topic = 'archive-request-' + label;
      let operation = 0;
      const send = async (body, options = {}) => {
        const answer = await control({ method: 'agent_message', operation_id: topic + '-' + operation++,
          topic_id: topic, sender: agent, source: 'topic', body, ...options });
        assert.equal(answer.status, 'committed', JSON.stringify(answer));
        return answer.result.message_id;
      };
      await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop follow-ups' }] });
      const first = await send('Workshop date confirmed', { join: true, divergence_reason: 'Separate follow-up dossier.' });
      const second = await send('Travel receipts filed', { divergence_reason: 'Separate travel dossier.' });
      const third = await send('Final slides delivered', { divergence_reason: 'Separate slides dossier.' });
      const request = await send('Please archive dossiers ' + first + ', ' + second + ' and ' + third + '.', {
        sender: 'person', whole_topic: true, post_args: { addressees: [agent], intent: 'tell' },
      });

      const context = await browser.newContext({ viewport: { width, height: mobile ? 844 : 900 },
        colorScheme: scheme, reducedMotion: 'reduce', isMobile: mobile, hasTouch: mobile });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(8000);
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(origin + '/?topic=' + topic);
        await page.locator('body[data-ready=true]').waitFor();
        const dossier = id => page.locator('#messages .reply-stack[data-stack="' + id + '"]');
        const shelf = page.locator('#things .archive-shelf');
        const archived = id => shelf.locator('.shelf-dossier[data-id="' + id + '"]');
        const tap = locator => mobile ? locator.tap() : locator.click();
        const openShelf = async () => {
          if (mobile && !await shelf.isVisible()) await tap(page.locator('#things-open'));
        };
        for (const root of [first, second, third]) {
          await dossier(root).waitFor({ state: 'visible' });
          const answer = await control({ method: 'archive_for', operation_id: topic + '-' + operation++,
            root, request_id: request, sender: agent });
          assert.equal(answer.status, 'committed', JSON.stringify(answer));
          assert.equal(answer.result.reader_id, reader);
          assert.equal(answer.result.archived_by, agent);
        }
        for (const root of [first, second, third]) await dossier(root).waitFor({ state: 'hidden' });
        await openShelf();
        for (const root of [first, second, third]) {
          const by = archived(root).locator('.shelf-attribution');
          await by.waitFor({ state: 'visible' });
          assert.equal(await by.textContent(), 'Archived by ' + agent);
          assert.match(await archived(root).getAttribute('aria-label'), /Archived by /);
          const fitted = await by.evaluate(label => {
            const tile = label.closest('.shelf-dossier').getBoundingClientRect();
            const box = label.getBoundingClientRect();
            const words = document.createRange();
            words.selectNodeContents(label);
            const lines = [...words.getClientRects()].filter(line => line.top < box.bottom - 1);
            return lines.length > 0 && box.height <= 2 * parseFloat(getComputedStyle(label).lineHeight) + 1 &&
              lines.every(line => line.left >= tile.left - 1 && line.right <= tile.right + 1);
          });
          assert.ok(fitted, label + ': long attribution must stay inside its Grid tile');
        }
        if (mobile) await shelf.scrollIntoViewIfNeeded();
        await page.screenshot({ path: evidence + '/archive-request-' + label + '.png' });
        await tap(shelf.getByRole('button', { name: 'List', exact: true }));
        await shelf.locator('.shelf-attribution').first().waitFor({ state: 'visible' });
        await page.screenshot({ path: evidence + '/archive-request-' + label + '-list.png' });

        await tap(archived(first));
        await dossier(first).waitFor({ state: 'visible' });
        await openShelf();
        await archived(first).waitFor({ state: 'detached' });
        await archived(second).waitFor({ state: 'visible' });

        await send('The slides have one more revision', { reply_to: third, addressees: [reader],
          reply_without_quote: 'Follow-up to the slides dossier.' });
        await dossier(third).waitFor({ state: 'visible' });
        await openShelf();
        await archived(third).waitFor({ state: 'detached' });
        await archived(second).waitFor({ state: 'visible' });
        if (!mobile) {
          await dossier(first).hover();
          await dossier(first).getByRole('button', { name: 'Archive', exact: true }).first().click();
          await archived(first).waitFor({ state: 'visible' });
          await archived(first).locator('.shelf-attribution').waitFor({ state: 'hidden' });
          assert.doesNotMatch(await archived(first).getAttribute('aria-label'), /Archived by /);
        }
        assert.deepEqual(errors, []);
        console.log(label + ' passed: three named dossiers, attribution, Bring back and return on a new message');
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
