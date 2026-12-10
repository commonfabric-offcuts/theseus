import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, filter = ''] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const results = [];
const cases = [
  { label: 'bookends-light', launcher: chromium, width: 1280, scheme: 'light' },
  { label: 'paper-dark', launcher: chromium, width: 1280, scheme: 'dark' },
  { label: 'phone', launcher: webkit, width: 390, scheme: 'light' },
];
const separated = (one, other) => one.y + one.height <= other.y || other.y + other.height <= one.y ||
  one.x + one.width <= other.x || other.x + other.width <= one.x;
for (const { label, launcher, width, scheme } of cases.filter(item => item.label.includes(filter))) {
  const phone = width < 761;
  const browser = await launcher.launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const { first, other, go } = await fixture.control({ method: 'agent-card-waits' });
    const distant = await fixture.control({ method: 'agent-question-distant-preview', delivered_in_reply: true });
    const context = await browser.newContext({ viewport: { width, height: 880 }, colorScheme: scheme,
      hasTouch: phone, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [], reads = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/view', async route => {
      if (route.request().postDataJSON()?.name === 'for_you') {
        reads.push(await page.locator('body').getAttribute('data-ready'));
      }
      await route.continue();
    });
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    const panel = page.locator('.for-you-window');
    if (phone) {
      assert.equal(await panel.count(), 0);
      assert.deepEqual(reads, []);
      results.push({ label, reads });
      continue;
    }
    // The feed's document observer can reposition the window after any DOM write.
    // Repositioning an unchanged window must not feed another mutation back to it.
    const placement = await page.evaluate(async () => {
      const entry = document.querySelector('script[type="module"][src]').src;
      const { FloatingWindow } = await import(new URL('floating-window.mjs', entry));
      const layer = document.createElement('div');
      const frame = new FloatingWindow({ layer, label: 'Placement check',
        saved: { width: 344, height: 300, folded: true },
        onClose() {}, onMore() {}, changed() {} });
      layer.append(frame.panel);
      document.body.append(layer);
      const width = 359.6666666666667, height = 224.6666666666667;
      let dockY = 604.6666666666666;
      frame.dockedPosition = () => ({ x: 2.3333333333333335, y: dockY });
      frame.place({ width, height });
      const inlineStyle = frame.panel.style;
      const writes = [];
      Object.defineProperty(frame.panel, 'style', { value: new Proxy(inlineStyle, {
        get: (style, name) => Reflect.get(style, name, style),
        set: (style, name, value) => {
          writes.push(name);
          return Reflect.set(style, name, value, style);
        },
      }) });
      const settle = async change => {
        let rounds = 0;
        const observer = new MutationObserver(() => {
          if (++rounds === 10) observer.disconnect();
          else frame.place();
        });
        observer.observe(layer, { subtree: true, attributes: true });
        change();
        frame.place();
        await new Promise(resolve => requestAnimationFrame(resolve));
        observer.disconnect();
        return rounds;
      };
      const openRounds = await settle(() => { frame.state.folded = false; });
      const expanded = frame.title.getAttribute('aria-expanded');
      const moveRounds = await settle(() => { dockY = 598.3333333333334; });
      const { width: shownWidth, height: shownHeight } = frame.panel.getBoundingClientRect();
      const y = new DOMMatrix(getComputedStyle(frame.panel).transform).m42;
      writes.length = 0;
      const steadyRounds = await settle(() => {});
      layer.remove();
      return { openRounds, moveRounds, steadyRounds, writes, expanded, shownWidth, shownHeight, y };
    });
    assert.equal(placement.openRounds, 1, JSON.stringify(placement));
    assert.equal(placement.moveRounds, 1, JSON.stringify(placement));
    assert.deepEqual(placement.writes, [], JSON.stringify(placement));
    assert.equal(placement.steadyRounds, 0, JSON.stringify(placement));
    assert.equal(placement.expanded, 'true');
    assert.ok(Math.abs(placement.shownWidth - 359.6666666666667) < 0.05, JSON.stringify(placement));
    assert.ok(Math.abs(placement.shownHeight - 224.6666666666667) < 0.05, JSON.stringify(placement));
    assert.ok(Math.abs(placement.y - 606.3333333333334) < 0.05, JSON.stringify(placement));
    const destination = await context.newPage();
    destination.setDefaultTimeout(15000);
    try {
      await destination.goto(origin + '/?topic=t1');
      const incoming = destination.locator('.for-you-window');
      await incoming.locator('.floating-window-title').click();
      const link = incoming.locator(`[data-dossier="${distant.root}"] a.for-you-dossier`);
      assert.notEqual(distant.source, distant.root);
      const href = new URL(await link.getAttribute('href'), origin);
      assert.equal(href.searchParams.get('message'), distant.root, 'the footer uses the dossier root of the preview reply');
      assert.equal(href.searchParams.get('land'), 'dossier');
      const opened = destination.waitForResponse(response => {
        if (!response.url().endsWith('/api/view')) return false;
        const read = response.request().postDataJSON();
        return read?.name === 'topic_messages' && read.args?.topic_id === distant.topic &&
          read.args.dossier_id === distant.root;
      });
      await link.click();
      const slice = await (await opened).json();
      assert.ok(slice.items.some(item => item.id === distant.source), 'the dossier jump loads the delivered reply');
      await destination.locator(`#messages .reply-stack[data-stack="${distant.root}"]`).waitFor();
    } finally { await destination.close(); }
    await page.bringToFront();
    if (label === 'paper-dark') await page.getByRole('button', { name: 'Paper', exact: true }).click();
    const title = panel.locator('.floating-window-title');
    const row = root => panel.locator(`[data-dossier="${root}"]`);
    const count = n => panel.getByText(`For you · ${n}`, { exact: true }).waitFor();
    await count(5);
    assert.equal(await panel.getAttribute('data-folded'), 'true');
    const folded = await panel.boundingBox();
    await page.screenshot({ path: join(output, label + '-folded.png') });
    await title.click();
    const expanded = await panel.boundingBox();
    assert.ok(expanded.height > folded.height + 70);
    assert.ok(Math.abs(expanded.y + expanded.height - folded.y - folded.height) < 3);
    const send = await page.locator('#inline-send').boundingBox();
    assert.ok(!send || separated(expanded, send));
    const long = panel.locator('.agent-card-wait-source').filter({ hasText: 'Review the revised mock' })
      .locator('xpath=../..');
    const bounds = await long.evaluate(row => {
      const panel = row.closest('.for-you-window').getBoundingClientRect();
      const name = row.querySelector('.for-you-dossier-name');
      const agent = row.querySelector('.for-you-agent').getBoundingClientRect();
      const dossier = row.querySelector('.agent-card-wait-dossier').getBoundingClientRect();
      const time = row.querySelector('time').getBoundingClientRect();
      const within = node => {
        const box = node.getBoundingClientRect();
        return box.width > 0 && box.left >= panel.left && box.right <= panel.right;
      };
      return { length: name.textContent.length, truncated: name.scrollWidth > name.clientWidth,
        cue: within(row.querySelector('.for-you-dossier-cue')),
        dismiss: within(row.querySelector('.for-you-dismiss')),
        time: within(row.querySelector('time')), byline: agent.right < dossier.left && dossier.right <= time.left };
    });
    assert.ok(bounds.length >= 300, JSON.stringify(bounds));
    assert.deepEqual({ ...bounds, length: 0 },
      { length: 0, truncated: true, cue: true, dismiss: true, time: true, byline: true });
    await page.screenshot({ path: join(output, label + '-opened.png') });
    const choice = row(first);
    assert.equal(await choice.getByRole('button', { name: 'Close as stale', exact: true }).count(), 0);
    await choice.getByRole('button', { name: 'Hide this dossier until its cover changes' }).waitFor();
    if (label === 'bookends-light') await choice.screenshot({ path: join(output, 'choice-row.png') });

    const handle = await title.boundingBox();
    await page.mouse.move(handle.x + 32, handle.y + 16);
    await page.mouse.down();
    await page.mouse.move(handle.x - 180, handle.y + 44, { steps: 8 });
    await page.mouse.up();
    const moved = await panel.boundingBox();
    assert.ok(moved.x < expanded.x - 100);
    assert.equal(moved.width, expanded.width);
    assert.equal(moved.height, expanded.height);
    await panel.getByRole('button', { name: 'For you window actions' }).click();
    await page.getByText('Snap back', { exact: true }).click();
    assert.ok(Math.abs((await panel.boundingBox()).x - expanded.x) < 3);

    const cleared = async (card, button, text) => {
      await card.getByRole('button', { name: button }).click();
      await card.getByText(text, { exact: true }).waitFor();
      await card.waitFor({ state: 'detached' });
    };
    await cleared(row(go), /Go ahead/, '✓ Go ahead');
    await count(4);
    await cleared(row(first), /Tonight/, '✓ Tonight');
    await count(3);
    const payload = await panel.locator('.agent-card-wait-source').filter({ hasText: 'Review the revised mock' })
      .evaluate(node => node.closest('[data-dossier]').dataset.dossier);
    await cleared(row(payload), /Accept/, '✓ Accepted');
    await count(2);
    await cleared(row(distant.root), /Accept/, '✓ Accepted');
    await count(1);
    const last = row(other);
    await last.getByRole('button', { name: 'Reply…', exact: true }).click();
    const editor = last.locator('.card-reply-composer');
    const field = editor.getByRole('textbox', { name: 'Reply', exact: true });
    await field.fill('Please keep the first copy.');
    // The written answer is a Tell. A question back would leave the Ask open.
    const who = editor.locator('button[id$="-who-chip"]');
    const audience = editor.locator('[id$="-who-panel"]');
    await who.click();
    await audience.waitFor();
    assert.ok(await audience.evaluate(menu => {
      const body = menu.closest('.floating-window-body');
      const box = menu.getBoundingClientRect(), bounds = body.getBoundingClientRect();
      return box.top >= bounds.top - 1 && box.bottom <= bounds.bottom + 1 &&
        box.left >= bounds.left && box.right <= bounds.right;
    }), 'opening the audience panel reveals it within the window');
    await page.screenshot({ path: join(output, label + '-audience.png') });
    const tell = audience.locator('button[data-intent="tell"]');
    await tell.click();
    assert.equal(await tell.getAttribute('aria-pressed'), 'true');
    const close = audience.getByRole('button', { name: 'Close', exact: true });
    assert.ok(await close.evaluate(button => {
      const box = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }), 'the audience Close takes a pointer press with the right rail behind the window');
    await close.click();
    await audience.waitFor({ state: 'hidden' });
    assert.ok(await field.evaluate(node => node === document.activeElement), 'Close returns focus to the reply');
    await who.click();
    await tell.press('Escape');
    await audience.waitFor({ state: 'hidden' });
    assert.ok(await field.evaluate(node => node === document.activeElement), 'Escape returns focus to the reply');
    await editor.locator('button[id$="-send"]').click();
    await panel.getByText('Nothing needs you', { exact: true }).waitFor();
    await panel.waitFor({ state: 'hidden' });
    const emptyRefresh = page.waitForResponse(response => response.url().endsWith('/api/view') &&
      response.request().postDataJSON()?.name === 'for_you');
    await fixture.control({ method: 'agent-card-name-wait', root: first, title: 'The timing decision' });
    await emptyRefresh;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(!await panel.isVisible(), 'an unrelated commit does not bring back the empty window');
    const fresh = await fixture.control({ method: 'agent-card-waits' });
    await count(4);
    await title.click();
    await row(fresh.go).getByRole('button', { name: 'Hide this dossier until its cover changes' }).click();
    await row(fresh.go).waitFor({ state: 'detached' });
    await count(3);
    await fixture.control({ method: 'agent-card-preview-with-question', first: fresh.go });
    await row(fresh.go).getByRole('button', { name: /Accept/ }).waitFor();
    await count(4);
    await title.click();
    const shelf = page.locator('#things button[data-open-dossier="' + fresh.go + '"]');
    await shelf.click();
    await count(3);
    assert.equal(await row(fresh.go).count(), 0, 'the current feed dossier disappears from the window');
    assert.ok(reads.length && reads.every(value => value === 'true'), JSON.stringify(reads));
    assert.deepEqual(errors, []);
    results.push({ label, initialWaits: 5, settled: 5, openedPreviewReply: true, reads: reads.length, placement });
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  }
}
assert.ok(results.length);
await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
