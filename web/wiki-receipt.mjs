export async function wikiReceipt(send, request) {
  const receipt = await send(request);
  if (receipt?.instance_id !== request.instance_id || receipt.operation_id !== request.operation_id ||
      receipt.kind !== request.kind) {
    throw Error(receipt?.error?.message ?? 'The change could not be confirmed. Retry to check the same change.');
  }
  if (receipt.status === 'committed' && receipt.recorded === true) return receipt.result;
  const code = receipt.error?.code;
  if (receipt.recorded === true || code === 'INVALID_ARGUMENT') {
    let words = receipt.error?.message ?? 'The change was refused.';
    if (receipt.status === 'rejected' && code === 'REVISION_CONFLICT' && request.kind === 'wiki.update') {
      if (Object.hasOwn(request.args ?? {}, 'keeper_id')) words = 'The wiki changed. Choose again.';
      else if (Object.hasOwn(request.args ?? {}, 'keeps')) {
        words = 'The wiki changed while you were editing. Your words are still here; press Save again.';
      }
    }
    throw Object.assign(Error(words), { recorded: true, code, refusal: receipt.error?.details });
  }
  throw Error(receipt.error?.message ?? 'The change could not be confirmed. Retry to check the same change.');
}
