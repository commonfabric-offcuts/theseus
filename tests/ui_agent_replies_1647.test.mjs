import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { personAccount } from '../web/person-account.mjs';
import { commandAction } from '../web/command-checks.mjs';

const authority = { authority_id: 'local', authority_epoch: 'one' };
const brief = 'A few lines. Details go in a cover or note.';
const detailed = 'Details can stay in the message.';
const receipt = request => ({ ...request, recorded: true, status: 'committed', result: { prose: request.args.mode } });

function mount(fields = {}, send = receipt) {
  const doc = miniDocument(), start = doc.byId('settings-open'), panel = doc.byId('settings-dialog');
  const host = doc.byId('settings-you');
  host.ownerDocument = doc;
  function add(parent, className) {
    const el = doc.createElement('div');
    el.className = className;
    parent.append(el);
    return el;
  }
  add(start, 'person-initial');
  panel.append(host);
  const name = add(host, 'account-row'), instance = add(host, 'account-row');
  add(name, 'account-name');
  add(instance, 'account-instance');
  const calls = [];
  const account = personAccount(start, panel, { actor_kind: 'human', instance_id: 'one',
    authority: { ...authority, continuity: 'complete' }, ...fields }, 'Reader', 'Ctrl+,', null,
  send && { command(request, options) { calls.push(request); return send(request, options); } });
  const row = host.querySelector('.pref-row');
  return { host, name, instance, account, row, calls, help: row?.querySelector('#pref-prose'),
    buttons: row?.querySelectorAll('button'), status: row?.querySelector('[role=status]') };
}

test('1647 only a human gets the Agent replies switch directly below the name, including a local human', () => {
  const { host, name, row, instance, help, buttons, account } = mount();
  assert.ok(row);
  assert.deepEqual(host.children, [name, row, instance]);
  assert.equal(row.querySelector('strong').textContent, 'Agent replies');
  assert.equal(row.querySelector('[role=group]').getAttribute('aria-label'), 'Agent replies');
  assert.deepEqual(buttons.map(button => button.textContent), ['Brief', 'Detailed']);
  assert.deepEqual(buttons.map(button => button.getAttribute('aria-pressed')), ['true', 'false']);
  assert.equal(help.textContent, brief);
  assert.equal(mount({}, null).row, null);
  account.clear();
  assert.deepEqual(host.children, [name, instance]);
  for (const actor_kind of ['agent', undefined]) assert.equal(mount({ actor_kind, prose: 'detailed' }).row, null);
});

test('1647 the reader’s mode comes from Core and each real change uses a fresh self command', async () => {
  const { buttons: [short, long], calls, help } = mount({ prose: 'detailed' });
  assert.equal(help.textContent, detailed);
  await long.onclick();
  assert.equal(calls.length, 0);
  await short.onclick();
  assert.equal(help.textContent, brief);
  await long.onclick();
  assert.equal(help.textContent, detailed);
  assert.equal(long.getAttribute('aria-pressed'), 'true');
  assert.equal(calls.length, 2);
  for (const [index, request] of calls.entries()) {
    assert.ok(request.operation_id);
    assert.deepEqual(request, { v: 1, instance_id: 'one', operation_id: request.operation_id, kind: 'person.prose_set',
      target: {}, expected: { authority }, args: { mode: index ? 'detailed' : 'brief' } });
    assert.equal(commandAction(request), 'saving your agent reply preference');
  }
  assert.notEqual(calls[0].operation_id, calls[1].operation_id);
});

test('1647 a pending save excludes additional sends and a refusal preserves the confirmed setting', async () => {
  let resolve;
  const { buttons, calls, status, help } = mount({}, () => new Promise(done => { resolve = done; }));
  const [short, long] = buttons;
  const first = long.onclick();
  assert.ok(buttons.every(button => button.disabled));
  assert.equal(short.getAttribute('aria-pressed'), 'true');
  await long.onclick();
  await short.onclick();
  assert.equal(calls.length, 1);
  resolve({ ...calls[0], status: 'rejected', recorded: false, error: { code: 'INVALID_ARGUMENT' } });
  await first;
  assert.equal(help.textContent, brief);
  assert.equal(short.getAttribute('aria-pressed'), 'true');
  assert.equal(status.hidden, false);
  assert.equal(status.textContent, 'Couldn’t save this preference. Try again.');
  assert.ok(buttons.every(button => !button.disabled));
  const second = long.onclick();
  assert.notEqual(calls[0].operation_id, calls[1].operation_id);
  resolve(receipt(calls[1]));
  await second;
  assert.equal(status.hidden, true);
  assert.equal(help.textContent, detailed);
});

test('1647 no false confirmation from lost or mismatched receipts, and a retry keeps its identity', async () => {
  for (const uncertain of [() => { throw Error('lost'); }, request => ({ ...receipt(request), operation_id: 'other' }),
    request => ({ ...receipt(request), recorded: false }),
    request => ({ ...request, status: 'rejected', recorded: false, error: { code: 'INTERNAL_ERROR' } }),
    request => ({ ...request, status: 'rejected', recorded: false, error: { code: 'REQUEST_UNCONFIRMED' } }),
    request => ({ ...request, status: 'rejected', recorded: false, operation_id: 'other', error: { code: 'FORBIDDEN' } }),
    request => ({ ...receipt(request), result: { prose: 'brief' } })]) {
    let attempt = 0;
    const { buttons: [, long], calls, help, status } = mount({}, request => attempt++ ? receipt(request) : uncertain(request));
    await long.onclick();
    assert.equal(status.hidden, false);
    assert.equal(help.textContent, brief);
    await long.onclick();
    assert.deepEqual(calls[1], calls[0]);
    assert.equal(help.textContent, detailed);
    assert.equal(status.hidden, true);
  }
});

test('1647 Check again confirms only the current request, even if its retry then fails', async () => {
  let confirm, reject;
  const { buttons: [short, long], calls, help, status } = mount({}, (request, options) => {
    if (!confirm) {
      confirm = options.onChecked;
      throw Error('lost');
    }
    return request.args.mode === 'brief' ? receipt(request) : new Promise((_, fail) => { reject = fail; });
  });
  await long.onclick();
  assert.equal(status.hidden, false);
  const retry = long.onclick();
  confirm(receipt(calls[0]));
  assert.equal(help.textContent, detailed);
  assert.equal(status.hidden, true);
  await short.onclick();
  reject(Error('late'));
  await retry;
  confirm(receipt(calls[0]));
  assert.equal(help.textContent, brief);
  assert.equal(status.hidden, true);
  assert.equal(short.getAttribute('aria-pressed'), 'true');
});

test('1647 a recorded refusal also ends the request without changing the confirmed mode', async () => {
  const { buttons: [, long], calls, help, status } = mount({}, request =>
    ({ ...request, recorded: true, status: 'rejected', error: { code: 'FORBIDDEN' } }));
  await long.onclick();
  assert.equal(help.textContent, brief);
  assert.equal(status.textContent, 'Couldn’t save this preference. Try again.');
  await long.onclick();
  assert.notEqual(calls[1].operation_id, calls[0].operation_id);
});
