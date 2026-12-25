// Run this file from either checkout with OUT chromium|webkit [--before].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['topic-agent-roster.mjs', 'agent-creation.mjs', 'team-page.mjs', 'topic-header-bar.mjs', 'team-page.css']);
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const results = [];
await mkdir(out, { recursive: true });

async function check(width, look) {
  const label = [engine, width, look].join('-');
  const phone = width === 390, height = phone ? 844 : 900;
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--topic-agents-730', '--topic-agent-tiles']);
  const fixture = fixtureControl(child);
  const row = { label, browser: browser.version(), errors: [], writes: [] };
  results.push(row);
  const page = await browser.newPage({ viewport: { width, height }, isMobile: phone, hasTouch: phone,
    colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: look === 'black' ? 'reduce' : 'no-preference' });
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => row.errors.push(error.message));
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/command') row.writes.push(request.postDataJSON().kind);
  });
  const shot = name => page.screenshot({ path: join(out, label + '-' + name + '.png'), animations: 'disabled' });
  const press = button => phone ? button.tap() : button.press('Enter');
  const roster = page.locator('.topic-agent-roster');
  const toggle = roster.locator('.topic-roster-toggle');
  const preview = roster.locator('.topic-roster-preview');
  const shortcut = kind => roster.locator('.topic-roster-shortcut[data-add=' + kind + ']');
  const tile = roster.locator('.topic-roster-create');
  const draft = page.locator('[data-agent-draft]');
  const name = draft.locator('.agent-creation-name');
  const settle = () => roster.locator('.topic-roster-fold').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  const focus = el => el.and(page.locator(':focus')).waitFor();
  async function creation(button, route) {
    await press(button);
    await draft.locator('[data-outcome]').first().waitFor();
    await focus(name);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const bounds = row[route] = await draft.evaluate(el => {
      const { top, bottom } = el.getBoundingClientRect();
      return { top, bottom, height: innerHeight, content: el.scrollHeight, focused: document.activeElement.className,
        nameTop: document.activeElement.getBoundingClientRect().top };
    });
    await shot(route);
    if (before) {
      assert.ok(bounds.bottom > height, 'reproduce clipped card on the control');
      return;
    }
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.ok(bounds.top >= 47 && bounds.bottom <= height + .5 && bounds.nameTop >= bounds.top, JSON.stringify(bounds));
    await page.keyboard.type('River');
    assert.equal(await name.inputValue(), 'River');
    await name.fill('');
    const submit = draft.locator('.agent-creation-submit');
    await submit.scrollIntoViewIfNeeded();
    assert.ok(await submit.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
    await page.keyboard.press('Escape');
    await draft.waitFor({ state: 'detached' });
    await focus(tile);
  }
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await page.locator('#topic-team-link').click();
    await roster.locator('.topic-roster-toggle[aria-expanded=false]').waitFor();
    row.served = await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    await shot('collapsed');
    if (before) {
      assert.equal(await roster.locator('.topic-roster-shortcut, .topic-roster-chip').count(), 0);
      await press(toggle);
      await settle();
      await shot('open');
      await creation(tile, 'tile');
    } else {
      const faces = roster.locator('.topic-roster-faces .topic-roster-picture');
      assert.deepEqual(await faces.evaluateAll(nodes => nodes.map(el => [el.offsetWidth, el.hasAttribute('data-person')])),
        [[26, true], [26, true], [26, false], [26, false]]);
      if (phone) assert.ok((await faces.first().boundingBox()).y >= (await toggle.boundingBox()).y + 44);
      for (const kind of ['agent', 'person']) {
        const button = shortcut(kind), plus = button.locator('span');
        const box = await button.boundingBox();
        assert.ok(box.width >= 44 && box.height >= 44);
        assert.deepEqual(await plus.evaluate(el => [getComputedStyle(el).borderTopStyle, getComputedStyle(el).borderRadius]),
          ['dashed', kind === 'agent' ? '6px' : '50%']);
      }
      if (!phone) {
        await toggle.focus();
        await page.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
        await focus(shortcut('agent'));
        assert.equal(await shortcut('agent').locator('span').evaluate(el => getComputedStyle(el).borderTopStyle), 'solid');
      }
      await creation(shortcut('agent'), 'shortcut');
      await roster.locator('.topic-roster-summary').waitFor({ state: 'hidden' });
      await creation(tile, 'tile');
      await roster.locator('.topic-roster-disclosure').evaluate(el => el.scrollIntoView({ block: 'end', behavior: 'instant' }));
      row.chips = await preview.locator('.topic-roster-chip').evaluateAll(buttons => buttons.map(button => {
        const box = button.getBoundingClientRect(), center = box.y + box.height / 2;
        const owns = offset => button.contains(document.elementFromPoint(box.x + box.width / 2, center + offset));
        return { top: box.y, height: box.height, target: getComputedStyle(button, '::after').height,
          above: owns(-21), below: owns(21) };
      }));
      assert.ok(row.chips.every(c => c.height === 26 && c.target === '44px' && c.above && c.below), JSON.stringify(row.chips));
      await shot('open');
      await press(toggle);
      await settle();
      await press(shortcut('person'));
      const picker = page.locator('#topic-add-people');
      await picker.waitFor();
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
      await focus(picker.locator('input:visible'));
      await shot('person');
      await page.keyboard.press('Escape');
      await picker.waitFor({ state: 'hidden' });
      const person = roster.locator('.topic-roster-person-add');
      await person.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await page.locator('.topic-header-bar[data-pinned]').waitFor();
      await press(person);
      await focus(picker.locator('input:visible'));
      await page.keyboard.press('Escape');
      await picker.waitFor({ state: 'hidden' });
      const chip = preview.locator('[data-quick-agent="tile-extra-00"]');
      await chip.waitFor();
      assert.equal(await preview.locator('.topic-roster-chip').count(), 4);
      assert.equal(await chip.getAttribute('aria-label'), 'Add Other agent 00');
      assert.match(await chip.textContent(), /^\+Other agent 00$/);
      assert.equal(await preview.locator('.topic-roster-more').textContent(), 'and 17 more ›');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (!phone) {
        await chip.hover();
        assert.equal(await chip.evaluate(el => getComputedStyle(el).borderTopStyle), 'solid');
      }
      const joined = roster.locator('.topic-roster-here [data-roster-actor="tile-extra-00"]:not([data-departing])');
      for (let i = 0; i < 2; i++) {
        await press(chip);
        await joined.waitFor();
        await chip.waitFor({ state: 'detached' });
        if (!phone) await focus(joined.locator('.topic-pin-open'));
        const remove = joined.locator('.topic-roster-remove[aria-disabled=false]');
        await remove.press('Enter');
        await chip.and(page.locator('[aria-disabled=false]')).waitFor();
        assert.equal(await joined.count(), 0);
      }
      await press(preview.locator('.topic-roster-more'));
      await roster.locator('.topic-roster-outside [data-outside]').nth(20).waitFor();
      await focus(roster.locator('.topic-roster-other'));
      assert.equal(await preview.locator('.topic-roster-chip').count(), 0);
      assert.deepEqual(row.writes.filter(kind => kind === 'participation.set'), Array(4).fill('participation.set'));
    }
    assert.deepEqual(row.errors, []);
    row.passed = true;
    console.log(label, JSON.stringify(row.tile), row.writes);
  } catch (error) {
    await shot('failure');
    console.error(label, row.writes, row.errors);
    throw error;
  } finally {
    await page.close();
    child.stdin.end();
    assert.equal((await fixture.exit).code, 0);
  }
}

try {
  for (const width of [390, 1280]) for (const look of ['paper', 'black']) await check(width, look);
} finally {
  await browser.close();
  await writeFile(join(out, engine + '.json'), JSON.stringify(results, null, 2) + '\n');
}
