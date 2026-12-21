# Watch-only seat (council 3, track `watch`)

Branch `collab/watch` in `/mnt/ssd/worktrees/t3/OpenMarch/t3-137dec9b-f75e7e740d9b21e0`, from the
prototype at 06545b4d5.

## What I built

**Protocol and referee (`packages/collab`)**, all additive:

- `join` takes an optional `role: "edit" | "watch"` (absent = edit). A role that is neither is
  answered `error: malformed`, not silently treated as an editor.
- `Member` gets an optional `role`; the referee sends `role: "watch"` for watchers in `welcome` and
  `members`.
- New rejection code `watch_only`. A watcher's `submit` (command, undo, redo or replace) is refused
  inside the referee's transaction before idempotency and numbering: no entry, no head change, its
  `lastClientSeq` untouched, nobody else hears anything.
- A watcher still gets everything else: ordered entries, catch-up, heads, presence (both ways),
  snapshot requests (uploading a snapshot of confirmed state is not an edit, so watchers still help).
- `replaceRequest` (twice-diverged, §8) now goes to the first **editor** present, since a watcher's
  replace would be refused.
- `StoredClient.role` persists. The Durable Object SQL store adds a `role` column, and an existing
  session's `clients` table gets it with `ALTER TABLE … ADD COLUMN` (checked with `PRAGMA
