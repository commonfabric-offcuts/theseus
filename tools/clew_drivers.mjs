import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {stat} from 'node:fs/promises';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

export async function chromium() {
  const path = resolve(process.env.AIM_PLAYWRIGHT_CORE);
  const api = await import((await stat(path)).isDirectory() ? path + '/index.mjs' : path);
  const browser = await api.chromium.launch({executablePath: process.env.AIM_CHROME_FOR_TESTING});
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 880}});
    page.setDefaultTimeout(8000);
    return {
      version: browser.version(),
      go: url => page.goto(url),
      js: (fn, arg) => page.evaluate(fn, arg),
      click: selector => page.locator(selector).first().click(),
      key: (_selector, key) => page.keyboard.press(key),
      close: () => browser.close(),
    };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

// An existing Safari must have Allow Remote Automation enabled by its owner.
// Own one local WebDriver process and one session, never attach to a user's tab.
export async function safari() {
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const {port} = listener.address();
  await new Promise(resolve => listener.close(resolve));
  if (port === 61616) throw new Error('Reserved phone port');
  const driver = spawn('/usr/bin/safaridriver', ['-p', String(port)], {stdio: ['ignore', 'ignore', 'inherit']});
  await once(driver, 'spawn');
  const root = 'http://127.0.0.1:' + port;
  let session;
  async function call(path, body, method = 'POST') {
    const res = await fetch(root + path, {method, headers: {'Content-Type': 'application/json'},
      redirect: 'error', body: JSON.stringify(body), signal: AbortSignal.timeout(20000)});
    const {value} = await res.json();
    if (!res.ok || value?.error) throw new Error('Safari ' + path + ': ' + (value?.message ?? res.status));
    return value;
  }
  const close = async () => {
    try { if (session) await call(session, undefined, 'DELETE'); }
    finally { if (driver.exitCode == null) driver.kill('SIGTERM'); }
  };
  try {
    for (let i = 0; ; i++) {
      if (driver.exitCode != null) throw new Error('safaridriver stopped');
      try { if ((await call('/status', undefined, 'GET')).ready) break; }
      catch (error) { if (i >= 50) throw error; }
      if (i >= 50) throw new Error('Safari busy');
      await delay(100);
    }
    const created = await call('/session', {capabilities: {alwaysMatch: {browserName: 'safari'}}});
    session = '/session/' + created.sessionId;
    if (created.capabilities.browserName.toLowerCase() !== 'safari') throw new Error('Real Safari required');
    const element = async selector => {
      const el = await call(session + '/element', {using: 'css selector', value: selector});
      return session + '/element/' + el['element-6066-11e4-a52e-4f735466cecf'];
    };
    await call(session + '/window/rect', {width: 1280, height: 880});
    return {
      version: created.capabilities.browserVersion,
      go: url => call(session + '/url', {url}),
      js: (fn, arg) => call(session + '/execute/sync', {script: 'return (' + fn + ')(...arguments)', args: [arg ?? null]}),
      click: async selector => call(await element(selector) + '/click', {}),
      key: async (selector, text) => call(await element(selector) + '/value', {text}),
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
