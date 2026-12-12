import { changePeopleSession, safeDestination } from './people-session-change.mjs';
import { saveNewPersonAppearance } from './new-person-appearance.mjs';
export { safeDestination } from './people-session-change.mjs';

const BUTTON_AGE = 240_000;

const decode = value => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), letter => letter.charCodeAt(0));
const encode = bytes => btoa(Array.from(new Uint8Array(bytes), byte => String.fromCharCode(byte)).join(''))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export function credentialOptions(kind, options, api = globalThis.PublicKeyCredential) {
  const parse = kind === 'setup' ? api?.parseCreationOptionsFromJSON : api?.parseRequestOptionsFromJSON;
  if (typeof parse === 'function') return parse.call(api, options);
  const publicKey = { ...options, challenge: decode(options.challenge) };
  if (kind === 'setup') publicKey.user = { ...options.user, id: decode(options.user.id) };
  for (const name of ['allowCredentials', 'excludeCredentials']) {
    if (options[name]) publicKey[name] = options[name].map(item => ({ ...item, id: decode(item.id) }));
  }
  return publicKey;
}

export function credentialJSON(kind, value) {
  if (typeof value.toJSON === 'function') return value.toJSON();
  const source = value.response;
  const response = { clientDataJSON: encode(source.clientDataJSON) };
  if (kind === 'setup') response.attestationObject = encode(source.attestationObject);
  else Object.assign(response, { authenticatorData: encode(source.authenticatorData), signature: encode(source.signature),
    userHandle: source.userHandle === null ? null : encode(source.userHandle) });
  return { id: value.id, rawId: encode(value.rawId), type: value.type, response,
    clientExtensionResults: value.getClientExtensionResults() };
}