table_info`). The referee's own store, not the show file: no show migration.

**Desktop client**

- Join session dialog: two choice cards, **Edit** / **Watch only**, under the name field (same
  `choiceCardClass` pattern as the editor-mode cards). The choice travels as `watchOnly` through
  IPC to main, into the preflight `join` and the session info, and the engine sends `role: "watch"`
  on every `join` (reconnects included).
- Engine: `role` option. A watcher's `submitCommand` / `submitReplace` answer `blocked: watching`
  before anything runs or is sent; undo/redo are never offered. `members()` carries `role`.
- `collab/session/watchMode.ts`: the watch flag, the main writer's name, and
  `refuseWhileWatching()`, which calls the toast notifier. Every refusal path ends there, so there
  is no silent dead click:
  - the session write gate (`db-functions/history.ts` via `sessionWritePolicy` in
    `sessionRuntime.ts`): a write that would have been a replace or a block is refused with the
    watch toast instead of "Not available in a collaborative session yet";
  - commands routed to the engine (`blocked: watching` → toast + a refusal result);
  - session undo/redo (⌘Z/⌘⇧Z → toast);
  - a `watch_only` rejection from the referee (if a client ignores its own role) → the same text.
- Actions: `shortcuts/workspaceActions.ts` turns every action off for a watcher except what Preview
  allows (navigation, playback, exports, files, settings, palette, 3D View) plus Select all and
  Esc. `workspaceOffReason` gives "You're watching. Ask Alex to let you edit.", so every
  action-backed button, menu item and palette entry shows greyed out with that reason, the way
  Preview and Edit music already do. A refused key also toasts (`ShortcutDispatcher`, one line),
  because the existing behaviour stays silent when the key's button isn't on screen.
- Panels: `collab/ui/WatchGuard.tsx` wraps the sidebar and the Inspector (`App.tsx`). Their
  controls render at half opacity with a not-allowed cursor; a press or a typed key on one is
  stopped and toasts. Scrolling and reading (coordinates, page info) stay free. It renders a
  `display: contents` div, so layout is unchanged.
- Toast: "You're watching. Ask Alex to let you edit." (`collab.watch.refusal`), one toast id, so a
  drag or a held key doesn't stack them. "Alex" is the main writer: the first connected editor in
  join order, which is the session's creator while they're connected.
- Watch bar (`collab/presence/WatchBar.tsx`), at the top of the field where the follow bar sits:
  eye · "Watching · Following Alex" with Stop, or "Watching · Not following" with a primary
  **Follow Alex** button. For a watcher it replaces the editor's follow bar.
- Follow by default (`collab/presence/watchFollow.ts`): a watcher starts following the main writer
  on join. If the writer leaves or drops out, following moves to the next editor present. If the
  watcher breaks off themselves (any press, wheel over field/timeline, key: the existing
  `endsFollowing` rules, or Stop), it stays off until **Follow Alex**.
- Follow itself: the prototype's follow already mirrors page and playhead (seek), play/pause and
  speed (play/jump/stop with a 0.5-beat tolerance and 500 ms corrections), and the field view
  (`followedView`). I didn't find a gap there to fill, so I left it alone. The e2e run checks that
  the watcher's show actually starts and stops playing with the writer (W2).
- Facepile: editors first, then watchers after a thin divider, each watcher's avatar with a small
  eye badge and "Watching only" in its tooltip.

## Decisions and why

- **Role is honest-client, enforced by the referee.** As briefed: no accounts. The client refuses
  first, which is just courtesy and gives the person a message. The referee refuses regardless.
- **Refuse before idempotency in the referee.** A watcher has no numbered entries, so there's nothing
  to resend. Checking role first keeps "nothing changes" trivially true.
- **Watchers still upload snapshots.** It's confirmed state, and refusing would only make
  snapshot requests skip a client for no gain.
- **Reuse the Preview action allow-list** rather than invent a second one: Preview already means
  "edits nothing", and its off-reason plumbing reaches buttons, palette and menus. Select all and
  Esc are added because selecting changes no show data and an instructor may want to read
  someone's coordinates.
- **Guard panels, don't hide them.** Hiding the sidebar/Inspector (forcing Preview) would hide
  information a watcher wants. Disabling every control one by one wasn't possible in the time
  box, so the guard dims controls and refuses presses at the panel boundary.
- `watchOnly: boolean` in IPC/main rather than `role`: the i18n checker reads any `{ role: "…" }`
  in `electron/` as an Electron menu role.

## Tests (commands and results)

All with Node 24 (`/home/alex/.nvm/versions/node/v24.22.1/bin`).

- `packages/collab`: `npx vitest run`: 4 files, 17 tests passed. New:
  - `referee.test.ts`: "refuses every entry from a watcher with watch_only, numbers nothing, and
    still sends it everything else" (command, undo and replace refused; head, log and the client row
    unchanged; the editor hears nothing; ordered entries, presence both ways and catch-up still
    reach the watcher; an unknown role is `malformed`).
  - `durable-object-store.test.ts`: the role survives a restart, and an older `clients` table gets
    the column.
- `apps/desktop`:
  - `npx vitest run src/collab/__test__/watch.test.ts`: harness test passed. Alex and a watching Dana
    on the in-memory referee: Alex runs setTimeSignature, movePerformers and splitPage plus a
    whole-show replace. Dana's own command and replace are `blocked: watching` with nothing on the
    wire. A submit forced onto Dana's socket is refused by the referee (head unchanged, every entry
    is Alex's). `assertConverged` then shows the same checksum, tables, stacks and positions on
    both, and Dana can't undo.
  - `npx vitest run src/collab/session/__test__/watchMode.test.ts`: 4 passed. The gate refuses
    `moveMarchersFromFlagInstead` (a replace-policy write) with `NotInSessionError`, writes nothing,
    calls the watch notifier once, never calls `submitReplace` or the "not available" notifier. An
    editor's gate is unchanged. Undo/Redo are off and playPause/nextPage on while watching. The
    main writer is the first connected editor.
  - `npx vitest run src/collab/engine src/collab/presence src/collab/session src/shortcuts/__test__`:
    38 files, 520 tests passed (before the facepile test below was added).
  - `npx vitest run src/collab/presence/__test__/CollabFacepile.test.tsx`: 12 passed, including the
    new "shows watchers after the editors, apart, each with an eye".
  - `npx tsc --noEmit -p .` (desktop): clean. `pnpm check:i18n`: passed. Pre-commit lint and
    prettier passed on both commits.

## Screenshots (two instances, GPU, Docker)

`STEPS=watch` in `apps/desktop/e2e/collab/two-instances.mjs`: steps 1–3 as before, with Sam picking
**Watch only** in Join, then W1–W4. Run:
`STEPS=watch DOTS=~/om-capture/fixtures/timeline-marchers-and-pages.dots apps/desktop/e2e/collab/run.sh /mnt/ssd/collab-research/council-3/watch/run memory`.
GPU rendering, the in-memory referee. All 7 steps passed (`run/results.json`, `run/run.log`, screen
recording `run/screen.mp4`):

- W1: Sam's bar reads "Watching · Following Alex", and Alex's facepile shows Sam with an eye.
- W2: Alex goes to page 3 and presses Space. Sam's window plays (`playing: true`), then stops when
  Alex stops.
- W3: Sam presses F (Create page at playhead) and Ctrl+Z. The toast reads "You're watching. Ask Alex
  to let you edit.", and the head stays at 0.
- W4: Sam clicks page 1, the bar says "Not following" with **Follow Alex**, and a click follows
  again.

Picks, in this folder:

- `1-join-choice.png`: Join session with Edit / Watch only (Watch only chosen)
- `2-watch-bar-following-both-windows.png`: Alex left, Sam right. Sam's field is framed in Alex's
  color with "Watching · Following Alex · Stop"; Alex's facepile shows Sam's avatar with an eye
- `3-watcher-plays-along.png`: both windows playing page 3
- `4-refusal-toast-and-follow-alex.png`: Sam's window after F: the toast, the bar broken off with
  **Follow Alex**, and the Inspector's Split page dimmed by the guard
- `5-follow-again.png`: both windows after Follow Alex

## What's open

- Panel controls are dimmed and refused at the panel boundary, not each one `disabled` with its own
  tooltip. Action-backed controls do get the reason in their tooltip. Field drags start and are
  refused on release (toast, and the drag's write never happens); the timeline's own drags
  (page edges, cue edges) are refused the same way, at the write.
- "Ask Alex to let you edit" has no flow behind it: there's no way to switch a watcher to editor
  inside a session. They leave and join again with Edit.
- The role is self-reported; anyone with the link can join as an editor. That matches "no accounts"
  but should be said plainly to the owner.
- The facepile groups watchers after editors, but the "+N" overflow menu is per group, so a crowded
  session can show two "+N" pills.
- Follow default picks the first editor by join order. "The writer" could instead be whoever edited
  most recently. Not done.
- I didn't check how the other three tracks' changes interact with `watch_only` (e.g. a claims
  message from a watcher, or a comment from a watcher: should a watcher be able to comment? Probably
  yes, since comments aren't show edits).
