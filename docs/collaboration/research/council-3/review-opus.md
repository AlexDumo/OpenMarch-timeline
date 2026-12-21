# Council 3 review (Opus): `06545b4d5..8ac31ce21`

I read the diff and the track notes, and ran nothing. Problems the notes already list are not repeated here.

## Findings (most severe first)

**1. Blocker at 8ac31ce21 (high confidence; already being fixed).** `claims/editGate.ts:195` takes `engine.submitEdit` off the engine and calls it on its own. `CollabEngine.submitEdit` reads `this`, so every row-change edit by an editor throws a TypeError: every drag, nudge and Inspector edit fails. No harness test runs the gate on a capturing engine. The uncommitted lambda in the working tree, with the new `editGate.test.ts`, fixes it. Keep the test.

**2. Should-fix: watchers publish claims (high confidence).** `presence/localPresence.ts:109` turns any selection into a claim, and `claims/claims.ts:148` doesn't skip watchers. Example: Dana, watching, clicks a Trumpet to read its coordinates (or presses Select all). Alex then sees "Dana has Trumpet" and is asked "Dana is editing these performers" before his next drag. Dana's own refused edits also show the claim prompt before "You're watching". Fix: don't publish a claim while watching, and skip watchers in `othersClaims`.

**3. Should-fix: a command after a lost row-change edit is dropped (high confidence).** `engine.ts:1286` runs a lost edit again only if it has a re-run, and commands have none. Example: Alex drags, then presses Align in the palette within one round trip. Sam's edit lands first, so the drag runs again, but Align comes back `out_of_order`, gets a "rejected" toast, and is lost.

**4. Should-fix: the counts check misses real count changes and catches false ones (high confidence).** `noteTables` (`engine.ts:977`) never runs for someone else's whole-show replace (`engine.ts:948`, and the replace branch of `applyNext`). Over-size edits, imports and the second-mismatch replace all travel as replaces. So a lost edit runs again silently on counts that moved. The check also works per table (`engine.ts:137`): editing a page's notes writes `pages`, and the other person's lost edit is turned back with "Counts changed…" when no count changed.

**5. Should-fix: the caller keeps the result of the run that was taken back (medium confidence; no concrete caller found yet).** `history.ts:1573` (`result ??=`) returns the first run's result. A lost edit is undone and run again with new ids (77/78 became 79/80 in the changesets test). Any caller that selects or reuses the returned ids then points at the winner's rows, and the next edit lands on someone else's work.

**6. Should-fix: edits are refused, not held, after a lost race (medium confidence).** `blockedReason` returns `settling` (`engine.ts:1674`) or `rerunning` until the lost edit settles. The compare-and-swap check covers the whole session, not each performer, so this happens even on different sections. Example: Alex holds an arrow key nudging the winds while Sam drags the guard. After each of Sam's entries, some nudges are refused with "busy" toasts and lost.

**7. Minor: an undo that loses a race (medium confidence).** An undo sent as row changes doesn't count as `history_in_flight`, so the person keeps editing behind it. If it loses, it is dropped with a "rejected" toast, and the later edits run again without it.

**8. Minor: timing edits block their caller for 0.8–5 s (medium confidence).** At `editGate.ts:152`, `asTiming` waits for the edit to land before it returns. UI that awaits "Create page at playhead" or a tempo edit looks stuck meanwhile.

**9. Minor: comment pins move when counts change (medium confidence).** Anchors store an absolute beat (`comments/commentsStore.ts:16`). After counts are inserted earlier in the show, "count N" and the jump (`CommentsButtons.tsx:123`) land on the wrong count. The notes claim pins "stay correct", which is only true of the page.

**10. Minor: comments have no overall size cap (low–medium confidence).** Each op broadcasts the whole comment, and `welcome` carries all comments (`referee.ts:852`). Long threads or many drawings can pass the 1 MiB message limit, or the Durable Object's 2 MB row limit, and then nobody can join or rejoin.

**Checked, no findings:**

- The referee's compare-and-swap.
- Watchers: refused by the referee before numbering, and kept on the policy path by the client.
- Apply: triggers that fire again on the receiver write only tables that aren't shared, and SQLite retries deferred unique-constraint conflicts.
- Rewind: a failed rewind falls back to a reload.
- The referee gets no new show data; the log already holds whole shows.
- With collaboration off, every new path is gated or session-only. The `display: contents` wrapper in `WatchGuard` changes no layout.

## Fit for the owner's use case

Mostly yes. For 2–3 people split by performer group, with counts that rarely change, the core holds up: row changes, compare-and-swap, and undo-based rewind with the loser's edit run again. Claims and the pause are only courtesy on top, and correctness doesn't depend on them. The weak point is that a race covers the whole session, so people on different sections still collide. Each collision can drop an edit or point the next one at the wrong rows (3, 5, 6). Fix 1 and 2, and run the e2e lost-race step in the real app before the owner tries it.
