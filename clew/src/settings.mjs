let stylesheet;
export function loadStyle() {
  return stylesheet ??= new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('settings.css', import.meta.url).href;
    link.onload = resolve;
    link.onerror = () => { link.remove(); stylesheet = null; reject(Error('Settings unavailable.')); };
    document.head.append(link);
  });
}

// Only People and Health have direct routes. Preserve the topic for the
// other links so the settings menu opens in the same context.
export function settingsLinks(bootstrap, topic) {
  const home = topic ? '/?topic=' + encodeURIComponent(topic) : '/';
  return [
    ['Account', 'You'],
    ['Notifications'],
    ['Keys and gestures', 'Keyboard shortcuts or Gestures'],
    ...(bootstrap.people_admin === true ? [['People', 'People', '/?people']] : []),
    ['Group chats'],
    ['Health', 'Health', '/?health'],
    ['Appearance'],
    ['Reading on today’s page', 'Reading'],
    ['Side rail'],
    ['Help', 'Pointer, keys and taps'],
  ].map(([label, section = label, href = home]) => ({ label, path: 'Settings, then ' + section, href }));
}

export function renderSettings(host, { readingOptions, bootstrap }, close) {
  const doc = host.ownerDocument;
  function add(parent, tag, value = '') {
    const node = doc.createElement(tag);
    node.textContent = value;
    if (tag === 'button') node.type = 'button';
    parent.append(node);
    return node;
  }
  const title = doc.getElementById('topic-title'), back = add(host, 'button');
  const label = () => { back.textContent = '‹ ' + (title.textContent || 'Back'); };
  label();
  back.addEventListener('click', close);
  add(host, 'h1', 'Settings').id = 'settings-title';
  const storage = add(host, 'p');
  storage.setAttribute('role', 'status');
  const scope = () => {
    storage.textContent = readingOptions.temporary ? 'Until you close this page' : 'Yours, in this browser';
  };
  scope();
  add(host, 'h2', 'Reading');
  for (const [key, name, description, first, second] of [
    ['shrink', 'Header', 'How much of the title stays in view as you scroll.', 'Stays', 'Shrinks'],
    ['unlit', 'Sentence light', 'Highlight the sentence under your pointer or finger.', 'On', 'Off'],
    ['expanded', 'Old messages', 'How earlier messages appear as you read.', 'Fold', 'Stay open'],
  ]) {
    const row = add(host, 'div'), copy = add(row, 'p'), group = add(row, 'div');
    add(copy, 'strong', name).id = 'setting-' + key;
    copy.append(description);
    group.setAttribute('role', 'group');
    group.setAttribute('aria-labelledby', 'setting-' + key);
    const buttons = [add(group, 'button', first), add(group, 'button', second)];
    const paint = () => buttons.forEach((button, index) =>
      button.setAttribute('aria-pressed', String(readingOptions.get(key) === Boolean(index))));
    buttons.forEach((button, index) => button.addEventListener('click', () => {
      readingOptions.set(key, Boolean(index));
      paint();
      scope();
    }));
    paint();
  }
  add(host, 'h2', 'Everything else');
  for (const { label, path, href } of settingsLinks(bootstrap, new URLSearchParams(doc.location.search).get('topic'))) {
    const link = add(host, 'a');
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener';
    add(link, 'strong', label);
    add(link, 'span', path);
  }
  host.hidden = false;
  host.scrollTop = 0;
  back.focus({ preventScroll: true });
  // Forward can restore Settings before the topic title has arrived.
  const observer = new MutationObserver(label);
  observer.observe(title, { childList: true });
  return () => observer.disconnect();
}
