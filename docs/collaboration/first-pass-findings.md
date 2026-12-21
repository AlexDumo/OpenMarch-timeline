# Collaboration, first pass: findings

A first, local-only pass at real-time collaboration in the desktop app: several people editing
or viewing one show at once, with a referee that orders every edit (ADR 0026, proposed). Branch
`collab/first-pass` on the fork. Nothing is deployed; everything runs on one computer.

## 1. What was built, and how to try it

**Pieces**

| Piece                                                        | Where                                                                                                |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Protocol (proposed)                                          | `docs/adr/0026-collaboration-protocol.md`                                                            |
| Referee: in-memory, WebSocket server, Durable Object adapter | `packages/collab` (`@openmarch/collab`, private)                                                     |
| Client engine (ordering, reload, undo rule, checksums)       | `apps/desktop/src/collab/engine`, `apps/desktop/src/collab/checksum.ts`                              |
| `session` command surface, determinism fixes                 | `apps/desktop/src/commands` (`mode.ts`, `sessionParams.ts`, `sessionReads.ts`)                       |
| Desktop session (Make collaborative, Join, chip, write gate) | `apps/desktop/src/collab/session`, `apps/desktop/src/collab/ui`, `apps/desktop/electron/main/collab` |
| Presence (facepile, playheads, ranges, cursors, follow)      | `apps/desktop/src/collab/presence`, `apps/desktop/src/collab/presence.ts`                            |
| Headless clients and convergence tests                       | `apps/desktop/src/collab/headless`, `apps/desktop/src/collab/**/__test__`                            |
| Research behind the decisions                                | `docs/collaboration/research/`                                                                       |

Everything is behind **Settings > Experimental > Collaboration**, off by default. With it off,
the guards are one boolean read and no collaboration code runs.

**Demo commands**

Two windows by hand (in-memory referee on `127.0.0.1:8787`, separate user data per window):

```sh
export PATH=$HOME/.nvm/versions/node/v24.22.1/bin:$PATH   # Node 24
pnpm install
pnpm turbo run build --filter='./packages/*'
apps/desktop/scripts/collab-two-instances.sh               # referee + window A + window B; Ctrl+C stops all
```

Then in both windows: Settings > Experimental > **Collaboration** on, a different **Your name**.
In A: open a show, **File > Make Collaborative…**, copy the link. In B: **File > Join Session…**
(also on the launch page), paste, **Join**. Details: [two-instance-demo.md](two-instance-demo.md).

Against the Durable Object instead (local `wrangler dev`, no login, nothing deployed):

```sh
pnpm --filter @openmarch/collab dev:wrangler               # serves on 127.0.0.1:8787
REFEREE_RUNNING=1 apps/desktop/scripts/collab-two-instances.sh
```

Scripted, recorded run of two built windows side by side (Docker + Xvfb, GPU), checking after
every edit that both windows hold the same show:

```sh
cd apps/desktop
DOTS=~/om-capture/fixtures/timeline-marchers-and-pages.dots \
  e2e/collab/run.sh /mnt/ssd/collab-research/e2e/in-memory memory
STEPS=short DOTS=~/om-capture/fixtures/timeline-marchers-and-pages.dots \
  e2e/collab/run.sh /mnt/ssd/collab-research/e2e/wrangler wrangler --no-build
```

In-memory: 14 of 14 steps passed (settings, make collaborative, join, a command edit, a drag,
an edit from the other side, pointer/halos/page/playhead presence, follow and playback, undo,
undo refused with a reason, simultaneous commands, simultaneous drags). `wrangler dev`: steps 1–5
passed. Same checksums on both referees at every seq. See
[the e2e README](../../apps/desktop/e2e/collab/README.md).

**Tests**

```sh
export PATH=$HOME/.nvm/versions/node/v24.22.1/bin:$PATH   # Node 24
pnpm turbo run build --filter='./packages/*'
(cd packages/collab && npx vitest run)                    # referee, incl. a real wrangler dev run
cd apps/desktop
npx vitest run src/collab electron/main/collab            # engine, scenarios, fuzz, session, presence
COLLAB_FUZZ_SEED=20270101 COLLAB_FUZZ_RUNS=3 COLLAB_FUZZ_STEPS=150 \
  npx vitest run src/collab/__test__/fuzz.test.ts         # more fuzz; a failure prints its rerun line
COLLAB_WRANGLER=1 npx vitest run src/collab/__test__/wrangler.test.ts   # scenario against the Durable Object
```

