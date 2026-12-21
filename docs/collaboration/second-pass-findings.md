# Collaboration, second pass: findings

Built 2026-12-21 in about two hours by four builder agents in parallel (one Fable, three Opus),
merged by a lead, then read by two independent reviewers (Fable and Opus). It continues the
[first pass](first-pass-findings.md) and changes [ADR 0026](../adr/0026-collaboration-protocol.md)
in the ways listed under "What this changes in ADR 0026". Everything is behind
**Settings > Experimental > Collaboration**, off by default. Nothing was deployed.

Each track's own notes, and both reviews, are kept in
[research/council-3/](research/council-3/).

## Why this pass

The owner answered how drill teams work (2026-12-21):

- Usually one writer; two or three people is common, five at most. The main writer owns the
  winds; percussion and guard instructors adjust their own performers, sometimes at the same time
  on other pages. The same performers at once is rare (one person makes a shape, another cleans it
  up).
- Seeing each finished edit when it lands is enough; seeing a drag live is a nice-to-have.
- A watch-only seat that follows the writer: wanted.
- Comments, and drawings on the field, like Google Docs or PowerPoint, resolved by someone.
- Counts, tempo and music change rarely once writing starts; a one-second pause for everyone else
  then is fine.
- Warn before editing performers someone else is working on; never a hard lock.

The owner also accepted the architecture council's verdict (`/mnt/ssd/collab-research/council-2/verdict.md`):
send each finished edit's row changes; when two edits race, the loser re-runs its own edit on top
of the winner. This reverses the first pass's fixed rule "commands, not rows" for edits made by a
person. Research into professional timeline tools (video editors, DAWs, lighting consoles,
Unreal Sequencer) found that none merges two people's edits to the same thing; they all keep edits
from colliding instead, which is what the claims below do.

## What was built

### 1. Row changes on the wire (track `changesets`)

- The show is a `node:sqlite` `DatabaseSync`, which has SQLite sessions. Each edit that goes
  through the session write gate (`transactionWithHistory`) is captured in the main process as a
  changeset of the show's own tables (not undo history, not caches) and sent as a new `changes`
  entry under the existing compare-and-swap rule. `sqlite_sequence` rows the edit moved travel
  with it.
- Receivers apply it in one transaction with the row checks set aside, then run the end-of-edit
  views and the foreign-key check, and refresh the field without a reload.
- When the referee refuses an entry because someone else's landed first, the sender rewinds its
  edit with the app's own undo, applies the winner, runs the same edit function again through the
  gate (new ids are handed out again), and resends. If the winner touched counts (`beats`,
  `measures`, `pages`, `tempo_settings`, or was a whole-show replace), the edit is not re-run; it
  stays undone and says "Counts changed while you were editing. Do it again."
- Undo and redo also travel as row changes on a capturing host.
- Whole-show replace stays as the fallback (an edit too large for one message, a host without
  capture); command replay stays for palette and agent commands.
- Measured: a 4-performer drag is a 199-byte changeset and reached the other headless client in
  about 20 ms (median over 20). In the real app a 16-performer drag (867 bytes) showed in the
  other window 0.5–0.9 s after the drop, measured by a polling script, so an upper bound.

### 2. Soft claims and the count-change pause (track `claims`)

- Presence carries an optional `claim`: the performers selected, plus the last edit's performers
  for 10 s after it. Others see a ring in the claimer's color and a label, "Sam has Trumpet" for
  whole sections, otherwise "Sam · 4 performers".
- Starting an edit of claimed performers (drag, scale, rotate, and any session write) asks
  "Sam is editing these performers." with Cancel and Edit anyway. Edit anyway is remembered until
  that claim lapses. It is never a lock. Watchers never claim.
- A timing edit (counts, tempo, meter, beat editor, audio offset, page lengths, and the commands
  that change them) sets `busy` in the sender's presence until it lands (0.8–5 s). Others' fields
  dim with "Sam is changing counts…" and their new edits wait until it clears. Commands carry a
  fingerprint of the counts they were made against and become a no-op on every client if the
  counts moved, with "Your move was turned back. Do it again."

