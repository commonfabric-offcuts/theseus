import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(output);
assert.ok(['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const report = { engine, cases: [] };
let browser;
try {
  const { origin, actor } = await control({ method: 'ready' });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.browserVersion = browser.version();
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const phone = width === 390, key = `${width}-${colorScheme}`, topic = `picker-${key}`;
    await control({ method: 'light_outcome', outcome: `garden-${key}`, title: 'Garden', topic: { id: topic, title: 'Garden plans' } });
    const say = async body => {
      const result = await control({ method: 'agent_message', source: 'topic', sender: actor, topic_id: topic,
        body, read: true, divergence_reason: 'Independent fixture dossier.', operation_id: `${key}-${body}` });
      assert.equal(result.status, 'committed', JSON.stringify(result));
      return result.result.message_id;
    };
    const id = await say('Spring beds');
    const seed = await say('Planting notes');
    const context = await browser.newContext({ viewport: { width, height: 860 }, hasTouch: phone, isMobile: phone,
      colorScheme, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const desk = page.getByRole('dialog', { name: 'Tags', exact: true });
      const field = desk.getByRole('textbox');
      const tag = name => desk.getByRole('button', { name, exact: true });
      const done = tag('Done');
      const visibleChips = () => desk.locator('.dossier-tag-chips button:visible').allTextContents();
      const activate = locator => phone ? locator.tap() : locator.click();
      const open = async (message = id) => {
        const dossier = page.locator(`#messages .reply-stack[data-stack="${message}"]`);
        const head = dossier.locator('.stack-head');
        const opener = dossier.locator('[data-tool=menu]');
        if (phone) {
          await head.scrollIntoViewIfNeeded();
          const lit = await opener.count() && await opener.evaluate(button => {
            const box = button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
          });
          if (!lit) await dossier.locator('.message-card').first().locator('.message-time').tap();
        } else await head.hover();
        await activate(opener);
        await activate(page.getByRole('menuitem', { name: 'Tags…', exact: true }));
        await desk.waitFor();
        assert.equal(await opener.getAttribute('aria-expanded'), 'true');
        return opener;
      };
      const stored = async message => {
        const answer = await control({ method: 'agent_view', actor, name: 'topic_messages', args: { topic_id: topic, message_ids: [message] } });
        return (answer.items[0].acts.tags ?? []).map(row => row.name);
      };
      const create = async (name, useReturn = !phone) => {
        await field.fill(name);
        const choice = tag(`Add “${name}”`);
        await choice.waitFor();
        if (useReturn) await page.keyboard.press('Enter');
        else await choice.tap();
        await tag(name).waitFor();
        await page.waitForFunction(name => [...document.querySelectorAll('.dossier-tag-chips button')].some(button =>
          button.textContent === name && button.getAttribute('aria-pressed') === 'true'), name);
      };
      await open(seed);
      for (const name of ['Vegetables', 'Perennials', 'Sketches', 'Compost and mulch', 'Early planting']) await create(name);
      await activate(done);
      const opener = await open();
      await tag('Vegetables').waitFor();
      assert.equal(await desk.getByRole('heading', { name: 'Tags' }).count(), 1);
      assert.equal(await desk.locator('#dossier-tag-privacy').textContent(), 'Spring beds · your tags in Garden, only you see them');
      const original = await visibleChips();
      assert.equal(original.length, 5);
      const hasFocus = locator => locator.evaluate(node => node === document.activeElement);
      await page.keyboard.press('Shift+Tab');
      assert.ok(await hasFocus(done), 'Shift-Tab from the field wraps to Done');
      await page.keyboard.press('Tab');
      assert.ok(await hasFocus(field), 'Tab from Done wraps to the field');
      await page.keyboard.press('Tab');
      assert.ok(await hasFocus(tag(original[0])), 'Tab goes from the field to the first chip');
      const geometry = await desk.evaluate(node => {
        const r = node.getBoundingClientRect();
        return { bottom: r.bottom, top: r.top, right: r.right, sheet: node.classList.contains('menu-sheet') };
      });
      const anchor = await opener.boundingBox();
      assert.equal(geometry.sheet, phone);
      if (phone) {
        assert.ok(Math.abs(geometry.bottom - 860) < 2, JSON.stringify(geometry));
        assert.ok((await tag('Vegetables').boundingBox()).height >= 44);
        assert.ok((await done.boundingBox()).height >= 44);
      } else {
        assert.ok(Math.abs(geometry.right - anchor.x - anchor.width) < 2, JSON.stringify({ geometry, anchor }));
        assert.ok(Math.abs(geometry.top - anchor.y - anchor.height - 4) < 2 || Math.abs(geometry.bottom - anchor.y + 4) < 2);
        assert.equal(await done.locator('kbd').textContent(), '⌘↵');
      }
      await field.focus();
      await page.screenshot({ path: join(output, key + '-recent.png'), animations: 'disabled' });
      await field.fill('per');
      await desk.locator('.tag-match').waitFor();
      assert.equal(await desk.locator('.tag-match').textContent(), 'Perennials');
      await page.keyboard.press('ArrowDown');
      const focused = () => desk.evaluate(() => ({ words: document.activeElement.textContent, ring: document.activeElement.matches(':focus-visible') }));
      assert.deepEqual(await focused(), { words: 'Perennials', ring: true });
      await page.keyboard.press('Space');
      await page.waitForFunction(() => document.querySelector('.tag-match')?.getAttribute('aria-pressed') === 'true');
      assert.deepEqual(await stored(id), ['Perennials']);
      assert.equal(await desk.getByRole('status').textContent(), 'Tagged “Perennials”.');
      assert.deepEqual(await tag('Perennials').evaluate(button => {
        const check = getComputedStyle(button, '::before');
        return [check.content, check.visibility];
      }), ['"✓"', 'visible']);
      await page.keyboard.press('Meta+z');
      await page.waitForFunction(() => document.querySelector('.tag-match')?.getAttribute('aria-pressed') === 'false');
      assert.deepEqual(await stored(id), []);
      assert.equal(await desk.getByRole('status').textContent(), 'Removed “Perennials”.');
      assert.equal(await tag('Perennials').evaluate(button => getComputedStyle(button, '::before').visibility), 'hidden');
      await field.fill('');
      assert.deepEqual(await visibleChips(), original);
      await page.keyboard.press('ArrowDown');
      assert.deepEqual(await focused(), { words: original[0], ring: true });
      await page.keyboard.press('ArrowRight');
      assert.notEqual((await focused()).words, original[0]);
      assert.equal((await focused()).ring, true);
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.activeElement.getAttribute('aria-pressed') === 'true');
      assert.deepEqual(await visibleChips(), original);
      await field.fill('Trash');
      await desk.getByRole('status').getByText('Use Move to Trash for this place.').waitFor();
      await field.fill('Weekend work');
      const add = tag('Add “Weekend work”');
      await add.waitFor();
      await page.keyboard.press('Tab');
      assert.ok(await hasFocus(add), 'Tab goes from the field to Add when no chip matches');
      await page.keyboard.press('Tab');
      assert.ok(await hasFocus(done), 'Tab goes from Add to Done');
      await page.keyboard.press('Tab');
      assert.ok(await hasFocus(field), 'Done wraps while Add is shown');
      await create('Weekend work');
      assert.ok((await stored(id)).includes('Weekend work'));
      assert.equal(await desk.getByRole('status').textContent(), 'Tagged “Weekend work”.');
      await page.screenshot({ path: join(output, key + '-tagged.png'), animations: 'disabled' });
      if (key === '1280-light') {
        // Tab A still holds the receipt for adding Weekend work at revision 1.
        // Tab B clears and reapplies it before a prefix read refreshes A.
        const other = await context.newPage();
        try {
          await other.goto(origin + '/?topic=' + topic);
          await other.locator('body[data-ready=true]').waitFor();
          const sameDossier = other.locator(`#messages .reply-stack[data-stack="${id}"]`);
          await sameDossier.locator('.stack-head').hover();
          await sameDossier.locator('[data-tool=menu]').click();
          await other.getByRole('menuitem', { name: 'Tags…', exact: true }).click();
          const otherChip = pressed => other.getByRole('button', { name: 'Weekend work', exact: true, pressed });
          await otherChip(true).click();
          await otherChip(false).click();
          await otherChip(true).waitFor();
        } finally {
          await other.close();
        }
        const prefixRead = response => new URL(response.url()).pathname === '/api/view' &&
          response.request().postDataJSON()?.name === 'dossier_tag_names' &&
          response.request().postDataJSON()?.args.prefix === 'Weekend work';
        const prefix = page.waitForResponse(prefixRead);
        await field.fill('Weekend work');
        assert.equal((await (await prefix).json()).exact.tag_revision, 3);
        const tagWrite = request => new URL(request.url()).pathname === '/api/command' && request.postDataJSON()?.kind === 'stack.tag';
        const restored = page.waitForResponse(response => tagWrite(response.request()));
        const refreshed = page.waitForResponse(prefixRead);
        const selected = tag('Weekend work');
        await selected.focus();
        await page.keyboard.press('Meta+z');
        const response = await restored;
        const result = await response.json();
        assert.equal(response.request().postDataJSON().expected.tag_revision, 1, 'Undo keeps the original receipt revision');
        assert.equal(result.error?.code, 'REVISION_CONFLICT');
        assert.equal((await (await refreshed).json()).exact.tag_revision, 3);
        assert.ok((await stored(id)).includes('Weekend work'));
        await selected.waitFor();
        await selected.focus();
        assert.equal(await selected.evaluate(button => button === document.activeElement), true);
        const attempts = [];
        page.on('request', request => { if (tagWrite(request)) attempts.push(request.postDataJSON()); });
        await page.keyboard.press('Meta+z');
        const confirmed = await control({ method: 'agent_view', actor, name: 'dossier_tag_names',
          args: { workspace_id: 'garden-' + key, message_id: id, prefix: 'Weekend work' } });
        assert.deepEqual(attempts, []);
        assert.equal(confirmed.exact.tag_revision, 3);
        assert.equal(confirmed.exact.applied, true);
        report.twoTabUndo = { originalRevision: 1, interveningRevision: 3, refusal: result.error.code,
          finalRevision: confirmed.exact.tag_revision, finalApplied: confirmed.exact.applied };
      }
      await page.keyboard.press('Escape');
      assert.equal(await opener.getAttribute('aria-expanded'), 'false');
      assert.equal(await opener.evaluate(button => button === document.activeElement), true);
      await open();
      assert.equal(await tag('Weekend work').getAttribute('aria-pressed'), 'true');
      await page.keyboard.press('Meta+Enter');
      await desk.waitFor({ state: 'hidden' });
      assert.deepEqual(errors, []);
      report.cases.push({ key, geometry, initial: original, stored: await stored(id), keyboardRing: true });
      console.log('PASS', key);
    } catch (error) {
      report.failure = error.stack;
      await context.pages()[0]?.screenshot({ path: join(output, key + '-failure.png'), animations: 'disabled' }).catch(() => {});
      throw error;
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  await writeFile(join(output, 'tags-picker.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.equal(report.fixture.code, 0);
console.log(engine, report.cases.length, 'Tags picker cells passed');
