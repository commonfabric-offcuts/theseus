// Run from each checkout root. Use --control on the pre-card release.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const control = process.argv.includes('--control');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const build = pencilBuild(['team-page.mjs', 'team-page.css', 'team-agent-cards.js', 'team-agent-cards.css', 'people.mjs', 'topic-dense.css', 'pane-keys.mjs']);
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const report = { head, engine, control, version: browser.version(), frames: [], errors: [], runs: [] };
const child = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./fixtures/team_page.py', import.meta.url)),
  '--topic-pill-menu', '--coordinator-cards']);
const fixture = fixtureControl(child);
try {
  const { origin } = await fixture.control({ method: 'ready' });
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) for (const workspace of ['w1', 'legacy']) {
    const phone = width === 390, agents = workspace === 'w1';
    const label = [engine, width, look, agents ? 'agents' : 'team'].join('-');
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone,
      colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
    const run = { label, reads: [], writes: [], cancelledOnLeave: [] };
    report.runs.push(run);
    page.setDefaultTimeout(10000);
    let leaving = false;
    page.on('pageerror', error => {
      const first = error.stack?.split('\n')[0] ?? error.message;
      if (engine === 'webkit' && leaving && ['view', 'command'].some(name =>
        first === `Fetch API cannot load ${origin}/api/${name} due to access control checks.`)) run.cancelledOnLeave.push(first);
      else report.errors.push([label, first]);
    });
    page.on('request', request => {
      if (request.method() !== 'POST') return;
      const path = new URL(request.url()).pathname;
      if (path === '/api/view') run.reads.push(request.postDataJSON().name);
      if (path === '/api/command') {
        const { kind, target, expected, args, operation_id } = request.postDataJSON();
        if (kind === 'workspace.coordinator_set' || kind === 'workspace.member_set')
          run.writes.push({ kind, target, args, revision: expected.workspace_revision, operation_id });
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
    const card = id => panel.locator('[data-team-actor="' + id + '"].team-agent-card');
    const mark = id => card(id).locator('.agent-card-coordinator');
    const choose = id => card(id).locator('.agent-card-coordinate');
    const checkNames = async selected => {
      for (const [id, name] of [['agent-a', 'Alex · violet'], ['agent-b', 'Alex · olive']]) {
        const title = card(id).locator('.pill-name').first();
        assert.equal(await title.innerText(), name);
        assert.ok(await title.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        const current = selected === id;
        if (current && agents) assert.ok((await panel.locator('.team-explanation').innerText()).includes(name + ' answers here'));
        const action = current ? 'Coordinator' : 'Make coordinator';
        const button = current ? mark(id) : choose(id);
        assert.equal(await button.getAttribute('aria-label'), action + ' · ' + name);
      }
    };
    const visitor = panel.locator('[data-outside-actor=visitor]');
    const setup = (actor, reset = false) => fixture.control({ method: 'team-coordinator', workspace, actor, reset });
    const open = async () => {
      await go(agents ? 'conversation=w1' : 'team=legacy');
      if (agents) await press(page.getByRole('tab', { name: 'Agents', exact: true }));
      await card('agent-a').waitFor();
      await visitor.waitFor();
      await page.waitForLoadState('networkidle');
      assert.equal((await panel.locator('.team-explanation').innerText()).length > 0, agents);
    };
    const capture = async (name, target) => {
      if (target) await target.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      });
      const size = await page.evaluate(() => ({
        viewport: innerWidth, document: document.documentElement.scrollWidth,
        clipped: Array.from(document.querySelectorAll('#team-page .agent-card-status, #team-page .agent-card-duty, #team-page .pill-name, #team-page .team-coordinator-empty'))
          .filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).textOverflow !== 'ellipsis')
          .map(el => el.className),
      }));
      assert.equal(size.viewport, width);
      assert.ok(size.document <= width && size.clipped.length === 0, JSON.stringify(size));
      const file = label + '-' + name + '.png';
      await page.screenshot({ path: out + '/' + file });
      report.frames.push({ file, ...size });
    };
    try {
      const initial = await setup('agent-a', true);
      await open();
      if (!report.served) report.served = await verifyPencilBuild(page, build);
      await capture('with');
      const long = card('watcher').locator('.pill-name').first();
      assert.ok((await long.textContent()).length > 32);
      await capture('long', long);
      if (!control) {
        await checkNames('agent-a');
        assert.equal(await mark('agent-a').innerText().then(text => text.toLowerCase()), 'coordinator');
        const status = card('agent-a').locator('.agent-card-status');
        assert.equal(await status.evaluate(el => el.firstElementChild.textContent), 'Coordinator');
        assert.equal(await status.evaluate(el => getComputedStyle(el.firstElementChild).textTransform), 'uppercase');
        assert.equal(await status.evaluate(el => el.lastElementChild.textContent), "Answers the conversation · picks up what isn't named");
        assert.equal(await choose('agent-a').count(), 0);
        for (const id of ['owner', 'ended-seat']) {
          assert.equal(await card(id).count(), 1);
          assert.equal(await choose(id).count(), 0);
        }
        assert.equal(await visitor.locator('.agent-card-coordinate').count(), 0);
        assert.equal(await choose('new-seat').count(), 1);
        run.heights = await panel.locator('.agent-card-coordinate').evaluateAll(list => list.map(el => el.getBoundingClientRect().height));
        assert.ok(run.heights.length >= 4 && (!phone || run.heights.every(h => h >= 44)));
        for (const id of ['agent-b', 'agent-a']) {
          const keyboard = !phone && id === 'agent-a';
          if (keyboard) await choose(id).press('Enter');
          else await press(choose(id));
          await mark(id).waitFor();
          await checkNames(id);
          if (id === 'agent-b') await capture('switched', mark(id));
          await panel.locator('.team-coordinator-notice').waitFor({ state: 'hidden' });
          assert.equal(await panel.locator('.agent-card-coordinator').count(), 1);
          assert.equal(await choose(id).count(), 0);
          if (keyboard) assert.ok(await card(id).locator('.pill-name').first().evaluate(el => document.activeElement === el));
        }
        assert.deepEqual(run.writes.map(w => [w.kind, w.target.workspace_id, w.args.actor_id, w.revision]),
          [['workspace.coordinator_set', workspace, 'agent-b', initial.version],
            ['workspace.coordinator_set', workspace, 'agent-a', initial.version + 1]]);
        assert.notEqual(run.writes[0].operation_id, run.writes[1].operation_id);
        assert.equal(run.reads.includes('workspace_team_agent_dossiers'), false);
        // Another reader wins between painting this card and applying its
        // revision. Forward the unchanged request to the fixture's real Core.
        const intervene = async route => {
          if (route.request().postDataJSON().kind === 'workspace.coordinator_set') await setup('relay');
          await route.continue();
        };
        await page.route('**/api/command', intervene);
        try {
          await press(choose('agent-b'));
          await mark('relay').waitFor();
          await panel.getByText('Someone else changed this at the same moment. Try again.', { exact: true }).waitFor();
          assert.equal(run.writes.length, 3);
          assert.equal(await choose('agent-b').getAttribute('aria-disabled'), 'false');
        } finally { await page.unroute('**/api/command', intervene); }
      } else {
        await setup('agent-b');
        await open();
        await capture('switched', card('agent-b').locator('.pill-name').first());
      }
      await setup(null);
      await open();
      await capture('empty');
      await capture('other', card('agent-b').locator('.pill-name').first());
      if (!control) {
        await checkNames(null);
        assert.equal(await panel.locator('.team-coordinator-empty:visible').innerText(),
          "Nobody answers the conversation yet. Pick a coordinator on an agent's card.");
        assert.equal(await panel.locator('.agent-card-coordinator').count(), 0);
      }
      await press(visitor.getByRole('button', { name: 'Add Visiting agent to this team' }));
      await card('visitor').waitFor();
      assert.equal(run.writes.at(-1).kind, 'workspace.member_set');
      assert.equal(run.writes.at(-1).args.actor_id, 'visitor');
      if (!control) {
        await mark('visitor').waitFor();
        assert.equal(await panel.locator('.team-coordinator-empty').isVisible(), false);
        assert.equal(run.writes.length, 4);
      }
      await capture('added', card('visitor').locator('.agent-card-status'));
      if (agents) {
        await go('workspace=w1');
        if (phone) await press(page.getByRole('tab', { name: /^Agents/ }));
        await page.locator('#outcome-team').getByRole('link', { name: 'Team page ›', exact: true }).waitFor();
        await press(page.locator('#team-people .add-chip'));
        await page.locator('#team-people .people-add').waitFor();
        assert.equal(await page.locator('#team-people .coordinator-choice').count(), control ? 1 : 0);
        await setup('agent-a', true);
        await go('topic=t1&view=agents');
        const outsider = panel.locator('[data-team-actor=visitor].topic-only-agent');
        await outsider.waitFor();
        assert.equal(await outsider.locator('.agent-card-coordinate').count(), 0);
      }
      console.log(label, 'OK');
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
