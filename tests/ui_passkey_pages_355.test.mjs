import assert from 'node:assert/strict';
import test from 'node:test';
import { credentialOptions, mountPasskeyPage, safeDestination } from '../web/passkey-pages.mjs';
import { endPeopleSession } from '../web/person-account.mjs';

const topic = 't-' + '1'.repeat(32), message = 'm-' + '2'.repeat(32);
const turn = async () => { await new Promise(resolve => setImmediate(resolve)); };
const newPersonChoices = {
  'theseus-look': 'paper',
  'theseus-type': 'editorial',
  'theseus-agent-colors': 'vivid',
  'theseus-rail-spacing': 'regular',
  'theseus-new-person:fixture-alice': '1',
};

function fixture(mode, request, { hash = '', search = '', assertion, locks = true, choices, storageBlocked = false } = {}) {
  const listeners = new Map(), calls = [], moves = [], credentials = [];
  const nodes = Object.fromEntries(['title', 'lead', 'action', 'error', 'details', 'already', 'return-note', 'expiry']
    .map(name => ['passkey-' + name, { hidden: true, textContent: '', focus() {} }]));
  const button = nodes['passkey-action'];
  button.label = { textContent: '' };
  button.querySelector = () => button.label;
  button.addEventListener = (kind, handler) => listeners.set(kind, handler);
  button.setAttribute = (name, value) => { button[name] = value; };
  const doc = { getElementById: id => nodes[id], querySelector: selector => selector.startsWith('meta')
    ? { content: 'Morgan' } : { dataset: { passkeyPage: mode } } };
  const events = new Map(), win = { location: { hash, search, replace: value => moves.push(value), reload: () => moves.push('reload') },
    history: { replaceState: (_, __, url) => moves.push(url) }, addEventListener: (name, handle) => events.set(name, handle),
    navigator: { credentials: {} }, async fetch(path, options) {
      const value = JSON.parse(options.body);
      calls.push({ path, value });
      const answer = await request(path, value);
      return { ok: !answer.error, async json() { return answer; } };
    } };
  const saved = new Map(Object.entries(choices ?? {}));
  if (storageBlocked) Object.defineProperty(win, 'localStorage', { get() { throw new Error('Storage blocked'); } });
  else if (choices) win.localStorage = {
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, String(value)),
    removeItem: key => saved.delete(key),
  };
  if (locks) win.navigator.locks = { request: async (key, handle) => handle({ name: key }) };
  for (const kind of ['create', 'get']) win.navigator.credentials[kind] = ({ publicKey }) => {
    credentials.push({ kind, publicKey });
    return assertion ? assertion() : Promise.resolve({ toJSON: () => ({ id: 'fixture-credential' }) });
  };
  mountPasskeyPage(doc, win);
  const appearance = () => Object.fromEntries([...saved].filter(([key]) =>
    Object.hasOwn(newPersonChoices, key) || key === 'theseus-rail-roomy'));
  return { nodes, button, calls, credentials, moves, events, appearance, click: () => listeners.get('click')() };
}

test('accept only a relative topic and optional message', () => {
  assert.equal(safeDestination(`/?message=${message}&topic=${topic}`), `/?topic=${topic}&message=${message}`);
  for (const target of [`https://example.test/?topic=${topic}`, `//example.test/?topic=${topic}`, `/?topic=${topic}&next=/`,
    `/?topic=${topic}&message=${message}&message=${message}`, `/other?topic=${topic}`, `/?topic=${topic}#private`]) {
    assert.equal(safeDestination(target), '/');
  }
});

test('the challenge is fetched before the tap and the authenticator runs within the click', async () => {
  const f = fixture('sign-in', path => path.endsWith('/options')
    ? { challenge_ticket: 'offered', options: { challenge: 'AA' } }
    : { location: `/?topic=${topic}&message=${message}` }, { search: `?topic=${topic}&message=${message}` });
  assert.equal(f.button.disabled, true);
  await turn();
  assert.equal(f.button.disabled, false);
  assert.equal(f.nodes['passkey-return-note'].hidden, false);
  assert.equal(f.credentials.length, 0);
  const inProgress = f.click();
  assert.equal(f.credentials.length, 1);
  assert.deepEqual([...f.credentials[0].publicKey.challenge], [0]);
  assert.equal(f.button.label.textContent, 'Waiting for Face ID…');
  await inProgress;
  assert.equal(f.calls[1].value.challenge_ticket, 'offered');
  assert.deepEqual(f.moves, [`/?topic=${topic}&message=${message}`]);
});

test('ordinary sign-in leaves appearance choices alone', async () => {
  const choices = { 'theseus-look': 'black' };
  const f = fixture('sign-in', path => path.endsWith('/options')
    ? { challenge_ticket: 'offered', options: { challenge: 'AA' } }
    : { location: '/' }, { choices });
  await turn();
  await f.click();
  assert.deepEqual(f.appearance(), choices);
});

test('sign-in explains an unavailable account-change lock before sending verification', async () => {
  const f = fixture('sign-in', path => {
    assert.match(path, /\/options$/);
    return { challenge_ticket: 'offered', options: { challenge: 'AA' } };
  }, { locks: false });
  await turn();
  await f.click();
  assert.equal(f.nodes['passkey-error'].textContent,
    'Sign-in didn’t start: this browser can’t change accounts safely right now. Try again, or open Theseus in another browser.');
  assert.deepEqual(f.moves, []);
  assert.ok(f.calls.every(({ path }) => path.endsWith('/options')));
});

