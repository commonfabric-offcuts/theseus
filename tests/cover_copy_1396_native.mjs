import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: type } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const results = [], errors = [];
const draft = ['Hello team,', '', '  Here is the reference for Friday’s workshop.',
  'Workshop'.repeat(23), '', 'Bring the following supplies.', '• Paper', '• Pens',
  '• Markers', '• Tape', '• Scissors', '', 'Meet in the courtyard.', 'See you there!', '  Sam  ', ''].join('\n');
const fenced = '```text\n' + draft + '\n```';
const question = 'Send the workshop reminder?';
const bareDraft = Array.from({ length: 18 }, (_, i) => 'Workshop reminder line ' + (i + 1)).join('\n');
const sameTitle = '~~~Meet at noon.~~~';
const literalStands = 'Before **literal**\n~~~html\n<button>Run</button>\n~~~\n~~~text\nCopy beside HTML\n~~~\nAfter *literal*';
const section = 'agenda'.repeat(34);
const notes = 'Opening notes\n\n~~~\n' + section + '\n~~~\n\nClosing notes';
async function quoteAcrossFence(page, details) {
  const edge = (node, end) => {
    const range = document.createRange();
    range.selectNodeContents(node.firstChild);
    range.collapse(!end);
    const rect = range.getBoundingClientRect();
    return { x: rect.left + (end ? -1 : 1), y: rect.top + rect.height / 2 };
  };
  const lines = details.locator('.cover-section-body .md-p');
  await details.scrollIntoViewIfNeeded();
  const start = await lines.first().evaluate(edge, false), end = await lines.last().evaluate(edge, true);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 15 });
  await page.mouse.up();
  assert.match(await page.evaluate(() => getSelection().toString()), /Opening notes[\s\S]*Closing notes/);
  const saved = page.waitForResponse(response => {
    if (!response.url().endsWith('/api/command')) return false;
    const command = response.request().postDataJSON();
    return command?.kind === 'draft.save' && command.args.quotes?.[0]?.excerpt === notes;
  });
  await page.keyboard.press('Enter');
  const field = page.locator('#messages [id^="reply-"][id$="-writing-body"]:visible');
  assert.equal(await field.inputValue(), notes.split('\n').map(line => '> ' + line).join('\n') + '\n\n');
  assert.equal((await (await saved).json()).status, 'committed');
}
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  for (const kind of ['ask', 'payload-black', 'payload-paper', 'mixed', 'bare-ask', 'payload-same']) {
    const topic = 'cover-copy-' + kind;
    const [created] = await control({ method: 'navigation_topics', topics: [{ id: topic,
      title: 'Workshop reminder', participants: [agent] }] });
    const commit = async (key, request) => {
      const receipt = await control({ operation_id: topic + '-' + key, sender: agent, ...request });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const post = { method: 'agent_message', topic_id: topic, join: true };
    if (kind.startsWith('payload-')) {
      const root = created.result.message_id;
      const same = kind === 'payload-same';
      const reply = await commit('draft', { ...post, body: same ? sameTitle : 'Draft for Friday\n\n' + fenced,
        source: 'topic', reply_to: root, reply_without_quote: 'Please check the draft.' });
      await commit('name', { method: 'stack_act', kind: 'stack.name', message_id: root, args: { name: 'Workshop reminder' } });
      await commit('cover', { method: 'stack_act', kind: 'stack.cover', message_id: root,
        args: { nature: 'Design', stands: same ? literalStands : 'The reminder is ready to review.', sections: { what: notes },
          payload: { kind: 'preview', text: same ? sameTitle : 'Check the workshop reminder', message_id: reply.message_id } } });
    } else {
      const bare = kind === 'bare-ask';
      await commit('ask', { ...post, whole_topic: true, read: true,
        body: bare ? '~~~text\n' + bareDraft + '\n~~~'
          : question + '\n\n' + fenced + (kind === 'mixed' ? '\n\nAnother version\n\n~~~Later~~~' : ''),
        post_args: { addressees: [actor], intent: 'ask', divergence_reason: 'Keep the reminder in its own dossier.',
          ask_wait: { root_id: null, cover_revision: 0, questions: [
            { actor_id: actor, text: bare ? '~~~text' : question, options: ['Send', 'Revise'], default: 'Send', reason: null },
          ] } } });
    }
  }
  browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce', colorScheme: 'light' });
    // Capture exactly what a real gesture passes to the API without changing the user's clipboard.
    await context.addInitScript(value => {
      if (window !== window.top) return; // Leave sandboxed HTML previews alone.
      localStorage.setItem('theseus-look', value);
      window.writes = [];
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => {
        if (window.denyCopy) throw new Error('Clipboard unavailable');
        window.writes.push(text);
      } } });
    }, look);
    const press = node => phone ? node.tap() : node.click();
    const copy = async (button, expected, keyboard = false) => {
      const page = button.page();
      if (keyboard && !phone) {
        await page.mouse.move(1, 1);
        await button.focus();
        assert.equal(await button.evaluate(node => getComputedStyle(node).opacity), '1');
        await button.press('Enter');
      } else await press(button);
      assert.deepEqual(await page.evaluate(() => window.writes.splice(0)), [expected]);
      assert.equal(await button.getAttribute('data-label'), 'Copied');
    };
    const check = async (fence, key) => {
      const button = fence.locator('.fence-copy');
      await fence.scrollIntoViewIfNeeded();
      if (!phone) await fence.hover();
      const layout = await fence.evaluate(node => {
        const pre = node.querySelector('.md-pre'), control = node.querySelector('button');
        const card = node.closest('.dossier-cover').getBoundingClientRect();
        const rect = node.getBoundingClientRect(), icon = control.getBoundingClientRect();
        return { wrap: getComputedStyle(pre).whiteSpace, breaks: getComputedStyle(pre).overflowWrap,
          overflow: pre.scrollWidth - pre.clientWidth, opacity: getComputedStyle(control).opacity,
          inside: rect.left >= card.left - 1 && rect.right <= card.right + 1 && card.right <= innerWidth + 1,
          clear: pre.getBoundingClientRect().right <= icon.left + 1, button: icon.width };
      });
      results.push({ key, ...layout });
      assert.equal(layout.wrap, 'pre-wrap');
      assert.equal(layout.breaks, 'anywhere');
      assert.equal(layout.opacity, '1');
      assert.ok(layout.inside && layout.clear && layout.overflow <= 1 && (!phone || layout.button >= 44), JSON.stringify(layout));
      return button;
    };
    for (const kind of ['ask', 'payload', 'mixed', 'bare-ask', 'payload-same']) {
      const key = [width, look, kind].join('-');
      // Keep each fixture's reads and draft saves in its own document.
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => errors.push({ key, message: error.message }));
      const topic = kind === 'payload' ? kind + '-' + look : kind;
      await page.goto(origin + '/?topic=cover-copy-' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      const row = page.locator('#messages .dossier-cover ' + (kind.startsWith('payload') ? '.cover-payload' : '.cover-wait'));
      const fence = row.locator('.cover-choice-message .md-fence').first();
      const more = row.locator('.cover-choice-more'), message = row.getByRole('button', { name: 'Copy message', exact: true });
      await row.locator('.cover-choice-message').waitFor();
      await page.screenshot({ path: join(out, key + '.png'), animations: 'disabled' });
      const button = await check(fence, key);
      if (kind === 'mixed') {
        assert.equal(await message.count(), 0);
        for (let cycle = 0; cycle < 2; cycle++) {
          assert.ok(!(await fence.textContent()).includes('Sam'));
          await copy(button, draft);
          await press(more);
          assert.equal(await fence.textContent(), draft);
          await copy(button, draft, true);
          await copy(row.locator('.md-fence').last().locator('button'), 'Later');
          await press(more);
        }
      } else {
        const expected = kind === 'bare-ask' ? bareDraft : kind === 'payload-same' ? 'Meet at noon.' : draft;
        assert.equal(await more.count(), 0);
        assert.equal(await fence.textContent(), expected);
        assert.ok(await message.isVisible());
        await copy(button, expected);
        await copy(button, expected, true);
        await message.scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(out, key + '-action.png'), animations: 'disabled' });
        await copy(message, expected);
        await copy(message, expected, true);
        if (kind === 'payload-same') {
          const stands = page.locator('#messages .cover-stands');
          // WebKit shows literal source when it cannot isolate the preview's network.
          const html = stands.locator('.html-block');
          await html.locator('iframe[style*="height"], .html-refusal').waitFor({ state: 'attached' });
          if (await html.locator('.html-refusal').count()) {
            assert.equal(engine, 'webkit');
            assert.equal(await html.locator('iframe, button').count(), 0);
            assert.match(await html.textContent(), /cannot isolate/);
            assert.equal(await html.locator('.md-pre').textContent(), '~~~html\n<button>Run</button>\n~~~');
          } else assert.equal(await html.locator('iframe').getAttribute('sandbox'), 'allow-scripts');
          assert.match(await stands.textContent(), /Before \*\*literal\*\*/);
          assert.match(await stands.textContent(), /After \*literal\*/);
          const alongside = stands.locator('.md-fence').filter({ hasText: 'Copy beside HTML' });
          await copy(await check(alongside, key + '-stands'), 'Copy beside HTML');
        }
        if (!phone && kind === 'ask') {
          await page.emulateMedia({ colorScheme: 'dark' });
          await page.evaluate(() => { window.denyCopy = true; });
          await message.press('Enter');
          assert.equal(await message.getAttribute('data-label'), 'Copy failed');
          const colors = () => message.evaluate(node => {
            const style = getComputedStyle(node);
            return [style.color, style.backgroundColor];
          });
          const focused = await colors();
          await page.keyboard.press('Tab');
          const idle = await colors();
          await message.hover();
          await page.screenshot({ path: join(out, key + '-denied.png'), animations: 'disabled' });
          assert.deepEqual(await colors(), idle, 'hover keeps the failure palette');
          assert.deepEqual(focused, idle, 'focus keeps the failure palette');
          await page.evaluate(() => { window.denyCopy = false; });
          await copy(message, draft);
        }
        if (kind === 'payload') {
          const details = page.locator('#messages .cover-structured-section').filter({ hasText: section });
          if (await details.getAttribute('open') === null) await press(details.locator('summary'));
          await copy(await check(details.locator('.md-fence'), key + '-section'), section);
          if (!phone) await quoteAcrossFence(page, details);
        }
      }
      await page.close();
      console.log(key, 'ok');
    }
    await context.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, results, errors }, null, 2));
}
