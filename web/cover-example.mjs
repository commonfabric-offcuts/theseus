export function coverExampleControl(doc, { rootId, topicId }, apply) {
  const row = doc.createElement('span');
  row.className = 'cover-example';
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'cover-example-button';
  button.textContent = 'Use as example';
  const status = doc.createElement('span');
  status.setAttribute('role', 'status');
  row.append(button, status);

  const settle = text => {
    status.textContent = text;
    button.disabled = false;
  };
  button.onclick = event => {
    event.stopPropagation();
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = '';
    apply(rootId, topicId, button, {
      pending: () => { status.textContent = 'Applying Example tag…'; },
      committed: () => settle('Example tag applied.'),
      refused: error => settle(error.message),
    });
  };
  button.onkeydown = event => event.stopPropagation();
  return row;
}
