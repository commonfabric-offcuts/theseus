// A named read returns all its rows or a refusal. Split only a size refusal,
// keeping the original order and checking the caller still owns each read.
export async function readNamedMessagePages(ids, read, current = () => true) {
  const pending = ids.length ? [ids] : [], pages = [];
  while (pending.length) {
    if (!current()) return null;
    const batch = pending.pop();
    try {
      const page = await read(batch);
      if (!current()) return null;
      pages.push({ batch, page });
    } catch (error) {
      if (!current()) return null;
      const code = error?.details?.error?.code ?? error?.code;
      if (code !== 'VIEW_TOO_LARGE') throw error;
      if (batch.length === 1) {
        console.warn(code);
        throw Object.assign(Error('This message is too large to open here.', { cause: error }), { code });
      }
      const middle = Math.floor(batch.length / 2);
      pending.push(batch.slice(middle), batch.slice(0, middle));
    }
  }
  return pages;
}
