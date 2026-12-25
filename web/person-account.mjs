import { authorityPair } from './creation.mjs';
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

export function showAccountName(start, panel, name, shortcut) {
  start.dataset.tip = name + ' · Settings ' + shortcut;
  start.setAttribute('aria-label', name + ', Settings');
  const initial = [...name.trim()][0]?.toLocaleUpperCase() ?? '';
  start.querySelector('.person-initial').textContent = initial;
  for (const face of panel.querySelectorAll('.person-initial')) face.textContent = initial;
  for (const label of panel.querySelectorAll('.account-name')) label.textContent = name;
}

// The reply preference belongs to the reader, including a local human
// without a People session. Only the current row owns its pending request.
function agentReplies(doc, bootstrap, command) {
  const row = doc.createElement('div'), title = doc.createElement('strong'), group = doc.createElement('span');
  const help = doc.createElement('span'), status = doc.createElement('span');
  row.className = 'pref-row';
  row.dataset.pref = 'prose';
  title.textContent = 'Agent replies';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', title.textContent);
  help.id = 'pref-prose';
  group.setAttribute('aria-describedby', help.id);
  status.id = 'prose-status';
  status.setAttribute('role', 'status');
  const buttons = ['Brief', 'Detailed'].map(label => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.dataset.value = label.toLowerCase();
    button.onclick = () => choose(button.dataset.value);
    return button;
  });
  group.append(...buttons);
  row.append(title, group, help, status);
  let mode = bootstrap.prose === 'detailed' ? 'detailed' : 'brief';
  let pending, saving = false;
  function paint(message = '') {
    for (const button of buttons) {
      button.disabled = saving;
      button.setAttribute('aria-pressed', button.dataset.value === mode);
    }
    help.textContent = mode === 'brief' ? 'A few lines. Details go in a cover or note.' : 'Details can stay in the message.';
    status.textContent = message;
    status.hidden = !message;
  }
  async function choose(next) {
    if (saving || next === mode || !row.isConnected) return;
    saving = true;
    paint('Saving…');
    // A lost receipt is still the same change. Check again can confirm it
    // after the original call has returned, even while a retry is in flight.
    const request = pending ??= { v: 1, instance_id: bootstrap.instance_id, operation_id: crypto.randomUUID(),
      kind: 'person.prose_set', target: {}, expected: { authority: authorityPair(bootstrap.authority) }, args: { mode: next } };
    function accept(answer) {
      if (pending !== request || !row.isConnected) return;
      saving = false;
      const exact = answer?.operation_id === request.operation_id &&
        answer.instance_id === request.instance_id && answer.kind === request.kind;
      if (exact && answer.recorded === true && answer.status === 'committed' && !answer.error && answer.result?.prose === next) {
        pending = null;
        mode = next;
        paint();
      } else if (exact && answer.status === 'rejected' && typeof answer.recorded === 'boolean' &&
          answer.error?.code && !['INTERNAL_ERROR', 'REQUEST_UNCONFIRMED'].includes(answer.error.code)) {
        pending = null;
        paint('Couldn’t save this preference. Try again.');
      } else {
        paint('Couldn’t confirm the change. Try again or reload.');
      }
    }
    try {
      accept(await command(request, { onChecked: accept }));
    } catch {
      accept();
    }
  }
  paint();
  return row;
}

// Only a people session has grants to read and a session to end.
export function personAccount(start, panel, bootstrap, viewer, shortcut, signOut, actions) {
  const { person, instance_id } = bootstrap;
  const name = person ? actorName(person) : viewer;
  showAccountName(start, panel, name, shortcut);
  const host = panel.querySelector('#settings-you');
  host.querySelector('.account-instance').textContent = instance_id;
  const localRows = [...host.children];
  if (bootstrap.actor_kind === 'human' && actions?.command) {
    const row = agentReplies(host.ownerDocument, bootstrap, actions.command);
    host.insertBefore(row, localRows[1]);
    if (!person) return { clear: () => row.remove() };
  }
  if (!person) return;
  host.querySelector('.account-instance').append(' · the Theseus you are signed in to');
  host.querySelector('.person-account-label').textContent = 'Signed in as ' + name;
  panel.querySelector('.account-summary small').textContent = 'Account and sign out';
  host.insertAdjacentHTML('beforeend', `
    <div class="person-account-grants" hidden></div>
    <div class="account-row">
      <div><strong>Sign out</strong><small>Ends your session in this browser.</small></div>
      <button type="button" id="person-sign-out">Sign out</button>
    </div>
    <p class="person-account-error" role="status" hidden></p>
    <div class="account-row">
      <div><strong>Open Settings</strong><small>or press your monogram at the foot of the left rail</small></div>
      <kbd></kbd>
    </div>`);
  host.querySelector('kbd').textContent = shortcut;
  const button = host.querySelector('#person-sign-out'), status = host.querySelector('.person-account-error');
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
  const list = host.querySelector('.person-account-grants');
  let read = 0;
  const reload = async () => {
    if (!actions?.list) return;
    const current = ++read;
    try {
      const rows = await actions.list();
      if (!host.isConnected || !panel.open || host.hidden || read !== current) return;
      list.replaceChildren();
      list.hidden = rows.length === 0;
      for (const grant of rows) {
        const row = host.ownerDocument.createElement('div');
        row.className = 'account-row';
        const label = host.ownerDocument.createElement('strong'), end = host.ownerDocument.createElement('button');
        label.textContent = `${grant.writer_name} can post for you in ${grant.title}`;
        end.type = 'button';
        end.textContent = 'Stop';
        end.setAttribute('aria-label', `Stop ${grant.writer_name} posting for you in ${grant.title}`);
        end.onclick = async () => {
          end.disabled = true;
          status.hidden = true;
          try {
            await actions.end(grant);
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
      if (!host.isConnected || !panel.open || host.hidden || read !== current) return;
      status.textContent = 'Who can post for you could not be checked. Reopen this menu to try again.';
      status.hidden = false;
    }
  };
  return {
    open() {
      status.hidden = true;
      list.replaceChildren();
      list.hidden = true;
      return reload();
    },
    clear() {
      ++read;
      host.replaceChildren(...localRows);
      host.querySelector('.person-account-label').textContent = '';
      host.querySelector('.account-instance').textContent = instance_id;
      panel.querySelector('.account-summary small').textContent = 'Account';
    },
  };
}
