import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
assert.ok(output, 'Provide an evidence directory.');
await mkdir(output, { recursive: true });
const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);

const url = 'https://www.bbc.com/news';
const inline = url + '/articles/' + 'frontpage'.repeat(15);
const realWords = 'The end of a terrible era.\nI hope.';
const before = 'The first words are exact.';
const after = 'The words after the link are exact.';
const prose = before + '\n' + url + '\n' + after + '\nFor this story read ' + inline + ' today.';
const named = realWords + '\n[BBC News](' + url + ')';
const variants = { article: realWords + '\n' + url, prose, alone: url };
const title = 'Netanyahu is officially kaput';
const families = [
  ['broadsheet', 'playfair-display', 'broadsheet-link'],
  ['poster', 'anton', 'design-poster-link'],
  ['clipping', 'caveat', 'design-clipping-link'],
  ['editorial', 'fraunces', 'design-editorial-link'],
  ['swiss', 'archivo-black', 'design-swiss-link'],
  ['night', 'dm-serif-display', 'design-night-link'],
  ['riso', 'archivo-black', 'design-riso-link'],
  ['telegram', 'special-elite', 'design-telegram-link'],
];
const records = new Map(), results = [];

try {
  const { origin, actor } = await control({ method: 'ready' });
  for (const [family, face, slot] of families) {
    for (const [kind, body] of Object.entries(family === 'broadsheet' ? { ...variants, named } : variants)) {
      const topic = 'design831-' + family + '-' + kind;
      await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Designed story link fixture' }] });
      const sent = await control({ method: 'agent_message', topic_id: topic, operation_id: topic + '-send',
        sender: 'person', source: 'topic', read: true, body,
        attachments: [{ name: 'Story screenshot.png', image: 'screen.png' }] });
      assert.equal(sent.status, 'committed', JSON.stringify(sent));
      const id = sent.result.message_id;
      if (kind !== 'alone') {
        const namedDossier = await control({ method: 'stack_act', sender: actor, kind: 'stack.name',
          operation_id: topic + '-name', message_id: id, args: { name: title } });
        assert.equal(namedDossier.status, 'committed', JSON.stringify(namedDossier));
      }
      records.set(id, { topic, kind, body, slot, design: { family, face, crop: 'whole', loudness: 1, seed: 42,
        palette: { ground: '#f4ede0', ink: '#2b211b', accent: '#802525' } } });
    }
  }

  for (const [width, engine] of [[1280, chromium], [390, webkit]]) {
    const phone = width === 390;
    const browser = await engine.launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
    try {
      const page = await browser.newPage({ viewport: { width, height: 875 }, isMobile: phone, hasTouch: phone,
        colorScheme: phone ? 'dark' : 'light', reducedMotion: 'reduce' });
      page.setDefaultTimeout(9000);
      await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), phone ? 'bookends' : 'paper');
      await page.route('**/api/view', async route => {
        const { name } = route.request().postDataJSON();
        if (!['topic_opening', 'topic_dossiers', 'topic_messages'].includes(name)) return route.continue();
        const response = await route.fetch();
        const payload = await response.json();
        for (const item of (name === 'topic_opening' ? payload.feed?.items : payload.items) ?? []) {
          const record = records.get(item.id);
          if (record) item.design = record.design;
        }
        await route.fulfill({ response, json: payload });
      });
      for (const [id, { topic, kind, body, slot, design }] of records) {
        const result = { width, family: design.family, kind };
        results.push(result);
        try {
          await page.goto(origin + '/?topic=' + topic);
          const card = page.locator(`#messages .message-card[data-id="${id}"]`);
          const frame = card.locator(':scope > .designed-card');
          const photo = frame.locator('img.image-thumb');
          await photo.waitFor();
          await photo.evaluate(node => node.decode());
          const article = frame.locator('.' + slot);
          assert.equal(await article.count(), 1);
          assert.equal(await article.getAttribute('href'), url);
          assert.equal(await article.textContent(), kind === 'named' ? 'BBC News' : 'bbc.com ↗');
          assert.equal(await frame.locator(`a[href="${url}"]`).count(), 1);
          const plain = card.locator(':scope > .message-preview');
          assert.equal(await plain.getAttribute('hidden'), 'until-found');
          const originalLink = kind === 'named' ? `[BBC News](${url})` : url;
          const linkSource = await article.evaluate(async anchor => {
            const { drawnRevision, drawnText, sourcePosition } = await import('/message-format.mjs');
            const label = anchor.firstChild;
            const start = sourcePosition(label, 1);
            const end = sourcePosition(label, 2, true);
            return { start, words: drawnText(anchor).slice(start, end), revision: drawnRevision(anchor) };
          });
          assert.deepEqual(linkSource, { start: body.indexOf(originalLink), words: originalLink, revision: 1 });
          const copy = frame.locator('[data-designed-words]:not(.design-story-link)');
          if (kind === 'alone') {
            assert.equal(await copy.count(), 0);
            assert.doesNotMatch(await frame.textContent(), /https?:\/\//i);
          } else {
            const visibleWords = await copy.textContent();
            if (kind === 'article' || kind === 'named') assert.equal(visibleWords, realWords);
            if (kind === 'prose') {
              const link = copy.locator(`a[href="${inline}"]`);
              assert.equal(await link.textContent(), inline);
              const styles = await link.evaluate(node => {
                const style = getComputedStyle(node);
                return [style.fontFamily, style.overflowWrap, style.textTransform];
              });
              assert.match(styles[0], /sans-serif/);
              assert.deepEqual(styles.slice(1), ['anywhere', 'none']);
              assert.equal(await copy.locator(`a[href="${url}"]`).count(), 0);
              const offsets = await copy.evaluate(async (words, lines) => {
                const { drawnRevision, sourcePosition } = await import('/message-format.mjs');
                const walker = document.createTreeWalker(words, NodeFilter.SHOW_TEXT);
                const starts = {};
                for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                  for (const line of lines) {
                    const at = node.data.indexOf(line);
                    if (at >= 0) starts[line] = sourcePosition(node, at);
                  }
                }
                return { starts, revision: drawnRevision(words) };
              }, [before, after]);
              assert.deepEqual(offsets, { starts: { [before]: 0, [after]: body.indexOf(after) }, revision: 1 });
            }
          }
          const boxes = await frame.evaluate(node => {
            const rect = node.getBoundingClientRect();
            return { fitsPage: document.documentElement.scrollWidth <= innerWidth + 1,
              fitsFrame: node.scrollWidth <= Math.ceil(rect.width) + 1 };
          });
          assert.deepEqual(boxes, { fitsPage: true, fitsFrame: true });
          if (kind === 'article') await frame.screenshot({ path: join(output, `${width}-${design.family}.png`) });
          const toggle = card.getByRole('button', { name: 'See the plain message' });
          if (phone) await toggle.tap();
          else await toggle.click();
          assert.equal(await plain.getAttribute('hidden'), null);
          assert.equal(await plain.evaluate(async node => (await import('/message-format.mjs')).drawnText(node)), body);
          result.passed = true;
          console.log(`${width} ${design.family} ${kind} passed`);
        } catch (error) {
          result.error = error.stack;
          await page.screenshot({ path: join(output, `${width}-${design.family}-${kind}-failed.png`) });
          throw error;
        }
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  fixture.stdin.end();
  await writeFile(join(output, 'RESULT.json'), JSON.stringify(results, null, 2) + '\n');
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
