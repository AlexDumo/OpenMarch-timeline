# Council 3, track `changesets`: row changes on the wire, the loser re-runs

Branch `collab/changesets`, worktree `/mnt/ssd/worktrees/t3/OpenMarch/t3-1725872e-2e100995535a47e2`,
made from `feat/cloud-collaboration-prototype` at 06545b4d5. Nothing pushed, no PR.

Head commit `243bb4912` (two commits on top of the base: `90c237e53`, `243bb4912`).

Council-2 verdict steps 1 and 2 are built and tested headless, and the plain path (one person
drags, the other sees it) is confirmed in two real app windows. The lost-race path (rewind,
re-run, the counts toast) is **only tested headless**, not in the app. Step 3 (per-key settings
patch, lifting the blocks on settings, cameras and flags) is **not started**.

## What I built

### 1. Row changes instead of whole shows

- **Driver.** The app's show is a `node:sqlite` `DatabaseSync` in the main process
  (`electron/database/sqlProxy.ts`, `database.services.ts`). It exposes SQLite's session
  extension: `createSession`, `session.changeset()`, `applyChangeset`. No new dependency.
- **`electron/database/showChanges.ts`** (new, no Electron imports, used by main and by the
  headless harness):
  - `startShowCapture(db)` opens one session per shared table and remembers `sqlite_sequence`.
    `end()` returns `[table, base64 changeset][]`, the id counters the edit moved, and the same
    counters as they were before (to take the edit back).
  - Shared tables are exactly what the session checksum hashes. Not shared: `history_undo`,
    `history_redo`, `history_stats`, `timeline_change_log`, `__drizzle_migrations`,
    `performer_figures`, `workspace_settings`, `view3d_cameras`.
  - `applyShowChanges(db, changes)` applies in one `BEGIN IMMEDIATE` transaction. It first tries
    with every trigger on (enough for a drag). If that is refused it retries with the triggers
    that `RAISE` dropped inside the transaction, then requires the three end-of-edit views
    (`timeline_commit_violations`, `timeline_held_violations`, `timeline_route_violations`) and
    `PRAGMA foreign_key_check` to be empty, and puts the triggers back. A failure rolls
    everything back, triggers included.
  - Conflicts are settled the sender's way (the show is the one the changes were made on):
    a row already gone is skipped, differing old values are replaced. A constraint conflict aborts.
- **Wire.** New entry kind in `packages/collab/src/protocol.ts`:
  `{ kind: "changes", label, changes: [table, base64][], sequences: [table, seq][], history? }`.
  The referee validates its shape only and never reads it.
- **Referee rule** (`referee.ts`): a `changes` entry is accepted only if no _other_ client's entry
  came after its `baseSeq`; otherwise `stale_base`. The sender's own earlier entries don't count,
  so a person can make several edits in a row without waiting for each round trip.
- **Write gate** (`db-functions/history.ts`): `SessionWriteGate.submitEdit(write, funcName)`. When
  the gate has it, _every_ `transactionWithHistory` edit goes through it, whatever the 109-row
  write policy says. The closure is kept so it can be run again.
- **Engine** (`engine.ts`): `submitEdit` runs the write under the session lock between
  `host.captureStart()` and `host.captureEnd()`, and submits the changes. A change too big for one
  message (1 MiB) falls back to the existing whole-show replace. `submitReplace` and the replace
  path are untouched.
- **Receivers** call `host.applyChanges`. In the app (`session/appHost.ts`) main applies the rows
  in one synchronous IPC call; the renderer then drains the change log the rows' triggers filled
  and hands the batch to the timeline listeners (`runSessionRowChanges` in `history.ts`), then
  invalidates queries. No `loadShow`, no file swap.
- **App wiring:** four IPC channels (`collab:changes:*`) in `collabMain.ts`, preload, `appHost.ts`,
  `sessionRuntime.ts`. `database.services.ts` gained `sessionShowConnection()`.

### 2. The loser re-runs

When someone else's entry arrives while this client has its own edits in its show:

1. **Rewind.** Each own edit is taken back, newest first, with the app's own undo
   (`runHistoryIfTop`), and its id counters are restored. This replaces the full reload
   (load the snapshot, replay the log) on the live path; the reload stays as the fallback.
2. **Apply the winner.**
3. The referee's `stale_base` (and `out_of_order` for anything sent after it) puts the edit on a
   re-run queue. Once every earlier submit is answered and the client is at the head, each
   queued edit's function **runs again through the write gate** on the new show and is sent as
   a new entry. New ids are handed out again by the app's normal code.
4. **Counts changed.** If any entry from someone else after the edit's base touched `beats`,
   `measures`, `pages` or `tempo_settings`, the edit is not run again. It stays taken back and
   the engine raises `{ kind: "redo_needed", because: "counts_changed" }`, which the app shows
   as the toast **"Counts changed while you were editing. Do it again."**
   (`collab.notice.countsChanged`, English only; other languages are for the translation agent).
5. A re-run the app itself refuses (its page is gone) raises the existing `refused` notice.

### Kept

