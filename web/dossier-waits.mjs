export function pendingPayload(payload) {
  return Boolean(payload && payload.kind !== 'release' && !payload.done);
}

export function releasePayloadStage(payload) {
  return payload.shipment ? `Live · Release ${payload.shipment.release}` : 'Release';
}

export function validWaitCounts(counts) {
  return Boolean(counts && [counts.questions, counts.to_accept].every(n => Number.isSafeInteger(n) && n >= 0));
}

export function waitTotal(counts) {
  return validWaitCounts(counts) ? counts.questions + counts.to_accept : 0;
}

export function waitWords(counts) {
  if (!validWaitCounts(counts)) return '';
  const { questions, to_accept: accepts } = counts;
  return [questions && `${questions} question${questions === 1 ? '' : 's'}`,
    accepts && `${accepts} to accept`].filter(Boolean).join(' · ');
}

export function mixedWaitWords(counts) {
  return counts?.questions && counts?.to_accept ? waitWords(counts) : '';
}
