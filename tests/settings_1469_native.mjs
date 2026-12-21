// The same operator and reader fixtures used by the People pill tests.
// Exercise the actual dialog with taps, clicks and keyboard navigation.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const driver = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['settings.css', 'rail-prefs.mjs', 'health.mjs', 'people-admin-page.mjs', 'people-admin-page.css']);
const browser = await driver[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const runs = [];
await mkdir(out, { recursive: true });

async function exercise(page, origin, run) {
  const { operator, width, look } = run;
  const phone = width === 390;
  const press = locator => phone ? locator.tap() : locator.click();
  const dialog = page.locator('#settings-dialog');
  const heading = dialog.locator('.settings-heading > h2:visible').last();
  const search = dialog.locator('.settings-search input');
  const back = dialog.locator('.settings-back');
  const list = async () => {
    if (!phone) return;
    await press(back);
    assert.ok(await dialog.locator('nav [aria-current=true]:focus').isVisible());
  };
  const shot = async name => {
    if (phone) await page.waitForTimeout(300);
    assert.deepEqual(await dialog.evaluate(node => [...node.querySelectorAll('.settings-scroll, .settings-page, .people-card')]
      .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className)), []);
    await page.screenshot({ path: join(out, [name, look, width].join('-') + '.png'), animations: 'disabled' });
  };
  const peopleReads = () => run.reads.filter(name => name.startsWith('people_'));
  const goto = async route => {
    await page.goto(origin + '/' + route);
    await page.locator('body[data-ready=true]').waitFor();
  };
  await page.addInitScript(({ look, operator }) => {
    localStorage.setItem('theseus-look', look);
    if (!operator) localStorage.setItem('theseus-settings-section', 'People');
  }, { look, operator });
  page.on('request', req => {
    if (req.url().endsWith('/api/view')) run.reads.push(req.postDataJSON().name);
  });
  await goto('?topic=t1');
  run.served = await verifyPencilBuild(page, build);
  if (phone) await press(page.locator('#rail-open'));
  await press(page.locator('#settings-open'));
  await dialog.waitFor();
  assert.equal(await dialog.locator('#settings-people').isVisible(), operator);
  const before = run.reads.filter(name => name === 'health').length;
  await search.fill('pAsSkEy');
  const hit = dialog.getByRole('button', { name: 'Passkeys', exact: true });
  assert.equal(await hit.count(), Number(operator));
  assert.deepEqual(peopleReads(), []);
  assert.equal(run.reads.filter(name => name === 'health').length, before);
  if (!operator) {
    assert.doesNotMatch(await dialog.locator('.settings-results').innerText(), /People/);
    await goto('?people&person=owner');
    await dialog.locator('.health-top').waitFor();
    assert.equal(await heading.innerText(), 'Health');
    assert.equal(await dialog.locator('#settings-people').getAttribute('href'), null);
    assert.equal(await dialog.locator('.people-card').count(), 0);
    assert.deepEqual(peopleReads(), []);
    return;
  }
  await search.fill('passkey');
  await shot('passkey-search');
  for (let n = 0; n < 2; n++) {
    if (n) await search.fill('passkey');
    if (phone) await press(hit);
    else { await hit.focus(); await page.keyboard.press('Enter'); }
    await dialog.locator('.people-passkeys.settings-match').waitFor();
    assert.equal(await heading.innerText(), 'People');
    assert.equal(new URL(page.url()).search, '?topic=t1');
    assert.equal(await dialog.locator('.people-section-title:focus').count(), 1);
    assert.equal(await dialog.locator('.people-card').count(), 4);
    await list();
  }
  assert.equal(peopleReads().filter(name => name === 'people_admin').length, 1);
  await search.fill('agent runner');
  await press(dialog.getByRole('button', { name: 'Agent runner' }));
  const runner = dialog.locator('[data-key=runner] summary');
  await dialog.locator('[data-key=runner].settings-match').waitFor();
  assert.equal(await runner.evaluate(el => el === document.activeElement), true);
  await page.keyboard.press('Enter');
  await dialog.locator('[data-key=runner][open]').waitFor();
  await list();
  await press(dialog.locator('#settings-people'));
  await press(dialog.locator('#settings-add-person'));
  await dialog.locator('.people-add input').fill('Fixture draft');
  await page.keyboard.press('Escape');
  await dialog.locator('.people-add').waitFor({ state: 'detached' });
  assert.ok(await dialog.isVisible());
  await press(dialog.locator('.settings-close:visible'));
  await page.waitForFunction(() => !document.querySelector('.people-card'));
  assert.equal(new URL(page.url()).search, '?topic=t1');

  // A slow first directory read must not move focus after another selection.
  if (!phone && look === 'black') {
    const started = Promise.withResolvers(), release = Promise.withResolvers();
    const delay = async route => {
      if (route.request().postDataJSON()?.name === 'people_admin') {
        started.resolve();
        await release.promise;
      }
      await route.continue();
    };
    await page.route('**/api/view', delay);
    try {
      await press(page.locator('#settings-open'));
      await search.fill('passkey');
      await press(hit);
      await Promise.race([started.promise, page.waitForTimeout(5000).then(() => assert.fail('missing directory request'))]);
      await press(dialog.locator('[data-section=Reading]'));
    } finally { release.resolve(); }
    await dialog.locator('.people-card').first().waitFor({ state: 'attached' });
    await page.unroute('**/api/view', delay);
    assert.equal(await heading.innerText(), 'Reading');
    assert.ok(await heading.evaluate(el => el === document.activeElement));
    assert.equal(await dialog.locator('.people-passkeys.settings-match').count(), 0);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
  }

  for (const name of ['Health', 'People']) {
    await goto('?' + name.toLowerCase());
    await dialog.locator(name === 'Health' ? '.health-top' : '.people-card >> nth=0').waitFor();
    assert.equal(await heading.innerText(), name);
    assert.equal(await back.isVisible(), phone);
    await shot(name.toLowerCase());
    await list();
    await press(dialog.locator('.settings-close:visible'));
    await page.waitForURL(url => !url.search);
    await page.locator('#outcome-page').waitFor();
  }
  await goto('?people&person=visitor-person');
  await dialog.locator('[data-person=visitor-person] .team-card-name:focus').waitFor();
}

try {
  for (const operator of [true, false]) {
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--topic-pill-settings',
      '--topic-pill-menu', ...(operator ? [] : ['--topic-pill-menu-reader'])]);
    const fixture = fixtureControl(child);
    try {
      const { origin } = await fixture.control({ method: 'ready' });
      for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
        const phone = width === 390;
        const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
          colorScheme: look === 'black' ? 'dark' : 'light', hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
        const run = { width, look, operator, reads: [], errors: [] };
        runs.push(run);
        page.setDefaultTimeout(8000);
        page.on('pageerror', error => run.errors.push(error.stack ?? error.message));
        try {
          await exercise(page, origin, run);
          assert.deepEqual(run.errors, []);
          run.passed = true;
          console.log('PASS', engine, width, look, operator ? 'operator' : 'reader');
        } catch (error) {
          await page.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
          throw error;
        } finally { await page.close(); }
      }
    } finally {
      child.stdin.end();
      assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
    }
  }
} finally {
  await browser.close();
  await writeFile(join(out, 'results.json'), JSON.stringify(runs, null, 2));
}
