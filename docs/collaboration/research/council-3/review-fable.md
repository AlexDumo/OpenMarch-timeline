# Council 3 review (Fable): `06545b4d5..8ac31ce21`

Read-only. No vitest run. One scratch check outside the repo: `review-fable-scratch/exp.mjs` and
`exp3.mjs` run the repo's own `applyShowChanges` on copies of the fixture show (finding 1).
Paths are under `apps/desktop/`.

## Findings, most severe first

**1. Blocker. Applied changes delete rows the sender kept.** Confidence: high (reproduced).
`electron/database/showChanges.ts:189-262` applies one table at a time with foreign keys on, so
`ON DELETE CASCADE` fires on the receiver. Several edits move a child row first and then delete
its parent: deleting counts carries cues, prop outline changes and camera cuts to the next beat
(`src/db-functions/beat.ts:538-549`), and deleting a page moves its tag appearances
(`src/db-functions/pageFlags.ts:325-330`). The receiver applies `beats` or `pages` first, the
cascade removes the children, and their own update is then skipped as "already gone". Apply
reports success and every end check passes. In the scratch run, A kept its cue and camera cut on
beat 95 and B had neither. The next reload replays the same changes on the sender, so the rows
are then lost for everyone. The comment at line 61 ("parents before their children") is also
untrue for this schema.
Fix: turn `PRAGMA foreign_keys` off around the apply, as the app's undo does, and keep
`foreign_key_check`. The sender's own cascade deletes are in its changes (checked), and with keys
off the scratch run matched.

**2. Blocker at 8ac31ce21, already fixed uncommitted.** Confidence: high.
`src/collab/claims/editGate.ts:195` takes `engine.submitEdit` off the engine, so every edit that
isn't a command throws (`merged/short/app-a.log`: "Cannot read properties of undefined (reading
'capturing')"). The working tree has the fix and a test. Commit both.

**3. Should-fix. The count-change pause lets a stale edit through.** Confidence: medium-high.
`editGate.ts:194-207`: a drag made on the old counts waits in `whenClear()`, then runs on the
new counts with a new base, so the engine's counts guard (`engine.ts:1054`) never sees it.
Without the pause that drag would have been turned back with the toast. Commands carry a
fingerprint; row-change edits carry none. Fix: read the fingerprint before and after the wait and
turn the edit back if it differs. (Related to claims' open item, but it now covers every drag.)

**4. Should-fix. A whole-show replace doesn't count as "counts changed".** Confidence: high from
reading. `countsChangedAt` is set only in `noteTables` (`engine.ts:977`), never in `runReplace`
(1086) or `loadSnapshot` (1424). A count insert too big for one message goes as a replace
(484-491). Someone's drag that lost to it is then run again on the new counts, with no toast.
Fix: set it to the entry's seq on any replace or snapshot from someone else.

**5. Should-fix. A watcher's selection is a claim.** Confidence: high.
`presence/localPresence.ts:109` publishes it and `claims/claims.ts:137-155` doesn't skip
watchers. A watcher who presses Select all makes every editor's next drag stop at "Dana is
editing these performers." Skip `role: "watch"` on both sides.

**6. Should-fix. Blocked steps now travel.** Confidence: medium.
`src/db-functions/history.ts:1562` skips the policy when `submitEdit` exists.
`session/writePolicy.ts:284-321` blocked `setUniformPack`, `setUniformItems` and `importDrill`
because they write show assets outside their step. The step now travels and the assets don't.
Keep the "block" rows.

**7. Minor. A command made right after a row-change edit that loses is dropped.**
`engine.ts:1286-1292`: it comes back `out_of_order`, has no re-run, and shows the generic toast.

**8. Minor. An oversize edit has no re-run** (`engine.ts:484-491`), and as a replace it needs
`baseSeq === head`, so it is refused whenever an own edit is still unconfirmed.

**9. Minor. Comments drift.** `comments/commentPlace.ts:26-29` and `CommentsButtons.tsx:122`
use an absolute beat, so after counts are inserted earlier a comment shows the wrong count and
jumps to the wrong place. Page ids are reused, so a comment on a deleted last page pins to the
next new page.

**10. Minor. Apply refuses when the connection is mid-transaction** (`showChanges.ts:193`). Some
renderer reads open a transaction outside the history lock (`pathways/followTool.ts:108`,
`db-functions/pageFlags.ts:627`). A remote edit landing then is "failed": full reload, and a
second failure ends the session (`engine.ts:1118`). Confidence: medium.

**11. Minor. A re-run calls the step's callbacks twice** (`history.ts:1566-1574`): `onStep`,
`onUndoToken` and commit callbacks, so a second toast. An aborted signal refuses the re-run.

**12. Minor. An edit with no net change (a drop in place) leaves an undo group the engine
doesn't know** (`engine.ts:475`). Undo stays greyed out until the next own edit.

## Checked, nothing found

- **Watcher editing.** The referee refuses before numbering, and the watcher's gate keeps the
  policy path. Snapshot uploads from watchers are allowed by design.
- **Referee.** Changes, anchors and presence stay opaque and its log carries only kinds. Comment
  text is stored there in plain form, by design.
- **Collaboration off.** The gate is null and the comment and claim UI render nothing. The one
  always-on change is `WatchGuard`'s `display: contents` wrapper (`src/App.tsx:464, 515`).

## Does it hang together?

Yes for the owner's case, once 1 and 2 are fixed. Two or three people on different performer
groups will rarely lose a race, and the rewind and re-run path is careful: it falls back to a
reload whenever it is unsure. The weak part is count changes: three separate guards (the pause,
the command fingerprint, the engine's table check) with gaps between them (3, 4). One rule would
be safer: any edit composed before a count change is turned back, however it travels. Deletes are
untested in the changes harness; add delete counts and delete page with cues and tags before
trusting it. Claims and comments sit beside the engine and can't corrupt a show.
