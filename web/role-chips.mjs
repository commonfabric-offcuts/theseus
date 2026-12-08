export const ROLE_LABELS = {
  intake: 'Intake', build: 'Build', preview: 'Preview', audit: 'Audit', operate: 'Operate',
};

export const ROLE_COLORS = {
  intake: 'olive', build: 'blue', preview: 'cyan', audit: 'rose', operate: 'green',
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
