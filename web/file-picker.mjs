export function showFilePickerHint(hint) {
  if (!hint) return;
  const navigator = hint.ownerDocument.defaultView?.navigator;
  const platform = navigator?.userAgentData?.platform ?? navigator?.platform ?? '';
  hint.hidden = !/^mac/i.test(platform) || navigator?.maxTouchPoints > 1;
}

export function listenForFileDrop(field, accepts, attach) {
  field.addEventListener('dragover', event => {
    if (accepts() && [...(event.dataTransfer?.types ?? [])].includes('Files')) event.preventDefault();
  });
  field.addEventListener('drop', event => {
    const files = [...(event.dataTransfer?.files ?? [])];
    if (!files.length) return;
    event.preventDefault();
    if (accepts()) return attach(files);
  });
}
