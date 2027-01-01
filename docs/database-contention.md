# Database contention on Health

Health's Database contention row shows a rolling minute of bounded read-lane refusals,
the longest wait for a read permit, and the existing count of HTTP
SQLite-busy replies. A full queue and an expired permit request count as
refusals. Disconnected requests do not. Wait time ends at grant or
refusal, before the Core read begins. An immediate grant does not
create a queue measurement.

On the HTTP health response, `server.read_contention.refusals_by_class`
breaks down `lane_refusals` over the same minute. Each class with refusals
(`foreground` or `background`) has a `total` and a `by_view` map of counts.
The map uses registered view names, `bootstrap` for the bootstrap endpoint
and `other` for unknown views. A shared read counts once per refused ticket.
The class describes the queue used. It cannot identify the caller.
These details stay in memory. The runner still receives only totals by second.

Health names turned-away reads in its top summary. It reads again when
a displayed count or longest measurement expires, even between board
commits. A hidden Health tab reads again when shown, including on a
server without a live feed.

The row also shows the longest observed completed SQLite write hold in
that minute. The category identifies a Core command, read exposure, or
runner state update. Timing starts after SQLite grants the write
transaction and ends when the transaction releases it. An unobserved
writer and a transaction still holding the lock do not get attributed
to another category.

Each read statistic is an in-memory aggregate. The three writer
categories share one small local aggregate beside the bound database.
It holds only the longest category and duration in each of 60 second
buckets. Samples carry no request, operation, actor, or message
identity. The aggregate is best effort, is not a board record, and uses
no SQLite transaction. Writers publish after releasing the SQLite lock.
A missing or unreadable aggregate leaves the longest write unknown.
