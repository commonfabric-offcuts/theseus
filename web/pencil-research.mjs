import { attemptOf } from './api.mjs';
import { authorityPair } from './creation.mjs';

const tableScope = table => table ? [table.wiki_id, table.page_id, table.section] : [];

// A deliberate Research action has one identity, even if the tab reloads
// between sending it and opening the resulting dossier.
export class PencilResearch {
  constructor({ api, bootstrap, workspaceId, table = null, storage = () => globalThis.sessionStorage }) {
    Object.assign(this, { api, bootstrap, workspaceId, table, storage });
    this.key = JSON.stringify(['pencil-research', bootstrap.instance_id, bootstrap.actor, workspaceId, ...tableScope(table)]);
  }

  get pending() {
    const saved = JSON.parse(this.storage().getItem(this.key) ?? 'null');
    if (saved == null) return null;
    const request = saved.request;
    if (request?.kind !== 'knowledge.research' || request.instance_id !== this.bootstrap.instance_id ||
        request.target?.workspace_id !== this.workspaceId || typeof request.args?.query !== 'string' ||
        JSON.stringify(tableScope(request.args.table)) !== JSON.stringify(tableScope(this.table)) ||
        typeof request.operation_id !== 'string' ||
        (saved.result && (typeof saved.result.topicId !== 'string' || typeof saved.result.dossierId !== 'string'))) {
      throw Error('The saved Research request could not be read.');
    }
    return saved;
  }

  get recovery() {
    try {
      const saved = this.pending;
      return saved && { query: saved.request.args.query, confirmed: Boolean(saved.result) };
    }
    catch { return null; }
  }

  async start(query) {
    const saved = this.pending;
    const previous = saved?.request;
    const authority = authorityPair(this.bootstrap.authority);
    if (previous && (previous.expected?.authority?.authority_id !== authority.authority_id ||
                     previous.expected?.authority?.authority_epoch !== authority.authority_epoch)) {
      throw Error('The saved Research request belongs to an earlier runtime. Its confirmation is still unknown.');
    }
    if (saved?.result) return { ...saved.result, query: previous.args.query };
    const command = previous ?? {
      v: 1, instance_id: this.bootstrap.instance_id, operation_id: crypto.randomUUID(),
      kind: 'knowledge.research', target: { workspace_id: this.workspaceId },
      expected: { authority }, args: this.table ? { query, table: this.table } : { query },
    };
    if (!previous) this.save(command);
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
        const result = { topicId: receipt.result.topic.id, dossierId: receipt.result.message_id };
        this.save(command, result);
        return { ...result, query: command.args.query };
      }
    }
    throw Error('Research could not be confirmed. Check the same request to continue.');
  }

  save(request, result = null) {
    this.storage().setItem(this.key, JSON.stringify({ request, result }));
  }

  clear(operationId) {
    if (this.pending?.request.operation_id === operationId) this.storage().removeItem(this.key);
  }

  // Starting a move is not confirmation that the destination opened.
  opened(topicId) {
    try {
      const saved = this.pending;
      if (saved?.result?.topicId === topicId) this.clear(saved.request.operation_id);
    } catch { /* A storage error does not prevent opening a topic. */ }
  }
}
