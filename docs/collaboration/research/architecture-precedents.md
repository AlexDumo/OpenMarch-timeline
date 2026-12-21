# Real-Time Collaboration Architecture Precedents for OpenMarch

> **Context:** OpenMarch (Electron + SQLite) uses a non-CRDT, server-ordered command-log architecture. A plain-TypeScript "referee" (in-memory + Cloudflare Durable Object adapter) assigns monotonic sequence numbers to atomic typed commands (e.g., `insertCounts {page: 4, counts: 8}`), stores the log plus periodic SQLite snapshots, and broadcasts commands—never row values. Clients execute every command deterministically in sequence order from the same SQLite snapshot, apply local edits optimistically (reloading snapshot + log in v1 if another command wins the next `seq`), detect divergence with checksums, enforce tail-only per-user undo, and pin app + file versions.

---

## 1. Replicache, Reflect, and Zero (Rocicorp)

**Summary.** Replicache pairs a git-like local key-value store ("Client View") with named **mutators** (`{id, name, args}`) ([How Replicache Works](https://doc.replicache.dev/concepts/how-it-works)). Locally, invoking a mutator updates the Client View immediately and persists a pending mutation with a per-client sequential integer `mutationID` so crashes do not lose edits ([How Replicache Works](https://doc.replicache.dev/concepts/how-it-works)). Clients batch-send pending mutations via **Push**; the server runs them in `mutationID` order and advances `lastMutationID` per `clientID` ([Push Reference](https://doc.replicache.dev/reference/server-push)). A contentless **Poke** (WebSocket/SSE) triggers **Pull**, returning a state patch and `lastMutationIDChanges` ([How Replicache Works](https://doc.replicache.dev/concepts/how-it-works)). On Pull, Replicache **rebases**: invisibly to the UI, it rewinds to the last confirmed server base (like a git branch), applies the patch, discards confirmed mutations (`id <= lastMutationID`), replays remaining pending mutations atop the new base, and atomically reveals the result ([Local Mutations](https://doc.replicache.dev/byob/local-mutations)).

**Reflect** (deprecated) ran Replicache's model on Cloudflare Durable Objects (`RoomDO`) with shared TypeScript mutators ("Transactional Conflict Resolution") ([Ready Player Two](https://rocicorp.dev/blog/ready-player-two); [Reflect Mutators](https://hello.reflect.net/concepts/mutators)). **Zero** (successor) keeps optimistic client + authoritative server custom mutators over Postgres logical replication (`zero-cache`): when server rows replicate back, confirmed optimistic local effects are rolled back and replaced; server exceptions revert the optimistic mutation ([Zero Mutators](https://zero.rocicorp.dev/docs/mutators)).

**Reusable.**

- Per-client monotonic `(clientId, mutationId)` as exact-once idempotency key; clients retry until confirmed ([Push Reference](https://doc.replicache.dev/reference/server-push)).
- Client-generated entity IDs (UUID/ULID/nanoid) instead of auto-increment integers so optimistic writes and foreign keys match canonical replay ([Client View](https://doc.replicache.dev/byob/client-view); [Zero docs](https://zero.rocicorp.dev/llms-full.txt)).
- Rewind-then-replay invariant: never apply remote updates atop dirty speculative state; rewind to confirmed base (or reload snapshot + log in v1).

**Pitfalls.**

- Mutators cannot perform non-DB side effects because replay re-executes them ([Zero Mutators](https://zero.rocicorp.dev/docs/mutators)).
- Unbatched high-frequency WebSocket traffic saturates DOs; Reflect's author noted 120 msg/s × 100 clients requires batching/buffering ([Boodman on HN](https://news.ycombinator.com/item?id=37931373)).
- Unlike Replicache/Reflect/Zero (server runs mutators and sends canonical diffs), OpenMarch's referee never runs SQL—making client determinism strictly load-bearing.

---

## 2. Figma Multiplayer

**Summary.** Figma runs one authoritative server process per open file over WebSockets using CRDT-inspired server-ordered last-writer-wins (LWW) property registers rather than OT ([How Figma's multiplayer technology works](https://www.figma.com/blog/how-figmas-multiplayer-technology-works/)). Clients apply edits optimistically and suppress incoming server writes for properties with unacknowledged local edits to avoid flicker ([Figma Multiplayer](https://www.figma.com/blog/how-figmas-multiplayer-technology-works/)). Originally, Figma persisted state solely via binary S3 **checkpoints** every 30–60s; crashes risked 60s of data loss and deploys triggered "checkpoint storms" ([Making multiplayer more reliable](https://www.figma.com/blog/making-multiplayer-more-reliable/)). In 2022, Figma added a DynamoDB write-ahead **journal** storing incremental batches with `(start_sequence_number, end_sequence_number)` (~0.5s flush; 95% durable within 600ms) while tagging checkpoints with their sequence number ([Making multiplayer more reliable](https://www.figma.com/blog/making-multiplayer-more-reliable/)). Crash recovery loads the latest checkpoint then replays journal entries with `seq > checkpoint.seq`. A DynamoDB lock table `(lock UUID, file key)` prevents split-brain journal writes via conditional updates ([Making multiplayer more reliable](https://www.figma.com/blog/making-multiplayer-more-reliable/)). On offline reconnect, clients download a fresh copy and reapply persisted pending deltas on top ([Figma Multiplayer](https://www.figma.com/blog/how-figmas-multiplayer-technology-works/); [Autosave](https://www.figma.com/blog/behind-the-feature-autosave/)).

**Reusable.**

- **Dual checkpoint + sequenced journal**: fast log append per command + periodic snapshot tagged with `snapshotSeq`; recovery = `load(snapshot) + replay(seq > snapshotSeq)` ([Making multiplayer more reliable](https://www.figma.com/blog/making-multiplayer-more-reliable/)).
- **Replay validation**: Figma dark-launched the journal by replaying `(checkpoint A..B]` and asserting byte-for-byte equality with checkpoint B (~400K consecutive passes) ([Making multiplayer more reliable](https://www.figma.com/blog/making-multiplayer-more-reliable/)).
- **Fresh-snapshot fallback**: reloading a full snapshot on stale reconnect keeps client state machines simple ([Figma Multiplayer](https://www.figma.com/blog/how-figmas-multiplayer-technology-works/)).

**Pitfalls.**

- Figma's overlapping journal batch ranges (`[5..9]` atop checkpoint `7`) only work because LWW writes are idempotent ([Making multiplayer more reliable](https://www.figma.com/blog/making-multiplayer-more-reliable/)). OpenMarch commands (`insertCounts`) are **not** idempotent—strict `seq > snapshotSeq` filtering is mandatory.
- Blocking deploys/disconnects on full checkpoints causes severe tail latency (worst 5% of Figma files took ≥4s) ([Making multiplayer more reliable](https://www.figma.com/blog/making-multiplayer-more-reliable/)).

---

## 3. Linear's Sync Engine (LSE)

**Summary.** Designed by Tuomas Artman ([Scaling the Linear Sync Engine](https://linear.app/now/scaling-the-linear-sync-engine)) and detailed via third-party reverse engineering of Linear's client ([reverse-linear-sync-engine](https://github.com/wzhudev/reverse-linear-sync-engine); [Marknotfound](https://marknotfound.com/posts/reverse-engineering-linears-sync-magic/) — _note: protocol internals below come from third-party client analysis, not a first-party spec_), LSE gives every committed mutation a globally monotonic integer `lastSyncId`. Clients perform **full bootstrap** (`/sync/bootstrap`) when local storage lacks `lastSyncId` or models are stale—storing `firstSyncId`, `lastSyncId`, and `backendDatabaseVersion`—or **local bootstrap** plus WebSocket handshake catch-up via `/sync/delta?lastSyncId=X&toSyncId=Y` ([reverse-linear-sync-engine](https://github.com/wzhudev/reverse-linear-sync-engine); [Marknotfound](https://marknotfound.com/posts/reverse-engineering-linears-sync-magic/)). Local edits update in-memory models immediately but **never mutate IndexedDB model tables** until server confirmation; serialized transactions persist in a `__transactions` outbox, ship in batches, and wait in `completedButUnsyncedTransactions` until the broadcast delta with their `lastSyncId` arrives under an exclusive `updateLock.runExclusive` ([reverse-linear-sync-engine](https://github.com/wzhudev/reverse-linear-sync-engine)).

**Reusable.**

- Isolating unconfirmed edits from the canonical local SQLite snapshot makes v1 rollback clean and crash-safe.
- Handshake cursor check (`client.lastSeq` vs. `server.headSeq`) cleanly chooses delta catch-up vs. full snapshot bootstrap.
- Single exclusive apply lock serializing incoming commits and local optimistic mutations.

**Pitfalls.**

- Reverse engineering notes that closing a tab mid-request can re-send persisted transactions on restart, risking duplicate non-idempotent operations without server-side deduplication ([reverse-linear-sync-engine](https://github.com/wzhudev/reverse-linear-sync-engine)).
- Global cross-workspace `lastSyncId` creates gaps; per-session contiguous `1, 2, 3...` sequences make gap detection trivial in OpenMarch.

---

## 4. Deterministic Lockstep in Games & SQLite Determinism

**Summary.** RTS engines run identical simulations on every peer and exchange only ordered commands. _Age of Empires_ separated rendering from 200ms "communications turns" executed two turns ahead; even one extra `random()` call for an ambient sound on a faster PC caused out-of-sync divergence ([1500 Archers on a 28.8](https://www.gamedeveloper.com/programming/1500-archers-on-a-28-8-network-programming-in-age-of-empires-and-beyond); [GDC 2001 PDF](https://zoo.cs.yale.edu/classes/cs538/readings/papers/terrano_1500arch.pdf)). _StarCraft: Brood War_ (as verified in OpenBW) used 24.8 fixed-point integer math (`fp8`), a single seeded LCG (`lcg_rand` tracking call counts per subsystem), and periodic state checksums ([Inside Brood War](https://marianogappa.github.io/inside-brood-war/determinism.html)). _Factorio_ runs a fast per-tick **heuristic CRC** (players, entity counts, production stats) plus a **full-state CRC** for debugging; on mismatch, desynced peers auto-reconnect, redownload the map, and generate a **desync report zip** (reference save, client save, log, replay) ([FFF #55](https://www.factorio.com/blog/post/fff-55); [FFF #51](https://www.factorio.com/blog/post/fff-51); [FFF #188](https://factorio.com/blog/post/fff-188)). Factorio also added an automated **save–load–save stability check** to isolate serialization bugs without butterfly-effect drift ([FFF #158](https://factorio.com/blog/post/fff-158)).

**Nondeterminism sources.**

1. **Floating-point math**: FPU rounding modes, x87 vs. SSE, FMA contractions, and platform `sin`/`cos` differences ([Floating Point Determinism](https://gafferongames.com/post/floating_point_determinism/); [Determinism & Rollback](https://www.syntaqx.com/books/gaming/determinism-and-rollback)). Quantize/round coordinates deterministically (or use integer units) before writing SQLite.
2. **Iteration & serialization order**: pointer-ordered containers, hash seeds, and serialization order bugs (Factorio patched Lua to insertion-order tables and still hit a desync from cyclic-reference `nil` placeholders scrambling key order on save/load) ([FFF #340](https://factorio.com/blog/post/fff-340); [Determinism & Rollback](https://www.syntaqx.com/books/gaming/determinism-and-rollback)).
3. **Randomness & clocks**: `Math.random()`, `crypto.randomUUID()`, `Date.now()`, or SQLite `CURRENT_TIMESTAMP` inside command execution diverge peers immediately ([Determinism & Rollback](https://www.syntaqx.com/books/gaming/determinism-and-rollback)). Embed all IDs, seeds, and timestamps in the command payload before broadcast.
4. **SQLite physical bytes vs. logical content**: raw `.sqlite` files contain a 4-byte `file change counter` (offset 24), WAL frames, freelists, and `VACUUM`/`page_size` layout differences—logically identical DBs hash differently ([SQLite File Format](https://www.sqlite.org/fileformat2.html); [SQLite dbhash](https://sqlite.org/dbhash.html)). Also, unordered `SELECT`s have unspecified row order (testable via `PRAGMA reverse_unordered_selects = ON`) ([dbhash.c](https://sqlite.org/src/artifact?ci=trunk&filename=tool%2Fdbhash.c); [SQLite Forum](https://sqlite.org/forum/forumpost/3396cf5cc688bfdb?raw=)).

**Reusable.**

- Canonical logical SQLite checksum (`dbhash`-style): iterate tables `ORDER BY name`, rows `ORDER BY primary_key`, hash type-tagged column values—never raw `.sqlite` bytes.
- Auto-reload on desync paired with a diagnostic **desync report zip** (canonical table dump + command log since `snapshotSeq`).
- CI replay + `reverse_unordered_selects` determinism suite.

**Pitfalls.**

- Late checksums allow butterfly-effect drift to obscure the offending command ([FFF #158](https://factorio.com/blog/post/fff-158)).
- SQLite `AUTOINCREMENT` (`sqlite_sequence`) can drift after rolled-back optimistic inserts; avoid DB-generated IDs in replicated commands.

---

## 5. Cloudflare Durable Objects (WebSocket Hibernation, SQLite, Alarms) & Real-Time Frameworks

**Summary.** Cloudflare Durable Objects (DOs) provide a single-threaded, strongly consistent actor per room with embedded SQLite (GA April 2025) ([DO Release Notes](https://developers.cloudflare.com/durable-objects/release-notes/)). **tldraw sync** (`TLSocketRoom`) runs one DO per room with `SQLiteSyncStorage`, R2 for large binary assets, and **WebSocket Hibernation** (`setWebSocketAutoResponse` for ping/pong, debounced session snapshots in WebSocket attachments, `handleSocketResume()` on wake) ([tldraw sync](https://tldraw.dev/docs/sync); [tldraw PR #8070](https://github.com/tldraw/tldraw/pull/8070)). **PartyKit** (acquired by Cloudflare) wraps DOs with room primitives ([Kanopy Labs](https://kanopylabs.com/blog/partykit-vs-liveblocks-vs-durable-objects)); **Liveblocks** runs on Cloudflare Workers and adds managed storage, presence, and version snapshots ([Liveblocks Sync](https://liveblocks.io/blog/introducing-liveblocks-sync-the-sync-engine-for-the-agentic-web); [Zen Router](https://liveblocks.io/blog/introducing-zen-router-our-open-source-type-safe-router-compatible-with-cloudflare-workers)).

**Verified DO limits & lifecycle** ([Limits](https://developers.cloudflare.com/durable-objects/platform/limits/); [Lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/); [WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/); [Alarms](https://developers.cloudflare.com/durable-objects/api/alarms/); [SQLite API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)):

- **Storage**: **10 GB** per SQLite DO (Paid; 1 GB Free); **8 MB** max string, `BLOB`, table row, or KV key+value; **100 KB** max SQL statement; 100 columns/table; 100 bound params/query. Full storage throws `SQLITE_FULL` (reads and `DELETE` still succeed).
- **WebSockets**: **32 MiB** max received message (raised from 1 MiB Oct 2025) ([DO Release Notes](https://developers.cloudflare.com/durable-objects/release-notes/)). `ws.serializeAttachment()` max **16,384 bytes**, survives hibernation while connected, lost on close.
- **Hibernation & eviction**: hibernates after **~10s** idle _only_ with no `setTimeout`/`setInterval`, no pending `waitUntil`/I/O, and no Standard WebSocket API listeners (non-hibernateable DOs evict after **70–140s**). On wake/eviction/deploy, **all RAM resets** and `constructor()` re-runs; run schema init in `ctx.blockConcurrencyWhile()` (30s timeout; throw resets DO). Normal `sql.exec()` is synchronous/atomic without `blockConcurrencyWhile()`; use `ctx.storage.transactionSync()` for multi-statement transactions (`BEGIN`/`SAVEPOINT` SQL strings are disallowed).
- **Alarms**: **1 alarm per DO** (`setAlarm()` overwrites existing), at-least-once delivery, 15m wall time, up to 6 exponential-backoff retries (starting 2s). Check `getAlarm()` before setting in `constructor()` (runs _before_ `alarm()`).
- **Local dev & testing**: `wrangler dev` runs DOs locally via Miniflare/`workerd` and simulates hibernation since Wrangler 3.13.2 ([workerd #904](https://github.com/cloudflare/workerd/issues/904); [Local Dev](https://developers.cloudflare.com/workers/local-development/)). Automated tests use **`@cloudflare/vitest-plugin`** (replacing `@cloudflare/vitest-pool-workers`) with `cloudflareTest()`, local DO SQLite, alarm helpers, and `evictDurableObject()`—storage isolates **per test file**, not per `it()` ([Testing DOs](https://developers.cloudflare.com/durable-objects/examples/testing-with-durable-objects/); [Isolation](https://developers.cloudflare.com/workers/testing/vitest-integration/isolation-and-concurrency/)).

**Pitfalls.**

- **8 MB row/BLOB limit**: large `.dots` SQLite files can exceed 8 MB. Store snapshots in **R2** (or chunked ≤2 MB rows in DO SQLite) and transfer via HTTP rather than WebSocket frames (128 MB isolate RAM limit).
- **Timers defeat hibernation**: `setInterval` prevents hibernation and incurs continuous GB-s duration charges ([Lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/)).

---

## 6. Event-Sourcing Snapshot Cadence & Log Compaction

**Summary.** Event-sourced systems treat snapshots as replay caches ([Axon](https://docs.axoniq.io/axon-framework-reference/5.4/tuning/snapshotting/)):

- **EventStoreDB / KurrentDB**: Greg Young stores snapshots in a separate stream with `$maxCount = 1` for automatic scavenging; recovery loads the latest snapshot then replays `revision > snapshot.revision` ([Greg Young on SO](https://stackoverflow.com/questions/16359330/are-snapshots-supported-in-eventstoredb); [Kurrent Discuss](https://discuss.kurrent.io/t/snapshotting/65)).
- **Akka Persistence**: `RetentionCriteria.snapshotEvery(numberOfEvents = 100, keepNSnapshots = 2)` deletes old snapshots/events only _after_ the new snapshot commits ([Akka](https://doc.akka.io/libraries/akka-core/current/typed/persistence-snapshot.html)).
- **Axon & Event-Driven.io**: combine **event count** (typically 10–100), **replay time / log size**, and **idle/domain boundaries**; time-only triggers risk unbounded replay under bursts ([Axon](https://docs.axoniq.io/axon-framework-reference/5.4/tuning/snapshotting/); [Event-Driven.io](https://event-driven.io/en/snapshotting-strategies/)).

**Reusable & Pitfalls.** Because OpenMarch's referee does not run SQLite commands, a connected client must upload snapshots tagged `(snapshotSeq, checksum)` on referee request. Retain `keepNSnapshots = 2` before compacting `seq <= olderSnapshotSeq`. Too-frequent snapshots saturate uploads; too-rare snapshots slow v1 conflict reloads; premature compaction risks permanent data loss.

---

## 7. Version Pinning in Collaborative Apps

**Summary.** Deterministic replay breaks silently when mixed client builds share a room.

- **tldraw sync**: `TLConnectRequest` sends `protocolVersion` (`TLSYNC_PROTOCOL_VERSION`) and serialized `schema`; mismatches reject with `clientTooOld` / `serverTooOld` ([tldraw protocol.ts](https://github.com/tldraw/tldraw/blob/main/packages/sync-core/src/lib/protocol.ts)).
- **Accept-then-close WebSockets**: because browser/Electron WebSocket APIs hide failed HTTP upgrade bodies, servers (e.g., pedit, Jodit) accept the socket or `hello`, send a structured error, and close with terminal codes (`4002 CLIENT_OUTDATED`, `4003 SERVER_OUTDATED`) so clients stop reconnecting and prompt upgrade ([pedit PR #103](https://github.com/piconic-ai/pedit/pull/103); [Jodit Protocol](https://xdsoft.net/jodit/pro/collaboration/docs/protocol.md)).
- **Figma**: binary checkpoints embed schema versions ([Figma Rust Memory](https://www.figma.com/blog/supporting-faster-file-load-times-with-memory-optimizations-in-rust/)). _\[Unverified from first-party Figma docs\]_: Ex-Figma engineer and community accounts describe coordinated file-format `N -> N+1` reload/migration dances and version headers forcing stale browser tabs to reload ([ex-Figma dev on HN](https://news.ycombinator.com/item?id=36702939); [r/howdidtheycodeit](https://www.reddit.com/r/howdidtheycodeit/comments/1feyueh/how_does_figma_know_when_browser_clients_are/)).

**Reusable & Pitfalls.** Pin `protocolVersion`, `appVersion` (command-engine build), and `fileSchemaVersion` (SQLite schema) per session. Reject mismatches with terminal close codes (`4002`/`4003`) to prevent reconnect storms. Pinning only `fileSchemaVersion` without `appVersion` allows command-logic drift to desync peers.

---

## 8. Collaborative Undo in Server-Ordered Editors

**Summary.** Global undo overwrites teammates' work ([Liveblocks](https://liveblocks.io/blog/how-to-build-undo-redo-in-a-multiplayer-environment); [ProseMirror Collab](https://marijnhaverbeke.nl/blog/collaborative-editing.html)).

- **Figma & Liveblocks**: per-user undo stacks emit inverse property writes as new forward edits. Figma adjusts redo history at undo time so "undo N, copy, redo N" (with no intervening edits) is a no-op; Figma and Google Slides silently no-op when undoing edits to shapes deleted by others ([Figma Multiplayer](https://www.figma.com/blog/how-figmas-multiplayer-technology-works/); [Liveblocks](https://liveblocks.io/blog/how-to-build-undo-redo-in-a-multiplayer-environment)).
- **ProseMirror & Sun's Concurrent Inverse**: every step defines `step.invert(doc)`; `prosemirror-history` stores remote position maps to remap local inverses forward and rebuilds history tails when `prosemirror-collab` rebases unconfirmed steps ([Sun, TOCHI 2002](https://dl.acm.org/doi/10.1145/586081.586085); [prosemirror-history](https://github.com/ProseMirror/prosemirror-history/blob/40d274a74d0fc0787aeca03634a64d0c78f18a50/src/history.ts); [prosemirror-collab](https://github.com/ProseMirror/prosemirror-collab/blob/master/src/collab.ts)).
- **Replicache**: open discussion weighs Figma-style best-effort inverse vs. conflict-free refusal ([replicache#1008](https://github.com/rocicorp/replicache/issues/1008)).

**Reusable & Pitfalls for OpenMarch ("undo only your own newest step, refused if anyone edited after").** Checking `authorId` against the referee's `headSeq` is O(1) and avoids OT inverse remapping entirely. Still commit undo as a **monotonic forward command** (`seq = headSeq + 1`, e.g., `__undo { targetSeq }`) rather than truncating `headSeq` in place, so client cursors and snapshots stay monotonic. Guard against TOCTOU races (Client B commits while Client A's optimistic undo is in flight) with an authoritative `undo_refused` rejection triggering A's rollback, and decide explicitly whether a user may unwind multiple consecutive tail steps of their own.

---

## Recommendations

1. **Contiguous per-session `seq` + `(clientId, clientCmdId)` idempotency (`Replicache`, `Linear`):** Submit `{ type: "submit", clientId, clientCmdId, baseSeq, command: { kind, payload } }` with a persisted monotonic `clientCmdId`. Enforce `UNIQUE(client_id, client_cmd_id)` in DO SQLite; retries return the original `seq` without re-appending.
2. **Broadcast canonical commits to all peers including author (`Linear`, `Figma`):** Referee atomically assigns `seq = headSeq + 1` and `serverTs`, persists, and broadcasts `{ type: "commit", seq, authorId, clientId, clientCmdId, command, serverTs }`. Never call `Date.now()`, `CURRENT_TIMESTAMP`, or `Math.random()` inside command execution—embed all IDs/timestamps in the command envelope (`AoE`, `Factorio`).
3. **Version-pinned `hello` handshake with terminal close codes (`tldraw`, `pedit`, `Jodit`):** First frame: `{ type: "hello", protocolVersion, appVersion, fileSchemaVersion, clientId, lastSeq }`. Pin all three at session creation; on mismatch, send `{ type: "error", code: "version_mismatch", required, actual }` and close with `4002` (`CLIENT_OUTDATED`) or `4003` (`SERVER_OUTDATED`). Clients halt reconnects on `4002`/`4003`.
4. **Optimistic local apply + v1 conflict reload (`Replicache`, `Figma`, `Linear`):** Hold `confirmedSeq` and `pending[]` behind a single exclusive apply lock. On `{ type: "commit", seq, ... }`:
   - `seq === confirmedSeq + 1` matching `pending[0]` → pop `pending[0]`, advance `confirmedSeq` (zero-reload fast path).
   - `seq === confirmedSeq + 1` with `pending.length === 0` → execute locally, advance `confirmedSeq`.
   - Remote command wins `confirmedSeq + 1` while `pending.length > 0`, or sequence gap → discard speculative local DB, fetch latest snapshot + replay `seq > snapshotSeq`, and toast user that local edit was superseded.
5. **Logical `dbhash`-style SQLite checksum (`SQLite dbhash`, `Factorio`, `StarCraft`):** Hash replicated tables `ORDER BY table_name`, rows `ORDER BY primary_key`, encoding SQLite type tags (`NULL`/`INT`/`REAL`/`TEXT`/`BLOB`) and normalizing floats (fixed precision + `-0.0 -> 0.0`). Never hash raw `.sqlite` file bytes; exclude local-only metadata tables.
6. **Checksum cadence + auto-recovery desync bundle (`Factorio FFF #55/#158/#188`):** Emit `{ type: "checksum", seq, hash }` every **10 commands** and after **5s idle** (or every command if benchmarked <5ms). Referee compares hashes at matching `seq`; on mismatch, send `{ type: "desync", seq, expectedHash }` to auto-reload the diverging client and save a local diagnostic zip (canonical table dump + commands since `snapshotSeq`).
7. **Hybrid snapshot cadence: every 50 commands OR 512 KB log OR 5 min idle (`Akka`, `Event-Driven.io`, `Figma`):** When `headSeq - latestSnapshotSeq >= 50`, log bytes since snapshot `>= 512 KB`, or a 5-min idle DO alarm fires with unsnapshotted commands, referee sends `{ type: "snapshot_request", seq: headSeq }` to one healthy client (preferring latest committer). Client uploads `.dots` via **HTTP `PUT`** (not WebSocket) with `(seq, checksum)`. Keep **`keepNSnapshots = 2`** before compacting `seq <= olderSnapshotSeq`.
8. **DO SQLite layout + WebSocket Hibernation + 8 MB BLOB guardrail (`DO Limits`, `tldraw sync`):**
   - `session_meta(key TEXT PRIMARY KEY, value TEXT)` — pinned versions, `head_seq`, `latest_snapshot_seq`.
   - `commands(seq INTEGER PRIMARY KEY, client_id TEXT, client_cmd_id TEXT, author_id TEXT, kind TEXT, payload BLOB, server_ts INTEGER, checksum TEXT, UNIQUE(client_id, client_cmd_id))`.
   - `snapshots(seq INTEGER PRIMARY KEY, storage_ref TEXT, byte_size INTEGER, checksum TEXT, created_at INTEGER)` — store snapshot binaries in **R2** (or ≤2 MB rows in `snapshot_chunks(seq, chunk_idx, data)` when self-hosting without R2) to stay safely under DO SQLite's 8 MB BLOB limit.
   - Use **WebSocket Hibernation** (`ctx.acceptWebSocket`), keep `ws.serializeAttachment({ clientId, authorId, lastSeq })` <1 KB (16 KB limit), enable `setWebSocketAutoResponse` for `"ping"`/`"pong"`, use `ctx.storage.transactionSync()`, and schedule snapshot/compaction via **DO Alarms** (never `setInterval`).
9. **Reconnect catch-up vs. bootstrap threshold (`Figma`, `Linear`):** On `hello { lastSeq }`, if `lastSeq >= oldestRetainedSeq - 1` and `headSeq - lastSeq <= 100`, stream `{ type: "catchup", commands, headSeq }` over WebSocket. Otherwise return `{ type: "bootstrap", snapshotUrl, snapshotSeq, tailCommands, headSeq }` for HTTP snapshot download + replay of `seq > snapshotSeq`.
10. **Tail-only undo as a monotonic referee command (`ProseMirror`, `Liveblocks`):** Client sends `{ type: "undo", clientId, clientCmdId, targetSeq }`. Inside `transactionSync()`, referee verifies `targetSeq` is the active un-undone tail, `author_id === sender.authorId`, and no other user edited after it. If valid, commit `{ type: "commit", seq: headSeq + 1, command: { kind: "__undo", targetSeq } }` (applied via deterministic inverse or snapshot+replay to `targetSeq - 1`); else reply `{ type: "reject", clientCmdId, code: "undo_blocked_by_newer_edit", headSeq }`.
11. **Dual-adapter testing & CI determinism harness (`DO Testing`, `Figma`, `Factorio`):** Implement plain-TS `RefereeCore` over a synchronous store port (`InMemoryRefereeStore` + `DurableObjectSqliteStore`). Test the DO adapter with **`@cloudflare/vitest-plugin`** (including `evictDurableObject()` for hibernation recovery) and `wrangler dev`. Run a CI replay-equivalence test (Figma journal validation + Factorio save–load test) executing randomized commands live vs. snapshot+replay under `PRAGMA reverse_unordered_selects = ON` and asserting identical `dbhash` checksums at every `seq`.