With the setting off, after every fix: the whole desktop unit suite passed (1,172 files, 15,147
tests, 40 skipped, 1 expected fail), and `pnpm lint:check` (0 errors), `pnpm format:check` and
`pnpm spellcheck` are clean. E2E and Electron builds weren't run (no CI runs on the fork branch
without a pull request).

Results on the merged branch before the review (2c04d7be2): `src/collab`, `electron/main/collab`, `src/commands`
and the new `timelineFinishWrite` test: 38 files, 382 passed, 1 skipped (the opt-in wrangler
test), 129 s. `tsc --noEmit` clean. `packages/collab`: 15 passed. The harness builder also ran 20
extra fuzz runs (seeds 20261221–24 and 20270101–06, 2 and 3 clients, 150 steps) and the wrangler
scenario: all converged.

Every scenario compares, per client: the §8 checksum, a dump of every authored table (rowid
order, reals to 17 digits), each undo group's rows, and every marcher's resolved position at
every page start as Float64 bits. One client always runs with `PRAGMA reverse_unordered_selects`
on, so a read that relies on row order shows up as a divergence.

| Scenario (brief's three are 1–3)                                                                              | Result                                  |
| ------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| 1. A inserts counts (5/4 bar, split page, tempo, add pages) while B moves, places and arranges on later pages | converged, 3 reloads                    |
| 2. A edits held performers (hold, move, hold style, clear, define as shown) while B works on later pages      | converged, 4 reloads                    |
| 3. Undo after someone else's edit is refused; undo/redo with nobody between applies everywhere                | as specified                            |
| 4. 12 rounds of simultaneous submits                                                                          | converged, 9 reloads                    |
| 5. Third client joins after the seq-50 snapshot and after a replace                                           | converged                               |
| 6. Connection drops with submits in flight                                                                    | resends deduplicated                    |
| 7. Replace racing a command                                                                                   | `stale_base`, or the other side reloads |
| 8. Place, edit and ungroup shape at once, across pages                                                        | converged                               |
| 2–3 clients, randomized, all 40 commands, late joiner                                                         | converged (one bug found, fixed: §6)    |
| Same scenario against the Durable Object under `wrangler dev`                                                 | converged                               |

## 2. Write paths: what travels, what reloads, what is blocked

The full table is [write-policy.md](write-policy.md) (one row per `transactionWithHistory` step
name, enforced by a test); the raw inventory is
[research/write-path-inventory.md](research/write-path-inventory.md).

- **Commands (exact, cheap).** 40 registry commands run on the new `session` surface. Every one is
  deterministic after this pass's fixes ([command-determinism.md](command-determinism.md)). But the
  person's UI reaches only three of them today: Swap, Arrange and the Edit field panels. Agents
  (the MCP tools) reach all 40.
- **Replace (exact, heavy).** 109 step names, including the canvas drag and nudge, page flags,
  moves on the timeline, tempo edits in the timeline, shapes drawn on the field and every property
  panel, run as they always have; the engine then uploads the whole show and orders it as a
  `replace`. Every other client reloads. A replace is refused (`stale_base`, the edit is undone
  with a notice) when anyone else's entry landed after the sender's base, so two people editing in
  the same second means one of them loses that edit.
- **Blocked.** 13 step names (uniform packs, silk artwork, venue settings, new-show and dev-only
  steps) and every write outside history (show settings, 3D View cameras, flags, imported models,
  asset cleanup, music, repair) say "Not available in a collaborative session yet". Unknown step
  names are blocked, so a new write path is safe until someone decides its row.
- **Open-time writes** (undo triggers, change-log clear, default rows, audio `selected`, figure
  baking) aren't sent; the checksum leaves out the tables they touch.

**What this means in use:** viewing, presence and agent edits feel live. Person edits work and
converge, but most of them cost a whole-show upload and a reload on everyone else, and collide
easily. Moving the person's drag and page edits onto commands is the first job of the next pass
(§6).

## 3. Determinism

Fixed in this pass (details in [command-determinism.md](command-determinism.md) and
[research/determinism-audit.md](research/determinism-audit.md)):

- Basic/Expert read from the sender (`command.context.basic`, `isBasicFor(ctx)`), not the
  receiving window.
- Time selection written out by the sender (`when: { selection }`); context tokens refused on
  `session`.
- Field properties and Basic locks read from the database inside the write, not from React Query
  or stores.
- Isolation ignored on receivers, refused on the sender.
- Round to grid settings and pit family names sent as parameters.
- New path point ids in a session built from a random salt the sender puts in
  `command.context` (`withPointIdSalt`); outside a session they stay random.
- Pit preset: sort tie-breakers and `ORDER BY` on the reads that feed seating.
- `localeCompare(…, "en")` for drill-number sorts; English count fallback in cue labels.
- Follow-up offers and toasts off on receivers (they would be unshared writes).
- `writeStep`'s revision check is agent-only; in a session the lock does that job.

Left, and why it is acceptable for v1:

- Floating point (`sin`, `cos`, `atan2`, hypotenuse) isn't bit-stable across engines. A session pins
  one app version, so one V8. A browser client would need quantized coordinates.
- Incremental resolver vs. cold build agree by fuzzing, not proof. Reloaded clients read a cold
  build. The harness compares resolved positions bit for bit after reloads and joins, and found no difference.
- Wall-clock `created_at`/`updated_at` stay; excluded from the checksum.
- Multi-row reads without `ORDER BY` outside the pit preset weren't checked one by one;
  `PRAGMA reverse_unordered_selects` in the harness is the net.

## 4. Did "row ids stay as they are" hold?

Yes, in every run. New rows got the same ids on every client, including after reorders,
reloads, deletions, late joins from a snapshot and replaces. The harness dumps compare every row
with its id, and every run checks that each table's max id and row count match on every client.
Samples: seed 20261221 with 2 clients ended at marchers max id 110 (106 rows), pages 14, timeline
transitions 82 (79 rows), shape recipes 11 (10 rows), identical on both; seed 20270104 with 3
clients ended at marchers 146 (108 rows, after deletions) and transitions 150 (146 rows) on all
three. The engine's own convergence test saw new marchers get ids 76–79 on A, B and C.

Why it holds: every client starts from the same bytes (a snapshot or replace keeps
`sqlite_sequence` and every table's highest rowid) and runs the same inserts in the same order,
and SQLite gives `max(rowid) + 1`. It would break if a client inserted rows nobody else inserts
(blocked writes outside history are why that matters), or if a command inserted rows in an order
that depends on row-read order (the one case found was fixed).

## 5. Decisions taken without Alex

| Decision                                                                                                                                                                                                                                                       | Why                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Branched from `origin/main` (OpenMarch/OpenMarch), pushed only to the fork as `collab/first-pass`                                                                                                                                                              | Since 2026-12-15 work lands on the main repository; the brief asked for the fork branch and no upstream PR                                        |
| Non-command person edits travel as a whole-show `replace` with compare-and-swap, not blocked and not converted                                                                                                                                                 | Only 3 UI paths use commands; converting ~144 sites was out of scope, blocking them would leave nothing to test. Replace is exact by construction |
| `replace` is refused unless its base is the head; the sender's edit is undone with a notice                                                                                                                                                                    | The referee only orders; merging two whole shows would be a merge algorithm by the back door                                                      |
| The session works on a copy (`userData/collab/<sessionId>/show.dots`); the person's `.dots` is never written; **Save a copy** keeps it                                                                                                                         | Keeps the working-copy publisher (ADR 0018) and recent files out of it, and makes leaving safe                                                    |
| Make collaborative empties the copy's undo/redo history                                                                                                                                                                                                        | Nobody can undo a step made before the session, which other clients never ran                                                                     |
| Undo is offered only with no pending submits and your newest step on top; refused (`not_newest_step`) once anyone edits after it                                                                                                                               | The brief's rule; checked by the referee from per-client `lastSeq` so it survives log truncation                                                  |
| Undo/redo/amend/flatten through the old global history are refused in a session                                                                                                                                                                                | Global undo ("newest step, whoever made it") would undo other people's work                                                                       |
| The sender's Basic/Expert travels in `command.context`                                                                                                                                                                                                         | Several commands choose what they write by mode; a receiver in another mode would diverge                                                         |
| Isolation (ADR 0022) ends for receivers; the sender refuses isolated edits                                                                                                                                                                                     | An isolated plan exists only in one window                                                                                                        |
| Cue label count fallback is English in a session; pit names in the sender's language                                                                                                                                                                           | Stored text must be the same everywhere; drawing-time wording is a later change                                                                   |
| Networking runs in the main process, relayed over IPC                                                                                                                                                                                                          | The renderer's Content Security Policy blocks outside connections; loosening it is a security change                                              |
| Every `collab/` folder is cleared at startup; v1 never resumes a session after an app restart                                                                                                                                                                  | Simplest correct behavior; resume needs stored `clientSeq` per session                                                                            |
| First checksum for a seq wins; a mismatch reloads every reporter; a second mismatch asks the first joiner for a `replace`                                                                                                                                      | Never trust one side; the repeat case forces one show instead of looping                                                                          |
| Checkpoint every 50 entries; snapshot every 200, or after 30 s idle with ≥ 20 new                                                                                                                                                                              | Join cost stays bounded; small enough to test in a few seconds                                                                                    |
| Snapshots trusted only when another client's checksum agrees                                                                                                                                                                                                   | One bad client can't poison joins                                                                                                                 |
| 64 people per session; presence at most 30 messages/s and 8 KiB                                                                                                                                                                                                | Generous for a design team, bounded for a Durable Object                                                                                          |
| Session token: 128-bit random in the link's fragment (`#token`), no accounts                                                                                                                                                                                   | Accounts are out of scope; the fragment isn't sent in HTTP logs                                                                                   |
| Presence time is beats + page id, plus speed while playing; no clock correction                                                                                                                                                                                | Tempo edits move everyone's marker with the music; clock skew on one LAN is small                                                                 |
| Presence UI: facepile and session chip in the title bar, colored playheads and range bands on the timeline, page dots, field cursors (ghosted with a "p.12" badge when on another page), selection halos, follow ("Following Sam · Stop"), palette of 8 colors | Figma/Google Docs patterns plus what a show adds (time). See [research/ux-precedents.md](research/ux-precedents.md)                               |
| Canvas drag and page-flag moves not routed through commands                                                                                                                                                                                                    | No command does what the drag does (four targets, locks, shape writes, Move them too); re-routing only in a session would change behavior there   |
| Show settings, music, flags, imported models, 3D cameras blocked                                                                                                                                                                                               | Writes outside history; music is big blobs written by main                                                                                        |
| The joiner learns the pinned versions from a preflight `GET`                                                                                                                                                                                                   | It can't know the file version before it has the show                                                                                             |
| In-memory referee loses everything when it stops; clients say the session ended and keep a local copy                                                                                                                                                          | Matches the brief; the DO adapter is the persistent one                                                                                           |

## 6. Surprises, fragile parts, and what the next pass should do first

**Surprises**

- **The person's UI barely uses commands.** ADR 0022's registry exists, but only Swap, Arrange
  and the Edit field panels go through it; about 144 other `transactionWithHistory` sites write
  directly. That is why `replace` carries most person edits, and why two people dragging at the
  same moment loses one drag (seen in the e2e run: "Someone else changed the show at the same
  moment. Your change wasn't kept; try again.").
- **Opening a show writes.** Undo triggers, change-log clears, default rows, audio `selected`,
  figure baking, and possibly a stray undo step from older data moves. A session opens its copy
  with `setDbPath` and none of those data moves, and the checksum leaves those tables out.
- **One real divergence, found by the randomized run:** placing a shape by section seated
  performers in the order SQLite returned them (`getMarcherRowsIncludingItems` had no
  `ORDER BY`). Solo was unaffected because a table scan happens to read in id order. Fixed in
  `db-functions/marcher.ts`; the same read feeds holds, neighbor pages and paths.
- **The renderer can't open a socket** (its Content Security Policy), so networking lives in
  main and is relayed over IPC.
- **The Node referee dropped a join** when the first frame arrived before the token check
  finished. Fixed in `node-server.ts` (frames are held until the connection is attached). The
  Durable Object answers 101 only after the check, so it never had this race.
- **Two `"collab"` blocks in `en.json`** after merging two builders' work hid the presence
  strings; merged.
- **Two e2e bugs, fixed:** a refused replace showed a second, false "reloaded" toast; Ctrl+Z in
  a session did nothing silently when undo was refused (now says why).
- `app.getVersion()` is `0.0` when Electron is started on `dist-electron/main/index.js`; both
  sides match so it works, but the pin is meaningless there.

**Independent review** (an agent that wrote none of the code, given the code and the ADR, not
the builders' reports). It ran every test, three more fuzz seeds (18 runs, all converged) and
4,215 existing tests around the changed files. Its findings and what happened to them:

| Finding                                                                                                                                                                                                                | Outcome                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| A reconnecting client whose own edit was numbered before a snapshot it then loaded stayed in "Catching up…" forever (proved with a test)                                                                               | Fixed: once caught up, such an edit is confirmed as already in the show. ADR §5, §7 updated            |
| A client far behind is handed a replace whose file the referee already dropped; the session ended for it (proved)                                                                                                      | Fixed: it catches up from the newest snapshot. ADR §7 updated                                          |
| Solo regression: new path point ids had been made deterministic everywhere, so a redrawn point could get its old id back and its lanes weren't rehomed (an existing test failed)                                       | Fixed: random outside a session, built from a per-entry random salt inside one. ADR §5.1, §13 updated  |
| The idle snapshot asks for the next checkpoint above the head, which an idle session never reaches                                                                                                                     | Open. Needs clients to report a checksum at the asked seq, not only at checkpoints                     |
| `workspace_settings` is left out of the checksum, but `setTempo` and the page grid read offsets from it                                                                                                                | Open. Those writes are blocked in a session, so it can't drift there yet; hash those columns next pass |
| After a mismatch, a repeat is caught only at exactly the next checkpoint; a lone client's snapshot is trusted; a forced replace isn't retried after `stale_base`                                                       | Open (repair path is thin)                                                                             |
| A replace uploaded with no connection is marked sent and later lost; upload responses aren't checked                                                                                                                   | Open                                                                                                   |
| The join preflight is a guessed WebSocket join, not the `GET` the ADR describes; a cancelled join leaves a member record                                                                                               | Open                                                                                                   |
| A reconnecting client keeps a color someone else may have been given meanwhile                                                                                                                                         | Open                                                                                                   |
| Catch-up pages are bounded by count, not bytes; presence size is measured in characters; no submit rate limit                                                                                                          | Open                                                                                                   |
| The 10 s heartbeat alarm keeps the Durable Object awake                                                                                                                                                                | Open                                                                                                   |
| A replace that changed nothing is still sent; the referee doesn't check an undo's target is the sender's                                                                                                               | Open (low risk: token holders are trusted)                                                             |
| Make collaborative: the checksum is taken before main reads the bytes, so a write in between makes them disagree                                                                                                       | Open                                                                                                   |
| Join/make IPC handlers exist with the setting off (guarded by window only); plain http/ws by default; `POST /sessions` unauthenticated; the Worker's CORS reflects any origin; a snapshot's file version isn't checked | Open, expected for a local prototype; must be closed before anything is deployed                       |
| The session lock isn't reentrant: a command using the app's database instead of its transaction inside a replace would deadlock                                                                                        | Open, no trigger found                                                                                 |

**Solo behavior that did change** (setting off), each on purpose: placing a shape by section
seats performers in id order (it already did in practice: a table scan reads in id order); pit
preset seating breaks ties by x, then y, then id; drill-number sorts in cue labels use English
collation; a shape placement that used to make two undo steps (move, then recipe) makes one;
`writeStep`'s revision check runs for agents only (a person's edit never used it).

**Found after the first pass (architecture council, 2026-12-21):** a session command names time in
beat counts (`sessionParams.ts`, `when.ts`). If someone inserts counts before it is replayed, it
lands on the old beats: an edit meant for page 5 (beats 33–41, now 37–45) landed on 33–41 and
reported success. The convergence tests didn't catch it because they check that clients agree with
each other, not that an edit landed where its sender meant. The council's write-ups and verdict
are in `/mnt/ssd/collab-research/council-2/` (verdict: send each edit's row changes, accepted only
when made on the newest state, with the sender re-running its edit when it loses the race).

**Fragile parts**

- `replace`: heavy (whole show up, everyone reloads) and collides. Fine for a demo, not for a
  rehearsal-day session with four designers.
- Snapshots under load: a client uploads a snapshot only when none of its own edits are applied
  at the asked checkpoint, and the referee re-asks only 50 entries later. In a busy session
  snapshots can be rare, so reloads replay a long log.
- Writes outside history (show settings, music, flags, models, cameras) are blocked by guards at
  each call site; a new path that forgets its guard would write locally and drift. Main refuses
  the worst ones as a backstop, and the checksum would catch the rest at the next checkpoint.
- Other direct undo callers (the toast's Undo, agents' undo) aren't routed through the session
  undo rule yet.
- A command that used the app's `db` instead of `ctx.db` during a `replace` would deadlock on the
  session lock.
- No clock correction for remote playheads (about 0.1 s behind in the e2e run on one machine).
- Follow isn't a palette action yet. The join preflight logs a `version_mismatch` probe and a
  short join/leave on the referee each time.
- The Durable Object's hibernation and eviction paths haven't been exercised; only `wrangler dev`
  with a live object.

**What the next pass should do first**

1. **Move the person's edits onto commands, outside and inside sessions alike:** the canvas drag
   and nudge (`moveMarchers`), page flags and counts, move clips on the timeline, property
   panels. Each one moved turns a whole-show replace into a small exact entry. Start with the
   drag; it is the most common and the most likely to collide.
2. Bring the blocked writes into history (show settings, flags, cameras), then decide music
   separately (blob storage, out of scope here).
3. Snapshots: let any client at the checkpoint upload, or snapshot from the Durable Object by
   running the log headless, so reloads stay short.
4. Route every undo caller through the session rule.
5. Then the product questions this pass skipped: accounts and who may join, view-only links,
   session ownership and ending, resuming after an app restart.

## 7. Motion-model impacts

The motion-model issues (#1208, #1458, #1460, #505, #1459) weren't touched. What they mean for
collaboration:

- **Every change to what a command writes is a protocol change.** Sessions pin the app version,
  so a new motion model can't meet an old one in a session. Good. But commands become the unit of
  collaboration: a motion change that adds a new person edit outside the registry adds a new
  `replace` path (heavy, collides). New motion edits should be registry commands from the start.
- **The resolver must stay a pure function of the tables.** Clients agree because every client
  resolves the same rows the same way. Any motion feature that caches resolver output in the file,
  reads the playhead or selection while writing, or depends on the order rows come back in, breaks
  convergence. `PRAGMA reverse_unordered_selects` and the bit-for-bit `positionsAt` comparison in
  the harness are the tests to keep green.
- **Floats.** New geometry (curves, arcs, follow paths) adds trig whose last bit can differ between
  engines. Fine while one Electron version is pinned; a browser client needs quantized
  coordinates written to the tables.
- **Second transactions.** `writePlacementIn` (place, edit, ungroup shape) can open a second
  `transactionWithHistory`. In a session that is a failure. Motion work that adds "write, then
  tidy" steps must do both in one transaction.
- **Held marchers and later pages.** Scenario 2 (editing held performers while someone works on a later page) converged with 4 reloads. Holds read neighboring pages, so an edit on page 3 and an edit on page 7 can touch the same rows; the referee doesn't need to know, because every client reruns both in order.
- **Ids.** New rows get SQLite's next rowid on every client, which only holds while every client
  runs the same inserts in the same order. Motion features that create rows from a set (a `Set`
  or `Map` iteration over unordered reads) must sort first.
