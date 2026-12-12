import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
assert.ok(output);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const heading = 'The station cleared the morning transfer';
const body = ' The afternoon crew will bring a fresh schedule and check every platform.';
const richHeading = 'The **station** cleared the [morning transfer](https://example.test/schedule)';
const richBody = ' The afternoon crew will bring a `fresh schedule` and check every platform.';
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });

  for (const width of [390, 1280]) for (const colorScheme of ['light', 'dark']) for (const rich of [false, true]) {
    const label = `${width}-${colorScheme}-${rich ? 'inline' : 'plain'}`;
    const newline = colorScheme === 'dark';
    const opening = newline ? '👋 ' : '👋 “';
    const ending = newline ? '.' : '.”';
    const expectedHeading = opening + heading + ending;
    const leadingSpace = newline ? '\n' : ' ';
    const remainder = text => leadingSpace + text.repeat(12).trimStart();
    const stands = opening + (rich ? richHeading : heading) + ending + remainder(rich ? richBody : body);
    const topic = 'cover-first-sentence-' + label;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Station transfer' }] });
    const committed = async request => {
      const receipt = await control(request);
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const post = (key, body, extra = {}) => committed({
      method: 'agent_message', operation_id: topic + '-' + key, topic_id: topic,
      source: 'topic', join: true, body, sender: agent, addressees: [actor], intent: 'tell', ...extra,
    });
    const { message_id: root } = await post('root', 'Record the transfer.', {
      divergence_reason: 'Independent plain cover heading fixture.',
    });
    const { message_id: reply } = await post('reply', 'The schedule is on the cover.', {
      reply_to: root, reply_without_quote: 'Answer the whole fixture request.',
    });
    await committed({
      method: 'stack_act', kind: 'stack.birth', operation_id: topic + '-birth',
      sender: agent, message_id: root, args: {
        reply_id: reply, nature: 'Build', done_when: 'The transfer is recorded.', stands,
      },
    });
    const { cover_revision: revision } = await committed({
      method: 'stack_act', kind: 'stack.cover', operation_id: topic + '-cover',
      sender: agent, message_id: root, args: { stands },
    });
    const context = await browser.newContext({ viewport: { width, height: 940 }, colorScheme, reducedMotion: 'reduce' });
    try {
      await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      if (colorScheme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      page.setDefaultTimeout(8000);
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const dossier = page.locator(`#messages .reply-stack[data-stack="${root}"]`);
      const feed = dossier.locator(':scope > .dossier-cover');
      const reader = page.locator('#reader-cover > .dossier-cover');
      const composer = page.locator(`#reply-${root}-writing-body`);

      async function checkFold(cover, name) {
        const title = cover.locator('[data-cover-stands-title]');
        const prose = cover.locator('.cover-stands-body');
        const more = cover.getByRole('button', { name: 'more ›', exact: true });
        assert.equal(await title.count(), 1, await cover.locator('.cover-stands').evaluate(node => node.outerHTML.slice(0, 450)));
        assert.equal(await title.textContent(), expectedHeading);
        assert.equal(await prose.textContent(), remainder(body));
        if (rich) {
          assert.equal(await title.locator('a').getAttribute('href'), 'https://example.test/schedule');
          assert.equal(await title.locator('strong').textContent(), 'station');
          assert.equal(await prose.locator('code').count(), 12);
        }
        await more.waitFor();
        const sizes = async () => prose.evaluate(node => {
          const style = getComputedStyle(node);
          return { height: node.clientHeight, line: parseFloat(style.lineHeight), size: style.fontSize, clamp: style.webkitLineClamp };
        });
        const collapsed = await sizes();
        assert.equal(collapsed.size, '13.5px');
        assert.equal(collapsed.clamp, '3');
        assert.ok(Math.abs(collapsed.height - collapsed.line * 3) < 2);
        const firstLine = await prose.evaluate(node => {
          const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
          let text;
          while ((text = walker.nextNode()) && !text.data.includes('The afternoon')) {}
          const range = document.createRange();
          range.setStart(text, text.data.indexOf('The afternoon'));
          range.setEnd(text, text.data.indexOf('The afternoon') + 'The'.length);
          return range.getBoundingClientRect().top - node.getBoundingClientRect().top;
        });
        assert.ok(firstLine >= 0 && firstLine < collapsed.line / 2, `body starts on line one: ${firstLine}`);
        assert.equal(await cover.locator('.cover-heading > .cover-label').textContent(), 'TL;DR');
        await cover.screenshot({ path: join(output, label + '-' + name + '.png') });
        for (let repeat = 0; repeat < 2; repeat++) {
          await more.click();
          const less = cover.getByRole('button', { name: 'less ‹', exact: true });
          assert.equal(await less.getAttribute('aria-expanded'), 'true');
          assert.ok((await sizes()).height > collapsed.height);
          if (!repeat) {
            await less.click();
            assert.equal(await more.getAttribute('aria-expanded'), 'false');
            assert.equal((await sizes()).height, collapsed.height);
          }
        }
      }

      async function quote(cover, fromTitle, firstWord, lastWord, expected) {
        const words = cover.locator('.cover-stands');
        await words.evaluate((node, { fromTitle, firstWord, lastWord }) => {
          document.activeElement?.blur();
          const heading = node.querySelector('[data-cover-stands-title]');
          const body = node.querySelector('.cover-stands-body');
          const containing = (part, word) => {
            const texts = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
            let text;
            while ((text = texts.nextNode())) if (text.data.includes(word)) return text;
          };
          const start = containing(fromTitle ? heading : body, firstWord);
          const end = containing(body, lastWord);
          const range = document.createRange();
          range.setStart(start, start.data.indexOf(firstWord));
          range.setEnd(end, end.data.indexOf(lastWord) + lastWord.length);
          getSelection().removeAllRanges();
          getSelection().addRange(range);
        }, { fromTitle, firstWord, lastWord });
        await page.keyboard.press('Enter');
        const quoted = expected.split('\n').map(line => '> ' + line).join('\n') + '\n\n';
        await composer.waitFor();
        assert.ok((await composer.inputValue()).endsWith(quoted), await composer.inputValue());
      }

      await feed.waitFor();
      await checkFold(feed, 'feed');
      const inside = 'afternoon crew will bring';
      await quote(feed, false, 'afternoon', 'bring', inside);
      const sourceWords = dossier.locator(`.message-card[data-id="${root}"] > .message-preview`);
      await sourceWords.click();
      await page.locator('#reader[open] #reader-cover-line').waitFor();
      assert.equal(await page.locator('#reader-cover-line .reader-cover-words.stack-cover-lead').textContent(), expectedHeading);
      await page.locator('#reader[open] #reader-cover-line').click();
      await checkFold(reader, 'reader');
      const across = rich ? 'cleared the [morning transfer](https://example.test/schedule)' : 'morning transfer';
      const spanning = across + ending + leadingSpace + 'The afternoon crew';
      await quote(reader, true, rich ? 'cleared' : 'morning', 'crew', spanning);
      await composer.press('End');
      await composer.pressSequentially('Verified plain cover quotes.');
      await page.locator(`#reply-${root}-send`).click();
      let sent;
      for (let attempt = 0; attempt < 35 && !sent; attempt++) {
        const messages = await control({ method: 'agent_view', actor, name: 'topic_messages',
          args: { topic_id: topic, direction: 'before', limit: 20 } });
        sent = messages.items.find(message => message.body?.includes('Verified plain cover quotes.'));
        if (!sent) await page.waitForTimeout(100);
      }
      assert.equal(sent?.reply_to, root);
      const source = await control({ method: 'agent_view', actor, name: 'source',
        args: { source_ref: { kind: 'message', id: sent.id } } });
      const expectedQuotes = [inside, spanning].map(excerpt => {
        const start = Array.from(stands.slice(0, stands.indexOf(excerpt))).length;
        return { source: { kind: 'cover', id: root, revision, part: 'stands' },
          start, end: start + Array.from(excerpt).length, excerpt, section: 'Where it stands' };
      });
      assert.deepEqual(source.quotes, expectedQuotes);
      assert.deepEqual(pageErrors, []);
      console.log(`OK ${label}, feed and Reader folding and exact quotes`);

      if (colorScheme === 'light') {
        const linkWords = 'The morning crew checked ' + 'every platform and waiting area '.repeat(11).trimEnd() + '.';
        const link = `[${linkWords}](https://example.test/schedule)`;
        const long = rich ? 'Review ' + linkWords : linkWords;
        await committed({
          method: 'stack_act', kind: 'stack.cover', operation_id: topic + '-long-lead',
          sender: agent, message_id: root, args: { stands: (rich ? 'Review ' + link : long) + ' The map follows.' },
        });
        await page.reload();
        const title = feed.locator('[data-cover-stands-title]');
        await title.waitFor();
        assert.equal(await title.getAttribute('title'), null);
        const clipped = await title.innerText();
        assert.ok(clipped.length >= 158 && clipped.length <= 160, clipped);
        assert.ok(clipped.endsWith('…'));
        assert.ok(!clipped.includes('The map follows.'));
        assert.equal(await title.locator('.cover-title-continuation').isVisible(), false);
        const remainder = feed.locator('.cover-stands-body');
        assert.equal(await remainder.isVisible(), false);
        const fits = await title.evaluate(node => node.scrollWidth <= node.clientWidth + 1);
        assert.ok(fits, 'the entire capped sentence fits the cover width');
        await feed.screenshot({ path: join(output, label + '-tldr-long.png') });
        const more = feed.getByRole('button', { name: 'more ›', exact: true });
        for (let repeat = 0; repeat < 2; repeat++) {
          await more.click();
          assert.equal(await title.innerText(), long);
          assert.equal((await remainder.innerText()).trim(), 'The map follows.');
          if (rich) assert.equal(await title.locator('a').first().getAttribute('href'), 'https://example.test/schedule');
          await feed.getByRole('button', { name: 'less ‹', exact: true }).click();
          assert.equal(await title.innerText(), clipped);
          assert.equal(await remainder.isVisible(), false);
        }

        if (rich) {
          await title.locator('a').first().evaluate(anchor => {
            document.activeElement?.blur();
            const words = anchor.firstChild;
            const range = document.createRange();
            range.setStart(words, words.data.indexOf('morning'));
            range.setEnd(words, words.data.indexOf('morning') + 'morning'.length);
            getSelection().removeAllRanges();
            getSelection().addRange(range);
          });
          await page.keyboard.press('Enter');
          assert.ok((await composer.inputValue()).includes('> ' + link));
          await committed({
            method: 'stack_act', kind: 'stack.cover', operation_id: topic + '-linked-sentences',
            sender: agent, message_id: root,
            args: { stands: '[First finding is ready. The second follows.](https://example.test/schedule)' },
          });
          await page.reload();
          assert.equal(await title.innerText(), 'First finding is ready.');
          assert.equal((await remainder.innerText()).trim(), 'The second follows.');
          console.log(`OK ${width}px, capped link quotes the authored link and a two-sentence label splits correctly`);
          continue;
        }
        await committed({
          method: 'stack_act', kind: 'stack.cover', operation_id: topic + '-fold-list',
          sender: agent, message_id: root,
          args: { stands: '**First finding is ready.**\n\n' + Array.from({ length: 10 }, (_, i) => '- Platform ' + (i + 1)).join('\n') },
        });
        await page.reload();
        await title.waitFor();
        const list = feed.locator('.cover-stands .md-list');
        assert.equal(await list.count(), 1);
        assert.equal(await list.isVisible(), false);
        await more.click();
        assert.equal(await list.locator('.md-item').count(), 10);
        assert.equal(await list.isVisible(), true);
        console.log(`OK ${width}px, ten list entries stay folded below the lead`);

        const plainLead = 'Build is ready';
        const detail = 'Further detail belongs in the body. '.repeat(8).trimEnd();
        await committed({
          method: 'stack_act', kind: 'stack.cover', operation_id: topic + '-unpunctuated-lead',
          sender: agent, message_id: root, args: { stands: plainLead + '\n\n' + detail },
        });
        await page.reload();
        assert.equal(await title.innerText(), plainLead);
        assert.equal(await title.getAttribute('title'), null);
        assert.equal((await remainder.textContent()).trim(), detail);
        await feed.screenshot({ path: join(output, width + '-unpunctuated-lead.png') });
        console.log(`OK ${width}px, an unpunctuated opening keeps later detail out of the headline`);

        const listLead = 'Build is ready.';
        const listDetail = 'This is more detail.';
        await committed({
          method: 'stack_act', kind: 'stack.cover', operation_id: topic + '-standalone-list',
          sender: agent, message_id: root,
          args: { stands: `- ${listLead} ${listDetail}\n` +
            Array.from({ length: 10 }, (_, i) => '- Platform ' + (i + 1)).join('\n') },
        });
        await page.reload();
        const fallback = feed.locator('.cover-lead-fallback');
        assert.equal(await fallback.innerText(), listLead);
        assert.equal(await list.isVisible(), false);
        await feed.screenshot({ path: join(output, width + '-standalone-list.png') });
        await more.click();
        assert.equal(await fallback.isVisible(), false);
        assert.equal(await list.locator('.md-item').count(), 11);
        assert.equal(await list.locator('.md-item').first().locator('.md-item-words').innerText(), listLead + ' ' + listDetail);
        await list.locator('.md-item-words').first().evaluate((words, excerpt) => {
          document.activeElement?.blur();
          const text = words.firstChild;
          const start = text.data.indexOf(excerpt);
          const range = document.createRange();
          range.setStart(text, start);
          range.setEnd(text, start + excerpt.length);
          getSelection().removeAllRanges();
          getSelection().addRange(range);
        }, listDetail);
        await page.keyboard.press('Enter');
        assert.ok((await composer.inputValue()).includes('> ' + listDetail));
        console.log(`OK ${width}px, the standalone list folds and quotes its authored words when opened`);

        await committed({
          method: 'stack_act', kind: 'stack.cover', operation_id: topic + '-quoted-lead',
          sender: agent, message_id: root, args: { stands: '> ' + linkWords },
        });
        await page.reload();
        const quoteLead = feed.locator('.cover-lead-fallback');
        assert.ok((await quoteLead.locator('[aria-hidden=true]').textContent()).endsWith('…'));
        assert.equal(await quoteLead.getAttribute('title'), null);
        assert.equal(await quoteLead.locator('.sr-only').textContent(), linkWords);
        assert.equal(await feed.locator('.cover-stands .md-quote').isVisible(), false);
        await more.click();
        assert.equal(await quoteLead.isVisible(), false);
        assert.equal((await feed.locator('.cover-stands .md-quote').innerText()).trim(), linkWords);

        await committed({
          method: 'stack_act', kind: 'stack.cover', operation_id: topic + '-empty-lead',
          sender: agent, message_id: root, args: { stands: '' },
        });
        await page.reload();
        const empty = feed.locator('.cover-lead-empty');
        await empty.waitFor();
        assert.equal(await empty.textContent(), 'not written yet');
        assert.equal(await feed.locator('.cover-heading .cover-label').textContent(), 'TL;DR');
        assert.equal(await feed.locator('.cover-refresh-glyph').count(), 1);
        await feed.screenshot({ path: join(output, width + '-tldr-empty.png') });
        console.log(`OK ${width}px, capped TL;DR with full text when opened and the empty state`);
      }
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  if (await exit !== 0) process.stderr.write(errors());
}
