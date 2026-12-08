import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

// Standalone native evidence against an isolated instance. The caller supplies
// the test browser, Playwright and its own output directory.
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
const topicOnly = process.argv.includes('--topic-agents-only');
const scopeOnly = process.argv.includes('--item-609-only');
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--long-location', ...(topicOnly || scopeOnly ? ['--long-agent'] : [])]);
const fixture = fixtureControl(child);
let browser, releasePage, endedSeatRefused = false, aboveReturns = 0;
const cases = [];
const refreshFailures = [];
try {
  const { origin, hostedSeatLimit } = await fixture.control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME, headless: true });
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 },
      colorScheme, hasTouch: width === 390, isMobile: width === 390, locale: 'en-US', reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const reads = [];
    const errors = [];
    await page.addInitScript(() => {
      window.openingCountReads = 0;
      const fetch = window.fetch;
      window.fetch = function (resource, options) {
        if (document.body?.dataset.ready !== 'true' && String(resource).endsWith('/api/view') && options?.body) {
          const request = JSON.parse(options.body);
          if ((request.view ?? request.name) === 'topic_dossier_counts') window.openingCountReads += 1;
        }
        return fetch.call(this, resource, options);
      };
    });
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/view') {
        const value = request.postDataJSON();
        reads.push(value.view ?? value.name);
      }
    });
    const follow = locator => width === 390 ? locator.tap() : locator.click();
    if (width !== 390) await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    const fromTopic = page.getByRole('button', { name: 'Agents', exact: true });
    const memberPill = page.locator('#participants [data-topic-team=agent-a]');
    const visitorPill = page.locator('#participants').getByRole('button', { name: 'Visiting agent', exact: true });
    await fromTopic.waitFor();
    await memberPill.waitFor();
    await visitorPill.waitFor();
    assert.equal(await visitorPill.getAttribute('data-topic-team'), null);
    await follow(visitorPill);
    const colorPicker = page.locator('.color-picker');
    await colorPicker.waitFor();
    await page.keyboard.press('Escape');
    await colorPicker.waitFor({ state: 'hidden' });
    assert.equal(reads.filter(name => name === 'workspace_team').length, 0);
    assert.equal(await page.evaluate(() => window.openingCountReads), 0);
    const topicAdd = page.locator('#participants .add-chip');
    const picker = page.locator('#participants .topic-add-row');
    const removeFromTopic = page.locator('#participants').getByRole('button', { name: /^Remove / });
    if (scopeOnly) assert.equal(await removeFromTopic.count(), 0);
    await follow(topicAdd);
    await picker.waitFor();
    assert.equal(await topicAdd.textContent(), 'Done');
    assert.equal(await picker.locator('input').count(), 0);
    assert.equal(await picker.getByText('On Release work', { exact: true }).count(), 1);
    const openAll = picker.getByRole('button', { name: 'Someone else? All agents ›', exact: true });
    if (width === 390) {
      for (const button of await picker.getByRole('button').all()) assert.ok((await button.boundingBox()).height >= 44);
    }
    if (scopeOnly) {
      assert.ok(await removeFromTopic.count() > 0);
      const reviewer = picker.locator('[data-id=agent-b]');
      await reviewer.waitFor();
      await page.keyboard.press('r');
      assert.equal(await reviewer.evaluate(button => button === document.activeElement), true);
      await follow(reviewer);
      await reviewer.waitFor({ state: 'detached' });
      const added = page.locator('#participants .person-pill:has([data-topic-team=agent-b])');
      await added.waitFor();
      assert.match(await added.getAttribute('class'), /\bteam-card-arrival\b/);
      await follow(added.locator('.pill-remove'));
      await added.waitFor({ state: 'detached' });
      await reviewer.waitFor();
    }
    await follow(openAll);
    const outsideFromTopic = page.locator('.topic-agents-page .team-additions');
    const outsideHeading = outsideFromTopic.getByRole('heading', { name: /^Outside this team · / });
    await outsideHeading.waitFor();
    assert.equal(await outsideHeading.evaluate(heading => heading === document.activeElement), true);
    const visitingOutside = outsideFromTopic.locator('[data-outside-actor=visitor]');
    await visitingOutside.getByText("On Tony's Mac", { exact: true }).waitFor();
    assert.equal(await visitingOutside.getByRole('button', { name: 'Add Visiting agent to this team' }).count(), 1);
    for (const palette of ['quiet', 'vivid']) {
      await page.evaluate(color => { document.documentElement.dataset.agentColors = color; }, palette);
      await page.screenshot({ path: join(output, `609-outside-${width}-${colorScheme}-${palette}.png`) });
    }
    await page.evaluate(() => scrollTo(0, 0));
    for (const palette of ['quiet', 'vivid']) {
      await page.evaluate(color => { document.documentElement.dataset.agentColors = color; }, palette);
      await page.screenshot({ path: join(output, `609-scope-${width}-${colorScheme}-${palette}.png`) });
    }
    await page.getByRole('button', { name: '‹ Feed', exact: true }).click();
    assert.equal(await topicAdd.evaluate(button => button === document.activeElement), true);
    assert.equal(await picker.isVisible(), false);
    await follow(topicAdd);
    for (const palette of ['quiet', 'vivid']) {
      await page.evaluate(color => { document.documentElement.dataset.agentColors = color; }, palette);
      await page.screenshot({ path: join(output, `609-topic-add-${width}-${colorScheme}-${palette}.png`) });
    }
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'hidden' });
    if (scopeOnly) {
      assert.equal(await removeFromTopic.count(), 0);
      await page.goto(origin + '/?team=w1');
      await page.locator('body[data-ready=true]').waitFor();
      const outside = page.locator('.team-additions');
      assert.equal(await outside.isVisible(), false);
      const team = page.getByRole('button', { name: /^This team · / });
      const all = page.getByRole('button', { name: /^All agents · / });
      await follow(all);
      const outsideVisitor = outside.locator('[data-outside-actor=visitor]');
      const add = outsideVisitor.getByRole('button', { name: 'Add Visiting agent to this team' });
      await add.waitFor();
      assert.match(await add.getAttribute('class'), /\bchoice-chip\b/);
      const addSize = await add.evaluate(button => {
        const style = getComputedStyle(button);
        return { height: button.getBoundingClientRect().height,
          relativeFontSize: parseFloat(style.fontSize) / parseFloat(getComputedStyle(document.documentElement).fontSize) };
      });
      assert.ok(Math.abs(addSize.height - (width === 390 ? 44 : 28)) <= .5, JSON.stringify(addSize));
      assert.ok(Math.abs(addSize.relativeFontSize - .8) < .01, JSON.stringify(addSize));
      await follow(add);
      await page.locator('.team-grid [data-team-actor=visitor]').waitFor();
      await outsideVisitor.waitFor({ state: 'detached' });
      await follow(team);
      await outside.waitFor({ state: 'hidden' });
      await fixture.control({ method: 'remove-visitor' });
      assert.deepEqual(errors, []);
      cases.push({ width, colorScheme, errors });
      await context.close();
      continue;
    }
    if (width === 390) {
      assert.ok((await fromTopic.boundingBox()).height >= 44);
      assert.ok((await memberPill.boundingBox()).height >= 44);
      const edge = await fromTopic.evaluate(button => button.parentElement.closest('#participants').getBoundingClientRect().right -
        button.getBoundingClientRect().right);
      assert.ok(Math.abs(edge) <= 2, 'Agents sits at the right end of the participants row');
    } else {
      assert.equal((await fromTopic.boundingBox()).height, 26);
    }

    const arrival = await fixture.control({ method: 'topic-author-post' });
    await page.waitForFunction(() => document.querySelector('[data-topic-team=agent-a]')?.hasAttribute('data-agent-unread'));
    await fixture.control({ method: 'topic-author-read', seq: arrival.seq });
    await page.waitForFunction(() => !document.querySelector('[data-topic-team=agent-a]')?.hasAttribute('data-agent-unread'));
    await fixture.control({ method: 'topic-author-mark', message: arrival.message, marked: true, revision: 0 });
    await page.waitForFunction(() => document.querySelector('[data-topic-team=agent-a]')?.hasAttribute('data-agent-unread'));
    await fixture.control({ method: 'topic-author-mark', message: arrival.message, marked: false, revision: 1 });
    await page.waitForFunction(() => !document.querySelector('[data-topic-team=agent-a]')?.hasAttribute('data-agent-unread'));

    await page.screenshot({ path: join(output, `topic-agents-${width}-${colorScheme}.png`) });
    if (width === 390) await fromTopic.tap(); else await fromTopic.press('Enter');
    const card = page.locator('#team-page [data-team-actor=agent-a]');
    await card.waitFor();
    assert.match(page.url(), /\?topic=t1$/);
    assert.equal(await fromTopic.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('#messages').isVisible(), false);
    assert.equal(await card.locator('.person-pill button').textContent(), topicOnly ? 'smarter-agent' : 'Builder');
    assert.equal(await card.locator('.agent-calendar-day').count(), 14);
    const feed = page.getByRole('button', { name: '‹ Feed', exact: true });
    const newAgent = page.getByRole('button', { name: '+ New agent', exact: true });
    const border = control => control.evaluate(node => getComputedStyle(node).borderTop);
    assert.equal(await border(newAgent), await border(feed));
    assert.equal(await newAgent.innerText(), width === 390 ? '+ New' : '+ New agent');
    const location = card.locator('.agent-card-location');
    const locationName = 'Prepare the next build with the complete comparison and review evidence carried forward';
    assert.equal(await location.getAttribute('title'), locationName);
    const locationTitle = location.locator('.agent-card-location-title');
    assert.equal(await locationTitle.count(), 1, 'the gallery caps the topic text inside the link');
    assert.equal(await locationTitle.textContent(), locationName);
    assert.ok(await locationTitle.evaluate(node =>
      getComputedStyle(node).textOverflow === 'ellipsis' && node.scrollWidth > node.clientWidth));
    assert.match(await card.locator('.agent-card-activity').textContent(), /^Wrote (just now|.+ ago) · Hosted$/);
    assert.ok(await location.evaluate(node => node.clientWidth >= 10 * parseFloat(getComputedStyle(node).fontSize) / 2));
    if (width === 390) {
      const offset = await location.evaluate(node => {
        const range = node.ownerDocument.createRange();
        range.selectNodeContents(node.previousSibling);
        const lead = range.getBoundingClientRect().top;
        range.selectNodeContents(node.firstElementChild ?? node);
        return Math.abs(lead - range.getBoundingClientRect().top);
      });
      assert.ok(offset <= 1, `the working location shares the text baseline (${offset}px)`);
    }
    const queue = card.locator('.agent-card-queue');
    assert.equal(await queue.getByRole('heading').textContent(), 'Its queue');
    assert.equal(await queue.getByRole('listitem').last().textContent(), 'Build item 230');
    assert.equal(await queue.getByRole('link', { name: '230', exact: true }).getAttribute('href'), '?pipeline=w1&item=230');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    if (width === 390) assert.ok((await card.locator('.person-pill button').boundingBox()).height >= 44);
    await card.getByText('The carry includes the native check.', { exact: true }).waitFor();
    const agentScopes = page.getByRole('radiogroup', { name: 'Agents shown', exact: true });
    const thisTeam = agentScopes.getByRole('radio', { name: /^This team · \d+$/ });
    const allAgents = agentScopes.getByRole('radio', { name: /^All agents · \d+$/ });
    const controls = page.locator('.topic-agents-controls');
    const grid = page.locator('.topic-agents-page .team-grid:not(.team-candidates)');
    const verifiedScope = async (chosen, other) => {
      assert.equal(await chosen.getAttribute('aria-checked'), 'true');
      assert.equal(await other.getAttribute('aria-checked'), 'false');
      assert.equal(await chosen.evaluate(button => button.tabIndex), 0);
      assert.equal(await other.evaluate(button => button.tabIndex), -1);
      assert.match(await chosen.locator('.topic-agents-count').innerText(), /^\d+$/);
      assert.equal(await chosen.evaluate(button => getComputedStyle(button).borderBottomWidth), '2px');
      assert.equal(await chosen.evaluate(button => getComputedStyle(button).backgroundColor), 'rgba(0, 0, 0, 0)');
      assert.equal(await chosen.evaluate(button => getComputedStyle(button).webkitTapHighlightColor), 'rgba(0, 0, 0, 0)');
      assert.equal(await other.evaluate(button => getComputedStyle(button).borderBottomColor), 'rgba(0, 0, 0, 0)');
    };
    assert.equal(await controls.evaluate(node => getComputedStyle(node).borderBottomWidth), '1px');
    const controlsBox = await controls.boundingBox();
    const gridBox = await grid.boundingBox();
    assert.ok(Math.abs(controlsBox.x - gridBox.x) < 1 && Math.abs(controlsBox.width - gridBox.width) < 1);
    assert.equal(await thisTeam.locator(width === 390 ? '.topic-agents-short' : '.topic-agents-wide').innerText(),
      width === 390 ? 'Team' : 'This team');
    if (await allAgents.isVisible()) {
      await verifiedScope(thisTeam, allAgents);
      const initial = await thisTeam.boundingBox();
      assert.ok(initial.height >= 44);
      await feed.focus();
      await page.keyboard.press('Tab');
      assert.equal(await thisTeam.evaluate(button => button === document.activeElement), true);
      await page.keyboard.press('ArrowRight');
      assert.equal(await allAgents.evaluate(button => button === document.activeElement), true);
      await verifiedScope(allAgents, thisTeam);
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      assert.equal(await allAgents.evaluate(button => button === document.activeElement), true);
      await page.keyboard.press('ArrowLeft');
      await verifiedScope(thisTeam, allAgents);
      assert.deepEqual(await thisTeam.boundingBox(), initial);
      await thisTeam.blur();
    }
    for (const palette of ['quiet', 'vivid']) {
      await page.evaluate(color => { document.documentElement.dataset.agentColors = color; }, palette);
      await page.screenshot({ path: join(output, `agents-${width}-${colorScheme}-${palette}.png`) });
      if (await allAgents.isVisible()) {
        await follow(allAgents);
        await verifiedScope(allAgents, thisTeam);
        await page.screenshot({ path: join(output, `agents-${width}-${colorScheme}-${palette}-all.png`) });
        await follow(thisTeam);
        await verifiedScope(thisTeam, allAgents);
      }
    }
    const gear = card.getByRole('button', { name: /Setup for/ });
    await follow(gear);
    await card.getByRole('group', { name: 'Agent color', exact: true }).waitFor();
    await follow(card.getByRole('button', { name: 'Done', exact: true }));
    await follow(feed);
    assert.equal(await fromTopic.getAttribute('aria-expanded'), 'false');
    await page.locator('#messages').waitFor();
    await follow(memberPill);
    const day = page.locator('[data-agent-view=agent-a]');
    await day.waitFor();
    const dayBack = day.getByRole('button', { name: '‹ Feed', exact: true });
    assert.equal(await dayBack.evaluate(node => node === document.activeElement), true);
    await follow(dayBack);
    assert.equal(await memberPill.evaluate(node => node === document.activeElement), true);
    if (topicOnly) {
      const visiting = await fixture.control({ method: 'topic-visitor-post' });
      const dossier = page.locator(`#messages .reply-stack[data-stack="${visiting.root}"] > .stack-toggle`);
      if (await dossier.getAttribute('data-state') !== 'open') await follow(dossier);
      const source = page.locator(`#messages .message-card[data-id="${visiting.message}"]`);
      const author = source.locator('.author-name');
      await source.waitFor();
      if (!await author.isVisible()) await follow(source);
      const newAbove = page.locator('.new-above');
      const aboveLabel = await newAbove.isVisible() ? await newAbove.textContent() : null;
      await follow(author);
      const entry = page.locator('.team-visiting-author');
      await entry.getByRole('heading', { name: 'Visiting agent', exact: true }).waitFor();
      assert.equal(await entry.evaluate(node => node === document.activeElement), true);
      assert.equal(await entry.locator('.person-pill.agent-olive .pill-name').textContent(), 'Visiting agent');
      assert.equal(await entry.getByText('Writes in this topic · not on this team', { exact: true }).isVisible(), true);
      assert.equal(await page.locator('.team-grid [data-team-actor=visitor]').count(), 0);
      assert.equal(await newAbove.isVisible(), false);
      await page.screenshot({ path: join(output, `visiting-author-${width}-${colorScheme}.png`) });
      await follow(feed);
      await source.waitFor();
      assert.equal(await source.evaluate(node => node === document.activeElement), true);
      assert.equal(await source.evaluate(node => node.classList.contains('waiting-landing')), true);
      if (aboveLabel) {
        await newAbove.waitFor();
        assert.equal(await newAbove.textContent(), aboveLabel);
        aboveReturns += 1;
      }
      assert.deepEqual(errors, []);
      cases.push({ width, colorScheme, errors });
      await context.close();
      continue;
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    reads.length = 0;
    await page.goto(origin + '/?workspace=w1');
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(reads.filter(name => name === 'workspace_team').length, 0);
    if (width === 390) await follow(page.getByRole('tab', { name: /^Agents/ }));
    const fromOutcome = page.locator('#outcome-team').getByRole('link', { name: 'Team page ›', exact: true });
    await fromOutcome.waitFor();
    await page.screenshot({ path: join(output, `outcome-${width}-${colorScheme}.png`), fullPage: true });
    await follow(fromOutcome);
    await page.waitForURL('**/?team=w1');
    await page.locator('body[data-ready=true]').waitFor();
    await page.getByRole('heading', { name: 'Team', exact: true }).waitFor();
    await page.getByText(`7 agents and Tony · 1 of ${hostedSeatLimit} hosted seats in use`).waitFor();
    await page.screenshot({ path: join(output, `team-${width}-${colorScheme}.png`), fullPage: true });
    const filter = page.getByRole('group', { name: 'Filter Team' });
    const hosted = filter.getByRole('button', { name: 'Hosted · 6', exact: true });
    const mac = filter.getByRole('button', { name: "On Tony's Mac · 1", exact: true });
    const everyone = filter.getByRole('button', { name: 'Everyone · 8', exact: true });
    const beforeFilters = reads.filter(name => name === 'workspace_team').length;
    assert.equal(await everyone.getAttribute('aria-pressed'), 'true');
    if (width === 390) await hosted.tap(); else await hosted.press('Space');
    assert.equal(await hosted.getAttribute('aria-pressed'), 'true');
    await page.locator('.team-grid').getByRole('heading', { name: 'New seat', exact: true }).waitFor();
    await page.locator('.team-grid').getByRole('heading', { name: 'Ended seat', exact: true }).waitFor();
    assert.equal(await page.locator('.team-card').count(), 6);
    await follow(mac);
    await page.locator('.team-grid').getByRole('heading', { name: 'Relay', exact: true }).waitFor();
    assert.deepEqual(await page.locator('.team-card-name').allTextContents(), ['Relay']);
    assert.equal(await mac.getAttribute('aria-pressed'), 'true');
    await follow(everyone);
    assert.equal(await page.locator('.team-card').count(), 8);
    assert.equal(await filter.getByRole('button', { name: 'Retired', exact: true }).getAttribute('aria-pressed'), 'false');
    assert.equal(reads.filter(name => name === 'workspace_team').length, beforeFilters);
    assert.ok(reads.includes('workspace_team'), JSON.stringify(reads));
    assert.deepEqual(await page.locator('.team-card-name').allTextContents(),
      ['Tony', 'Builder', 'Ended seat', 'New seat', 'Relay', 'Reviewer', 'Scribe', 'Watcher']);
    await page.locator('[data-team-identity=agent-a].agent-violet').waitFor();
    await page.locator('[data-team-identity=agent-b].agent-olive').waitFor();
    const owner = page.locator('[data-team-actor=owner]');
    assert.equal(await owner.locator('.team-identity-dot').evaluate(dot => getComputedStyle(dot).backgroundColor),
      await owner.locator('.team-card-name').evaluate(name => getComputedStyle(name).color));
    const roleColor = role => page.locator(`.team-role.${role}`).evaluate(chip => getComputedStyle(chip).backgroundColor);
    assert.equal(await roleColor('owner'), await roleColor('coordinator'));
    const newSeat = page.locator('.team-card').filter({ has: page.getByRole('heading', { name: 'New seat', exact: true }) });
    assert.match(await newSeat.locator('.team-prompt').textContent(), /v1 · Tony/);
    assert.match(await page.locator('[data-team-actor=agent-a]').innerText(), /Building item 230 · since/);
    assert.match(await page.locator('[data-team-actor=agent-b]').innerText(), /Waiting: 1 ask · oldest/);
    assert.match(await page.locator('[data-team-actor=watcher]').innerText(), /Idle · since/);
    assert.match(await page.locator('[data-team-actor=relay]').innerText(), /Last wrote .* ago[\s\S]*Theseus sees only what it posts/);
    assert.match(await page.locator('[data-team-actor=scribe]').innerText(), /4 waiting since [\s\S]*Last visible turn/);
    const geometry = await page.evaluate(() => {
      const grid = document.querySelector('.team-grid');
      return { columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
        width: document.documentElement.scrollWidth, viewport: innerWidth };
    });
    assert.equal(geometry.columns, width === 390 ? 1 : 3);
    assert.equal(geometry.width, geometry.viewport);

    const ask = page.locator('[data-team-actor=agent-b]').getByRole('button', { name: '1 ask', exact: true });
    if (width === 390) await ask.tap(); else await ask.click();
    const sheet = page.getByRole('dialog', { name: 'Open asks · Reviewer' });
    const link = sheet.getByRole('link');
    await link.waitFor();
    assert.match(await link.getAttribute('href'), /^\?topic=t1&message=m-/);
    if (width === 390) {
      const placement = await sheet.evaluate(dialog => ({
        bottom: dialog.getBoundingClientRect().bottom,
        viewport: visualViewport.offsetTop + visualViewport.height,
      }));
      assert.ok(Math.abs(placement.bottom - placement.viewport) <= 1, JSON.stringify(placement));
      await sheet.getByRole('button', { name: 'Close' }).tap();
    } else await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden' });
    assert.equal(await ask.evaluate(button => button === document.activeElement), true);
    const more = page.getByRole('button', { name: 'More for Reviewer', exact: true });
    await more.click();
    await page.keyboard.press('Tab');
    const category = page.getByRole('button', { name: 'Waiting deliveries · 1' });
    assert.equal(await category.evaluate(button => button === document.activeElement), true);
    await page.keyboard.press('Enter');
    const deliveries = page.getByRole('dialog', { name: 'Waiting deliveries · Reviewer' });
    const close = deliveries.getByRole('button', { name: 'Close', exact: true });
    assert.equal(await close.evaluate(button => button === document.activeElement), true);
    await deliveries.getByRole('link').waitFor();
    await page.keyboard.press('Tab');
    assert.equal(await deliveries.getByRole('link').evaluate(link => link === document.activeElement), true);
    await page.keyboard.press('Escape');
    await deliveries.waitFor({ state: 'hidden' });
    if (width === 1280 && colorScheme === 'light') {
      let pageHeld;
      const held = new Promise(resolve => { pageHeld = resolve; });
      const resume = new Promise(resolve => { releasePage = resolve; });
      let delayNext = true;
      await page.route('**/api/view', async route => {
        const request = route.request().postDataJSON();
        if (request.name === 'workspace_team_holds' && request.args.category === 'teams') {
          request.args.limit = 1;
          if (request.args.cursor && delayNext) {
            delayNext = false;
            const response = await route.fetch({ postData: request });
            pageHeld();
            await resume;
            await route.fulfill({ response });
          } else await route.continue({ postData: request });
        } else await route.continue();
      });
      await page.getByRole('button', { name: 'More for Builder', exact: true }).click();
      await page.getByRole('button', { name: 'Team outcomes · 3' }).click();
      const teams = page.getByRole('dialog', { name: 'Team outcomes · Builder' });
      const first = await teams.getByRole('link', { name: 'Shared until removed', exact: true }).elementHandle();
      const nextPage = teams.getByRole('button', { name: 'More', exact: true });
      await nextPage.click();
      await held;

      const firstPageRecheck = page.waitForResponse(response => {
        const request = response.request().postDataJSON();
        return request?.name === 'workspace_team_holds' && request.args.category === 'teams' && !request.args.cursor;
      });
      await fixture.control({ method: 'unrelated-commit', color: 'green', revision: 1 });
      await firstPageRecheck;
      await page.waitForFunction(() => !document.querySelector('.team-sheet-more').hasAttribute('aria-disabled'));

      const second = teams.getByRole('link', { name: 'Hidden', exact: true });
      const keptExpansion = await second.count() === 1;
      if (!keptExpansion) refreshFailures.push('A Team refresh lost the pending More click.');
      assert.ok(await first.evaluate(link => link.isConnected), 'The confirmed first page keeps its links');
      releasePage();
      if (!keptExpansion) await nextPage.click();
      const focused = await second.elementHandle();
      await page.keyboard.press('Shift+Tab');
      assert.ok(await focused.evaluate(link => link === document.activeElement));
      const rechecked = page.waitForResponse(response => {
        const request = response.request().postDataJSON();
        return request?.name === 'workspace_team_holds' && request.args.category === 'teams' && request.args.cursor;
      }, { timeout: 8000 }).then(response => response.finished().then(() => true), () => false);
      await fixture.control({ method: 'unrelated-commit', color: 'peach', revision: 2 });
      const checked = await rechecked;
      if (checked) await page.waitForFunction(() => !document.querySelector('.team-sheet-more').hasAttribute('aria-disabled'));
      if (!checked || !await focused.evaluate(link => link.isConnected && link === document.activeElement)) {
        refreshFailures.push('An unchanged Team refresh dropped the second page or moved focus.');
      }
      await nextPage.click();
      await teams.getByRole('link', { name: 'Release work', exact: true }).waitFor();
      await fixture.control({ method: 'revoke-team' });
      await second.waitFor({ state: 'detached' });
      await teams.getByRole('link', { name: 'Release work', exact: true }).waitFor();
      assert.equal(await page.locator('.team-sheet a[href="?workspace=hidden-outcome"]').count(), 0);
    }
    const beforeHealth = reads.filter(name => name === 'workspace_team').length;
    await page.goto(origin + '/?health=');
    await page.locator('body[data-ready=true]').waitFor();
    const checkPaging = width === 1280 && colorScheme === 'light';
    if (checkPaging) await page.route('**/api/view', async route => {
      const body = route.request().postDataJSON();
      if (body?.name === 'workspaces') return route.continue({ postData: JSON.stringify({ ...body, args: { ...body.args, limit: 1 } }) });
      return route.continue();
    });
    const teamToggle = page.getByRole('button', { name: 'Team', exact: true });
    await follow(teamToggle);
    assert.equal(await teamToggle.getAttribute('aria-expanded'), 'true');
    const chooser = page.locator('.health-team');
    const fromHealth = chooser.getByRole('link', { name: 'Release work', exact: true });
    if (checkPaging) {
      const soonPrivate = chooser.getByRole('link', { name: 'Shared until removed', exact: true });
      await soonPrivate.waitFor();
      await chooser.getByRole('button', { name: 'More outcomes' }).press('Enter');
      await fromHealth.waitFor();
      assert.equal(await fromHealth.evaluate(link => document.activeElement === link), true);
      const healthRefreshed = page.waitForRequest(request => request.method() === 'POST' && request.postDataJSON()?.name === 'health');
      await fixture.control({ method: 'unchanged-outcomes' });
      await healthRefreshed;
      assert.equal(await fromHealth.evaluate(link => document.activeElement === link), true);
      assert.equal(await soonPrivate.count(), 1);
      await fixture.control({ method: 'revoke-team', workspace: 'health-work' });
      await soonPrivate.waitFor({ state: 'detached' });
      await fromHealth.waitFor();
    }
    await fromHealth.waitFor();
    const placement = await fromHealth.evaluate(link => {
      const work = document.querySelector('.health-ways .work-through-link').getBoundingClientRect();
      const team = link.getBoundingClientRect();
      return { left: team.left - work.left, below: team.top >= work.bottom };
    });
    assert.ok(Math.abs(placement.left) <= 1 && placement.below, JSON.stringify(placement));
    await page.screenshot({ path: join(output, `health-${width}-${colorScheme}.png`) });
    assert.equal(await chooser.getByRole('link', { name: 'Private elsewhere', exact: true }).count(), 0);
    assert.equal(reads.filter(name => name === 'workspace_team').length, beforeHealth);
    await follow(fromHealth);
    await page.waitForURL('**/?team=w1');
    await page.getByText(`7 agents and Tony · 1 of ${hostedSeatLimit} hosted seats in use`).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Everyone · 8', exact: true }).getAttribute('aria-pressed'), 'true');
    const outside = page.locator('.team-additions');
    assert.equal(await outside.evaluate(panel => Boolean(
      document.querySelector('.team-grid').compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING)), true);
    assert.equal(await outside.isVisible(), false);
    const teamScopeAll = page.getByRole('button', { name: /^All agents · / });
    const teamScopeLocal = page.getByRole('button', { name: /^This team · / });
    if (checkPaging) await page.route('**/api/view', async route => {
      const envelope = route.request().postDataJSON();
      if (envelope?.name === 'actors' && envelope.args.kind === 'agent') {
        return route.continue({ postData: JSON.stringify({ ...envelope, args: { ...envelope.args, limit: 2 } }) });
      }
      return route.fallback();
    });
    await follow(teamScopeAll);
    const visiting = outside.locator('.team-outside-card').filter({ hasText: 'Visiting agent' });
    if (checkPaging) {
      const moreAgents = outside.getByRole('button', { name: 'More agents', exact: true });
      for (let index = 0; index < 4; index += 1) {
        await moreAgents.waitFor({ state: 'visible' });
        await page.waitForFunction(() => document.querySelector('.team-additions .quiet')?.getAttribute('aria-disabled') === null);
        await moreAgents.press('Enter');
      }
      const additional = outside.getByRole('button', { name: 'Add Additional agent to this team', exact: true });
      await additional.waitFor();
      assert.equal(await additional.evaluate(button => button === document.activeElement), true);
    }
    await visiting.getByText("On Tony's Mac", { exact: true }).waitFor();
    assert.equal(await teamScopeAll.getAttribute('aria-pressed'), 'true');
    assert.equal(await outside.getByText(/Offline agent|Visiting person|Ended seat/).count(), 0);
    await page.screenshot({ path: join(output, `add-team-${width}-${colorScheme}.png`), fullPage: true });
    const add = visiting.getByRole('button', { name: 'Add Visiting agent to this team', exact: true });
    if (checkPaging) {
      const operations = [];
      await page.route('**/api/command', async route => {
        const body = route.request().postDataJSON();
        if (body?.kind !== 'workspace.member_set') return route.continue();
        operations.push(body);
        if (operations.length === 1) return route.abort();
        return route.continue();
      });
      await add.press('Enter');
      await page.getByText('Adding Visiting agent was not confirmed. Try again.', { exact: true }).waitFor();
      await add.press('Enter');
      await page.getByText('Visiting agent joined the team.', { exact: true }).waitFor();
      assert.equal(operations.length, 2);
      assert.deepEqual(operations[0], operations[1]);
      assert.deepEqual(operations[1].args, { actor_id: 'visitor', present: true });
    } else await follow(add);
    await page.getByText(`8 agents and Tony · 1 of ${hostedSeatLimit} hosted seats in use`).waitFor();
    await page.locator('[data-team-actor=visitor]').getByRole('heading', { name: 'Visiting agent', exact: true }).waitFor();
    await visiting.waitFor({ state: 'detached' });
    if (checkPaging) {
      const joined = page.getByRole('button', { name: 'More for Visiting agent', exact: true });
      assert.equal(await joined.evaluate(button => button === document.activeElement), true);
    }
    await fixture.control({ method: 'remove-visitor' });
    if (width === 390 && colorScheme === 'dark') {
      await follow(teamScopeLocal);
      const added = await fixture.control({ method: 'create-outsider-seat' });
      const staleAdd = outside.getByRole('button', { name: 'Add Outside hosted seat to this team', exact: true });
      await follow(teamScopeAll);
      await staleAdd.waitFor();
      assert.equal(await outside.locator(`[data-outside-actor="${added.agent.id}"] .team-outside-runtime`).textContent(), 'Hosted');
      const refreshedTeam = page.waitForResponse(response => response.request().postDataJSON()?.name === 'workspace_team');
      const ended = await fixture.control({ method: 'end-outsider-seat', seat: added.seat });
      assert.equal(ended.state, 'ended');
      await refreshedTeam;
      await staleAdd.waitFor();
      const attempted = page.waitForResponse(response => {
        const request = response.request().postDataJSON();
        return request?.kind === 'workspace.member_set' && request.args.actor_id === added.agent.id;
      });
      await follow(staleAdd);
      const receipt = await (await attempted).json();
      assert.equal(receipt.error?.code, 'INVALID_RECIPIENT', JSON.stringify(receipt));
      await staleAdd.waitFor({ state: 'detached' });
      assert.equal(await page.locator(`[data-team-actor="${added.agent.id}"]`).count(), 0);
      endedSeatRefused = true;

      await fixture.control({ method: 'revoke-viewer' });
      await page.waitForFunction(() => document.querySelector('.team-grid').childElementCount === 0);
      if (await page.locator('.team-back').textContent() !== '← Outcome') {
        refreshFailures.push('A denied Team refresh kept the former outcome title.');
      }
    }
    cases.push({ width, colorScheme, columns: geometry.columns, errors });
    assert.deepEqual(errors, []);
    await context.close();
  }
  assert.deepEqual(refreshFailures, []);
  if (topicOnly) assert.ok(aboveReturns > 0, 'the fixture offered a new arrival above the current reading position');
} finally {
  releasePage?.();
  await browser?.close();
  child.stdin.end();
  const exited = await fixture.exit;
  await writeFile(join(output, 'results.json'), JSON.stringify({ cases, fixtureExit: exited.code, refreshFailures, endedSeatRefused, aboveReturns }, null, 2));
  assert.equal(exited.code, 0, fixture.errors());
}
