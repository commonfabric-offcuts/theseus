import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine, mode = 'candidate'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
assert.ok(['baseline', 'candidate'].includes(mode));
const baseline = mode === 'baseline';
await mkdir(output, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, mode, cases: [] };
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const prose = '👋 Check the **original schedule** and record its changes before the afternoon transfer, then take the signed register to the next station and leave a copy in the public reading room.';
  const item = '- Pack the **original journal**.';
  const table = '| Ridge | **Open** |';
  const strip = '| Now | Check the **station time** |';
  const bar = '| Morning | 84 |';
  const settled = 'The station **agreed**.';
  const wait = 'Will the **owner confirm** the schedule?';
  const fields = new Map([
    ['prose', ['stands', prose]], ['list', ['section.why', item]],
    ['table', ['section.what', '| Station | Condition |\n| --- | --- |\n' + table]],
    ['strip', ['section.how', '| Slot | Work |\n| --- | --- |\n' + strip + '\n| Next | File the register |']],
    ['bar', ['section.log', '## Reading volume {bars}\n\n| Period | Count |\n| --- | --- |\n' + bar + '\n| Evening | 21 |']],
    ['settled', ['section.settled', settled]], ['wait', ['wait.0', wait]], ['Reader', ['stands', prose]],
  ]);
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

  for (const [width, colorScheme] of [[390, 'dark'], [1280, 'light'], [390, 'light'], [1280, 'dark']]) {
    const label = width + '-' + colorScheme;
    const topic = 'cover-light-return-' + label;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Station schedule' }] });
    const committed = async request => {
      const receipt = await control(request);
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const post = (operation, sender, body, extra = {}) => committed({
      method: 'agent_message', operation_id: topic + '-' + operation, topic_id: topic,
      source: 'topic', join: true, body, sender, read: true, ...extra,
    });
    const { message_id: root } = await post('root', agent, 'Confirm the station schedule.', {
      divergence_reason: 'Independent cover Light fixture.',
    });
    const { message_id: reply } = await post('reply', agent, 'The schedule is on the cover.', {
      reply_to: root, reply_without_quote: 'Answer the whole fixture request.',
    });
    const act = (operation, args) => committed({ method: 'stack_act', kind: 'stack.' + operation,
      operation_id: topic + '-' + operation, sender: agent, message_id: root, args });
    await act('birth', { reply_id: reply, nature: 'Build', done_when: 'The review is finished.', stands: prose });
    const { cover_revision: revision } = await act('cover', { stands: prose, sections: {
      why: item,
      what: '| Station | Condition |\n| --- | --- |\n' + table,
      how: '| Slot | Work |\n| --- | --- |\n' + strip + '\n| Next | File the register |',
      log: '## Reading volume {bars}\n\n| Period | Count |\n| --- | --- |\n' + bar + '\n| Evening | 21 |',
      settled,
    }, waiting: [{ text: wait, default: 'Keep the current schedule.' }] });
    const context = await browser.newContext({ viewport: { width, height: 940 }, colorScheme, reducedMotion: 'reduce' });
    const page = await context.newPage(), info = { width, colorScheme, sections: [], errors: [] };
    report.cases.push(info);
    try {
      page.setDefaultTimeout(8500);
      page.on('pageerror', error => info.errors.push(error.message));
      await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const feed = page.locator(`#messages .reply-stack[data-stack="${root}"] > .dossier-cover`);
      await page.addInitScript(scheme => {
        if (scheme === 'light') localStorage.setItem('theseus-look', 'paper');
        localStorage.setItem('theseus-agent-colors', 'vivid');
        localStorage.setItem('theseus-light-colour', 'darker');
      }, colorScheme);
      const reader = page.locator('#reader-cover > .dossier-cover');
      const quotes = [];
      const textarea = page.locator(`#reply-${root}-writing-body`);
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      async function hoverWords(words) {
        await words.scrollIntoViewIfNeeded();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const point = await words.evaluate(node => {
          const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
          let text;
          while ((text = walker.nextNode()) && !text.data.trim()) { /* Find the first visible words. */ }
          const range = document.createRange();
          range.setStart(text, 0);
          range.setEnd(text, Math.min(text.length, 4));
          const rect = range.getClientRects()[0];
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        });
        await page.mouse.move(Math.max(1, point.x - 8), point.y);
        await page.mouse.move(point.x, point.y);
      }
      const litText = () => page.evaluate(() => [...(CSS.highlights.get('cover-lit-passage') ?? [])]
        .map(range => range.toString().trim()).join('\n'));
      async function verifyQuote(name, words, excerpt, section, { shape, heading, shown = feed, draftBefore } = {}) {
        if (heading) await heading.focus();
        else await page.evaluate(() => document.activeElement.blur());
        const earlier = draftBefore ?? (await textarea.isVisible() ? await textarea.inputValue() : '');
        await hoverWords(words);
        const highlighted = await litText();
        const layers = await shown.evaluate(cover => [cover, ...cover.querySelectorAll('[style]')]
          .filter(node => node.style.backgroundImage.includes('linear-gradient')).map(node => node.style.backgroundSize));
        const details = { name, highlighted, layers };
        if (shape) details.shape = await shown.locator('.cover-light-row').count();
        if (['prose', 'strip', 'table', 'Reader'].includes(name)) {
          await page.screenshot({ path: join(output, label + '-' + name + '.png'), animations: 'disabled' });
        }
        await page.keyboard.press('Enter');
        const block = excerpt.split('\n').map(line => '> ' + line).join('\n') + '\n\n';
        const gap = earlier && !earlier.endsWith('\n\n') ? earlier.endsWith('\n') ? '\n' : '\n\n' : '';
        const wanted = earlier + gap + block;
        const quoted = await page.waitForFunction(({ id, wanted }) =>
          document.getElementById(id)?.value === wanted, { id: `reply-${root}-writing-body`, wanted },
          { timeout: baseline ? 900 : 4800 }).then(() => true, () => false);
        details.quoted = quoted;
        info.sections.push(details);
        if (baseline && await page.locator('#new-message-sheet[open]').isVisible()) {
          await page.keyboard.press('Escape');
          await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
        }
        if (!baseline) {
          if (!quoted) {
            details.actual = await textarea.inputValue().catch(() => null);
            details.wanted = wanted;
            details.readerOpen = await page.locator('#reader[open]').count();
          }
          assert.ok(quoted, `${name} did not quote the authored passage: ${JSON.stringify(details)}`);
          assert.ok(highlighted, `${name} did not light`);
          if (name === 'prose') assert.ok(layers.some(layer => layer.includes(',')), JSON.stringify(details));
          if (shape) assert.equal(details.shape, 1);
          const [part, field] = fields.get(name);
          const at = field.indexOf(excerpt);
          assert.ok(at >= 0);
          const start = Array.from(field.slice(0, at)).length;
          quotes.push({ source: { kind: 'cover', id: root, revision, part },
            start, end: start + Array.from(excerpt).length, excerpt, section });
        }
      }
      const sectionOf = (shown, key) => shown.locator(`[data-cover-quote-part="section.${key}"]`);
      const disclosureOf = (shown, label) => shown.locator('.cover-structured-section')
        .filter({ has: page.getByText(label, { exact: true }) }).locator(':scope > summary');
      const openField = async (shown, label) => {
        const heading = disclosureOf(shown, label);
        if (!await heading.evaluate(node => node.parentElement.open)) await heading.click();
        return heading;
      };
      await verifyQuote('prose', feed.locator('[data-cover-quote-part=stands] .md-p'), prose, 'Where it stands');
      const heading = await openField(feed, 'Why');
      await verifyQuote('list', sectionOf(feed, 'why').locator('.md-item-words'), item, 'Why', { heading });
      await openField(feed, 'What');
      await verifyQuote('table', sectionOf(feed, 'what').getByText('Ridge', { exact: true }), table, 'What',
        { heading: disclosureOf(feed, 'What') });
      await verifyQuote('strip', sectionOf(feed, 'how').locator('.cover-slot-detail').first(), strip, 'How',
        { heading: disclosureOf(feed, 'How'), shape: 'strip' });
      const log = disclosureOf(feed, 'Log');
      const bars = sectionOf(feed, 'log').locator('.cover-bar-readout').first();
      assert.ok(await bars.isVisible(), 'bar labels and values are readable immediately');
      await verifyQuote('bar', bars.getByText('Morning', { exact: true }), bar, 'Log', { shape: 'bars', heading: log });
      await openField(feed, 'Settled');
      await verifyQuote('settled', sectionOf(feed, 'settled').getByText('The station agreed.', { exact: true }), settled, 'Settled');
      await verifyQuote('wait', feed.locator('[data-cover-quote-part="wait.0"]'), wait, 'Waiting');
      const marker = 'Existing draft before Reader. ' + label + '.';
      const draftBefore = await textarea.isVisible() ? await textarea.inputValue() + marker : '';
      if (draftBefore) await textarea.fill(draftBefore);
      const sourceWords = page.locator(`#messages .message-card[data-id="${root}"] > .message-preview`);
      if (!await textarea.isVisible()) {
        await sourceWords.click();
        await textarea.waitFor();
      }
      await sourceWords.click();
      await page.locator('#reader[open] #reader-cover-line').click();
      await reader.waitFor();
      if (!baseline) {
        const palette = await reader.evaluate(cover => {
          const pane = cover.closest('.message-pane');
          const light = node => getComputedStyle(node).getPropertyValue('--pointer-lit-field').trim();
          return { cover: light(cover), pane: light(pane) };
        });
        assert.ok(palette.pane);
        // Vivid + Darker uses a dedicated shade on both cover surfaces.
        assert.equal(palette.cover, '#1a1d1e');
        assert.equal(await feed.evaluate(node => getComputedStyle(node).getPropertyValue('--pointer-lit-field').trim()), palette.cover);
      }
      await verifyQuote('Reader', reader.locator('[data-cover-quote-part=stands] .md-p'), prose, 'Where it stands', { shown: reader, draftBefore });
      if (!baseline) {
        await page.locator(`#reply-${root}-send`).click();
        let sent;
        for (let attempt = 0; attempt < 60 && !sent; attempt++) {
          const view = await control({ method: 'agent_view', actor, name: 'topic_messages',
            args: { topic_id: topic, direction: 'before', limit: 50 } });
          sent = view.items.find(message => message.body?.includes(marker));
          if (!sent) await page.waitForTimeout(100);
        }
        assert.equal(sent?.reply_to, root);
        const source = await control({ method: 'agent_view', actor, name: 'source',
          args: { source_ref: { kind: 'message', id: sent.id } } });
        assert.deepEqual(source.quotes, quotes);
      }
      assert.deepEqual(info.errors, []);
      console.log(engine, label, JSON.stringify(info.sections));
    } catch (error) {
      info.failure = error.message;
      await page.screenshot({ path: join(output, label + '-failure.png') }).catch(() => {});
      throw error;
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.fixture, { code: 0, signal: null });
  assert.equal(errors(), '');
}
