export async function wikiReceipt(send, request) {
  const receipt = await send(request);
  if (receipt?.instance_id !== request.instance_id || receipt.operation_id !== request.operation_id ||
      receipt.kind !== request.kind) {
    throw Error(receipt?.error?.message ?? 'The change could not be confirmed. Retry to check the same change.');
  }
  if (receipt.status === 'committed' && receipt.recorded === true) return receipt.result;
  if (receipt.recorded === true || receipt.error?.code === 'INVALID_ARGUMENT') {
    throw Object.assign(Error(receipt.error?.message ?? 'The change was refused.'), { recorded: true, code: receipt.error?.code });
  }
  throw Error(receipt.error?.message ?? 'The change could not be confirmed. Retry to check the same change.');
}
