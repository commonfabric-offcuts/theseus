import { modulePattern } from './served_modules.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out] = process.argv.slice(2);
assert.ok(out, 'An evidence directory is required');
await mkdir(out, { recursive: true });
const engine = process.env.AIM_ENGINE ?? 'chromium';
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, cases: [] };
const center = '#messages > .reply-stack[data-center-dossier]:visible';
const activeRoot = page => page.locator(center).getAttribute('data-dossier');
const ready = page => page.locator('body[data-ready=true]').waitFor();
const mode = (page, enabled) => page.waitForFunction(on =>
  document.querySelector('#messages').hasAttribute('data-single-dossier-view') === on, enabled);
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.browser = browser.version();
  let serial = 0;
  async function post(topic, body, replyTo, read = false) {
    const answer = await control({ method: 'agent_message', operation_id: 'single-dossier-' + ++serial,
      sender: agent, join: true, topic_id: topic, source: 'topic', body, read, addressees: [actor],
      ...(replyTo ? { reply_to: replyTo, reply_without_quote: 'A fixture reply.' }
        : { divergence_reason: 'An independent fixture dossier.' }) });
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
    return answer.result.message_id;
  }

  async function seed(size, name) {
    const topic = 'single-dossier-' + name;
    const [opening] = await control({ method: 'navigation_topics',
      topics: [{ id: topic, title: 'Survey · ' + size, participants: [agent] }] });
    const roots = [opening.result.message_id];
    for (let n = 1; n < size; n++) {
      const title = n === size - 1 && size === 60 ? 'Long dossier title '.repeat(16).slice(0, 300) : 'Survey ' + (n + 1);
      roots.push(await post(topic, title + '\n\nThe field report begins here.'));
    }
    if (size === 60) for (let n = 1; n < 80; n++)
      await post(topic, 'Field reply ' + n, roots.at(-1), true);
    await control({ method: 'agent_ask_options', operation_id: 'single-dossier-' + ++serial, reply_to: roots.at(-1),
      body: 'Which survey should we run tomorrow?', options: ['North route', 'South route'], default: 'North route' });
    return { topic, roots, url: origin + '/?topic=' + topic };
  }

  const original = await browser.newContext();
  const unregistered = await original.newPage();
  const off = await seed(2, 'off');
  await unregistered.goto(off.url);
  await ready(unregistered);
  assert.equal(await unregistered.locator('button[data-view=one]').count(), 0, 'Part B has no switch without a workflow');
  assert.ok(await unregistered.locator('#messages > .reply-stack:visible').count() > 1);
  await original.close();

  function watch(page, cell, name) {
    page.setDefaultTimeout(7000);
    let reloading = false;
    const discarded = { errors: [], cancelled: [] };
    const viewURL = origin + '/api/view';
    page.on('pageerror', error => {
      // WebKit reports reads cancelled by a document reload as fetch errors.
      if (engine === 'webkit' && reloading &&
          error.stack?.startsWith('Fetch API cannot load ' + viewURL + ' due to access control checks.'))
        discarded.errors.push(error.message);
      else cell.errors.push(error.message);
    });
    page.on('requestfailed', request => {
      if (engine === 'webkit' && reloading && request.url() === viewURL && request.failure()?.errorText === 'cancelled')
        discarded.cancelled.push(request.postDataJSON()?.name);
    });
    const log = cell[name] = [];
    page.on('response', async response => {
      const path = new URL(response.url()).pathname;
      if (path !== '/api/view' && path !== '/api/command') return;
      const request = response.request().postDataJSON();
      if (request?.kind !== 'dossier_order.set' && !['capabilities', 'topic_open_dossiers'].includes(request?.name)) return;
      const answer = await response.json().catch(() => ({}));
      log.push({ action: request.kind ?? request.name, status: response.status(),
        preference: answer.steady_dossier_order ?? answer.result, error: answer.error?.code,
        rows: answer.items?.length, unread: answer.items?.filter(row => row.unread || row.waits).length,
        more: Boolean(answer.next_cursor) });
    });
    return async function reload() {
      reloading = true;
      try { await page.reload(); }
      finally { reloading = false; }
      if (!discarded.errors.length) return;
      cell.discardedWebKitReads = discarded;
      assert.ok(discarded.cancelled.length, 'WebKit must confirm the departing document cancelled a read');
    };
  }

  async function trialContext(width, colorScheme, look, touch) {
    const narrow = width === 390;
    const context = await browser.newContext({ viewport: { width, height: narrow ? 844 : 900 }, colorScheme,
      isMobile: narrow, hasTouch: touch, reducedMotion: 'reduce' });
    await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
    // Exercise the shipping code with a minimal stand-in for Part C registering.
    await context.route(modulePattern('app.mjs'), async route => {
      const response = await route.fetch(), source = await response.text();
      const before = /^( +)if \(singleDossier && typeof registerOneDossierWorkflow === 'function'\)/m;
      assert.match(source, before, 'The native fixture needs the ordinary-topic entry point');
      const body = source.replace(before, "$1const registerOneDossierWorkflow = view => view.registerWorkflow({ changed() {} });\n$&");
      await route.fulfill({ response, body });
    });
    return context;
  }

  async function dock(page, width, enabled) {
    if (width >= 1181) {
      const rail = page.locator('#things .things-sec[data-key=dossiers]');
      await rail.waitFor();
      if (!await rail.evaluate(part => part.open)) await rail.locator('.things-disclosure').click();
      return rail;
    }
    const popup = page.locator('#open-dossiers-popup');
    if (!await popup.evaluate(dialog => dialog.open))
      await page.locator(enabled ? '.pinned-dock-button' : '#open-dossiers-count').click();
    return popup;
  }

  async function checkSwitch(dockPanel, cell) {
    const group = dockPanel.getByRole('group', { name: 'Dossier view' });
    const layout = await group.evaluate(control => {
      const compact = matchMedia('(pointer:fine) and (min-width:761px)').matches;
      const buttons = Array.from(control.querySelectorAll('button'), button => {
        const { width, height } = button.getBoundingClientRect();
        return { width, height };
      });
      const icon = control.querySelector('[data-view=feed] .dock-view-icon');
      const cards = [null, '::before', '::after'].map(part => {
        const style = getComputedStyle(icon, part);
        return { height: parseFloat(style.height), border: parseFloat(style.borderTopWidth), content: style.content,
          background: style.backgroundColor, offset: parseFloat(style.insetBlockStart) };
      });
      const { bottom } = control.getBoundingClientRect();
      const heading = control.parentElement;
      const rule = heading.getBoundingClientRect().bottom - parseFloat(getComputedStyle(heading).borderBottomWidth);
      return { compact, buttons, cards, spaceAboveRule: rule - bottom };
    });
    cell.switch = layout;
    assert.equal(layout.buttons.length, 2);
    assert.equal(layout.compact, !cell.touch && cell.width > 760);
    if (layout.compact) {
      assert.ok(layout.buttons.every(({ height }) => height < 44));
      if (cell.width === 1440) assert.ok(layout.spaceAboveRule >= 0, 'Keep the switch above the Dock heading rule');
    } else {
      assert.ok(layout.buttons.every(({ width, height }) => width >= 44 && height >= 44));
    }
    assert.ok(layout.cards.every(({ height, border }) => height >= 4 && border > 0));
    assert.ok(layout.cards.slice(1).every(({ content }) => content === '""'));
    const [middle, above, below] = layout.cards;
    assert.ok(above.offset + above.height + middle.border < 0 && below.offset + middle.border > middle.height);
    assert.ok(layout.cards.every(({ background }) => background === 'rgba(0, 0, 0, 0)'));
  }

  async function openRow(page, width, root) {
    const dockPanel = await dock(page, width, true);
    const resident = await page.evaluate(id => window[Symbol.for('theseus.topicWorkingSet')]().loaded.includes(id), root);
    await page.evaluate(id => {
      window.pick1229 = null;
      const watchClick = event => {
        if (event.target.closest('button[data-open-dossier]')?.dataset.openDossier !== id) return;
        document.removeEventListener('click', watchClick, true);
        window.pick1229 = performance.now();
      };
      document.addEventListener('click', watchClick, true);
    }, root);
    const observed = page.waitForFunction(id => {
      const shown = document.querySelector('#messages [data-center-dossier]');
      return window.pick1229 !== null && shown?.dataset.dossier === id && shown.getClientRects().length ?
        performance.now() - window.pick1229 : false;
    }, root);
    const [time] = await Promise.all([observed, dockPanel.locator(`button[data-open-dossier="${root}"]`).click()]);
    const ms = await time.jsonValue();
    return { resident, ms };
  }

  const matrix = process.env.AIM_SINGLE_DOSSIER_SMOKE ? [[1440, 'light', 'paper', 60]]
    : [390, 1024, 1440].flatMap(width => ['light', 'dark'].flatMap(theme =>
      ['paper', 'black'].map(look => [width, theme, look, 60])))
      .concat([[390, 'dark', 'black', 1], [1024, 'light', 'paper', 2], [1440, 'dark', 'paper', 15],
        [1024, 'light', 'paper', 1, true]]);
  const requestedSize = Number(process.env.AIM_SINGLE_DOSSIER_CASE);
  let run = 0;
  for (const [width, colorScheme, look, size, touch = width === 390] of matrix) {
    if (requestedSize && requestedSize !== size) continue;
    if (process.env.AIM_SINGLE_DOSSIER_WIDTH && Number(process.env.AIM_SINGLE_DOSSIER_WIDTH) !== width) continue;
    if (process.env.AIM_SINGLE_DOSSIER_LOOK && process.env.AIM_SINGLE_DOSSIER_LOOK !== look) continue;
    const cell = { width, colorScheme, look, size, touch, errors: [] };
    report.cases.push(cell);
    const context = await trialContext(width, colorScheme, look, touch);
    try {
      const page = await context.newPage();
      const reload = watch(page, cell, 'page');
      const { roots, topic, url } = await seed(size, 'run-' + ++run);
      await page.goto(url);
      await ready(page);
      if (await page.locator('#messages').getAttribute('data-single-dossier-view') !== null) {
        const selected = await dock(page, width, true);
        await selected.getByRole('button', { name: 'Every dossier in the feed', exact: true }).click();
        await mode(page, false);
      }
      const originalDock = await dock(page, width, false);
      await checkSwitch(originalDock, cell);
      const enable = originalDock.getByRole('button', { name: 'One dossier at a time', exact: true });
      const mirrorContext = await trialContext(width, colorScheme, look, touch);
      try {
        const mirror = await mirrorContext.newPage();
        watch(mirror, cell, 'mirror');
        await mirror.goto(url);
        await ready(mirror);
        await enable.click();
        await mode(page, true).catch(error => { throw Error('The clicked tab did not switch', { cause: error }); });
        await mode(mirror, true).catch(error => { throw Error('The second tab did not switch', { cause: error }); });
        await page.bringToFront();
        await page.locator(center).waitFor();
        assert.equal(await activeRoot(page), roots.at(-1));
        assert.equal(await page.locator(`${center} > .stack-toggle`).count(), 0);
        assert.equal(await page.locator('#messages > .reply-stack:visible').count(), 1);
        const full = await dock(page, width, true);
        await full.locator('button[data-open-dossier]').last().waitFor();
        await page.waitForFunction(({ selector, count }) =>
          document.querySelector(selector)?.querySelectorAll('button[data-open-dossier]').length === count,
        { selector: width >= 1181 ? '#things .things-sec[data-key=dossiers]' : '#open-dossiers-popup', count: size });
        assert.deepEqual(await full.locator('button[data-open-dossier]').evaluateAll(rows => rows.map(row => row.dataset.openDossier)),
          roots.toReversed());
        assert.equal(await full.getByRole('button', { name: 'Hide quiet' }).count(), 0);
        const waiting = full.locator(`li:has(> button[data-open-dossier="${roots.at(-1)}"])`)
          .locator('.open-dossier-unread[data-signal=waiting]:visible');
        assert.equal(await waiting.textContent(), '1');
        assert.equal(await full.locator('.open-dossiers-more:visible,.open-dossiers-below:visible').count(), 0);
        if (size === 60) await page.screenshot({ path: join(out, `dock-${width}-${look}-${colorScheme}.png`) });
        if (size > 1) {
          const other = roots[0];
          const cold = await openRow(page, width, other);
          assert.equal(await activeRoot(page), other);
          assert.notEqual(await page.locator(center).getAttribute('data-unframed'), 'true',
            'A singleton opened in One dossier keeps its frame');
          await page.locator(center).locator(':scope > .stack-frame-head .stack-name').waitFor();
          const again = await dock(page, width, true);
          await again.locator(`button[data-open-dossier="${other}"][aria-current=true]`).click();
          assert.equal(await activeRoot(page), other);
          const warm = await openRow(page, width, roots.at(-1));
          cell.clicks = { cold, warm };
          if (size === 60) assert.equal(cold.resident, false);
          assert.equal(warm.resident, true);
          if (!cold.resident) assert.ok(cold.ms <= 300, JSON.stringify(cold));
          assert.ok(warm.ms <= 100, JSON.stringify(warm));
        }
        if (size === 60) {
          const section = page.locator(center);
          const last = await section.getAttribute('data-full-latest');
          const preview = section.locator(`.message-card[data-id="${last}"] > .message-preview`);
          await preview.click();
          const editor = page.locator(`#reply-${last}-writing-body`);
          await editor.fill('Careful field notes while the other dossier changes.');
          await editor.evaluate(field => field.setSelectionRange(14, 19));
          const snapshot = () => editor.evaluate(field => {
            const box = field.getBoundingClientRect(), section = field.closest('.reply-stack').getBoundingClientRect();
            return { y: box.top, dossierY: section.top, height: section.height, scrollY,
              focus: document.activeElement === field, body: field.value, range: [field.selectionStart, field.selectionEnd] };
          });
          const before = await snapshot();
          assert.equal(before.focus, true);
          const neighbor = roots[1];
          const priorLabel = await page.locator(`#open-dossiers-popup button[data-open-dossier="${neighbor}"]`).getAttribute('aria-label');
          const priorUnread = Number(priorLabel.match(/(\d+) new/)?.[1] ?? 0);
          for (let n = 0; n < 10; n++) await post(topic, 'Other dossier arrival ' + n, neighbor);
          await page.waitForFunction(({ id, total }) => Array.from(document.querySelectorAll('button[data-open-dossier]')).some(row =>
            row.dataset.openDossier === id && Number(row.getAttribute('aria-label')?.match(/(\d+) new/)?.[1]) === total),
          { id: neighbor, total: priorUnread + 10 });
          const after = await snapshot();
          cell.measurement = { before, after };
          assert.deepEqual(after, before);
          const reply = await post(topic, 'A new reply to the active dossier', roots.at(-1));
          await page.waitForFunction(id => document.querySelector('#messages [data-center-dossier]')?.dataset.fullLatest === id, reply);
          assert.equal(await activeRoot(page), roots.at(-1));
        }
        if (size === 2) {
          const linkWords = 'Open the first survey';
          await post(topic, `[${linkWords}](${url}&message=${roots[0]})`, roots.at(-1));
          await page.locator(center + ' .message-card').getByRole('link', { name: linkWords, exact: true }).click();
          await page.locator('#reader[open]').waitFor();
          await page.waitForFunction(id => document.querySelector('#messages [data-center-dossier]')?.dataset.dossier === id, roots[0]);
          await page.locator('#reader-close').click();
          await reload();
          await ready(page);
          await mode(page, true);
          await page.waitForFunction(id => document.querySelector('#messages [data-center-dossier]')?.dataset.dossier === id, roots[0]);
        }
        if (width === 390 && size === 60) {
          await page.getByRole('tab', { name: 'Knowledge', exact: true }).click();
          await page.locator('body[data-topic-knowledge]').waitFor();
          assert.equal(await page.locator('.pinned-dock-button:visible').count(), 0);
          await page.getByRole('tab', { name: 'Feed', exact: true }).click();
          await page.locator(center).waitFor();
        }
        if (size === 60) await page.screenshot({ path: join(out, `center-${width}-${look}-${colorScheme}.png`) });
        const currentDock = await dock(page, width, true);
        await currentDock.getByRole('button', { name: 'Every dossier in the feed', exact: true }).click();
        await Promise.all([mode(page, false), mode(mirror, false)]);
        if (size > 1) assert.ok(await page.locator('#messages > .reply-stack:visible').count() > 1);
        assert.deepEqual(cell.errors, []);
      } finally { await mirrorContext.close(); }
    } catch (error) {
      cell.failure = error.stack;
    } finally {
      await context.close();
      await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
    }
  }
} catch (error) {
  report.failure = error.stack;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report));
if (report.failure || report.cases.some(cell => cell.failure) || report.fixture.code !== 0) process.exitCode = 1;
