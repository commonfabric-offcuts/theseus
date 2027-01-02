// Resolve the destination at the press. The outcome in the rail can
// change independently of the topic in the reader.
export function newButton(button, signal, destination, here) {
  function activate(event) {
    if (event.defaultPrevented) return;
    if (event.type === 'auxclick') {
      if (event.button !== 1) return;
    } else if (!event.metaKey && !event.ctrlKey) return here();
    event.preventDefault();
    window.open('/clew/?' + new URLSearchParams(destination()) + '#compose', '_blank', 'noopener');
  }
  button.addEventListener('click', activate, { signal });
  button.addEventListener('auxclick', activate, { signal });
}

// Consume the request before recording this visit's URL. Reload and
// Back should open the ordinary outcome or topic after leaving the form.
export function takeComposer() {
  if (location.hash !== '#compose') return;
  const query = new URLSearchParams(location.search);
  if (query.size !== 1 || !(query.get('outcome') || query.get('topic'))) return;
  history.replaceState(history.state, '', location.pathname + location.search);
  return Object.fromEntries(query);
}
