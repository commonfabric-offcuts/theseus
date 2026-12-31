// Run from the checkout with OUTPUT, chromium|webkit and paper|black.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, theme = 'paper'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const build = pencilBuild(['stack-look.css', 'wheelhouse.css', 'wheelhouse.mjs', 'ask-preview.mjs']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--opaque-people-637']);
const { control, exit, errors } = fixtureControl(fixture);
const topic = 'trails', map = 'https://example.test/late', results = [], fits = [], failures = [];
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const commit = async args => {
    const receipt = await control({ operation_id: crypto.randomUUID(), ...args });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  await control({ method: 'coordinator', coordinator: agent, operation_id: crypto.randomUUID() });
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Ridge survey', participants: [agent] }] });
  const ask = async (name, body, text) => {
    const root = (await commit({ method: 'agent_message', topic_id: topic, sender: actor, read: true,
      body: 'Plan the ' + name + ' survey', divergence_reason: 'A separate trip.' })).message_id;
    return (await commit({ method: 'agent_message', topic_id: topic, sender: agent, read: true, whole_topic: true,
      body, post_args: { intent: 'ask', addressees: [actor], reply_to: root, reply_without_quote: 'The survey plan.',
        ask_wait: { root_id: root, cover_revision: 0, questions: [
          { actor_id: actor, text, options: ['Yes', 'No'], default: 'No', reason: null },
        ] } } })).message_id;
  };
  const crossing = await ask('crossing', '**[Map](https://example.test/early) has details.**\n\nMeet by the river.', 'Leave now?');
  // A clamped opening (1727) and a clamped excerpt before the repeated question (2071).
  const shore = await ask('shore', '**The water is rising. ' +
    'Check the river gauge before reopening the walking route along the shore. '.repeat(3) +
    '[Survey map](' + map + ').**\n\nConsider the tide.\n\nMeet at the pier.', 'Put signs by the shore?');
  const question = 'Use [the map](https://example.test/map) for the visitor guide?';
  const harbor = await ask('harbor', 'The harbor trail is closed until Friday. '.repeat(8) +
    '[late note](' + map + '). ' + question + '\n\nKeep the route details.', question);
  await commit({ method: 'agent_outcome_pulse', sender: agent, revision: 0,
    args: { headline: 'Choose this week’s survey route.', moves: [] } });
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const version = browser.version();
  console.log(engine, version, theme);
  for (const width of [1280, 390]) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 960 },
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce',
      storageState: { cookies: [], origins: [{ origin: new URL(origin).origin,
        localStorage: [{ name: 'theseus-look', value: theme }] }] } });
    context.setDefaultTimeout(6500);
    context.on('weberror', error => failures.push(error.error().message));
    await context.route(map, route => route.fulfill({ contentType: 'text/plain', body: 'Survey map' }));
    const page = await context.newPage();
    const press = target => phone ? target.tap() : target.click();
    const tab = () => page.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
    const shot = name => page.screenshot({ path: join(out, width + '-' + name + '.png') });
    const visit = async query => {
      await page.goto(origin + '/' + query);
      await page.locator('body[data-ready=true]').waitFor();
      const close = page.getByRole('button', { name: 'Close For you', exact: true });
      if (await close.isVisible()) await press(close);
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.locator('html').getAttribute('data-look'), theme);
      await verifyPencilBuild(page, build);
    };
    const hit = async (link, expected) => {
      assert.equal(await link.evaluate(el => {
        const r = el.getBoundingClientRect();
        return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('a') === el;
      }), expected, 'map hit target follows its visibility');
    };
    try {
      await visit('?topic=' + topic);
      // The phone Feed starts with a summary. Reveal the Asks before using More.
      if (phone) await press(page.locator('#feed-wheelhouse').getByRole('button', { name: 'Show all', exact: true }));
      const row = page.locator('.wh-wait[data-ask="' + shore + '"]');
      const opening = row.locator('.ask-opening'), link = opening.locator('a[href="' + map + '"]');
      for (const attempt of [1, 2]) {
        await row.evaluate(el => el.scrollIntoView({ block: 'center' }));
        assert.equal(await opening.evaluate(el => getComputedStyle(el).webkitLineClamp), '3');
        await hit(link, false);
        await shot('shore-less-' + attempt);
        await press(row.locator('.wh-disclosure'));
        await row.locator('.wh-content:not([aria-busy])').waitFor({ state: 'attached' });
        await row.evaluate(el => el.scrollIntoView({ block: 'center' }));
        assert.match(await opening.textContent(), /Survey map\.$/u);
        await hit(link, true);
        await shot('shore-more-' + attempt);
        const [resource] = await Promise.all([context.waitForEvent('page'), press(link)]);
        await resource.waitForURL(map);
        assert.equal(await resource.locator('body').innerText(), 'Survey map');
        await resource.close();
        await press(row.locator('.wh-disclosure'));
        await hit(link, false);
      }
      await visit('?workspace=w1');
      for (const [name, id, selector] of [['shore', shore, '.ask-opening'], ['harbor', harbor, '.ask-excerpt']]) {
        const card = page.locator('#outcome-wheelhouse .wh-wait[data-ask="' + id + '"]');
        const clamp = card.locator(selector).first(), late = clamp.locator('a[href="' + map + '"]');
        const dot = clamp.locator('a.for-you-link + a.wh-ask');
        await card.evaluate(el => { el.tabIndex = -1; el.focus(); el.scrollIntoView({ block: 'center' }); });
        assert.equal((await dot.textContent()).trim(), '.');
        assert.equal(await dot.evaluate(el => el.tabIndex), -1);
        assert.equal(await late.evaluate(el => el.tabIndex), 0);
        const text = await clamp.textContent();
        const check = async (phase, expanded) => {
          assert.equal(await clamp.textContent(), text);
          await hit(late, expanded);
          assert.equal(await clamp.evaluate(el => getComputedStyle(el).webkitLineClamp === '3'), !expanded);
          await shot(name + '-' + phase);
          // WebKit can paint the last link next to the ellipsis even when its
          // rect is below the clip. Change just the ink and compare the pixels.
          const original = await clamp.screenshot();
          await dot.evaluate(el => el.style.setProperty('color', 'transparent', 'important'));
          const painted = !original.equals(await clamp.screenshot());
          await dot.evaluate(el => el.style.removeProperty('color'));
          results.push({ width, name, phase, painted, expanded });
          if (painted !== expanded) failures.push([width, name, phase, 'period painted', painted]);
        };
        await check('rest', false);
        await tab();
        assert.ok(await late.evaluate(el => document.activeElement === el));
        await check('focus', true);
        await tab();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const next = name === 'shore' ? 'a.wh-ask:not([tabindex="-1"])' : 'a[href="https://example.test/map"]:visible';
        assert.ok(await card.locator(next).evaluate(el => el === document.activeElement));
        await check('blur', false);
      }
      // Measure the actual wrap in this browser. Compare against the same
      // words without the clamp or generated inline, including the last pixel.
      const fit = page.locator('#outcome-wheelhouse .wh-wait[data-ask="' + crossing + '"] .ask-opening');
      const early = fit.locator('.for-you-link'), suffix = fit.locator('.for-you-link + .wh-ask');
      await page.addStyleTag({ content: `
        .wh-question .ask-opening[data-natural] { -webkit-line-clamp: unset }
        .wh-question .ask-opening[data-natural]::after { content: none }
      ` });
      for (const lines of [1, 2, 3, 5]) {
        await fit.evaluate(el => el.setAttribute('data-natural', ''));
        const count = await suffix.evaluate((el, target) => {
          el.textContent = ' has details.';
          const words = 'Check the crossing near the river'.split(' ');
          for (let i = 0; i < 120 && el.getClientRects().length < target; i++)
            el.textContent += ' ' + words[i % words.length];
          return el.getClientRects().length;
        }, lines);
        assert.equal(count, lines);
        await fit.evaluate(el => el.scrollIntoView({ block: 'center' }));
        const full = (await fit.boundingBox()).height, natural = await fit.screenshot();
        await fit.evaluate(el => el.removeAttribute('data-natural'));
        assert.equal(await fit.evaluate(el => getComputedStyle(el).webkitLineClamp), '3');
        const height = (await fit.boundingBox()).height;
        assert.equal(natural.equals(await fit.screenshot()), lines <= 3);
        assert.ok(lines <= 3 ? height === full : height < full);
        await hit(early, true);
        fits.push({ width, lines, full, height });
      }
    } catch (error) {
      await shot('error');
      throw error;
    } finally { await context.close(); }
  }
  assert.deepEqual(failures, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'results.json'), JSON.stringify({ engine, theme, build, results, fits, failures }, null, 2));
  assert.equal((await exit).code, 0, errors());
}
