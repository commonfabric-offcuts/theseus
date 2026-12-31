import { mountPasskeyPage, safeDestination } from '../../web/passkey-pages.mjs';

// Set the marker after the shared module's auto-mount. Keep the same lock,
// session-change notice and validated topic link, with a fixed Clew prefix.
document.querySelector('#sign-in').dataset.passkeyPage = 'sign-in';
mountPasskeyPage(document, {
  location: { search: location.search, replace: path => location.replace('/clew' + safeDestination(path)) },
  navigator, crypto, PublicKeyCredential: window.PublicKeyCredential,
  get localStorage() { return window.localStorage; },
  fetch: window.fetch.bind(window),
  addEventListener: window.addEventListener.bind(window),
  removeEventListener: window.removeEventListener.bind(window),
  setTimeout: window.setTimeout.bind(window),
  clearTimeout: window.clearTimeout.bind(window),
});
