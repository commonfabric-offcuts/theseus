import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [, , output, engine, filter = ''] = process.argv;
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const before = process.argv.includes('--before');
const build = pencilBuild(['wiki-new-wiki.mjs', 'wiki-header-actions.mjs', 'wiki-research-home.mjs',
  ...(before ? [] : ['wiki-schedule.mjs']), 'team-page.css', 'wiki-research-home.css', 'wiki-new-wiki.css', 'wiki-page-frame.css']);
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const timezone = 'America/New_York';
const plans = {
  custom: { at: '07:15', aim: 'ready', timezone, days: [1, 3, 5] },
  nightly: { at: '03:00', aim: 'start', timezone },
  weekly: { at: '03:00', aim: 'start', timezone, days: [3] },
  weekdays: { at: '03:00', aim: 'start', timezone, days: [1, 2, 3, 4, 5] },
  on_request: null,
  morning: { at: '07:00', aim: 'ready', timezone },
};
const presets = Object.keys(plans);
const label = (form, name) => ['Name', 'Time'].includes(name) ? form.getByLabel(name, { exact: true })
  : form.getByRole('combobox', { name, exact: true });
const cadence = form => label(form, 'How often');
const button = (form, name) => form.getByRole('button', { name, exact: true });
await mkdir(output, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

async function run(width, look, scene) {
  const phone = width === 390;
  const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-new-wiki-fixture']);
  const { control, exit, errors } = fixtureControl(fixture);
  const report = { head, before, engine, version: browser.version(), width, look, checks: [], errors: [] };
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 960 },
    isMobile: phone, hasTouch: phone, locale: 'en-US', timezoneId: timezone, reducedMotion: 'reduce',
    colorScheme: look === 'black' ? 'dark' : 'light' });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.errors.push(error.message));
  const press = target => phone ? target.tap() : target.click();
  const shot = name => page.screenshot({ path: join(output, scene + '-' + name + '.png') });
  const fit = async locator => {
    await locator.evaluate(el => el.scrollIntoView({ block: 'center' }));
    const overflow = await locator.evaluate(el => [el, ...el.querySelectorAll('button, select, input')].filter(node => {
      const box = node.getBoundingClientRect();
      return box.left < -1 || box.right > innerWidth + 1 || node.scrollWidth > node.clientWidth + 1;
    }).map(node => node.className || node.outerHTML.slice(0, 100)));
    assert.deepEqual(overflow, []);
  };
  try {
    const { origin, actor } = await control({ method: 'ready' });
    await control({ method: 'wiki_new_researcher' });
    const view = (name, args) => control({ method: 'agent_view', actor, name, args });
    await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    report.served = await verifyPencilBuild(page, build);
    await press(page.getByRole('tab', { name: /^Knowledge/ }));
    const dialog = page.getByRole('dialog', { name: 'New wiki' });
    const frame = page.locator('.wiki-page-frame');
    const settings = frame.getByRole('form', { name: 'Wiki settings', exact: true });
    const next = frame.locator('.research-home-next-run');
    const inspectPicker = async (form, name) => {
      const fonts = {};
      for (const field of ['Who researches', 'How often', 'Timing', 'Time']) {
        fonts[field] = await label(form, field).evaluate(el => getComputedStyle(el).fontFamily);
      }
      const friday = button(form, 'Friday');
      await press(friday);
      assert.equal(await friday.getAttribute('aria-pressed'), 'false');
      await press(friday);
      await shot(name + '-pressed');
      assert.equal(await friday.getAttribute('aria-pressed'), 'true');
      const fills = () => form.locator('.wiki-schedule-days [aria-pressed=true]').evaluateAll(
        chips => chips.map(chip => getComputedStyle(chip).backgroundColor));
      const pressed = await fills();
      const highlight = await friday.evaluate(el => getComputedStyle(el).webkitTapHighlightColor);
      await button(form, 'Thursday').focus();
      await page.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
      const ring = await friday.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none');
      const focused = await fills();
      report[name] = { fonts, pressed, highlight, focused, ring };
      assert.equal(pressed.length, 3);
      assert.equal(new Set(pressed).size, 1, name + ' selected days share the same fill after pressing Friday');
      assert.notEqual(pressed[0], await button(form, 'Tuesday').evaluate(el => getComputedStyle(el).backgroundColor));
      assert.deepEqual(focused, pressed);
      assert.ok(ring, name + ' shows the keyboard focus ring on Friday');
    };
    const edit = async preset => {
      await press(button(frame, 'Wiki actions'));
      await press(page.getByRole('menuitem', { name: 'Wiki settings…', exact: true }));
      assert.equal(await cadence(settings).inputValue(), preset);
      const plan = plans[preset];
      if (!plan) return;
      assert.equal(await label(settings, 'Time').inputValue(), plan.at);
      assert.equal(await label(settings, 'Timing').inputValue(), plan.aim);
      if (preset === 'custom') assert.deepEqual(await settings.locator('[aria-pressed=true]').evaluateAll(
        chips => chips.map(chip => chip.getAttribute('aria-label'))), ['Monday', 'Wednesday', 'Friday']);
    };
    const choose = async (form, preset) => {
      if (preset === 'custom') {
        await cadence(form).selectOption('weekly');
        await label(form, 'Day').selectOption('3');
      }
      await cadence(form).selectOption(preset);
      if (preset === 'custom') {
        assert.equal(await button(form, 'Wednesday').isDisabled(), true);
        for (const day of ['Monday', 'Friday']) await press(button(form, day));
        await label(form, 'Timing').selectOption('ready');
        await label(form, 'Time').fill('07:07');
        assert.equal(await label(form, 'Time').evaluate(input => input.checkValidity()), false);
        await label(form, 'Time').fill('07:15');
      }
      if (preset === 'weekly') await label(form, 'Day').selectOption('3');
      if (plans[preset]) assert.equal(await label(form, 'Time').getAttribute('step'), '900');
      else assert.equal(await form.locator('.wiki-schedule-details > *').count(), 0);
    };
    const check = async (id, preset, action) => {
      const { wiki } = await view('knowledge_wiki', { wiki_id: id });
      const plan = plans[preset];
      assert.equal(wiki.cadence, plan ? (plan.days ? 'weekly' : 'daily') : 'on_request');
      assert.deepEqual(wiki.schedule, plan);
      await next.waitFor({ state: 'attached' });
      const clock = ms => new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: timezone })
        .format(ms).replace(/\s/g, ' ');
      const day = ms => new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: timezone }).format(ms);
      const start = plan ? 'Next: starts ' + clock(wiki.next_due_ms) : '';
      const weekday = plan?.days ? ' ' + day(wiki.next_due_ms) : '';
      const ready = plan?.aim === 'ready' ? ' · ready by ' + clock(wiki.ready_by_ms) : '';
      await page.waitForFunction(expected => document.querySelector('.research-home-next-run')
        ?.textContent.replace(/\s/g, ' ') === expected, start + weekday + ready);
      report.checks.push({ action, preset, plan, start: wiki.next_due_ms, ready: wiki.ready_by_ms, header: await next.textContent() });
    };
    for (const [i, preset] of presets.entries()) {
      if (i && (width !== 1440 || look !== 'paper')) break;
      const name = 'Harbor routes ' + (i + 1);
      await press(page.getByRole('button', { name: /New wiki/ }));
      await label(dialog, 'Name').fill(name);
      await press(dialog.getByRole('radio', { name: /Learns a subject/ }));
      if (before) {
        assert.deepEqual(await cadence(dialog).locator('option').allTextContents(), ['Nightly', 'Weekly', 'When I ask']);
        await cadence(dialog).selectOption('weekly');
        await fit(cadence(dialog));
        await shot('create');
        await press(button(dialog, 'Create wiki'));
        await frame.locator('.wiki-page-title').filter({ hasText: name }).waitFor();
        await frame.locator('.research-home-meta').waitFor();
        assert.equal(await next.count(), 0);
        await shot('header');
        await press(button(frame, 'Wiki actions'));
        await press(page.getByRole('menuitem', { name: 'Wiki settings…', exact: true }));
        assert.equal(await cadence(settings).inputValue(), 'weekly');
        await fit(cadence(settings));
        await shot('edit');
        report.checks.push({ action: 'legacy weekly' });
        break;
      }
      await choose(dialog, preset);
      if (!i) {
        await fit(dialog.locator('.wiki-schedule'));
        await shot('create');
        await inspectPicker(dialog, 'create');
      }
      await press(button(dialog, 'Create wiki'));
      await frame.locator('.wiki-page-title').filter({ hasText: name }).waitFor();
      const { id } = (await view('knowledge_wikis', { topic_id: 't1' })).items.find(wiki => wiki.name === name);
      await check(id, preset, 'create');
      if (!i) {
        await fit(next);
        await shot('header');
      }
      await edit(preset);
      if (!i) {
        await fit(settings.locator('.wiki-schedule'));
        await shot('edit');
        await inspectPicker(settings, 'edit');
        assert.deepEqual(report.edit.fonts, report.create.fonts, 'Wiki settings use the same faces as New wiki');
        for (const family of Object.values(report.create.fonts)) assert.match(family, /sans-serif/);
        // The native touch overlay can tint the tapped chip even with identical computed fills.
        if (phone) for (const picker of [report.create, report.edit]) {
          assert.equal(picker.highlight, 'rgba(0, 0, 0, 0)');
        }
        await label(settings, 'Time').fill('08:30');
        await press(button(settings, 'Save'));
        await settings.waitFor({ state: 'detached' });
        const read = async () => (await view('knowledge_wiki', { wiki_id: id })).wiki;
        assert.deepEqual((await read()).schedule, { ...plans.custom, at: '08:30' });
        const undo = page.locator('.kept-dossier-toast').filter({ hasText: 'Wiki settings saved.' });
        const [response] = await Promise.all([
          page.waitForResponse(r => new URL(r.url()).pathname === '/api/command' &&
            r.request().postDataJSON().kind === 'wiki.update'),
          press(button(undo, 'Undo')),
        ]);
        assert.equal((await response.json()).status, 'committed');
        const args = response.request().postDataJSON().args;
        assert.ok(args.restore_cadence_from);
        assert.equal(args.schedule, undefined);
        assert.deepEqual((await read()).schedule, plans.custom);
        report.timeUndo = true;
        await edit('custom');
      }
      const after = presets[(i + 1) % presets.length];
      await choose(settings, after);
      await press(button(settings, 'Save'));
      await settings.waitFor({ state: 'detached' });
      await check(id, after, 'edit');
      await edit(after);
      await press(button(settings, 'Cancel'));
      if (width === 1440 && look === 'paper' && i + 1 < presets.length) await press(button(frame, '‹ Wikis'));
    }
    assert.deepEqual(report.errors, []);
    console.log(scene, report.checks.length, 'round trips passed');
  } catch (error) {
    await shot('failure');
    console.error(scene, report.errors, (await page.locator('body').innerText()).slice(-1000));
    throw error;
  } finally {
    await writeFile(join(output, scene + '.json'), JSON.stringify(report, null, 2));
    await page.close();
    fixture.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}

try {
  for (const width of [1440, 390]) for (const look of ['paper', 'black']) {
    const scene = [engine, width, look].join('-');
    if (new RegExp(filter).test(scene)) await run(width, look, scene);
  }
} finally {
  await browser.close();
}
