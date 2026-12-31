import { modulePattern } from './served_modules.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const fixture = fixtureControl(child);
let browser;

async function open(page, origin, surface) {
  await page.goto(origin + (surface === 'topic' ? '/?topic=t1' : '/?team=w1'));
  await page.locator('body[data-ready=true]').waitFor();
  if (surface === 'topic') await page.locator('#topic-team-link').click();
  const button = page.locator('.team-add-agent');
  await button.waitFor();
  return button;
}

async function press(button, width) {
  if (width === 390) await button.tap();
  else await button.click();
}

async function shownAndFocused(page, name) {
  await page.waitForFunction(() => {
    const input = document.querySelector('[data-agent-draft] .agent-creation-name');
    const top = input?.getBoundingClientRect().top;
    return input === document.activeElement && top >= 0 && top < window.innerHeight;
  });
  assert.equal(await name.count(), 1);
}

async function hideDraftUnderScroll(page, draft) {
  // Keep the real button reachable throughout a scroll even on a short fixture team.
  const scrollFixture = await page.addStyleTag({ content: `
    .team-management-controls { position: fixed; top: 0; left: 1rem; z-index: 100; }
    .team-grid { padding-bottom: 150vh; }
  ` });
  await draft.evaluate(card => {
    for (let box = card.parentElement; box; box = box.parentElement) {
      if (box.scrollHeight > box.clientHeight + 100 && /^(auto|scroll)$/.test(getComputedStyle(box).overflowY)) {
        box.scrollTop = box.scrollHeight;
        return;
      }
    }
    window.scrollTo(0, document.scrollingElement.scrollHeight);
  });
  await page.waitForFunction(() => document.querySelector('[data-agent-draft] .agent-creation-name')
    .getBoundingClientRect().bottom < 0);
  return scrollFixture;
}

try {
  const { origin } = await fixture.control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME, headless: true });
  for (const surface of ['team', 'topic']) for (const width of [1280, 390]) for (const scheme of ['light', 'dark']) {
    const context = await browser.newContext({
      viewport: { width, height: 844 }, colorScheme: scheme, isMobile: width === 390, hasTouch: width === 390,
    });
    try {
      const page = await context.newPage();
      const firstErrors = [];
      page.on('pageerror', error => firstErrors.push(error.message));
      let finishLoad;
      const ready = new Promise(resolve => { finishLoad = resolve; });
      const module = modulePattern('agent-creation.mjs', '(?:\\?.*)?');
      await page.route(module, async route => {
        await ready;
        await route.continue();
      });
      const add = await open(page, origin, surface);
      const loading = page.waitForRequest(request => module.test(request.url()));
      try {
        await press(add, width);
        await loading;
        assert.equal(await add.isEnabled(), true);
        await press(add, width);
        assert.equal(await page.locator('[data-agent-draft]').count(), 0);
      } finally {
        finishLoad();
      }
      const draft = page.locator('[data-agent-draft]');
      const name = draft.getByRole('textbox', { name: 'Agent name' });
      await shownAndFocused(page, name);
      await name.fill('Preserve this draft');
      const scrollFixture = await hideDraftUnderScroll(page, draft);
      await press(add, width);
      await shownAndFocused(page, name);
      assert.equal(await name.inputValue(), 'Preserve this draft');
      assert.equal(await draft.evaluate(card => card.getAnimations()
        .find(flash => flash.id === 'agent-draft')?.effect.getTiming().duration), 600);
      await scrollFixture.evaluate(style => style.remove());
      await draft.locator('[data-outcome="w1"]').waitFor();
      await draft.evaluate(card => card.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: join(output, `${surface}-${width}-${scheme}.png`) });
      assert.deepEqual(firstErrors, []);
      console.log(`${surface} ${width} ${scheme}: delayed load, repeat press, reveal, focus and flash`);
    } finally {
      await context.close();
    }
  }

  for (const surface of ['team', 'topic']) {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.route('**/api/command', route => route.request().postDataJSON()?.kind === 'workspace.agent_invite'
        ? route.abort() : route.continue());
      let add = await open(page, origin, surface);
      await add.click();
      const draft = page.locator('[data-agent-draft]');
      const name = draft.getByRole('textbox', { name: 'Agent name' });
      await draft.getByRole('button', { name: 'Codex', exact: true }).click();
      await name.fill('Saved draft');
      await draft.getByRole('button', { name: 'Create', exact: true }).click();
      await page.waitForFunction(() => Object.keys(sessionStorage).some(key => key.startsWith('theseus-agent-creation:')));
      add = await open(page, origin, surface);
      await add.click();
      await shownAndFocused(page, name);
      assert.equal(await name.inputValue(), 'Saved draft');
      assert.equal(await name.evaluate(input => input.readOnly), true);
      await hideDraftUnderScroll(page, draft);
      await add.click();
      await shownAndFocused(page, name);
      assert.equal(await name.inputValue(), 'Saved draft');
    } finally {
      await context.close();
    }
  }

  for (const surface of ['team', 'topic']) {
    const page = await browser.newPage();
    try {
      await page.route('**/api/view', async route => {
        const { view, name } = route.request().postDataJSON();
        if ((view?.name ?? view ?? name) !== 'workspace_team') return route.continue();
        const response = await route.fetch();
        const data = await response.json();
        assert.equal(data.can_add_agent, true);
        await route.fulfill({ response, json: { ...data, can_add_agent: false } });
      });
      const add = await open(page, origin, surface);
      assert.equal(await add.isDisabled(), true);
      assert.equal(await add.getAttribute('aria-description'), "You can't add an agent here");
      const before = await add.evaluate(button => getComputedStyle(button).backgroundColor);
      await add.hover();
      const after = await add.evaluate(button => {
        const style = getComputedStyle(button);
        return { background: style.backgroundColor, cursor: style.cursor, opacity: Number(style.opacity) };
      });
      assert.equal(after.background, before);
      assert.equal(after.cursor, 'default');
      assert.ok(after.opacity < 1);
      assert.equal(await page.locator('[data-agent-draft]').count(), 0);
    } finally {
      await page.close();
    }
  }
  console.log('Saved and unavailable creation verified on both Agents views');
} finally {
  await browser?.close();
  child.stdin.end();
  assert.equal((await fixture.exit).code, 0, fixture.errors());
}
