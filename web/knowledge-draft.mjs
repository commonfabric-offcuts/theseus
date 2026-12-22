// The draft itself contains named Markdown links and attachment IDs. The tab
// remembers which lines to draw as chips and where to read a shared thumbnail.
// A missing or stale hint must never remove typed words.
const hints = new WeakMap();
// Keep inline code in typed prose from reaching into a tile name and
// changing which @mentions count. Remove exactly this break with the chips.
const linkBreak = '\n\n';

// Keep a tile name literal even when it contains Markdown. Both the label
// and the destination can contain @names, which must never change To.
function linkLine({ name, url }) {
  const label = (name.replace(/[\r\n\u2028\u2029]+/gu, ' ').trim() || url)
    .replace(/[\\[\]*_~<>@|\x60]/gu, '\\$&');
  const target = url.replace(/[\\()@\x60]/gu, '\\$&');
  return '[' + label + '](' + target + ')';
}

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
    const tail = withLinks('', state.links);
    const { body } = editor.draft;
    if (body !== tail && !body.endsWith(linkBreak + tail)) state.links = [];
  }
  return state.links;
}

// The successor draft is drawn empty while the receipt is in flight.
// Keep chip metadata on this submission only, outside the saved payload.
const submittedLinks = new WeakMap();
export function freezeKnowledgeLinks(editor, item) {
  const links = hints.get(editor.draft)?.links;
  if (links?.length) submittedLinks.set(item, links);
}

export function restoreKnowledgeLinks(editor, item) {
  const links = submittedLinks.get(item);
  if (!links) return;
  const state = presentation(editor);
  state.links = links;
  if (knowledgeLinks(editor).length) remember(editor, state);
}

export function writingWords(editor) {
  const links = knowledgeLinks(editor);
  return links.length ? editor.draft.body.slice(0, -withLinks('', links).length - linkBreak.length) : editor.draft.body;
}

export function withLinks(words, links) {
  return [words, links.map(linkLine).join('\n')].filter(Boolean).join(linkBreak);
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
