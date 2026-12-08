import { actorName } from './actor-names.mjs';
import { peopleSignInPage } from './session-renewal.mjs';

export async function endPeopleSession(api, fetcher = (...args) => globalThis.fetch(...args), signal) {
  try {
    const result = await api.request('/api/auth/sign-out', {}, { signal });
    if (result.signed_out !== true) throw Error('The session did not end.');
  } catch (error) {
    // This request may have ended the session before its response was lost.
    try {
      const answer = await fetcher('/', { credentials: 'same-origin', cache: 'no-store', signal });
      if (answer.ok && peopleSignInPage(await answer.text())) return;
    } catch { /* Keep the original failure when the current session is unknown. */ }
    throw error;
  }
}

export function personAccount(label, person, signOut, grants) {
  label.parentElement.querySelector('.person-account')?.remove();
  label.hidden = Boolean(person);
  if (!person) return;
  const host = label.ownerDocument.createElement('details');
  host.className = 'person-account';
  host.innerHTML = `<summary><span class="person-initial" aria-hidden="true"></span><span class="person-name"></span><span aria-hidden="true">⌄</span></summary>
    <div class="person-account-menu"><p class="person-account-label"></p><div class="person-account-grants" hidden></div>
    <button type="button" id="person-sign-out">Sign out</button>
    <p class="person-account-error" role="status" hidden></p></div>`;
  const name = actorName(person);
  const first = [...name.trim()][0];
  host.querySelector('.person-initial').textContent = first?.toLocaleUpperCase() ?? '';
  host.querySelector('.person-name').textContent = name;
  host.querySelector('.person-account-label').textContent = `Signed in as ${name}`;
  const button = host.querySelector('#person-sign-out'), status = host.querySelector('.person-account-error');
  status.hidden = true;
  button.onclick = async () => {
    button.disabled = true;
    status.hidden = true;
    try {
      await signOut();
    } catch (error) {
      status.textContent = error.code === 'PEOPLE_SESSION_UNAVAILABLE'
        ? 'Sign out didn’t start: this browser can’t change accounts safely right now. Try again.'
        : 'Sign out didn’t finish. Try again.';
      status.hidden = false;
    } finally {
      button.disabled = false;
    }
  };
  host.onkeydown = event => {
    if (event.key === 'Escape' && host.open) {
      event.preventDefault();
      host.open = false;
      host.querySelector('summary').focus();
    }
  };
  if (grants) {
    const list = host.querySelector('.person-account-grants');
    let read = 0;
    const reload = async () => {
      const current = ++read;
      try {
        const rows = await grants.list();
        if (!host.isConnected || !host.open || read !== current) return;
        list.replaceChildren();
        list.hidden = rows.length === 0;
        for (const grant of rows) {
          const row = host.ownerDocument.createElement('div');
          const label = host.ownerDocument.createElement('p'), end = host.ownerDocument.createElement('button');
          label.textContent = `${grant.writer_name} can post for you in ${grant.title}`;
          end.type = 'button';
          end.textContent = 'Stop';
          end.setAttribute('aria-label', `Stop ${grant.writer_name} posting for you in ${grant.title}`);
          end.onclick = async () => {
            end.disabled = true;
            status.hidden = true;
            try {
              await grants.end(grant);
              await reload();
            } catch {
              status.textContent = 'Stopping it could not be confirmed. Try again.';
              status.hidden = false;
              end.disabled = false;
            }
          };
          row.append(label, end);
          list.append(row);
        }
      } catch {
        if (!host.isConnected || !host.open || read !== current) return;
        status.textContent = 'Who can post for you could not be checked. Reopen this menu to try again.';
        status.hidden = false;
      }
    };
    host.ontoggle = () => { if (host.open) reload(); };
  }
  label.after(host);
}