const setupAnswer = path => path === '/api/auth/setup/options' ? {
  options: { challenge: 'AQ', user: { id: 'Ag' } }, challenge_id: 'setup-challenge', person_name: '<Fixture Alice>', expires_ms: 5e9,
} : path === '/api/auth/setup/verify' ? { enrolled: true, person_id: 'fixture-alice' }
  : { options: { challenge: 'Aw' }, challenge_ticket: 'sign-in' };

test('registration uses only the fragment and explicitly prefetches an ordinary sign-in after setup', async () => {
  const f = fixture('setup', setupAnswer, { hash: '#setup-one-time-value', search: '?setup_token=discard-this', choices: {} });
  await turn();
  assert.equal(f.nodes['passkey-title'].textContent, 'Make a passkey for <Fixture Alice>');
  assert.equal(f.calls[0].value.setup_token, 'setup-one-time-value');
  assert.deepEqual(f.appearance(), {});
  const step = f.click();
  assert.equal(f.credentials[0].kind, 'create');
  assert.deepEqual([...f.credentials[0].publicKey.user.id], [2]);
  await step;
  await turn();
  assert.equal(f.nodes['passkey-title'].textContent, 'Your passkey is ready');
  assert.equal(f.button.label.textContent, 'Continue with your passkey');
  assert.equal(f.calls[2].path, '/api/auth/sign-in/options');
  assert.deepEqual(f.calls[2].value, {});
  assert.deepEqual(f.moves, ['/setup']);
  assert.deepEqual(f.appearance(), newPersonChoices);
});

test('setup keeps values already saved on this device', async () => {
  const choices = { 'theseus-look': 'black', 'theseus-type': 'terminal', 'theseus-agent-colors': '', 'theseus-rail-roomy': '1' };
  const f = fixture('setup', setupAnswer, { hash: '#fixture', choices });
  await turn();
  await f.click();
  assert.deepEqual(f.appearance(), { ...choices, 'theseus-new-person:fixture-alice': '1' });
});

test('refused verification leaves appearance alone and blocked storage leaves a verified setup usable', async () => {
  const refused = fixture('setup', path => path === '/api/auth/setup/verify'
    ? { error: { code: 'PASSKEY_REFUSED' } } : setupAnswer(path), { hash: '#fixture', choices: {} });
  await turn();
  await refused.click();
  assert.deepEqual(refused.appearance(), {});
  const blocked = fixture('setup', setupAnswer, { hash: '#fixture', storageBlocked: true });
  await turn();
  await blocked.click();
  assert.equal(blocked.nodes['passkey-title'].textContent, 'Your passkey is ready');
});

test('expired and used setup links present separate approved next steps', async () => {
  for (const [code, text] of [['SETUP_LINK_EXPIRED', 'This setup link has expired'], ['SETUP_LINK_USED', 'This setup link has been used']]) {
    const f = fixture('setup', path => path.includes('/setup/') ? { error: { code } }
      : { options: { challenge: 'AA' }, challenge_ticket: 'sign-in' }, { hash: '#fixture' });
    await turn();
    assert.equal(f.nodes['passkey-title'].textContent, text);
    assert.equal(f.button.hidden, code === 'SETUP_LINK_EXPIRED');
    assert.equal(f.nodes['passkey-already'].hidden, code !== 'SETUP_LINK_EXPIRED');
  }
});

test('a cancelled native request stays on the page with the approved sign-in error', async () => {
  const f = fixture('sign-in', () => ({ options: { challenge: 'AA' }, challenge_ticket: 'again' }), {
    assertion: () => Promise.reject(Error('fixture cancellation')),
  });
  await turn();
  await f.click();
  await turn();
  assert.equal(f.nodes['passkey-error'].hidden, false);
  assert.equal(f.nodes['passkey-error'].textContent, 'Sign-in didn’t finish. Try again. If this device has no passkey for Theseus yet, open the setup link Morgan sent you.');
  assert.equal(f.button.disabled, false);
  assert.deepEqual(f.moves, []);
});

test('use the browser’s native WebAuthn JSON parser when it is offered', () => {
  const api = { parseRequestOptionsFromJSON(options) { assert.equal(this, api); return options; } };
  assert.deepEqual(credentialOptions('sign-in', { challenge: 'AA' }, api), { challenge: 'AA' });
});

test('opening a second setup fragment in the same tab loads the new link', async () => {
  const f = fixture('setup', () => ({ error: { code: 'SETUP_LINK_EXPIRED' } }), { hash: '#old-link' });
  await turn();
  f.events.get('hashchange')();
  assert.deepEqual(f.moves, ['/setup', 'reload']);
});

test('a lost sign-out receipt is reconciled by the authoritative sign-in page', async () => {
  const gone = Error('The receipt did not arrive');
  const api = { request() { throw gone; } };
  await endPeopleSession(api, async () => new Response('<meta name="theseus-sign-in" content="required">'));
  await assert.rejects(endPeopleSession(api, async () => new Response('<meta name="aim-next-session" content="new-actor">')), gone);
});
