export const ROLE_LABELS = {
  design: 'Design', triage: 'Triage', filing: 'Filing', build: 'Build',
  preview: 'Preview', audit: 'Audit', coordinate: 'Coordinate',
};

export const ROLE_COLORS = {
  design: 'violet', triage: 'peach', filing: 'olive', build: 'blue',
  preview: 'cyan', audit: 'rose', coordinate: 'green',
};

export function roleChips(doc, roles) {
  const chips = doc.createElement('span');
  chips.className = 'agent-role-chips';
  for (const role of roles) {
    if (!Object.hasOwn(ROLE_LABELS, role)) continue;
    const chip = doc.createElement('span');
    chip.className = `agent-role-chip agent-${ROLE_COLORS[role]}`;
    chip.textContent = ROLE_LABELS[role];
    if (chips.childNodes.length) chips.append(' ');
    chips.append(chip);
  }
  return chips;
}