export function mountPasskeyPage(doc, win) {
  const page = doc.querySelector('[data-passkey-page]');
  const get = id => doc.getElementById('passkey-' + id);
  const heading = get('title'), lead = get('lead'), button = get('action'), alert = get('error');
  const label = button.querySelector('span');
  const operator = doc.querySelector('meta[name="theseus-operator"]').content;
  let setupToken = page.dataset.passkeyPage === 'setup' ? win.location.hash.slice(1) : '';
  const destination = safeDestination('/' + win.location.search);
  const note = get('return-note');
  if (note) note.hidden = !destination.includes('&message=');
  let state = page.dataset.passkeyPage, offer = null, loading = false, busy = false, leaving = false;
  let refreshTimer = null, preparationFailed = false;

  function paintButton() {
    button.disabled = loading || busy;
    button.setAttribute('aria-busy', String(busy));
    const action = ({ setup: 'Make a passkey', ready: 'Continue with your passkey' })[state] ?? 'Sign in with a passkey';
    label.textContent = busy ? 'Waiting for Face ID…' : loading ? 'Getting your passkey ready…'
      : preparationFailed && !offer ? 'Try again' : action;
  }

  function tell(words) {
    alert.hidden = !words;
    alert.textContent = words;
  }

  function finishedSetup(next, title, words, action = true) {
    state = next;
    heading.textContent = title;
    lead.textContent = words;
    get('details').hidden = true;
    get('already').hidden = action;
    button.hidden = !action;
    setupToken = '';
    win.history.replaceState(null, '', '/setup');
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }

  function setupRefusal(code) {
    if (code === 'SETUP_LINK_EXPIRED') {
      finishedSetup('closed', 'This setup link has expired', `Setup links work for an hour. Ask ${operator} for a new one.`, false);
    } else if (code === 'SETUP_LINK_USED') {
      finishedSetup('used', 'This setup link has been used', `If you use iCloud Keychain, the passkey it made can be on your other Apple devices too. Sign in with it, or ask ${operator} for a new link.`);
    } else if (code === 'SETUP_LINK_UNKNOWN') {
      finishedSetup('closed', 'This setup link could not be read', `Open the setup link ${operator} sent you.`, false);
    } else return false;
    tell('');
    return true;
  }

  async function post(kind, stage, body, signal) {
    const response = await win.fetch(`/api/auth/${kind}/${stage}`, { method: 'POST', cache: 'no-store',
      credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
    const answer = await response.json();
    if (!response.ok || answer.error) throw Object.assign(new Error('The passkey request was refused.'), { code: answer.error?.code });
    return answer;
  }

  const kindOf = () => state === 'setup' ? 'setup' : 'sign-in';
  const failureWords = kind => kind === 'setup' ? 'Making the passkey didn’t finish. Try again.'
    : `Sign-in didn’t finish. Try again. If this device has no passkey for Theseus yet, open the setup link ${operator} sent you.`;

  async function prepare() {
    if (state === 'closed' || loading || busy || leaving) return;
    const kind = kindOf();
    if (refreshTimer !== null) win.clearTimeout(refreshTimer);
    refreshTimer = null;
    loading = true;
    offer = null;
    paintButton();
    try {
      const answer = await post(kind, 'options', kind === 'setup' ? { setup_token: setupToken } : {});
      if (kind === 'setup') {
        heading.textContent = `Make a passkey for ${answer.person_name}`;
        lead.textContent = `${operator} made this link so you can sign in to Theseus with Face ID or Touch ID. Make the passkey on the device you use most. If you use iCloud Keychain, your passkey can sync to your approved Apple devices.`;
        get('expiry').textContent = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(answer.expires_ms);
        get('details').hidden = false;
      }
      offer = { kind, at: Date.now(), ticket: answer.challenge_id ?? answer.challenge_ticket,
        publicKey: credentialOptions(kind, answer.options, win.PublicKeyCredential) };
      if (preparationFailed) tell('');
      preparationFailed = false;
      refreshTimer = win.setTimeout?.(() => { if (doc.visibilityState !== 'hidden') void prepare(); }, BUTTON_AGE - 10_000) ?? null;
    } catch (error) {
      preparationFailed = kind !== 'setup' || !setupRefusal(error.code);
      if (preparationFailed) tell(failureWords(kind));
    } finally {
      loading = false;
      paintButton();
      if (kind === 'setup' && state === 'used') void prepare();
    }
  }

  button.addEventListener('click', async () => {
    if (!offer || Date.now() - offer.at >= BUTTON_AGE) { void prepare(); return; }
    const { kind, ticket, publicKey } = offer;
    offer = null;
    busy = true;
    tell('');
    paintButton();
    try {
      // Safari needs the authenticator call in the tap, before any asynchronous work.
      const credential = await win.navigator.credentials[kind === 'setup' ? 'create' : 'get']({ publicKey });
      if (!credential) throw new Error('No passkey was returned.');
      const encoded = credentialJSON(kind, credential);
      if (kind === 'setup') {
        const answer = await post(kind, 'verify', { setup_token: setupToken, challenge_id: ticket, credential: encoded });
        saveNewPersonAppearance(win, answer.person_id);
        finishedSetup('ready', 'Your passkey is ready', 'Continue with it to open Theseus. Next time, open Theseus and choose Sign in with a passkey.');
      } else {
        const answer = await changePeopleSession(win, signal =>
          post(kind, 'verify', { challenge_ticket: ticket, credential: encoded, return: destination }, signal));
        leaving = true;
        win.location.replace(safeDestination(answer.location));
      }
    } catch (error) {
      if (error.code === 'PEOPLE_SESSION_UNAVAILABLE') {
        tell('Sign-in didn’t start: this browser can’t change accounts safely right now. Try again, or open Theseus in another browser.');
      } else if (kind !== 'setup' || !setupRefusal(error.code)) tell(failureWords(kind));
    } finally {
      busy = false;
      paintButton();
      void prepare();
    }
  });

  win.addEventListener('focus', () => { if (!offer || Date.now() - offer.at >= BUTTON_AGE) void prepare(); });
  doc.addEventListener?.('visibilitychange', () => {
    if (doc.visibilityState === 'visible' && (!offer || Date.now() - offer.at >= BUTTON_AGE - 10_000)) void prepare();
  });
  if (page.dataset.passkeyPage === 'setup') win.addEventListener('hashchange', () => win.location.reload());
  if (state === 'setup' && !setupToken) setupRefusal('SETUP_LINK_UNKNOWN');
  else void prepare();
}

if (globalThis.document?.querySelector('[data-passkey-page]')) mountPasskeyPage(document, window);
