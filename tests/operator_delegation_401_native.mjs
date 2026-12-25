import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = await import(join(process.env.AIM_PLAYWRIGHT_CORE, 'index.mjs'));
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/operator_delegation_401.py']);
const fixture = fixtureControl(child);
const previews = process.env.AIM_OPERATOR_DELEGATION_PREVIEWS;
async function capture(page, width, surface) {
  if (!previews) return;
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({colorScheme});
    await page.screenshot({path: join(previews, `${surface}-${width}-${colorScheme}.png`)});
  }
}

let browser;
try {
  const {operator, people, topic, session} = await fixture.control({method: 'ready'});
  browser = await chromium.launch({executablePath: process.env.AIM_CHROME_FOR_TESTING});
  for (const width of [390, 1280]) {
    const options = {viewport: {width, height: 900}, reducedMotion: 'reduce',
      isMobile: width === 390, hasTouch: width === 390};
    const operatorDevice = await browser.newContext(options);
    const peopleDevice = await browser.newContext({...options, ignoreHTTPSErrors: true});
    try {
      await peopleDevice.addCookies([{name: '__Host-theseus-session', value: session, url: people,
        httpOnly: true, secure: true, sameSite: 'Lax'}]);
      const tony = await operatorDevice.newPage(), cynthia = await peopleDevice.newPage();
      const errors = [];
      for (const page of [tony, cynthia]) {
        page.on('pageerror', error => errors.push(error.message));
        page.setDefaultTimeout(10_000);
      }
      await tony.goto(operator + '/?topic=' + topic);
      await cynthia.goto(people + '/?topic=' + topic);
      await tony.locator('body[data-ready=true]').waitFor();
      await cynthia.locator('body[data-ready=true]').waitFor();
      const start = tony.getByRole('button', {name: 'Post for the outcome owner'});
      await start.click();
      const composer = tony.getByRole('dialog', {name: 'Post for Cynthia'});
      await composer.getByText('Posts you send here show as “Tony for Cynthia”. Cynthia sees this in Settings under You and can stop it.').waitFor();
      await capture(tony, width, 'start-posting');
      await composer.getByRole('button', {name: 'Start posting for Cynthia'}).click();
      const body = `A new post written by Tony for Cynthia at ${width} pixels.`;
      await composer.getByRole('textbox', {name: 'Message'}).fill(body);
      const send = composer.getByRole('button', {name: 'Send', exact: true});
      assert.ok(await send.evaluate(el => el.classList.contains('primary')));
      if (width === 1280) {
        const emptySpace = await composer.evaluate(el => el.getBoundingClientRect().bottom - el.querySelector('form').getBoundingClientRect().bottom);
        assert.ok(emptySpace < 24, `Desktop composer leaves ${emptySpace} pixels below the form`);
      }
      await capture(tony, width, 'post');
      const attempts = [];
      if (width === 1280) {
        await tony.route('**/api/command', async route => {
          const command = route.request().postDataJSON();
          if (command.kind !== 'message.post' || command.args.body !== body) return route.continue();
          attempts.push(command);
          if (attempts.length === 2) return route.fulfill({json: {
            instance_id: command.instance_id, operation_id: command.operation_id, kind: command.kind,
            status: 'rejected', recorded: false,
            error: {code: 'AUTHORITY_CHANGED', message: 'Reconcile this act under its captured authority.'},
          }});
          if (attempts.length > 2) return route.continue();
          const receipt = await (await route.fetch()).json();
          assert.equal(receipt.status, 'committed');
          await route.abort();
        });
      }
      await composer.getByRole('button', {name: 'Send', exact: true}).click();
      if (width === 1280) {
        await composer.getByRole('button', {name: 'Retry the same action'}).waitFor({state: 'visible'});
        await composer.getByText('Connection interrupted. Confirmation is unknown; your writing is kept.').waitFor();
        await tony.reload();
        await tony.locator('body[data-ready=true]').waitFor();
        await start.click();
        assert.equal(await composer.getByRole('textbox', {name: 'Message'}).inputValue(), body);
        await composer.getByRole('button', {name: 'Retry the same action'}).click();
        await composer.getByText('The original action still needs confirmation under its saved authority. Its exact request is kept.').waitFor();
        assert.equal(attempts.length, 2);
        assert.deepEqual(attempts[0], attempts[1]);
        const storageKey = JSON.stringify(['theseus-operator-post', attempts[0].instance_id, 'tony', topic]);
        await tony.reload();
        await tony.locator('body[data-ready=true]').waitFor();
        assert.deepEqual(await tony.evaluate(key => JSON.parse(sessionStorage.getItem(key)), storageKey), attempts[0]);
        await start.click();
        assert.equal(await composer.getByRole('textbox', {name: 'Message'}).inputValue(), body);
        await composer.getByRole('button', {name: 'Retry the same action'}).click();
        assert.equal(attempts.length, 3);
        assert.deepEqual(attempts[0], attempts[2]);
      }
      await composer.waitFor({state: 'hidden'});
      if (width === 390) {
        await tony.reload();
        await tony.locator('body[data-ready=true] #open-dossiers-count').waitFor();
        const rows = await start.evaluate(button => {
          const title = document.getElementById('topic-title').getBoundingClientRect();
          const count = document.getElementById('open-dossiers-count');
          const chip = count.getBoundingClientRect();
          const hitHeight = parseFloat(getComputedStyle(count, '::after').height);
          const hitBottom = chip.y + (chip.height + hitHeight) / 2;
          return { top: button.getBoundingClientRect().top, titleBottom: Math.max(title.bottom, hitBottom) };
        });
        assert.ok(rows.top >= rows.titleBottom, 'the operator trigger stays below the count hit area');
      }

      await cynthia.reload();
      await cynthia.locator('body[data-ready=true]').waitFor();
      const card = cynthia.locator('#messages .message-card').filter({hasText: body});
      assert.match(await card.locator('.message-author').textContent(), /Tony\s*for Cynthia/);
      assert.equal(await card.count(), 1);
      await capture(cynthia, width, 'attribution');
      const message = await card.getAttribute('data-id');
      assert.ok(message);
      const stack = cynthia.locator(`#messages .reply-stack[data-stack="${message}"] .stack-head .stack-who:visible`);
      assert.equal(await stack.textContent(), 'Tony for Cynthia');
      await cynthia.goto(people + '/?topic=' + topic + '&message=' + message);
      await cynthia.locator('body[data-ready=true]').waitFor();
      const reader = cynthia.locator('#reader[open] #reader-origin');
      await reader.locator('.delegated-for').waitFor();
      assert.match(await reader.textContent(), /Tony\s*for Cynthia/);
      await capture(cynthia, width, 'reader');
      await cynthia.keyboard.press('Escape');
      await reader.waitFor({state: 'hidden'});
      if (width === 1280) {
        await cynthia.goto(people + '/?workspace=w1');
        const latest = cynthia.locator(`.outcome-topic-card[data-topic-id="${topic}"] .outcome-topic-latest`);
        await latest.getByText('for Cynthia', {exact: true}).waitFor();
        assert.match(await latest.textContent(), /Tony\s*for Cynthia/);
        await capture(cynthia, width, 'outcome');
        await cynthia.goto(people + '/?topic=' + topic);
        await cynthia.locator('body[data-ready=true]').waitFor();
      }
      await start.click();
      await composer.getByRole('textbox', {name: 'Message'}).fill('This will be refused after the grant ends.');
      if (width === 390) await cynthia.locator('#rail-open').click();
      await cynthia.locator('.person-account.rail-tile').click();
      if (width === 390) await cynthia.locator('[data-section="You"]').tap();
      await cynthia.getByText('Tony can post for you in Cynthia’s outcome', {exact: true}).waitFor();
      await capture(cynthia, width, 'account');
      const end = cynthia.getByRole('button', {name: 'Stop Tony posting for you in Cynthia’s outcome'});
      await end.click();
      await end.waitFor({state: 'hidden'});
      await composer.getByRole('button', {name: 'Send', exact: true}).click();
      await composer.getByText('The writer has no active grant for this outcome', {exact: true}).waitFor();
      assert.equal(await cynthia.locator('#messages').getByText('This will be refused after the grant ends.').count(), 0);
      assert.deepEqual(errors, []);
      console.log(`PASS operator writing and owner revocation at ${width}px`);
    } finally {
      await operatorDevice.close();
      await peopleDevice.close();
    }
  }
} finally {
  await browser?.close();
  child.stdin.end();
  assert.equal((await fixture.exit).code, 0, fixture.errors());
}
