// Run against the current checkout. --before documents the original controls on Release 1112.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const before = process.argv.includes('--before');
const driver = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['wiki-proposed.mjs', 'wiki-page-frame.css']);
await mkdir(out, { recursive: true });
const browser = await driver[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

async function exercise(width, look) {
  const label = width + '-' + look, phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, colorScheme: look === 'black' ? 'dark' : 'light' });
  const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-proposed-fixture']);
  const { control, exit, errors } = fixtureControl(fixture);
  const report = { engine, width, look, before, errors: [], layout: {}, actions: [] };
  const capture = name => page.screenshot({ path: join(out, label + '-' + name + '.png'), animations: 'disabled' });
  const press = button => phone ? button.tap() : button.click();
  const queue = page.locator('.wiki-proposal-queue');
  const button = name => queue.getByRole('button', { name, exact: true });
  const ticks = queue.getByRole('checkbox');
  const rows = count => page.waitForFunction(n =>
    document.querySelectorAll('.wiki-proposal-queue input[type=checkbox]').length === n, count);
  const checked = async count => assert.equal(await queue.locator('input:checked').count(), count);
  const undo = words => page.locator('.wiki-proposal-notice').filter({ hasText: words })
    .getByRole('button', { name: 'Undo', exact: true }).last();
  const layout = async name => {
    const positions = await queue.evaluate(host => {
      const bar = host.querySelector('.wiki-proposal-actions');
      const buttons = [...bar.querySelectorAll('button')].filter(b => b.offsetWidth);
      return { overflow: host.scrollWidth - host.clientWidth, rect: bar.getBoundingClientRect().toJSON(),
        buttons: buttons.map(b => ({ label: b.textContent, ...b.getBoundingClientRect().toJSON() })) };
    });
    report.layout[name] = positions;
    assert.equal(positions.overflow, 0);
    const { buttons, rect } = positions;
    assert.ok(rect.bottom <= page.viewportSize().height + 1 && rect.top > 0);
    assert.ok(buttons.every(b => b.left >= rect.left - 1 && b.right <= rect.right + 1 &&
      Math.abs(b.top - buttons[0].top) < 1 && (!phone || b.height >= 44)), JSON.stringify(positions));
    await capture(name);
  };
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => report.errors.push(error.message));
  const requests = [], reads = [];
  report.commands = [];
  page.on('response', async response => {
    if (new URL(response.url()).pathname !== '/api/command') return;
    const request = response.request().postDataJSON();
    if (!request.kind.startsWith('knowledge.record_')) return;
    const receipt = await response.json().catch(() => ({}));
    report.commands.push({ kind: request.kind, id: request.operation_id, status: receipt.status, error: receipt.error });
  });
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/command' && /^knowledge\.record_/.test(request.postDataJSON().kind)) requests.push(request.postDataJSON());
    if (path === '/api/view' && request.postDataJSON().name === 'knowledge_proposed') reads.push(request.postDataJSON().args);
  });
  const checkBatches = sizes => {
    assert.deepEqual(requests.map(r => r.args.facts.length), sizes);
    assert.equal(new Set(requests.flatMap(r => r.args.facts.map(f => f.fact_id))).size, sizes.reduce((a, b) => a + b));
    assert.equal(new Set(requests.map(r => r.operation_id)).size, sizes.length);
    report.actions.push({ recorded: sizes });
  };
  const reverse = async (words, count, commits) => {
    const expected = requests.slice(0, commits).reverse().map(r => r.operation_id);
    requests.length = 0;
    await press(undo(words));
    const returned = Number(words.match(/Recorded (\d+)/)[1]);
    await page.getByText('Returned ' + returned + ' facts to Proposed', { exact: true }).last().waitFor();
    await rows(count);
    assert.deepEqual(requests.map(r => [r.kind, r.target.operation_id]), expected.map(id => ['knowledge.record_undo', id]));
    report.actions.push({ undone: commits });
    requests.length = 0;
  };
  try {
    const { origin } = await control({ method: 'ready' });
    const notebook = 'travel-notes';
    assert.equal((await control({ method: 'agent_page', operation_id: notebook, item_id: notebook,
      topic_id: 't1', title: 'Travel notes', body: 'Planning\nThe earlier trip took a train.' })).status, 'committed');
    const { wiki, source, keeper } = await control({ method: 'wiki_proposed_setup', notebook });
    const place = await control({ method: 'wiki_proposed_add_place', wiki });
    const add = (start, count) => control({ method: 'wiki_proposed_crowd', wiki, source, keeper,
      page: place.result.page_id, start, count });
    assert.equal((await add(0, 19)).count, 19);
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    report.served = await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    await press(page.getByRole('tab', { name: /^Knowledge/ }));
    await press(page.getByRole('button', { name: 'Rivera household', exact: true }));
    const rail = page.getByRole('complementary', { name: 'Wiki Contents' });
    if (phone) {
      const contents = rail.getByRole('button', { name: /^Contents.*21 proposed$/ });
      await contents.waitFor();
      if (await contents.getAttribute('aria-expanded') === 'false') await press(contents);
    }
    await press(rail.getByRole('button', { name: /Proposed · 21$/ }));
    await rows(20);
    await layout('tonight');
    assert.equal(await button('Tonight').getAttribute('aria-pressed'), 'true');
    if (before) {
      assert.equal(await button('Select all').count(), 0);
      assert.equal(await button('Record all').count(), 0);
      await press(ticks.first());
      await checked(1);
      await press(ticks.first());
    } else {
      await press(button('Select all'));
      await checked(20);
      await layout('selected');
      await press(button('Clear selection'));
      await checked(0);
      await press(button('Select all'));
      await press(button('All'));
      await rows(21);
      await checked(0);
      await press(button('Tonight'));
      await rows(20);
      await press(button('Select all'));
      await press(button('Record selected'));
      await rows(0);
      checkBatches([20]);
      await reverse('Recorded 20 facts', 20, 1);
    }
    assert.equal((await add(19, 11)).count, 11);
    await rail.getByRole('button', { name: phone ? /^Contents.*32 proposed$/ : /Proposed · 32$/ }).waitFor();
    await press(button('All'));
    await rows(25);
    await button('More proposals').waitFor();
    if (before) {
      await press(button('More proposals'));
      await rows(32);
      return;
    }
    for (const mode of ['all', 'selected']) {
      reads.length = 0;
      if (mode === 'all') await press(button('Record all'));
      else {
        await press(button('More proposals'));
        await rows(32);
        await press(button('Select all'));
        await checked(32);
        await press(button('Record selected'));
      }
      await rows(0);
      assert.ok(reads.some(read => read.tonight === false && read.cursor && !read.set_aside));
      checkBatches([25, 7]);
      await undo('Recorded 32 facts').waitFor();
      assert.equal(await page.locator('.wiki-proposal-notice').filter({ hasText: 'Returned' }).count(), 0);
      await capture('recorded-' + mode);
      await reverse('Recorded 32 facts', 25, 2);
      await button('More proposals').waitFor();
    }
    // Send a duplicate fact in the second request to elicit Core's real FACT_STATE refusal.
    let batch = 0;
    await page.route('**/api/command', route => {
      const body = route.request().postDataJSON();
      if (body.kind !== 'knowledge.record_proposed' || ++batch !== 2) return route.continue();
      body.args.facts[1] = body.args.facts[0];
      return route.continue({ postData: JSON.stringify(body) });
    });
    await press(button('Record all'));
    await rows(7);
    const refusal = 'Recorded 25 facts. Select each current proposal once';
    await queue.getByText(refusal, { exact: true }).waitFor();
    assert.equal(batch, 2);
    await undo(refusal).waitFor();
    assert.equal(await page.locator('.wiki-proposal-notice').filter({ hasText: 'Returned' }).count(), 0);
    await capture('refusal');
    await reverse(refusal, 25, 1);
    await press(button('More proposals'));
    await rows(32);
    assert.equal(await queue.getByText(refusal, { exact: true }).count(), 0);
    await page.unroute('**/api/command');
    for (const scenario of ['address', 'move', 'large']) {
      const { competing } = await control({ method: 'wiki_proposed_competition', case: scenario, wiki, source, keeper });
      await press(button('Tonight'));
      await rows(25);
      await button('More proposals').waitFor();
      if (scenario === 'large') {
        await press(button('More proposals'));
        await rows(26);
        await press(button('Select all'));
        await press(button('Record selected'));
        await queue.getByText('More than 25 proposals may affect the same field or fact. Select a smaller group to record.',
          { exact: true }).waitFor();
        await checked(26);
        assert.equal(requests.length, 0);
        const status = await queue.locator(':scope > [role=status]').boundingBox();
        assert.ok(status.y > 0 && status.y + status.height < page.viewportSize().height);
        await capture('large');
        report.actions.push({ blocked: 26 });
        break;
      }
      const reason = scenario === 'address' ? 'Choose only one proposal per one-value field' : 'Choose one move for each current fact';
      const notice = 'Recorded 24 facts. ' + reason;
      for (const mode of ['all', 'selected']) {
        if (mode === 'all') await press(button('Record all'));
        else {
          await press(button('More proposals'));
          await rows(26);
          const ids = await ticks.evaluateAll(nodes => nodes.map(node => node.value));
          assert.deepEqual(ids.slice(24).sort(), competing.slice().sort());
          await press(button('Select all'));
          await checked(26);
          await press(button('Record selected'));
        }
        await rows(2);
        checkBatches([24, 2]);
        assert.deepEqual(requests[1].args.facts.map(f => f.fact_id).sort(), competing.slice().sort());
        await queue.getByText(notice, { exact: true }).waitFor();
        await undo(notice).waitFor();
        const toast = await page.locator('.wiki-proposal-notice').last().boundingBox();
        const actions = queue.locator('.wiki-proposal-actions');
        const buttons = await actions.locator('button:visible').evaluateAll(nodes =>
          nodes.map(node => node.getBoundingClientRect().toJSON()));
        assert.ok(buttons.every(b => toast.x >= b.right || toast.y >= b.bottom || toast.y + toast.height <= b.top));
        if (phone) {
          // Even when the list scrolls behind a lifted bar, the entire gap
          // between the controls and the notice must belong to the bar.
          const covered = await actions.evaluate((bar, top) => {
            const last = Math.max(...[...bar.children].map(node => node.getBoundingClientRect().bottom));
            for (let y = Math.ceil(last) + 1; y < Math.floor(top); y++) {
              if (document.elementFromPoint(innerWidth / 2, y) !== bar) return false;
            }
            return getComputedStyle(bar).backgroundColor === getComputedStyle(bar.closest('.wiki-page-frame')).backgroundColor;
          }, toast.y);
          assert.ok(covered, 'list visible between the proposal buttons and Undo');
        }
        await capture(scenario + '-' + mode);
        await reverse(notice, 25, 1);
        await button('More proposals').waitFor();
      }
      await press(button('More proposals'));
      await rows(26);
      await press(button('All'));
      await rows(25);
    }
    assert.deepEqual(report.errors, []);
  } catch (error) {
    report.failure = error.stack;
    report.reads = reads;
    report.sent = requests.map(r => [r.kind, r.operation_id]);
    report.screen = await page.locator('body').ariaSnapshot().catch(() => '');
    await capture('failure').catch(() => {});
    throw error;
  } finally {
    await page.close();
    fixture.stdin.end();
    report.fixtureExit = await exit;
    report.fixtureErrors = errors();
    await writeFile(join(out, label + '.json'), JSON.stringify(report, null, 2));
    assert.equal(report.fixtureExit.code, 0, report.fixtureErrors);
    console.log(engine, label, report.failure ? 'failed' : 'passed');
  }
}

try {
  for (const width of [390, 1440]) for (const look of ['black', 'paper']) await exercise(width, look);
} finally { await browser.close(); }
