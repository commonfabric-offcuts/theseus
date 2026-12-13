import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, only = '.'] = process.argv.slice(2);
const topic = 'A long coordination topic for the build team with the browser evidence and remaining review notes';
const observations = [];
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
try {
  for (const width of [390, 1280]) for (const colorScheme of ['light', 'dark']) {
    const variant = `${width}-${colorScheme}`;
    if (!new RegExp(only).test(variant)) continue;
    const phone = width === 390;
    const context = await browser.newContext({
      viewport: { width, height: 880 }, colorScheme, hasTouch: phone, reducedMotion: phone ? 'reduce' : 'no-preference',
    });
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--long-receipt-topic']);
    const fixture = fixtureControl(child);
    try {
      if (colorScheme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const page = await context.newPage();
      const errors = [];
      const press = locator => phone ? locator.tap() : locator.click();
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => errors.push(error.message));
      await page.clock.install();
      const { origin } = await fixture.control({ method: 'ready' });
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      const day = page.locator('[data-agent-view="agent-a"]');
      const showDay = async () => {
        await press(page.locator('#topic-team-link'));
        await press(page.locator('[data-team-actor="agent-a"]').locator('.pill-name'));
        await day.waitFor();
      };
      await showDay();
      const message = day.getByRole('textbox', { name: 'Message Builder', exact: true });
      const notice = day.locator('#inline-notice');
      const receipt = notice.locator('.agent-send-receipt');
      const open = notice.getByRole('link', { name: 'Open ›', exact: true });
      const button = day.getByRole('button', { name: /^(Send|Tell)/ });
      const send = async (words, recipients = 'To Builder') => {
        await message.fill(words);
        const to = day.locator('#inline-writing-to');
        assert.equal(await to.textContent(), recipients);
        assert.ok(await to.evaluate(node => node.scrollWidth <= node.clientWidth), variant);
        if (recipients === 'To Builder and Reviewer') {
          await page.screenshot({ path: join(output, variant + '-recipients.png') });
        }
        const response = page.waitForResponse(reply => reply.url().endsWith('/api/command') &&
          reply.request().postDataJSON()?.kind === 'message.send');
        if (phone) await press(button);
        else await message.press('Meta+Enter');
        const answer = await (await response).json();
        assert.equal(answer.status, 'committed', JSON.stringify(answer));
        await open.waitFor();
        return answer.result.message_id;
      };

      assert.equal(await open.count(), 0, 'the receipt stays hidden before sending');

      // Start the desktop timer with the pointer outside the future receipt.
      if (!phone) await page.mouse.move(0, 0);
      const firstWords = '@Reviewer First receipt has time to read.';
      await send(firstWords, 'To Builder and Reviewer');
      assert.equal(await receipt.locator('.sr-only').textContent(), `Sent to Builder in “${topic}”.`);
      assert.equal(await open.locator('..').textContent(), 'The reply comes back in that dossier. Open ›');
      const layout = await receipt.evaluate(node => {
        const [, destination, reply] = node.children;
        const [name, title] = destination.querySelectorAll('span');
        const link = reply.querySelector('a');
        const range = document.createRange();
        range.selectNodeContents(reply);
        const tops = [...range.getClientRects()].map(rect => rect.top);
        return {
          replyOneLine: Math.max(...tops) - Math.min(...tops) < 3,
          wraps: reply.getBoundingClientRect().top > destination.getBoundingClientRect().top + 5,
          agentVisible: name.scrollWidth <= name.clientWidth,
          visibleTitle: title.textContent,
          fullTitle: title.title,
          titleFits: title.scrollWidth <= title.clientWidth,
          linkRects: link.getClientRects().length,
          noOverflow: document.documentElement.scrollWidth <= innerWidth + 1,
        };
      });
      assert.equal(layout.agentVisible, true, variant);
      assert.equal(layout.fullTitle, topic, variant);
      assert.match(layout.visibleTitle, /\S…$/u, 'the ellipsis directly follows visible title text');
      assert.ok(topic.startsWith(layout.visibleTitle.slice(0, -1)), 'the displayed title is a prefix');
      assert.equal(layout.titleFits, true, variant);
      assert.equal(layout.linkRects, 1, variant);
      assert.equal(layout.noOverflow, true, variant);
      if (phone) {
        assert.equal(layout.wraps, true, variant);
        assert.equal(layout.replyOneLine, true, variant);
      }
      await page.screenshot({ path: join(output, variant + '-receipt.png') });

      await page.clock.runFor(8700);
      assert.equal(await open.isVisible(), true, 'the receipt is still readable before ten seconds');
      if (phone) await open.focus();
      else await notice.hover();
      await page.clock.runFor(2500);
      assert.equal(await open.isVisible(), true, 'hover or focus pauses the receipt');
      if (phone) await message.focus();
      else await message.hover();
      await page.clock.runFor(1400);
      await notice.waitFor({ state: 'hidden' });

      const secondWords = '@Reviewer A receipt disappears when writing resumes.';
      await send(secondWords, 'To Builder and Reviewer');
      await message.press('a');
      await notice.waitFor({ state: 'hidden' });
      assert.equal(await message.inputValue(), 'a');

      const words = 'The receipt opens this exact sent message.';
      const id = await send(words);
      const href = new URL(await open.getAttribute('href'), origin);
      assert.equal(href.searchParams.get('topic'), 't1');
      assert.equal(href.searchParams.get('message'), id);
      assert.equal(href.searchParams.get('land'), 'dossier');
      if (!phone) {
        for (const modifier of ['Alt', 'Meta']) {
          const opened = context.waitForEvent('page', { timeout: 4000 });
          await open.click({ modifiers: [modifier] });
          const next = await opened;
          await next.waitForURL(href.href);
          await next.locator(`.message-card[data-id="${id}"]:focus`).waitFor();
          await next.close();
          assert.equal(await day.isVisible(), true, modifier);
        }
      }
      if (phone) await press(open);
      else {
        await open.focus();
        await page.keyboard.press('Enter');
      }
      await day.waitFor({ state: 'detached' });
      const sent = page.locator(`#messages .message-card[data-id="${id}"]:focus`);
      await sent.waitFor();
      assert.match(await sent.textContent(), /The receipt opens this exact sent message/);
      const records = await fixture.control({ method: 'agent-day-messages' });
      assert.deepEqual(records.filter(record => [firstWords, secondWords].includes(record.body)), [
        { body: firstWords, to: ['agent-a', 'agent-b'], reply_to: null, topic: 't1' },
        { body: secondWords, to: ['agent-a', 'agent-b'], reply_to: null, topic: 't1' },
      ]);
      assert.deepEqual(records.filter(record => record.body === words),
        [{ body: words, to: ['agent-a'], reply_to: null, topic: 't1' }]);
      await page.screenshot({ path: join(output, variant + '-landed.png') });

      await showDay();
      await send('Leaving clears another receipt.');
      await press(day.getByRole('button', { name: '‹ Agents' }));
      await day.waitFor({ state: 'detached' });
      await press(page.locator('[data-team-actor="agent-a"]').locator('.pill-name'));
      await message.waitFor();
      assert.equal(await notice.isVisible(), false, 'the receipt does not follow the reader back in');
      await send('A page leave clears the focused receipt.');
      if (variant === '1280-light') {
        await page.setViewportSize({ width: 810, height: 880 });
        const rail = page.getByRole('separator', { name: 'Rail width' });
        const railBox = await rail.boundingBox();
        assert.ok(railBox, 'the app rail can resize without a viewport change');
        const title = receipt.locator('.agent-send-destination > span:last-child');
        const beforeDrag = await title.textContent();
        await page.mouse.move(railBox.x + railBox.width / 2, railBox.y + 140);
        await page.mouse.down();
        await page.mouse.move(479, railBox.y + 140, { steps: 6 });
        await page.mouse.up();
        await page.waitForFunction(oldTitle => {
          const title = document.querySelector('.agent-send-destination > span:last-child');
          return title?.textContent.length < oldTitle.length &&
            /\S…$/u.test(title.textContent) && title.scrollWidth <= title.clientWidth;
        }, beforeDrag);
      }
      await open.focus();
      await page.evaluate(() => window.addEventListener('pagehide', () => {
        sessionStorage.setItem('fixture-receipt-on-pagehide', document.querySelector('.agent-send-receipt') ? 'present' : 'cleared');
      }, { once: true }));
      await page.goto(origin + '/?topic=t1');
      assert.equal(await page.evaluate(() => sessionStorage.getItem('fixture-receipt-on-pagehide')), 'cleared');
      assert.deepEqual(errors, []);
      observations.push({ variant, layout, pausedBy: phone ? 'focus' : 'hover', focusedMessage: id,
        openedWith: phone ? 'tap' : 'Enter', pagehide: 'cleared', modifiedLinks: phone ? [] : ['Alt', 'Meta'] });
      console.log(variant + ' passed');
    } catch (error) {
      await context.pages()[0]?.screenshot({ path: join(output, variant + '-failure.png') }).catch(() => {});
      throw error;
    } finally {
      await context.close();
      child.stdin.end();
      assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
    }
  }
} finally {
  await browser.close();
  await writeFile(join(output, 'observations.json'), JSON.stringify(observations, null, 2) + '\n');
}
