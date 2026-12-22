// The former scope tabs are a single list now. Run this harness in either
// checkout, with --control to capture the distinct, older entry points.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine] = process.argv.slice(2);
const control = process.argv.includes('--control');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const report = { head, engine, control, version: browser.version(), frames: [], errors: [], runs: [] };
// This fixture includes a long unbroken display name, a topic-only visitor,
// a pending and an ended seat, and another outcome without a coordinator.
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--topic-pill-menu']);
const fixture = fixtureControl(child);
try {
  const { origin } = await fixture.control({ method: 'ready' });
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390, label = [engine, width, look].join('-');
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone,
      colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
    const run = { label, reads: [], membership: [], cancelledOnLeave: [] };
    report.runs.push(run);
    page.setDefaultTimeout(8500);
    let leaving = false;
    page.on('pageerror', error => {
      const first = error.stack?.split('\n')[0] ?? error.message;
      if (engine === 'webkit' && leaving && ['view', 'command'].some(name =>
        first === `Fetch API cannot load ${origin}/api/${name} due to access control checks.`)) {
        run.cancelledOnLeave.push(first);
      } else report.errors.push([label, first]);
    });
    page.on('request', request => {
      if (request.method() !== 'POST') return;
      const path = new URL(request.url()).pathname;
      if (path === '/api/view') {
        const { name, args } = request.postDataJSON();
        if (['workspace_team', 'workspace_retired', 'actors', 'conversation', 'workspace_team_agent_dossiers'].includes(name)) run.reads.push([name, args]);
      } else if (path === '/api/command') {
        const { kind, target, args } = request.postDataJSON();
        if (['workspace.member_set', 'participation.set'].includes(kind)) run.membership.push([kind, target, args]);
      }
    });
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const press = element => phone ? element.tap() : element.click();
    const go = async path => {
      leaving = true;
      try { await page.goto(origin + '/?' + path); }
      finally { leaving = false; }
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
    };
    const panel = page.locator('#team-page');
    const heading = panel.locator('.team-heading');
    const outside = panel.locator('.team-additions');
    const visitor = outside.locator('[data-outside-actor=visitor]');
    const filter = index => panel.locator('.team-filter').nth(index);
    const capture = async (name, target) => {
      if (target) await target.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await page.waitForLoadState('networkidle');
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      });
      const size = await page.evaluate(() => ({
        viewport: innerWidth, document: document.documentElement.scrollWidth,
        clipped: Array.from(document.querySelectorAll('#team-page .team-card, #team-page .team-grid, #team-page .team-overview'))
          .filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.dataset.teamActor || node.className),
      }));
      const key = label + '-' + name;
      report.frames.push({ key, ...size, route: new URL(page.url()).search });
      await page.screenshot({ path: out + '/' + key + '.png' });
      if (!control) {
        assert.equal(size.document, width, key);
        assert.deepEqual(size.clipped, [], key);
      }
    };
    const unified = async () => {
      await visitor.waitFor();
      assert.equal(page.url(), run.canonical);
      assert.equal(await page.locator('#topic-team-link').getAttribute('aria-expanded'), 'true');
      assert.equal(await heading.textContent(), 'Release work team · 9 agents and Tony');
      assert.equal(await panel.locator('.team-explanation').textContent(),
        'The conversation follows the team · Reviewer answers here; the others answer when named');
      assert.equal(await panel.locator('.topic-agent-roster, .topic-roster-add, [role=radiogroup]').count(), 0);
      assert.equal(await panel.locator('[data-team-actor]').count(), 10);
      assert.equal(await panel.locator('.team-agent-card[data-team-actor=agent-a] .agent-card-topics').count(), 1);
      assert.equal(await panel.locator('[data-team-actor=owner]').count(), 1);
      assert.equal(await outside.locator('.team-outside-heading').textContent(), "Not on Release work's team · 2");
      assert.equal(await outside.locator('[data-outside-actor]').count(), 2);
      assert.equal(await visitor.locator('button').innerText(), '+ Add to this team');
      assert.ok(await outside.evaluate(node => Boolean(document.querySelector('#team-page .team-grid')
        .compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)));
    };
    try {
      await go('conversation=w1');
      await press(page.getByRole('tab', { name: 'Agents', exact: true }));
      await panel.locator('.team-grid').first().waitFor({ state: 'attached' });
      await page.waitForURL(/\?topic=.+&view=agents$/);
      run.canonical = page.url();
      if (control) await panel.locator('.topic-roster-heading').waitFor();
      else await unified();
      await capture('agents');

      await go('team=w1');
      if (control) await panel.locator('.topic-agents-scope').waitFor();
      else await unified();
      await capture('team');
      if (control) await press(panel.getByRole('radio', { name: /^All agents/ }));
      await visitor.waitFor();
      const long = panel.locator('[data-team-actor=watcher] .pill-name').first();
      await long.waitFor();
      run.longName = await long.evaluate(el => ({
        length: el.innerText.length, fits: el.scrollWidth <= el.clientWidth + 1 || getComputedStyle(el).textOverflow === 'ellipsis',
      }));
      assert.ok(run.longName.length > 32 && run.longName.fits, JSON.stringify(run.longName));
      await capture('long', long);
      await capture('outside', visitor);

      await go('workspace=w1');
      if (phone) await press(page.getByRole('tab', { name: /^Agents/ }));
      await press(page.locator('#outcome-team').getByRole('link', { name: 'Team page ›', exact: true }));
      if (control) await panel.locator('.topic-agents-scope').waitFor();
      else await unified();
      await capture('team-link');
      if (!control) {
        const reads = run.reads.length;
        await press(filter(1));
        assert.equal(await panel.locator('[data-team-actor]').count(), 6);
        assert.equal(await panel.locator('[data-ended-agent]').count(), 1);
        await press(filter(2));
        assert.equal(await panel.locator('[data-team-actor]').count(), 3);
        assert.equal(await visitor.isVisible(), true);
        await press(filter(3));
        await panel.getByText('No retired agents on this team.', { exact: true }).waitFor();
        assert.equal(await visitor.isVisible(), true);
        await press(filter(0));
        assert.deepEqual(run.reads.slice(reads).map(([name]) => name), ['workspace_retired']);
        await unified();
        const add = visitor.getByRole('button', { name: 'Add Visiting agent to this team' });
        if (width === 1280 && look === 'paper') {
          // The last team cards load as we scroll to the directory. Let
          // their actual detail reads finish between pointer-down and up.
          let resume;
          const held = new Promise(resolve => { resume = resolve; });
          const hold = async route => {
            if (route.request().postDataJSON()?.name?.startsWith('workspace_team_card')) await held;
            await route.continue();
          };
          await page.route('**/api/view', hold);
          try {
            const hours = panel.locator('[data-team-actor=scribe] .agent-card-hours');
            await add.scrollIntoViewIfNeeded();
            assert.equal(await hours.isVisible(), false);
            const grid = panel.locator('.team-grid').first();
            const position = await add.boundingBox();
            const x = position.x + position.width / 2, y = position.y + position.height / 2;
            await page.mouse.move(x, y);
            await page.mouse.down();
            await page.mouse.move(position.x - 35, y);
            await page.mouse.up();
            assert.deepEqual(run.membership, []);
            assert.equal(await grid.evaluate(el => el.style.blockSize), '');
            await page.mouse.move(x, y);
            await page.mouse.down();
            resume();
            await hours.waitFor();
            const refresh = page.waitForResponse(response => response.url().endsWith('/api/view') &&
              response.request().postDataJSON()?.name === 'workspace_team');
            await fixture.control({ method: 'unrelated-commit', color: 'green', revision: 1 });
            await (await refresh).finished();
            await page.waitForLoadState('networkidle');
            run.addMotion = (await add.boundingBox()).y - position.y;
            await page.mouse.up();
            assert.equal(await grid.evaluate(el => el.style.blockSize), '');
            assert.ok(Math.abs(run.addMotion) < 1, 'Loading team cards moved Add by ' + run.addMotion + 'px');
          } finally {
            resume();
            await page.unroute('**/api/view', hold);
          }
        } else await press(add);
        await panel.locator('[data-team-actor=visitor]').waitFor();
        await visitor.waitFor({ state: 'detached' });
        assert.equal(await heading.textContent(), 'Release work team · 10 agents and Tony');
        assert.equal(await outside.locator('.team-outside-heading').textContent(), "Not on Release work's team · 1");
        assert.deepEqual(run.membership, [['workspace.member_set', { workspace_id: 'w1' }, { actor_id: 'visitor', present: true }]]);
        await capture('added', panel.locator('[data-team-actor=visitor]'));
        await fixture.control({ method: 'remove-visitor' });
        await go('team=health-work');
        await panel.getByText('The conversation follows the team · Name an agent to get an answer', { exact: true }).waitFor();
        await outside.locator('.team-outside-card').first().waitFor();
        assert.equal(await outside.getByRole('button', { name: /Add .* to this team/ }).count(), 0);
        assert.equal(await heading.textContent(), 'Shared until removed team · 1 agent including carbon (owner)');
        await capture('fallback');
        await go('team=w1&member=agent-a');
        await panel.locator('[data-team-actor=agent-a]:focus').waitFor();
        await go('team=w1&new=agent');
        await panel.locator('.agent-creation-name').waitFor();
        assert.equal(await panel.locator('.agent-creation-card [data-outcome=w1]').getAttribute('aria-pressed'), 'true');
      }
      await go('topic=t1&view=agents');
      await panel.locator('.topic-roster-heading h2').filter({ hasText: control ? /^In this topic/ : 'Agents and people' }).waitFor();
      if (await panel.locator('.topic-roster-toggle[aria-expanded=false]').count()) await press(panel.locator('.topic-roster-toggle'));
      await panel.locator(control ? '.topic-roster-add .topic-roster-create' : '.topic-roster-team .topic-roster-create').waitFor();
      await panel.locator('[data-team-actor=visitor].topic-only-agent').waitFor();
      assert.equal(await panel.locator('.team-additions, .team-overview, .team-filters:visible').count(), 0);
      await capture('topic');
      if (!control) assert.ok(run.reads.some(([name, args]) => name === 'workspace_team' &&
        args.workspace_id === 'w1' && args.workspace_waits && !args.topic_id && args.directory_count));
      assert.ok(run.reads.some(([name, args]) => name === 'workspace_team' && args.topic_id === 't1' && !args.workspace_waits));
      if (!control && width === 390 && look === 'paper') {
        const { first } = await fixture.control({ method: 'outcome-team-waits' });
        await go('team=w1');
        const chip = panel.locator('[data-team-actor=agent-a] .agent-card-for-you');
        await press(chip);
        await panel.locator(`[data-dossier="${first}"]:focus`).waitFor();
        await press(panel.getByRole('button', { name: '‹ Agents', exact: true }));
        assert.ok(run.reads.some(([name, args]) => name === 'workspace_team_agent_dossiers' && args.focus_wait === first));
        // Settle the exact wait between activation and the day read. The
        // remaining Conversation wait must not receive focus in its place.
        let settled = false;
        const settle = async route => {
          if (!settled && route.request().postDataJSON()?.name === 'workspace_team_agent_dossiers') {
            settled = true;
            await fixture.control({ method: 'outcome-team-answer', first });
          }
          await route.continue();
        };
        await page.route('**/api/view', settle);
        await press(chip);
        await panel.getByText('This dossier is no longer waiting for you.', { exact: true }).waitFor();
        assert.ok(settled);
        assert.equal(await panel.locator('.agent-day-cover:focus').count(), 0);
        await page.unroute('**/api/view', settle);
        await press(panel.getByRole('button', { name: '‹ Agents', exact: true }));
        await chip.waitFor();
        const added = await fixture.control({ method: 'create-outsider-seat' });
        const pending = outside.locator(`[data-outside-actor="${added.agent.id}"]`);
        await pending.waitFor({ timeout: 15000 });
        await fixture.control({ method: 'end-outsider-seat', seat: added.seat });
        await pending.waitFor({ state: 'detached', timeout: 15000 });
        run.liveDirectoryAndOldestWait = true;
      }
      run.passed = true;
      console.log(label, 'passed');
    } catch (error) {
      await page.screenshot({ path: out + '/' + label + '-failure.png' });
      console.error(label, page.url(), (await panel.innerText().catch(() => '')).slice(0, 450));
      throw error;
    } finally { leaving = true; await page.close(); }
  }
  assert.deepEqual(report.errors, []);
} finally {
  await browser.close();
  child.stdin.end();
  report.fixture = await fixture.exit;
  await writeFile(out + '/report.json', JSON.stringify(report, null, 2));
  assert.equal(report.fixture.code, 0, fixture.errors());
}
