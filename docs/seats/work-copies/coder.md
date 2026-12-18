# Coder’s released work

Keep all new clones, worktrees and heavy evidence in the external SSD
[destination supplied for your seat and item](../../runtime-roots.md#assignment-inputs).
Confirm the mount before writing. Report a missing or unavailable destination.
Never fall back to internal `hosted-runner/seats/.../work/` or run a standalone
internal `git clone`. It can duplicate gigabytes in `.git/objects/pack`.
Prefer linked worktrees sharing the SSD repository's objects.

## Moving a worktree

Record the path, branch, head, local changes and evidence on the item. Never
replace a registered worktree with a symlink. Preserve the main checkout
and its shared Git objects. For linked worktrees only, use these steps.

- On the same filesystem, run `git worktree move OLD NEW`.
- Across volumes, run `git worktree add --detach NEW COMMIT` on the SSD at
  the original head. Verify the head, staged and unstaged changes, untracked
  files and evidence against the original. Keep the original if anything is
  missing or dirty. Remove a clean, superseded copy with `git worktree remove OLD`.
  If the original held a branch, switch the replacement back to it.

Check `git worktree list` and record the new path and ref on the item.

## After every verified release

Verify your lane's shipped items through the bound CLI. Check ownership,
status and any evidence inside each copy. Keep anything needed for a retry
or another item. Immediately remove your remaining clean linked worktrees
for the release, including comparisons, with `git worktree remove PATH`.
Run `git worktree prune` in the owning repository with the SSD mounted.
You own cleanup outside the [landing kit's managed roots](../../landing-on-dev.md#released-work-copies).

Keep the item’s evidence while its release is one of the two most recent
deployments. Remove your own evidence for older verified releases. Keep backups,
release records and copies for unreleased items.
