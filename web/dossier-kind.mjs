export const DOSSIER_KINDS = Object.freeze([
  'Question', 'Decision', 'Build', 'Fix', 'Check', 'Design', 'Release', 'Hand-off', 'Tracking',
]);

const kindsByName = new Map(DOSSIER_KINDS.map(kind => [kind.toLowerCase(), kind]));
kindsByName.set('feature', 'Build');
kindsByName.set('research', 'Question');

export function dossierKind(value) {
  return typeof value === 'string' ? kindsByName.get(value.trim().toLowerCase()) ?? null : null;
}
