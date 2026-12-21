# Council 3 · claims track: soft performer claims and the count-change pause

Branch `collab/claims`, worktree
`/mnt/ssd/worktrees/t3/OpenMarch/t3-08e53af1-caa61aea553d8404`, on top of
`feat/cloud-collaboration-prototype` at 06545b4d5.

## What I built

### 1. Soft performer claims

- **On the wire.** Presence gets an optional `claim: { ids, count }` (same shape and caps as
  `selection`). The referee is untouched: presence stays opaque to it. `parsePresence` validates it
  like the selection and drops an empty one.
- **Lifetime** (`collab/claims/claims.ts`, `createClaimTracker`). The claim is the selection while it
  is held, plus the performers of the person's last edit for 10 s after it (`CLAIM_AFTER_EDIT_MS`); a
  new edit restarts the 10 s. A hidden window (activity `away`) keeps only the recent-edit part, so a
  selection left behind in a background window doesn't warn people forever. A timer re-publishes
  presence when the edit part lapses.
- **What an edit touched.** The gate notes the selection at the moment of an edit that went in
  (`noteEdit`). That's an approximation: the edit's real targets aren't known at the gate. For
  drags, nudges and inspector edits the selection is what was edited.
- **Labels** (`summarizeClaim` + `claimLabel`). Each claimed performer's section comes from the
  `marchers.section` column (the receiver reads its own copy of the show; only ids travel). When every
  claimed performer is in a section claimed whole: "Sam has Trumpet" (several: "Sam has Brass and
  Color Guard"). Otherwise "Sam · 4 performers". If the ids overflowed presence (more than 300) or an
  id is unknown, it falls back to the count.
- **On the field** (`FieldPresence.tsx`). The existing halo now draws the claim (selection ∪ recent
  edit) when there is one, so the ring stays up for 10 s after Sam's edit even after Sam deselects.
  A small pill in Sam's colour sits above the topmost claimed performer, positioned by the same
  draw loop as the halos (no React per frame).
- **The prompt** (`ClaimPrompt.tsx`, an `AlertDialog` from `@openmarch/ui`): "Sam is editing these
  performers." with Cancel and Edit anyway. Esc and the close button cancel. Plain buttons, so tap
  reaches the same actions (tablet parity).
- **Where it asks** (`editGate.ts`, `readOnlyFieldEditor.ts`):
  - **Drag start.** `ReadOnlyFieldEditor.startDrag` (the app's field editor) cancels a move, scale
    or rotate gesture of claimed performers before it starts and opens the prompt. After Edit anyway
    the next drag goes through. I chose this over pausing the drag mid-gesture: a pointer handler
    can't await a dialog, and a drag that snaps back after the dialog is worse.
  - **Every other write.** The edit gate wraps the engine's `submitCommand` and `submitReplace`,
    which is where `history.ts`'s session write gate and the command router already send every
    session edit. So nudges, inspector edits and palette commands ask too. Timing edits never ask.
- **Edit anyway is remembered per claimer** (`claimKey` = their clientId) until their claim lapses
  (`pruneAcknowledged`). I keyed it by person, not by the exact ids, so Sam adding one performer to
  the selection doesn't ask you again.
- **Cancel.** A cancelled drag never starts. A cancelled non-drag write is refused with blocked reason
  `claim_cancelled`. For commands, `sessionRefusal` turns that into an empty refusal. For replaces,
  `history.ts` throws `NotInSessionError(funcName, "claim_cancelled")`, which the caller sees like
  any refused session write (see open problems).

### 2. The count-change pause

- **Which edits count** (`collab/claims/timing.ts`). History step names for counts, tempo, meter,
  the beat editor, audio offset and page lengths (`tempo*`, `*Beats`, `*Measures`,
  `replaceAllBeatObjects`, `audioOffset`, page flags, `splitPage`, `createPages`, `appendPage*`, …),
  and the commands `setTempo`, `setTimeSignature`, `addPages`, `deletePages` and `splitPage`. For a
  replace, the gate learns the step name from the write policy callback, which `history.ts` calls
  just before `submitReplace` (`noteGateWrite`).
- **The signal** travels in presence, as optional `busy: { what: "timing" }`, not as a new referee
  message. The brief allowed "referee (or presence)". Presence needs no protocol or referee change,
  so it merges cleanly with the other tracks, and it disappears by itself if the sender drops.
  The sender says busy from before its timing edit runs until its entry is ordered (`pending === 0`),
  but for at least `PAUSE_MIN_MS` = 800 ms so the dim doesn't flash, and never past
  `PAUSE_MAX_MS` = 5 s.
- **Receivers** (`createBusyWatch`, `watchBusy`): anyone else saying busy dims the field with
  "Sam is changing counts…" (`collab-timing-busy`). A sender whose busy lasts longer than 5 s is
  ignored, so a stuck or crashed client can't freeze the others.
- **Holding edits.** The gate's `whenClear()` holds every new submit (command or replace) while
  someone else is busy. It resolves when they stop or after 5 s at most. A held edit is not run
  locally, not sent, and not shown.
- **Turning back edits that were in flight**, with today's command and replace paths:
  - _Commands_ now carry `context.timing`, a fingerprint of the counts they were made against:
    FNV-1a over beat ids and positions in position order, page start beats and
    `utility.last_page_counts`. Tempo (durations) is left out on purpose, because a move at count 9 is
    still at count 9 after a tempo change. `sessionShowOps.runCommand` compares it with the show's
    fingerprint now. On a mismatch it returns `noop` with reason `timing_changed` _before_ the command
    runs. Every client computes the same fingerprint from the same state, so the turn-back happens
    the same way everywhere and the clients converge. The sender's engine already emits a `refused`
    notice for its own command that became a no-op; `noticeText` turns `timing_changed` into "Your
    move was turned back. Do it again."
  - _Replaces_ in flight are already refused by the referee (`stale_base`). The runtime re-words that
    toast to the same "turned back" text when someone was busy in the last 3 s.
  - This is deliberately the minimal version of what the changesets track will replace. It turns
    back rather than re-runs, and it is all one guard in `hostCommands.ts` plus a field in context.
    Commands without `context.timing` (older senders, the existing harness tests) are unaffected.

## Files

New: `apps/desktop/src/collab/claims/{claims.ts,timing.ts,editGate.ts,claimsStore.ts,ClaimPrompt.tsx}`,
`claims/__test__/claims.test.ts`, `collab/__test__/timingPause.test.ts`.
Touched (additive): `collab/presence.ts` (two optional fields), `presence/localPresence.ts` and
`presence/usePresenceHost.ts` (publish them), `presence/FieldPresence.tsx` (claim ring, label, dim),
`engine/hostCommands.ts` (the fingerprint guard), `session/sessionRuntime.ts` (the gate wraps the
engine, policy notes the step name, notice re-wording), `session/notices.ts` (one case),
`ui/CollabRoot.tsx` (mounts the prompt), `field/editor/readOnlyFieldEditor.ts` (drag-start check),
`i18n/en.json` + `i18n-meta/context.json` (`collab.claims.*`, English only),
`e2e/collab/two-instances.mjs` (`STEPS=claims`).

## Tests run

- `npx vitest run src/collab/claims src/collab/__test__/timingPause.test.ts`: 2 files, 12 tests
  passed.
  - Claim lifetime: selection held, 10 s after the last edit then lapses, a new edit restarts it,
    selection ∪ edit, an away window keeps only the edit.
  - Labels: one whole section, two whole sections, a partly claimed section, overflow and unknown
    ids fall back to a count.
  - Others' claims parsed from presence, skipping me, the disconnected and junk.
  - Harness _pause 1_: A's `addPages` and B's `movePerformers` (made through B's gate on the old
    counts) are applied at the same moment, and A's is ordered first. B's move becomes a no-op on
    both clients, B gets `refused:timing_changed`, B has nothing to undo, and the clients converge
    (checksum, tables, history and positions).
  - Harness _pause 2_: A starts `setTimeSignature` through its gate, and B sees A busy through real
    presence over the referee. B's move is held for 400 ms with nothing run or sent. After A's entry
    lands and busy clears, B's move runs on the new counts, is ordered after A's and applied (no
    refusal), and the clients converge.
- Regression: `npx vitest run src/collab/presence src/collab/session src/collab/engine
src/collab/__test__/scenarios.test.ts src/collab/__test__/convergence.test.ts`: 14 files,
  124 tests passed.
- `npx tsc --noEmit -p tsconfig.json` (desktop): clean. `eslint` on the changed files: clean (two
  `max-lines-per-function` disables added). Prettier, cspell and `check:i18n` ran in the pre-commit
  hook.

## Screenshots (two instances, real referee, GPU)

`STEPS=claims DOTS=/mnt/ssd/collab-research/e2e/in-memory/input.dots apps/desktop/e2e/collab/run.sh
<out> memory --no-build`: 6/6 steps ok (settings, make, join, C1–C3). Alex is on the left and Sam
on the right.

- `claim-ring-label.png`: Sam selected every Trumpet. In Alex's window they have rings in Sam's
  yellow and the label "Sam has Trumpet" (`rings: 24`).
- `claim-edit-anyway-prompt.png`: Alex starts dragging a Trumpet. The drag doesn't start, and
  "Sam is editing these performers." appears with Cancel and Edit anyway. Sam's window already shows
  "Alex has Trumpet", because Alex's selection is a claim too.
- `claim-after-edit-anyway.png`: after Edit anyway, Alex's next drag goes through and Sam's window
  shows all 24 moved. The checksums match (seq 1).
- `timing-busy-overlay.png`: Sam presses F (Create page at playhead, a page-length edit). Alex's
  field dims with "Sam is changing counts…" until it lands, and the checksums match (seq 2).
- `e2e-run/`: the full run (numbered PNGs, `screen.mp4`, `screen-captioned.mp4`, `results.json`,
  logs).

The first attempt failed at the join step. Sam's GPU process kept exiting (`abnormal-exit 512`)
while the box was at load ~100 from the other tracks, so the join took longer than the script's
45 s. A rerun passed with no change. The screenshots above come from the run after the label-placement
fix (44110f6e9).

## Open problems / not done

- **What an edit touched is approximated by the selection.** An edit through a menu that targets
  performers other than the selection (rare) neither asks about the right claims nor extends the
  claim correctly. The proper fix is for each write to name its performers (the changesets track's
  row changes would give this for free: claim = marcher ids in the changeset).
- **Non-performer edits with a claimed selection ask too.** For example, page notes edited while
  your selection overlaps Sam's claim. Only timing edits are excluded. A per-write "edits
  performers" flag would fix it.
- **Cancel on a non-drag replace** surfaces as the caller's refused-write path
  (`NotInSessionError` with reason `claim_cancelled`). Most callers log it; some may show a generic
  error toast. It should be silent. Commands are silent already.
- **Held edits use state captured before the pause.** A held edit's write runs after the count change
  lands, so it is applied on the new counts, but beat numbers the UI captured before the pause (for
  example a drag on "count 9") are applied as the same number on the new counts. The fingerprint
  guard only covers edits that were _already in flight_. For held commands, the gate reads the
  fingerprint _after_ the wait, by design (pause 2 relies on it). If we want "held edits made on old
  counts are turned back too", read the fingerprint before `whenClear()` instead; it's a one-line
  change and a judgement call for the owner.
- **The pause is client-side courtesy.** A client that ignores busy (or one with presence throttled
  away) can still submit during the window; the fingerprint guard then turns its commands back, and
  the referee turns back its replaces, so correctness doesn't depend on the pause.
- **Busy is per client, not per entry.** Two people changing counts at once each hold the other's
  edits until theirs lands (or 5 s).
- **Translations**: only English strings and context notes; the translation agent does the rest.
- The user guide wasn't updated (prototype branch, nothing shipped).
