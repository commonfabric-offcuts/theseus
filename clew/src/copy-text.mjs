export async function copyText(text, tell) {
  try {
    await navigator.clipboard.writeText(text);
    tell('Copied');
  } catch {
    tell('Couldn’t copy. Check clipboard access.');
  }
}
