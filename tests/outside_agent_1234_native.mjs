import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_BROWSER ?? 'chromium';
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const [output, pattern = ''] = process.argv.slice(2);
const filter = new RegExp(pattern);
await mkdir(output, { recursive: true });
const browser = await playwright[engine].launch({
  headless: true,
  ...(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {}),
});
const results = [];
try {
  for (const width of [1440, 390]) for (const look of ['black', 'paper', 'bookends']) for (const appearance of ['light', 'dark']) {
    const scenario = `${width}-${look}-${appearance}`;
    if (!filter.test(scenario)) continue;
    const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/outside_agent_1226.py', '--invite-reader']);
    const { control, exit } = fixtureControl(fixture);
    const failures = [];
    const context = await browser.newContext({
      viewport: { width, height: 844 }, colorScheme: appearance, hasTouch: width === 390, isMobile: width === 390,
      locale: 'en-US', timezoneId: width === 390 ? 'Asia/Kolkata' : 'America/Los_Angeles',
    });
    await context.addInitScript(look => {
      localStorage.setItem('theseus-look', look === 'bookends' ? '' : look);
      // Observe the Copy action without putting fixture credentials on the Mac's clipboard.
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: text => {
        window.copiedFixtureInvitation = text;
        return Promise.resolve();
      } } });
    }, look);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => failures.push(error.message));
    const press = control => width === 390 ? control.tap() : control.click();
    const outsidePress = () => width === 390 ? page.touchscreen.tap(4, 4) : page.mouse.click(4, 4);
    const keyErased = token => page.evaluate(value => [document.body.textContent, ...Object.values(localStorage),
      ...Object.values(sessionStorage), location.href].every(words => !words.includes(value)), token);
    const add = browserPage => browserPage.getByRole('button', { name: 'Add to this topic', exact: true }).filter({ visible: true }).first();
    const entry = browserPage => browserPage.getByRole('button', { name: 'Someone else’s agent…' });
    const card = browserPage => browserPage.locator('.outside-agent-card');
    const sheet = page.locator('dialog.outside-invite');
    const name = sheet.getByLabel('Whose agent');
    const email = sheet.getByLabel('Their Tailscale email', { exact: false });
    const make = sheet.getByRole('button', { name: 'Make a one-time key', exact: true });
    const newKey = sheet.getByRole('button', { name: 'Make a new key', exact: true });
    const key = sheet.locator('.outside-invite-key');
    const issueKey = async (button, kind) => {
      const pending = page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON()?.kind === kind);
      await press(button);
      const { result } = await (await pending).json();
      assert.ok(Number.isSafeInteger(result?.onboarding_expires_at), 'The fixture did not return a Core expiry');
      return result.onboarding_expires_at;
    };
    const checkCopiedInvitation = async expires => {
      await press(sheet.getByRole('button', { name: 'Copy' }));
      await sheet.getByText('Copied.', { exact: true }).waitFor();
      const evidence = await sheet.evaluate((dialog, ms) => {
        const token = dialog.querySelector('.outside-invite-key').textContent;
        const expiry = [...dialog.querySelectorAll('p')].find(p => p.textContent.startsWith('Works once, until '));
        const expectedExpiry = new Intl.DateTimeFormat(undefined, {
          weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
        }).format(ms);
        const text = window.copiedFixtureInvitation;
        delete window.copiedFixtureInvitation;
        return {
          datedExpiry: expiry?.textContent === 'Works once, until ' + expectedExpiry + '.',
          copiedInvitation: typeof text === 'string' && Boolean(expiry) && text.includes(token) &&
            text.includes(expiry.textContent) && text.includes('Paste it when the setup asks for it.'),
        };
      }, expires);
      assert.ok(evidence.datedExpiry, 'The key sheet must name the date and time zone of the Core expiry');
      assert.ok(evidence.copiedInvitation, 'Copy must include the key, paste instructions, and the displayed expiry');
    };
    const sent = [];
    let dropInvite = false;
    let phase = 'opening';
    try {
      const { origin } = await control({ method: 'ready' });
      await control({ method: 'outside_invite', serial: 1 });
      await page.route('**/api/command', async route => {
        const request = route.request().postDataJSON();
        if (request.kind === 'outside_agent.invite') {
          sent.push(request.operation_id);
          if (dropInvite) {
            dropInvite = false;
            await route.fetch();
            await route.abort();
            return;
          }
        }
        await route.continue();
      });
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      await press(add(page));
      await press(entry(page));
      await name.waitFor();
      await outsidePress();
      await sheet.waitFor({ state: 'detached' });
      await press(add(page));
      await press(entry(page));
      await name.fill('Gideon');
      await page.screenshot({ path: join(output, scenario + '-invite.png') });
      await email.fill('wrong-email');
      await press(make);
      await sheet.getByText('Enter a valid Tailscale email.').waitFor();
      assert.deepEqual(sent, []);
      const controls = [name, email, make, sheet.getByRole('button', { name: 'Cancel' })];
      for (const item of controls) assert.ok((await item.boundingBox()).height >= 44, 'Touch target is under 44 px');
      const bounds = await sheet.boundingBox();
      assert.ok(bounds.x >= 10 && bounds.x + bounds.width <= width - 10 &&
        bounds.y >= 10 && bounds.y + bounds.height <= 834 && bounds.height < 690,
        'Invite sheet extends past the viewport');
      phase = 'name refused';
      await name.fill('outside');
      await email.fill('gideon@example.test');
      await press(make);
      await sheet.getByText(/without.*outside.*agent name/).waitFor();
      assert.equal(await email.inputValue(), 'gideon@example.test');
      phase = 'lost invite';
      await name.fill('Morgan');
      dropInvite = true;
      await press(make);
      await sheet.getByText('The reply did not arrive. Retry to check the same request.').waitFor();
      const missed = sent.at(-1);
      await press(sheet.getByRole('button', { name: 'Retry', exact: true }));
      await sheet.getByText('Morgan’s agent is invited, but its key didn’t arrive here.').waitFor();
      assert.equal(sent.at(-1), missed);
      assert.equal(await key.count(), 0);
      await page.screenshot({ path: join(output, scenario + '-lost-reply.png') });
      const recoveredExpiry = await issueKey(newKey, 'outside_agent.reissue');
      await key.waitFor();
      const issued = await key.textContent();
      assert.ok(issued && !issued.includes(' '), 'Missing fixture key');
      phase = 'outside press with one-time key';
      await outsidePress();
      assert.ok(await sheet.isVisible(), 'An outside press dismissed the one-time key');
      assert.ok(await key.textContent() === issued, 'An outside press changed the one-time key');
      phase = 'copy recovered key with dated and zoned expiry';
      await checkCopiedInvitation(recoveredExpiry);
      await page.screenshot({ path: join(output, scenario + '-key.png'), mask: [key], maskColor: '#777777' });
      await page.keyboard.press('Escape');
      await sheet.waitFor({ state: 'detached' });
      assert.ok(await keyErased(issued), 'Escape left the key in the page or browser storage');
      phase = 'duplicate name';
      await press(add(page));
      await press(entry(page));
      await name.fill('Morgan');
      await email.fill('other@example.test');
      await press(make);
      await sheet.getByText('That name already identifies an actor', { exact: true }).waitFor();
      await press(sheet.getByRole('button', { name: 'Cancel' }));
      phase = 'waiting card and email correction';
      const morgan = browserPage => browserPage.locator('.pill-name').filter({ hasText: 'Morgan agent', visible: true }).first();
      const more = page.locator('.topic-header-more').filter({ visible: true }).first();
      await morgan(page).or(more).first().waitFor();
      if (!await morgan(page).isVisible()) await press(more);
      await press(morgan(page));
      await card(page).getByText('Waiting for Morgan’s agent', { exact: true }).waitFor();
      await press(card(page).getByRole('button', { name: 'New key…', exact: true }));
      assert.equal(await email.inputValue(), 'gideon@example.test');
      assert.equal(await name.getAttribute('readonly'), '');
      await email.fill('Second@Example.test');
      await press(newKey);
      await key.waitFor();
      await press(sheet.getByRole('button', { name: 'Done' }));
      assert.equal((await control({ method: 'invite_view', agent_id: 'morgan-agent' })).tailnet_login, 'second@example.test');
      phase = 'cut off and let back in';
      if (!await morgan(page).isVisible()) await press(more);
      await press(morgan(page));
      await press(card(page).getByRole('button', { name: 'Cut off now', exact: true }));
      await press(card(page).getByRole('button', { name: 'Let back in…', exact: true }));
      assert.equal(await email.inputValue(), 'second@example.test');
      await email.fill('Third@Example.test');
      await press(newKey);
      await key.waitFor();
      const corrected = await key.textContent();
      await press(sheet.getByRole('button', { name: 'Done' }));
      await sheet.waitFor({ state: 'detached' });
      assert.ok(await keyErased(corrected), 'Done left the key in the page or browser storage');
      assert.equal(await control({ method: 'invite_exchange', token: corrected, login: 'THIRD@example.test' }), 'morgan-agent');
      if (look === 'black' && appearance === 'dark') {
        phase = 'copy fresh invite and expiry';
        await press(add(page));
        await press(entry(page));
        await name.fill('Avery');
        await email.fill('avery@example.test');
        const inviteExpiry = await issueKey(make, 'outside_agent.invite');
        await key.waitFor();
        await checkCopiedInvitation(inviteExpiry);
        await press(sheet.getByRole('button', { name: 'Done' }));
      }
      if (scenario === '1440-black-dark') {
        phase = 'recovery preserves a newer login';
        await press(add(page));
        await press(entry(page));
        await name.fill('Riley');
        await email.fill('first@example.test');
        dropInvite = true;
        await press(make);
        await press(sheet.getByRole('button', { name: 'Retry', exact: true }));
        await sheet.getByText('Riley’s agent is invited, but its key didn’t arrive here.').waitFor();
        await control({ method: 'invite_other_reissue', agent_id: 'riley-agent', login: 'later@example.test' });
        await press(newKey);
        await sheet.getByText('The topic changed. Close this sheet and reopen it to check the saved email.').waitFor();
        assert.equal((await control({ method: 'invite_view', agent_id: 'riley-agent' })).tailnet_login, 'later@example.test');
        await press(sheet.getByRole('button', { name: 'Cancel' }));
      }
      phase = 'non-owner';
      const reader = await context.newPage();
      const readerOrigin = await control({ method: 'reader_origin' });
      await reader.goto(readerOrigin + '/?topic=t1');
      await reader.locator('body[data-ready=true]').waitFor();
      await press(add(reader));
      assert.equal(await entry(reader).count(), 0);
      await reader.keyboard.press('Escape');
      const readerMore = reader.locator('.topic-header-more').filter({ visible: true }).first();
      await morgan(reader).or(readerMore).first().waitFor();
      if (!await morgan(reader).isVisible()) await press(readerMore);
      await press(morgan(reader));
      await card(reader).locator('.outside-card-owner').getByText('Morgan’s agent', { exact: true }).waitFor();
      assert.equal(await card(reader).getByRole('button', { name: /New key|Let back in/ }).count(), 0);
      assert.deepEqual(failures, []);
      results.push({ scenario, passed: true });
    } catch (error) {
      results.push({ scenario, phase, failure: error.message });
    } finally {
      await context.close();
      fixture.stdin.end();
      await exit;
    }
  }
} finally {
  await browser.close();
}
await writeFile(join(output, 'result.json'), JSON.stringify(results, null, 2));
for (const result of results) process.stdout.write(JSON.stringify(result) + '\n');
if (!results.length || results.some(result => !result.passed)) process.exitCode = 1;
