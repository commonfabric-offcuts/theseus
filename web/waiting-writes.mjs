// A caller may replace only its own waiting write at the tail of a queue.
// An ordinary queue entry is a barrier, even when it writes a full snapshot.
export class WaitingWrites {
  #waiting = new WeakMap();

  push(tail, enqueue, write, owner) {
    if (!owner) return enqueue(write);
    const waiting = this.#waiting.get(tail);
    if (waiting?.owner === owner) {
      waiting.write = write;
      return tail;
    }
    const job = { owner, write };
    const done = enqueue(() => {
      this.#waiting.delete(done);
      return job.write();
    });
    this.#waiting.set(done, job);
    return done;
  }
}