- The referee knows nothing about show contents.
- Command replay still works: `submitCommand` still sends `command` entries and every client runs
  them. A test mixes one into a row-changes session and the checksums still match.
- Whole-show replace is still there for oversize changes and for hosts without capture.
- The old harness tests run unchanged: the headless host only captures with `rowChanges: true`.

## Decisions I made, and why

- **Checksum leaves undo/redo history out in a row-changes session.** Each client's history is now
  its own (the sender has its edit's undo rows, receivers have the applied rows), so the two
  history lines of the §8 checksum can't match. `checksum(reader, { history: false })`. The app
  uses that for Make Collaborative and for the host whenever the preload has the capture calls.
  **This changes ADR 0026 §8** and the ADR is not updated yet.
- **Undo and redo travel as changes.** With different stacks the old `undo`/`redo` entries
  (which name a group number) can't be replayed elsewhere. On a capturing host the engine runs
  the undo locally under capture and sends what it changed. Same offer rule as today: your own
  newest step, only if nobody edited since. An undo that loses a race is taken back and reported
  as rejected; it is not re-run.
- **Other people's applied changes land in my undo history as their own group.** The history
  triggers stay on during apply (dropping about 100 more triggers per apply looked too costly).
  The engine never offers that group to Undo. The app's history-steps record doesn't know those
  groups; I did not check the Edit menu's labels in a session.
- **Rewind uses the app's undo, not an inverted changeset.** `node:sqlite` doesn't expose
  `sqlite3changeset_invert`. Undo is exact for every table with history triggers, which is every
  table an edit through `transactionWithHistory` writes. `sqlite_sequence` isn't covered by undo,
  so it is captured and restored separately.
- **`sqlite_sequence` travels with each entry** (only the rows the edit moved). The checksum
  hashes it, and two clients must hand out the same next id for replayed commands.
- **The write policy is bypassed, not deleted**, when the gate has `submitEdit`. Imports and
  other formerly blocked `transactionWithHistory` writes now travel (as a replace if huge). The
  policy file and its tests are untouched and still decide on a host without capture.
- **Own commands are also captured** (only for their id counters) so a pending command can be
  rewound instead of reloading. Others' commands are captured while they run to learn whether
  they changed the counts.

## Measurements (headless harness, in-memory referee, one process)

From `changesets.test.ts`, on the `marchersAndPages` fixture (76 performers, 6 pages), on a
machine at load 70–80 with the other three builders:

| What                                                              | Result                                          |
| ----------------------------------------------------------------- | ----------------------------------------------- |
| Changeset for a drag of 4 performers                              | **199 bytes** (about 270 as base64 on the wire) |
| Drop on A until the drag is in B's show, the edit itself included | **median 19.8 ms, max 24.8 ms** (20 drags)      |
| B applying the changes (apply + change-log drain)                 | **median 3.0 ms**                               |
| Rewind of one drag (undo + counters)                              | **7 ms**                                        |
| Reloads in every row-changes scenario                             | **0**                                           |

In the real app (two Electron windows, in-memory referee, one drag of 16 performers): the
changeset was **867 bytes**, and the other window showed it **475 ms** after the drop. That
number comes from the script polling the other window's positions, so it is an upper bound on a
single sample, not a latency measurement.

Not measured: a proper in-app latency (IPC per statement, query refetches), and the loss rate
with four people (the verdict's "cheap experiment").

## Tests run

All with Node 24.22.1.

- `apps/desktop`: `npx vitest run src/collab/__test__/changesets.test.ts` → **5 passed**:
  1. two drags on different pages at the same moment: both kept, both sent as `changes`, B lost
     once, rewound once, re-ran once, 0 reloads, no notices;
  2. the same performer: the later (re-run) drag wins on both, compared against a solo run;
  3. both add marchers: ids 77, 78 (Trumpet) and 79, 80 (Flute), no clash, same on both;
  4. a count insert (`insertCounts`, the app's own function) racing a drag: the drag is turned
     back with `redo_needed / counts_changed`, page 5 starts four counts later, the performer is
     where it was; done again it lands;
  5. 20 drags for timing; undo and redo travel; past the checkpoint at seq 50 with one replayed
     command in the mix, no `checksum_mismatch` at the referee; 0 reloads.
     Every scenario ends with `assertConverged` (same checksum, same hashed lines, same rows read a
     second way, same resolved positions bit for bit). Client B reads unordered rows backwards.
- `apps/desktop`: `npx vitest run src/collab electron/main/collab src/db-functions/__test__/history`
  → 209 passed, 1 failed, 1 skipped. The failure was `fuzz.test.ts` ("clients didn't settle"),
  in the old replay mode, while `tsc` and `eslint` ran beside it. Run alone it **passed (2/2)**.
  I take it as load, not proven otherwise. **Run again on the head commit `243bb4912`** with the
  machine quieter (load about 10): **22 files, 210 passed, 1 skipped, 0 failed**, fuzz included.
  The skipped one is the wrangler test, which needs `COLLAB_WRANGLER=1` (run separately, below).
- `packages/collab`: `npx vitest run src/__test__/referee.test.ts src/__test__/node-server.test.ts
src/__test__/durable-object-store.test.ts` → **15 passed**, including a new referee test for the
  compare-and-swap rule (own entries in a row accepted, another's refused `stale_base`, the next
  `out_of_order`, accepted again on the head, malformed payloads).
- `npx tsc --noEmit -p apps/desktop` → clean. `eslint` on the changed desktop files → 0 errors
  (2 warnings that were there before).
- Durable Object: `COLLAB_WRANGLER=1 npx vitest run src/collab/__test__/wrangler.test.ts` in
  `apps/desktop` → **1 passed**. The old part reports "wrangler dev: head 10, notices
  {"reloaded:reordered":2}"; the part I appended (two drags at once, row changes, on the Durable
  Object referee under `wrangler dev`) reports "head 2, lost 1, run again 1, reloads 0".
  `packages/collab`: `npx vitest run` (all four files, the wrangler one included) → **16 passed**.

## Two real app windows (e2e)

`apps/desktop/e2e/collab/two-instances.mjs`, `STEPS=short` (steps 1 to 5), in the GPU Docker
image, in-memory referee, fixture show `/mnt/ssd/collab-research/e2e/in-memory/input.dots`
(76 performers, 6 pages). Output: `/mnt/ssd/collab-research/council-3/changesets/e2e-rows/`.

Result: **6 ok, 0 failed** (`results.json`, log in `e2e-rows.log`).

- Step 4a, Align vertically from the palette: went as a `command` entry, as before.
- Step 4b, Alex drags 16 performers: went as one `changes` entry (867 bytes). Sam's window showed
  all 16 moved, 76 performers at the same positions on both, same checksum, `reloads: 0` on both.
- Step 5, Sam's Create page at playhead: also went as a `changes` entry; Alex saw page 7.
- Referee log: 2 `changes`, 1 `command`, no `replace`, no `checksum_mismatch`.

Screenshots: `01-settings-a.png` … `09-align-seen-in-b.png`, **`10-drag-seen-in-b.png`** (the
drag in both windows), `11-page-added-seen-in-a.png`; video `screen.mp4`,
`screen-captioned.mp4`.

What this run does **not** show: two people editing at once in the app. Steps 6 to 9 of the
script were not run. Step 8 ("both drag at once") still expects the old behaviour (one side
reloads) and I did not update it. So rewind, re-run and the "Counts changed…" toast have never
run in the real app.

Two earlier runs were thrown away (folders deleted):

1. Blank default show: steps 4a, 4b and 5 failed because that show has no pages. My mistake in
   how I started the script, not a product failure.
2. A run on a bundle built while a failing pre-commit hook (lint-staged) was putting the working
   tree back: the bundle mixed old and new files, so the drag went as a whole-show replace and
   the referee reported a `checksum_mismatch` at seq 0 (one side hashing history, the other
   not). Rebuilt from the committed tree, both went away. Worth knowing: **the lint-staged hook
   rewrites the working tree for a moment; don't build while committing.**

## Open problems

- **Step 3 not done.** Settings, cameras and flags are still blocked in a session
  (`sessionGuard.ts`); no per-key patch.
- **The in-app path is only half checked.** The two-window run (above) covers capture, send,
  apply and refresh through `collabMain.ts`, the preload and `appHost.ts`. It does not cover a
  lost race in the app: rewind through the renderer's undo, the re-run, the toast. Headless
  tests never touch those three files. The e2e script's step 8 needs rewriting for the new
  behaviour.
- **A checksum mismatch between an old and a new build.** A client without the capture calls
  hashes history; one with them doesn't. Two builds in one session disagree at seq 0. Fine for a
  prototype where everyone runs the same build; the protocol has no version check for it.
- **Re-running UI closures.** The re-run calls the same `func(tx)` closure the UI built. Whatever
  it read _before_ entering `transactionWithHistory` (positions, ids on screen) is from the old
  show. Proven here for `placePerformers` and `addMarchers` run as a person; not for every UI
  function. The verdict flagged the same gap.
- **Human commands still replay.** In the app a palette command goes to `submitCommand` and
  travels as a `command` entry, so the beat-count replay bug from the verdict still applies to
  those. Only edits through the write gate (drags, nudges, property panels) travel as changes.
  Moving commands over is verdict step 5.
- **After a full reload a client loses its own earlier undo steps** (the reload replays applied
  changes, which carry no group of mine). The rewind path keeps them.
- **`audio_files.selected` and `.path`** are per-person columns in a shared table; a change to
  that table would carry them. Not handled.
- **Tables without a primary key are not captured** by SQLite sessions. I did not audit the
  schema for one; the checksum would catch a miss as a mismatch.
- **A conflict that replaces an existing row** (`CONFLICT` → replace) deletes that row first,
  which would cascade to its children. Should not happen under compare-and-swap; untested.
- **`PRAGMA foreign_key_check` on every apply** scans the whole show. 3 ms on 76 performers; not
  measured on a large show.
- **Docs.** ADR 0026 and `first-pass-findings.md` are not updated; the user guide has nothing on
  this (the feature is behind Settings > Experimental).
- Pre-commit hooks were slow or killed under load a few times; every commit on the branch did
  pass them (none skipped).
