// The draft itself contains ordinary URL lines and attachment IDs. Only the
// display names and the message needed to read a shared thumbnail are hints
// local to this tab. A missing or stale hint must never remove typed words.
const hints = new WeakMap();

function presentation(editor) {
  const { draft, key } = editor;
  let state = hints.get(draft);
  if (state) return state;
  const storageKey = 'aim-next.knowledge-draft.' + key;
  state = { storageKey, links: [], sources: {} };
  hints.set(draft, state);
  if (draft.generation && editor.sourceRef?.kind === 'topic' && (draft.body || draft.attachments?.length)) {
    try {
      const saved = JSON.parse(globalThis.sessionStorage?.getItem(storageKey) ?? 'null');
      if (saved?.id === draft.id && saved.generation === draft.generation) {
        if (Array.isArray(saved.links) && saved.links.every(link =>
          ['page', 'link'].includes(link.kind) && typeof link.name === 'string' &&
          typeof link.url === 'string' && /^https?:\/\/[^\s]+$/i.test(link.url))) state.links = saved.links;
        state.sources = saved.sources ?? {};
      }
    } catch { /* Plain words and attachment IDs are always in the draft. */ }
  }
  return state;
}

function remember(editor, state) {
  const { id, generation } = editor.draft;
  const { storageKey, links, sources } = state;
  try {
    if (links.length || Object.keys(sources).length)
      globalThis.sessionStorage?.setItem(storageKey, JSON.stringify({ id, generation, links, sources }));
    else globalThis.sessionStorage?.removeItem(storageKey);
  } catch { /* The chip can still be shown until the tab reloads. */ }
}

export function knowledgeLinks(editor) {
  const state = presentation(editor);
  if (state.links.length) {
    const tail = state.links.map(link => link.url).join('\n');
    const { body } = editor.draft;
    if (body !== tail && !body.endsWith('\n' + tail)) state.links = [];
  }
  return state.links;
}

export function writingWords(editor) {
  const links = knowledgeLinks(editor);
  return links.length ? editor.draft.body.slice(0, -links.reduce((n, link) => n + link.url.length + 1, 0)) : editor.draft.body;
}

export function withLinks(words, links) {
  return [words, ...links.map(link => link.url)].filter(Boolean).join('\n');
}

export function changeLinks(editor, links) {
  const words = writingWords(editor), state = presentation(editor);
  state.links = links;
  editor.edit({ body: withLinks(words, links) });
  remember(editor, state);
}

export function rememberCarrier(editor, id, source) {
  const state = presentation(editor);
  state.sources[id] = source;
  remember(editor, state);
}

export function mediaCarrier(editor, id) {
  const source = presentation(editor).sources[id];
  return source?.kind === 'message' && typeof source.id === 'string' && source.id
    ? { kind: 'message', id: source.id } : undefined;
}
