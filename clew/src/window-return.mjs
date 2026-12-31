// A thread can come home while the opener is unable to leave another
// draft. Keep the journal pointer until that exact editor takes it back.
// Never put text, attachment data or credentials in the return record.
const key = ({ instance_id, actor }, topic, root) =>
  'clew-window-return:' + JSON.stringify([instance_id, actor, topic, root]);
const local = new Map();

export function rememberReturn(bootstrap, { topic, root, writer, target }) {
  if (!writer) return true;
  const id = key(bootstrap, topic, root);
  const value = JSON.stringify({ writer, target });
  // Native close cannot be vetoed. Keep a tab-local fallback if storage
  // fills up, but never acknowledge Bring back on that fallback alone.
  local.set(id, value);
  try {
    sessionStorage.setItem(id, value);
    return sessionStorage.getItem(id) === value;
  } catch { return false; }
}

export function pendingReturn(bootstrap, topic, root) {
  const id = key(bootstrap, topic, root);
  try {
    const record = JSON.parse(local.get(id) ?? sessionStorage.getItem(id));
    if (/^[0-9a-f-]{36}$/.test(record?.writer ?? '') && typeof record.target === 'string' && record.target) {
      return { topic, root, writer: record.writer, target: record.target };
    }
  } catch { /* no usable pointer in this tab */ }
}

export function completeReturn(bootstrap, topic, root, writer, target) {
  const pending = pendingReturn(bootstrap, topic, root);
  if (!pending || pending.writer !== writer || pending.target !== target) return;
  const id = key(bootstrap, topic, root);
  local.delete(id);
  try { sessionStorage.removeItem(id); } catch { /* the same writer is already open */ }
}
