import { attemptOf } from './api.mjs';
import { authorityPair } from './creation.mjs';

// A deliberate Research action has one identity, even if the tab reloads
// between sending it and opening the resulting dossier.
export class PencilResearch {
  constructor({ api, bootstrap, workspaceId, storage = () => globalThis.sessionStorage }) {
    Object.assign(this, { api, bootstrap, workspaceId, storage });
    this.key = JSON.stringify(['pencil-research', bootstrap.instance_id, bootstrap.actor, workspaceId]);
  }

  get pending() {
    const saved = JSON.parse(this.storage().getItem(this.key) ?? 'null');
    if (saved == null) return null;
    if (saved.kind !== 'knowledge.research' || saved.instance_id !== this.bootstrap.instance_id ||
        saved.target?.workspace_id !== this.workspaceId || typeof saved.args?.query !== 'string' ||
        typeof saved.operation_id !== 'string') {
      throw Error('The saved Research request could not be read.');
    }
    return saved;
  }

  get pendingQuery() {
    try { return this.pending?.args.query; }
    catch { return null; }
  }

  async start(query) {
    const previous = this.pending;
    const authority = authorityPair(this.bootstrap.authority);
    if (previous && (previous.expected?.authority?.authority_id !== authority.authority_id ||
                     previous.expected?.authority?.authority_epoch !== authority.authority_epoch)) {
      throw Error('The saved Research request belongs to an earlier runtime. Its confirmation is still unknown.');
    }
    const command = previous ?? {
      v: 1, instance_id: this.bootstrap.instance_id, operation_id: crypto.randomUUID(),
      kind: 'knowledge.research', target: { workspace_id: this.workspaceId },
      expected: { authority }, args: { query },
    };
    if (!previous) this.storage().setItem(this.key, JSON.stringify(command));
    let receipt;
    try { receipt = await this.api.command(command); }
    catch (error) { receipt = attemptOf(error)?.details; }
    if (receipt?.instance_id === command.instance_id && receipt.operation_id === command.operation_id &&
        receipt.kind === command.kind) {
      if (receipt.status === 'rejected' && (receipt.recorded === true || !previous)) {
        this.clear(command.operation_id);
        throw Error(receipt.error?.message ?? 'Research could not start.');
      }
      if (receipt.recorded === true && receipt.status === 'committed' &&
          typeof receipt.result?.topic?.id === 'string' && typeof receipt.result.message_id === 'string') {
        return { operationId: command.operation_id, topicId: receipt.result.topic.id,
          dossierId: receipt.result.message_id, query: command.args.query };
      }
    }
    throw Error('Research could not be confirmed. Check the same request to continue.');
  }

  clear(operationId) {
    if (this.pending?.operation_id === operationId) this.storage().removeItem(this.key);
  }
}