### 3. Watch-only seat (track `watch`)

- Joining offers **Edit** or **Watch only**. The referee records the role and refuses any entry
  from a watcher (`watch_only`) before numbering it; the watcher still gets everything else.
- The watcher's window shows "Watching · Following Alex" and follows the first editor present by
  default: page, playhead, play/pause and field view. Breaking off shows a **Follow Alex** button.
- Every way an edit can start (write gate, commands, undo/redo, edit shortcuts, panel controls)
  ends in one toast, "You're watching. Ask Alex to let you edit." Editing controls are greyed out
  with that reason. The facepile shows watchers after a divider with an eye badge.

### 4. Comments and drawings (track `comments`)

- A **Comment** button and a **Comments** list (with an open count) sit by the facepile. Click the
  field to drop a pin, type, and optionally draw with a pen (undo last line, clear). Threads have
  replies, Resolve/Reopen, and Delete for the author.
- Pins show only on their page and fade away from their count; resolved pins hide unless "Show
  resolved on field" is on. Picking a row in the list jumps to the comment's page and count.
- Comments live in the referee (in memory and in the Durable Object's storage), outside the
  ordered log, snapshots and checksums, and arrive with the welcome message. They are not in the
  show file and not in "Save a copy…". Watchers can comment.

## How to try it

From `apps/desktop`, after building the packages and the app, the two-window demo is
`scripts/collab-two-instances.sh` (see the first pass, section 1). The scripted runs:

```sh
STEPS=short    DOTS=<show> apps/desktop/e2e/collab/run.sh <out> memory
STEPS=claims   DOTS=<show> apps/desktop/e2e/collab/run.sh <out> memory --no-build
STEPS=watch    DOTS=<show> apps/desktop/e2e/collab/run.sh <out> memory --no-build
STEPS=comments DOTS=<show> apps/desktop/e2e/collab/run.sh <out> memory --no-build
```

The coordinates fit the presence test show (`/mnt/ssd/collab-research/e2e/in-memory/input.dots`,
76 performers on six pages) at 1280×880.

## Checks that ran on the merged branch

- Two real app windows, GPU, in-memory referee, after the lead's fixes: `short` 6/6, `comments`
  10/10, `claims` 6/6; `watch` 7/7 on the merge before the last fix.
- Focused vitest: `src/collab` (24 files), `electron/main/collab`, the history tests,
  `src/collab/claims` 12/12; `packages/collab` tests; `tsc` for the desktop app clean; lint and
  format through the pre-commit hooks.
- After the review fixes: focused vitest over `src/collab`, `electron/main/collab`, the history
  tests and the new cascade test, 29 files passed; `tsc` clean.
- Not run: the whole desktop suite, CI, the wrangler (Durable Object) e2e on the merged branch,
  and any lost race in the real app (only headless).

## Bugs found while merging

- **Every row-change edit threw in the app** after the lead routed row changes through the claims
  gate: the gate called the engine's `submitEdit` detached from the engine. The first merged
  two-window run caught it ("Couldn't move the marchers"); fixed with a unit test. The claims run
  had passed anyway because its drag check accepted zero moved performers; it now fails then.
- **A watcher's edit would have run locally** before the referee refused it, because row changes
  skip the write policy. Watchers now stay on the policy path, which refuses before anything runs.
- **Row-change edits skipped the claim prompt and the count pause**; they now pass through the
  same gate as commands and replaces.

## What this changes in ADR 0026 (proposed, not yet written into the ADR)

- §4/§5/§9: a new `changes` entry kind under the replace rule's compare-and-swap; the loser
  rewinds, re-runs and resends; whole-show replace becomes the fallback, not the path for edits.
- §6: undo and redo travel as row changes on a capturing host.
- §8: in a row-changes session the checksum leaves undo history out (each client's history is now
  its own). Two builds that differ here disagree at seq 0; there is no version check for it.
- §10: presence gains optional `claim` and `busy`.
- §4/§12: joins carry a `role` (`edit` or `watch`); a new `comment` message family the referee
  stores outside the log.
- §13 (command determinism) matters only for palette and agent commands now.

## Review findings

Both reviews are in [research/council-3/](research/council-3/) (`review-fable.md`,
`review-opus.md`). Both independently found the detached `submitEdit` call (already fixed) and
watchers claiming. Fixed after the reviews:

- **Applied row changes deleted rows the sender kept** (Fable, blocker, reproduced). Deleting a
  count carries its cues and camera cuts to the next count, then deletes it; deleting a page moves
  its tag appearances first. The receiver applied with foreign keys on, so the cascade removed
  the moved rows and their own update was skipped as "already gone". Foreign keys are now off
  while changes apply, as for the app's undo; the foreign-key check still runs at the end
  (`showChangesCascade.test.ts` fails without the fix).
- **Watchers' selections were claims**: an editor got "Dana is editing these performers" from a
  watcher reading coordinates. Watchers never claim now, and others' watcher claims are ignored.
- **Someone else's whole-show replace didn't count as a count change**, so a lost edit could be
  re-run silently on counts that had moved. It now counts.
- **Blocked steps traveled**: with row changes the gate skipped the write policy, so steps that
  write show files outside their step (uniform packs, drill import) sent the step without the
  files. The gate always asks the policy now; its "block" rows stay blocked.
- **The count pause let a stale edit through**: an edit that waited out someone's count change
  then ran on the new counts. An edit composed before the counts moved is now turned back,
  whichever way it travels. It compares the counts before and after the wait in the sender's own
  show, so if the pause ends before the count change has arrived there, the edit still goes
  (and a command is then caught by its fingerprint, a row change is not).

Open, from the reviews (not fixed):

- A palette command queued behind an edit that lost a race comes back `out_of_order` and is lost;
  only gate edits carry a re-run. An oversize edit (sent as a replace) has no re-run either.
- The counts check works per table: editing a page's notes writes `pages`, so another person's lost
  edit is turned back with "Counts changed…" when no count changed.
- The caller of a re-run edit keeps the first run's result (ids from the run that was taken back),
  and the step's callbacks (`onStep`, commit callbacks) run twice, so a second toast.
- While a lost edit settles, other edits are refused ("busy"), not held. The race covers the whole
  session, so people on different sections can still collide; each collision costs a re-run.
- An undo sent as row changes that loses a race is dropped as "rejected". An edit with no net
  change leaves an undo group the engine doesn't know, so Undo stays grey until the next edit.
- Apply refuses while a renderer read holds a transaction open outside the history lock
  (`followTool.ts`, `pageFlags.ts`); that becomes a reload, and a second one ends the session.
- A timing edit's caller waits 0.8–5 s before it returns.
- Comment anchors store an absolute beat; after counts are inserted earlier, "count N" and the
  jump land on the wrong count (the page is still right). Page ids are reused, so a comment on a
  deleted last page pins to the next new page.
- Nothing caps the total size of comments in the welcome message; many drawings could pass the
  1 MiB message limit or the Durable Object's 2 MB row limit and stop anyone joining.
- Three guards cover count changes (the pause, the command fingerprint, the engine's table
  check). Fable's advice: one rule, "any edit composed before a count change is turned back,
  however it travels", and tests for delete counts and delete page with cues and tags.

## What the next pass should do first

1. Run a lost race in the real app (two people drag at once, a count insert racing a drag) and
   rewrite e2e step 8 for row changes.
2. Hold edits instead of refusing them while a lost edit settles; give queued commands a re-run.
3. Narrow the counts check to the columns that hold counts.
4. Verdict step 3: a per-key settings patch, and lift the session blocks on settings, cameras and
   flags. Then music and models through the upload route.
5. Comments: anchor by page id and count within the page; cap the welcome size; decide whether
   comments belong in the show file.
6. Measure the loss rate with four clients, with and without claims.
