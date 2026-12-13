import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const results = [];

for (const [width, launcher] of [[1280, chromium], [402, webkit]]) {
  const phone = launcher === webkit;
  const browser = await launcher.launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    await fixture.control({ method: 'agent-day' });
    const page = await browser.newPage({ viewport: { width, height: 880 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const press = control => phone ? control.tap() : control.click();
    const visit = async () => {
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
    };
    const headerMenu = page.locator('#topic-menu');
    const settings = page.locator('#topic-settings');
    const close = settings.getByRole('button', { name: 'Close topic settings' });
    const enterSettings = () => press(page.getByRole('menuitem', { name: 'Topic settings…', exact: true }));
    await visit();
    assert.equal(await page.locator('#settings-open').count(), 0, 'the topic gear is absent');
    await page.screenshot({ path: join(output, `${width}-header.png`) });

    await press(headerMenu);
    await enterSettings();
    await page.locator('#topic-settings:modal #settings-title:focus').waitFor();
    await page.screenshot({ path: join(output, `${width}-settings.png`) });
    await press(close);
    await settings.waitFor({ state: 'hidden' });
    await page.locator('#topic-menu:focus').waitFor();

    await press(headerMenu);
    await enterSettings();
    const note = settings.locator('#topic-state-note');
    await note.fill('Keep these unsaved settings words');
    await fixture.control({ method: 'desktop-header-review' });
    await page.locator('#topic-description').getByText('Keep this note in settings.').waitFor({ state: 'attached' });
    await press(close);
    await settings.getByText(/It now reads/).waitFor();
    assert.equal(await settings.isVisible(), true, 'a stale note save reopens settings');
    assert.equal(await note.inputValue(), 'Keep these unsaved settings words');
    await note.press('Enter');
    await page.locator('#topic-description').getByText('Keep these unsaved settings words').waitFor({ state: 'attached' });
    await press(close);
    await settings.waitFor({ state: 'hidden' });

    if (phone) await press(page.locator('#rail-open'));
    const disclosure = page.locator('#outline .ol-disclosure[aria-controls="ol-topics-w1"]');
    await disclosure.waitFor();
    if (await disclosure.getAttribute('aria-expanded') === 'false') await press(disclosure);
    const rail = page.locator('#outline a[data-topic-id="t1"]:visible');
    await rail.press('Shift+F10');
    await enterSettings();
    await page.locator('#topic-settings:modal #settings-title:focus').waitFor();
    await press(close);
    await settings.waitFor({ state: 'hidden' });
    await rail.and(page.locator(':focus')).waitFor();

    if (phone) {
      await page.keyboard.press('Escape');
      await page.locator('#rail-open[aria-expanded="false"]').waitFor();
    }
    await press(page.locator('#topic-team-link'));
    await press(page.locator('[data-team-actor="agent-a"]').getByRole('button', { name: 'Agent view ›', exact: true }));
    const agent = page.locator('[data-agent-view="agent-a"]');
    await press(agent.getByRole('button', { name: 'Agent setup', exact: true }));
    await agent.locator('.agent-day-setup').getByRole('button', { name: 'blue', exact: true }).waitFor();
    assert.deepEqual(errors, []);
    results.push({ width, headerMenu: true, railMenu: true, recoveredNote: true, agentSetup: true });
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  }
}

await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
