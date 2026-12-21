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
  { label: 'phone-light', launcher: webkit, width: 390, scheme: 'light' },
  { label: 'phone-dark', launcher: webkit, width: 390, scheme: 'dark' },
  { label: 'phone-360', launcher: webkit, width: 360, scheme: 'light' },
  { label: 'phone-320', launcher: webkit, width: 320, scheme: 'light' },
  { label: 'phone-coarse', launcher: webkit, width: 834, scheme: 'light' },
];
const separated = (one, other) => one.y + one.height <= other.y || other.y + other.height <= one.y ||
  one.x + one.width <= other.x || other.x + other.width <= one.x;
for (const { label, launcher, width, scheme } of cases.filter(item => item.label.includes(filter))) {
  const phone = launcher === webkit;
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
      let replyReveal = null;
      const chip = page.locator('.phone-header-controls .for-you-chip');
      await page.getByRole('button', { name: 'For you · 4', exact: true }).waitFor();
      await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
      assert.equal(await panel.count(), 0, 'touch uses the sheet even above 760 pixels');
      const chipBox = await chip.boundingBox();
      assert.ok(chipBox.width >= 44 && chipBox.height >= 44);
      assert.ok(chipBox.x >= 0 && chipBox.x + chipBox.width <= width && chipBox.y >= 0 && chipBox.y + chipBox.height <= 880);
      if (width <= 390) {
        const header = await chip.evaluate(button => {
          const row = button.closest('.phone-header-controls');
          const controls = ['#rail-open', '.for-you-chip', '#things-open'].map(selector => {
            const control = row.querySelector(selector);
            const { x, y, width, height } = control.getBoundingClientRect();
            return { x, y, width, height, label: control.getAttribute('aria-label'),
              fits: width >= 44 && height >= 44 };
          });
          return { row: row.getBoundingClientRect().toJSON(), controls };
        });
        const { controls, row } = header;
        assert.ok(controls[0].label.includes('Outcomes') && controls[2].label.includes('Pipeline & pages'));
        assert.ok(controls.every(control => control.fits && control.height >= 44 &&
          control.x >= row.left - 1 && control.x + control.width <= row.right + 1), JSON.stringify(header));
        if (width >= 360) {
          assert.ok(controls.every(control => Math.abs(control.y - controls[0].y) < 1), JSON.stringify(header));
        }
      }
      await page.screenshot({ path: join(output, label + '-chip.png') });
      if (width === 360) {
        const fitsWithBadges = await chip.evaluate(button => {
          const row = button.closest('.phone-header-controls');
          const badges = Array.from(row.querySelectorAll('#rail-open .outcome-light, #things-open .unread-count'));
          const saved = badges.map(badge => [badge.hidden, badge.textContent]);
          const waiting = badges[0];
          const previousWaiting = waiting?.getAttribute('data-count');
          for (const badge of badges) {
            badge.hidden = false;
            if (badge === waiting) badge.dataset.count = '120';
            else badge.textContent = '120';
          }
          const fits = Array.from(row.querySelectorAll('#rail-open, .for-you-chip, #things-open')).every(control => {
            const bounds = control.getBoundingClientRect();
            const badge = badges.find(mark => control.contains(mark))?.getBoundingClientRect();
            return bounds.right <= innerWidth && (!badge || badge.right <= innerWidth);
          });
          badges.forEach((badge, index) => {
            [badge.hidden, badge.textContent] = saved[index];
          });
          if (waiting && previousWaiting === null) waiting.removeAttribute('data-count');
          else if (waiting) waiting.setAttribute('data-count', previousWaiting);
          return badges.length === 2 && fits;
        });
        assert.ok(fitsWithBadges, 'the top bar fits within the viewport with wide waiting and unread badges');
      }

      const sheet = page.locator('#for-you-sheet');
      const openOutcomeSheet = async () => {
        await page.locator('.for-you-chip[aria-haspopup=dialog]').tap();
        await sheet.getByRole('button', { name: /more in this outcome|Show this outcome/ }).tap();
      };
      await openOutcomeSheet();
      await sheet.getByRole('heading', { name: 'For you · 5', exact: true }).waitFor();
      assert.equal(await chip.getAttribute('aria-expanded'), 'true');
      const sheetBox = await sheet.boundingBox();
      assert.ok(sheetBox.height > 140 && Math.abs(sheetBox.y + sheetBox.height - 880) < 2);
      const targets = await sheet.locator('.for-you-list-row :is(button, .for-you-dossier)').evaluateAll(nodes => nodes
        .filter(node => node.getClientRects().length)
        .map(node => {
          const box = node.getBoundingClientRect();
          return [box.width, box.height, node.textContent.trim()];
        }));
      assert.ok(targets.length > 10 && targets.every(([width, height]) => width >= 44 && height >= 44), JSON.stringify(targets));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth));
      await page.screenshot({ path: join(output, label + '-sheet.png') });

      if (width === 390) {
        const replies = sheet.getByRole('button', { name: 'Reply…', exact: true });
        const setup = await replies.evaluateAll(buttons => {
          const body = document.querySelector('.for-you-sheet-body');
          const bottom = body.getBoundingClientRect().bottom;
          const limit = body.scrollHeight - body.clientHeight;
          const positions = buttons.map(button => body.scrollTop + button.getBoundingClientRect().bottom - bottom + 4);
          const index = positions.findIndex(top => top > 0 && top < limit);
          if (index < 0) return { index, positions, limit };
          body.scrollTop = positions[index];
          const viewport = window.visualViewport;
          return { index, top: body.scrollTop, clearance: bottom - buttons[index].getBoundingClientRect().bottom,
            page: [scrollY, viewport.offsetTop, viewport.height] };
        });
        assert.ok(setup.index >= 0 && setup.clearance >= 0 && setup.clearance <= 6, JSON.stringify(setup));
        await replies.nth(setup.index).tap();
        const field = sheet.getByRole('textbox', { name: 'Reply', exact: true });
        await field.waitFor();
        const revealed = await field.evaluate(input => {
          const body = input.closest('.for-you-sheet-body');
          const composer = input.closest('.card-reply-composer');
          const bounds = body.getBoundingClientRect();
          const send = composer.querySelector('.compose-send').getBoundingClientRect();
          const viewport = window.visualViewport;
          return { focused: document.activeElement === input, top: body.scrollTop,
            fieldInside: input.getBoundingClientRect().top >= bounds.top - 1 &&
              input.getBoundingClientRect().bottom <= bounds.bottom + 1,
            sendInside: send.height > 0 && send.top >= bounds.top - 1 && send.bottom <= bounds.bottom + 1,
            page: [scrollY, viewport.offsetTop, viewport.height] };
        });
        assert.ok(revealed.focused && revealed.top > setup.top && revealed.fieldInside && revealed.sendInside,
          JSON.stringify({ setup, revealed }));
        assert.deepEqual(revealed.page, setup.page);
        replyReveal = { before: setup, after: revealed };
        await page.screenshot({ path: join(output, label + '-reply-visible.png') });
        await field.press('Escape');
        await field.waitFor({ state: 'hidden' });
        await replies.nth(setup.index).and(page.locator(':focus')).waitFor();
      }

      await page.keyboard.press('Escape');
      await sheet.waitFor({ state: 'hidden' });
      assert.equal(await chip.getAttribute('aria-expanded'), 'false');
      await page.locator('.for-you-chip:focus').waitFor();
      if (label === 'phone-light') {
        const destination = await context.newPage();
        try {
          await destination.goto(origin + '/?topic=t1');
          await destination.locator('.for-you-chip[aria-haspopup=dialog]').tap();
          const modal = destination.locator('#for-you-sheet');
          await modal.locator(`[data-dossier="${go}"] a.for-you-dossier`).tap();
          await modal.waitFor({ state: 'hidden' });
          const landed = destination.locator(`#messages [data-question-source="${go}"]:focus, #messages [data-id="${go}"]:focus`);
          await landed.waitFor();
        } finally {
          await destination.close();
        }
        await page.bringToFront();
      }
      await openOutcomeSheet();

      const row = root => sheet.locator(`[data-dossier="${root}"]`);
      const answer = async (root, name, count) => {
        await row(root).getByRole('button', { name }).tap();
        await row(root).waitFor({ state: 'detached' });
        await sheet.getByRole('heading', { name: count, exact: true }).waitFor();
      };
      const payload = await sheet.locator('.agent-card-wait-source').filter({ hasText: 'Review the revised mock' })
        .evaluate(node => node.closest('[data-dossier]').dataset.dossier);
      await answer(go, /Go ahead/, 'For you · 4');
      await page.getByRole('button', { name: 'For you · 3', exact: true }).waitFor();
      await page.screenshot({ path: join(output, label + '-four.png') });
      await answer(first, /Tonight/, 'For you · 3');
      await answer(payload, /Accept/, 'For you · 2');
      await answer(distant.root, /Accept/, 'For you · 1');
      await answer(other, /Ask if still needed|Still needed\?/, 'For you');
      await sheet.getByText('Nothing needs you', { exact: true }).waitFor();
      await chip.and(page.getByRole('button', { name: 'For you', exact: true })).waitFor();
      await sheet.getByRole('button', { name: 'Close For you' }).tap();
      await sheet.waitFor({ state: 'hidden' });
      assert.ok(reads.length && reads.every(value => value === 'true'), JSON.stringify(reads));
      assert.deepEqual(errors, []);
      results.push({ label, initialWaits: 5, cleared: 5, reads: reads.length, ...(replyReveal && { replyReveal }) });
      continue;
    }
    if (label === 'bookends-light') {
      const resizeContext = await browser.newContext({ viewport: { width, height: 880 }, reducedMotion: 'reduce' });
      try {
        const resize = await resizeContext.newPage();
        resize.setDefaultTimeout(15000);
        await resize.goto(origin + '/?topic=t1');
        const desktop = resize.locator('.for-you-window');
        await desktop.getByRole('button', { name: 'Close window', exact: true }).click();
        await desktop.waitFor({ state: 'hidden' });
        await resize.setViewportSize({ width: 390, height: 880 });
        await resize.locator('.for-you-chip[aria-haspopup=dialog]').click();
        await resize.locator('#for-you-sheet').getByRole('button', { name: 'Reply…', exact: true }).first().click();
        const phoneField = resize.locator('#for-you-sheet').getByRole('textbox', { name: 'Reply', exact: true });
        await phoneField.fill('Keep this draft through resize');
        await phoneField.press('Home');
        await phoneField.press('Shift+ArrowRight');
        const selection = await phoneField.evaluate(input => [input.selectionStart, input.selectionEnd]);
        await resize.setViewportSize({ width, height: 880 });
        const desktopField = desktop.getByRole('textbox', { name: 'Reply', exact: true });
        await desktopField.waitFor();
        assert.deepEqual(await desktopField.evaluate(input =>
          [input.value, input === document.activeElement, input.selectionStart, input.selectionEnd]),
        ['Keep this draft through resize', true, ...selection]);
        await resize.setViewportSize({ width: 390, height: 880 });
        await phoneField.waitFor();
        assert.deepEqual(await phoneField.evaluate(input =>
          [input.value, input === document.activeElement, input.selectionStart, input.selectionEnd]),
        ['Keep this draft through resize', true, ...selection]);
        await phoneField.fill('');
      } finally {
        await resizeContext.close();
      }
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
    await choice.getByRole('button', { name: 'Ask if still needed' }).waitFor();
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
      if (text) await card.getByText(text, { exact: true }).waitFor();
      else await card.locator('[data-answer-mark=saved]').first().waitFor();
      await card.waitFor({ state: 'detached' });
    };
    await cleared(row(go), /Go ahead/);
    await count(4);
    const firstReply = panel.getByRole('button', { name: 'Reply…', exact: true }).first();
    await firstReply.waitFor();
    const compactHeight = await firstReply.evaluate(button => {
      const body = button.closest('.floating-window-body');
      body.scrollTop = 0;
      return button.getBoundingClientRect().bottom - body.parentElement.getBoundingClientRect().top + 24;
    });
    const grip = await panel.locator('.floating-window-grip').boundingBox();
    const height = (await panel.boundingBox()).height;
    await page.mouse.move(grip.x + 8, grip.y + 8);
    await page.mouse.down();
    await page.mouse.move(grip.x + 8, grip.y + 8 + compactHeight - height, { steps: 8 });
    await page.mouse.up();
    const replyReveals = [];
    for (const press of [1, 2]) {
      const before = await firstReply.evaluate(button => {
        const body = button.closest('.floating-window-body');
        body.scrollTop = 0;
        const bounds = body.getBoundingClientRect();
        return { page: scrollY, top: body.scrollTop,
          clearance: bounds.bottom - button.getBoundingClientRect().bottom };
      });
      assert.ok(before.clearance >= 8 && before.clearance <= 32, JSON.stringify(before));
      await firstReply.click();
      const replyField = panel.getByRole('textbox', { name: 'Reply', exact: true });
      await replyField.waitFor();
      const shown = await replyField.evaluate(input => {
        const body = input.closest('.floating-window-body');
        const bounds = body.getBoundingClientRect();
        const box = input.getBoundingClientRect();
        const send = input.closest('.card-reply-composer').querySelector('.compose-send').getBoundingClientRect();
        return { page: scrollY, top: body.scrollTop, bottom: bounds.bottom, field: [box.top, box.bottom],
          send: [send.top, send.bottom], focused: document.activeElement === input,
          fieldInside: box.top >= bounds.top - 1 && box.bottom <= bounds.bottom + 1,
          sendInside: send.height > 0 && send.top >= bounds.top - 1 && send.bottom <= bounds.bottom + 1 };
      });
      await page.screenshot({ path: join(output, `${label}-desktop-reply-${press}.png`) });
      assert.ok(shown.focused && shown.fieldInside && shown.sendInside && shown.page === before.page && shown.top > before.top,
        JSON.stringify({ before, shown }));
      replyReveals.push({ before, shown });
      await replyField.press('Escape');
      await replyField.waitFor({ state: 'hidden' });
    }
    await panel.getByRole('button', { name: 'For you window actions' }).click();
    await page.getByText('Snap back', { exact: true }).click();
    await count(4);
    await cleared(row(first), /Tonight/);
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
    await panel.getByRole('button', { name: 'Close window', exact: true }).waitFor();
    assert.match(await title.textContent(), /Nothing needs you/);
    const emptyRefresh = page.waitForResponse(response => response.url().endsWith('/api/view') &&
      response.request().postDataJSON()?.name === 'for_you');
    await fixture.control({ method: 'agent-card-name-wait', root: first, title: 'The timing decision' });
    await emptyRefresh;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await panel.getAttribute('data-folded'), 'true', 'an unrelated commit leaves the empty bar folded');
    const fresh = await fixture.control({ method: 'agent-card-waits' });
    await count(4);
    await title.click();
    await row(fresh.go).getByRole('button', { name: 'Ask if still needed' }).click();
    await row(fresh.go).waitFor({ state: 'detached' });
    await count(3);
    await fixture.control({ method: 'agent-card-preview-with-question', first: fresh.go });
    await row(fresh.go).getByRole('button', { name: /Accept/ }).waitFor();
    await count(4);
    await title.click();
    const shelf = page.locator('#things button[data-open-dossier="' + fresh.go + '"]');
    await shelf.click();
    // Opening a dossier leaves its unanswered wait in the list.
    await row(fresh.go).and(page.locator('[data-open-now]')).waitFor({ state: 'attached' });
    await count(4);
    assert.ok(reads.length && reads.every(value => value === 'true'), JSON.stringify(reads));
    assert.deepEqual(errors, []);
    results.push({ label, initialWaits: 5, settled: 5, openedPreviewReply: true, reads: reads.length, placement, replyReveals });
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  }
}
assert.ok(results.length);
await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
