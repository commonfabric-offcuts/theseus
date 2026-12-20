// Setting even an identical textContent detaches the old text node. Keep
// refreshes silent for observers, selection and accessibility clients.
export function cardText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

export function cardAttribute(node, name, value) {
  if (node.getAttribute(name) !== String(value)) node.setAttribute(name, String(value));
}
