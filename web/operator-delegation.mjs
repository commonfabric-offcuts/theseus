import { authorityPair } from './creation.mjs';

const SAVED_AUTHORITY_MESSAGE = 'The original action still needs confirmation under its saved authority. Its exact request is kept.';

export function delegationCommand(bootstrap, workspace, args, operationId = crypto.randomUUID()) {
  return {
    v: 1, instance_id: bootstrap.instance_id, operation_id: operationId, kind: 'workspace.delegation_set',
    target: { workspace_id: workspace }, expected: { authority: authorityPair(bootstrap.authority) }, args,
  };
}

export function operatorPostCommand(bootstrap, topic, principal, body, operationId = crypto.randomUUID()) {
  return {
    v: 1, instance_id: bootstrap.instance_id, operation_id: operationId, kind: 'message.post',
    target: { topic_id: topic.id }, expected: { authority: authorityPair(bootstrap.authority) },
    args: { body }, for_actor: principal, for_workspace: topic.workspace_id,
  };
}

function matches(receipt, command) {
  return receipt?.instance_id === command.instance_id && receipt.operation_id === command.operation_id &&
    receipt.kind === command.kind;
}

export async function endOperatorGrant(api, bootstrap, grant) {
  const command = delegationCommand(bootstrap, grant.workspace_id,
    { writer_id: grant.writer_id, present: false, grant_seq: grant.seq });
  const receipt = await api.command(command);
  if (!matches(receipt, command) || receipt.status !== 'committed' || receipt.result?.present !== false) {
    throw Error(receipt?.error?.message ?? 'Ending the grant could not be confirmed.');
  }
}

export function operatorWriting(host, { api, bootstrap, topic, writerName, current, refresh }) {
  host.querySelector('.operator-writing-button')?.remove();
  host.querySelector('.operator-writing')?.remove();
  if (!bootstrap.operator_delegation || topic.workspace_id === 'w-people' || topic.owner_id === bootstrap.actor || topic.archived) return;

  const doc = host.ownerDocument, trigger = doc.createElement('button'), dialog = doc.createElement('dialog');
  trigger.type = 'button';
  trigger.className = 'quiet operator-writing-button';
  trigger.textContent = 'Post for the outcome owner';
  dialog.className = 'operator-writing';
  dialog.setAttribute('aria-labelledby', 'operator-writing-title');
  dialog.innerHTML = `<form>
    <h2 id="operator-writing-title">Post for the outcome owner</h2>
    <p class="operator-writing-status" role="status"></p>
    <label>Message<textarea rows="5" name="words"></textarea></label>
    <div class="operator-writing-actions"><button type="button" class="operator-writing-close">Close</button>
    <button type="submit" class="primary" disabled>Send</button></div>
  </form>`;
  host.append(trigger, dialog);

  const form = dialog.querySelector('form'), status = dialog.querySelector('[role=status]');
  const title = dialog.querySelector('h2'), words = dialog.querySelector('textarea');
  const send = dialog.querySelector('[type=submit]');
  const key = JSON.stringify(['theseus-operator-post', bootstrap.instance_id, bootstrap.actor, topic.id]);
  let grant = null, pending = null, busy = false;

  function paint() {
    const posting = pending?.kind === 'message.post';
    words.parentElement.hidden = !(grant?.present || posting);
    words.readOnly = Boolean(pending);
    words.required = grant?.present && !pending;
    send.textContent = pending ? 'Retry the same action' : grant?.present ? 'Send' : `Start posting for ${grant?.principal_name ?? 'the outcome owner'}`;
    send.disabled = busy || !grant;
  }

  trigger.onclick = async () => {
    if (!current() || busy) return;
    busy = true;
    status.textContent = 'Checking who you can write for…';
    dialog.showModal();
    paint();
    try {
      const result = await api.view('operator_delegation', { workspace_id: topic.workspace_id });
      if (!current()) return;
      if (result?.instance_id !== bootstrap.instance_id || result.workspace_id !== topic.workspace_id ||
          result.principal_id !== topic.owner_id || typeof result.principal_name !== 'string') {
        throw Error(result?.error?.message ?? 'The outcome’s writer grant could not be read.');
      }
      pending = JSON.parse(doc.defaultView.sessionStorage.getItem(key) ?? 'null');
      title.textContent = `Post for ${result.principal_name}`;
      if (pending?.kind === 'message.post') words.value = pending.args.body;
      if (pending && (pending.instance_id !== bootstrap.instance_id ||
          pending.expected?.authority?.authority_id !== bootstrap.authority.authority_id ||
          pending.expected?.authority?.authority_epoch !== bootstrap.authority.authority_epoch)) {
        throw Error(SAVED_AUTHORITY_MESSAGE);
      }
      grant = result;
      status.textContent = pending ? 'The original action is saved. Retry it to get its confirmation.' :
        grant.present ? '' : `Posts you send here show as “${writerName} for ${grant.principal_name}”. ${grant.principal_name} sees this in Settings under You and can stop it.`;
    } catch (error) {
      grant = null;
      status.textContent = error.message;
    } finally {
      busy = false;
      paint();
    }
  };

  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || !grant || !current()) return;
    busy = true;
    paint();
    status.textContent = '';
    const retrying = pending !== null;
    try {
      pending ??= grant.present ? operatorPostCommand(bootstrap, topic, grant.principal_id, words.value) :
        delegationCommand(bootstrap, topic.workspace_id,
          { writer_id: bootstrap.actor, principal_id: grant.principal_id, present: true });
      doc.defaultView.sessionStorage.setItem(key, JSON.stringify(pending));
      const receipt = await api.command(pending);
      if (!matches(receipt, pending)) throw Error('The action could not be confirmed. Its exact request is saved.');
      if (receipt.status === 'committed' && receipt.recorded === true) {
        if (pending.kind === 'message.post') {
          if (typeof receipt.result?.message_id !== 'string' || receipt.result.topic?.id !== topic.id) {
            throw Error('The posted message could not be located. Its exact request is saved.');
          }
          words.value = '';
          dialog.close();
          if (current()) refresh();
        } else {
          grant = { ...grant, present: true };
        }
      } else if (receipt.status === 'rejected') {
        if (retrying && receipt.recorded !== true) {
          throw Error(SAVED_AUTHORITY_MESSAGE);
        }
        status.textContent = receipt.error?.message ?? 'The action was refused.';
      } else {
        throw Error('The action could not be confirmed. Its exact request is saved.');
      }
      doc.defaultView.sessionStorage.removeItem(key);
      pending = null;
    } catch (error) {
      status.textContent = error.message;
    } finally {
      busy = false;
      paint();
      if (grant?.present && !pending && dialog.open) words.focus();
    }
  };
  dialog.querySelector('.operator-writing-close').onclick = () => dialog.close();
}
