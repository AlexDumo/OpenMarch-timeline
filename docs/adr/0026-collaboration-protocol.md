# 0026: Collaborative sessions: a referee orders commands, every client runs them

- Status: proposed
- Date: 2026-12-21
- Scope: desktop app, behind the **Collaboration (experimental)** setting, off by default. First
  pass only: [docs/collaboration/first-pass-findings.md](../collaboration/first-pass-findings.md)
  records what was built and what was decided without the owner.
- Second pass (2026-12-21): [docs/collaboration/second-pass-findings.md](../collaboration/second-pass-findings.md)
  sends a person's edits as row changes (the loser re-runs), adds a watch-only role, comments
  stored by the referee, and soft claims and a count-change pause in presence. Its section "What
  this changes in ADR 0026" lists the sections affected; they are not rewritten here yet.
- Builds on: [0022](0022-mcp-server-in-desktop-app.md) (registry commands, one undo step per
  command, undo of your own newest step), [0018](0018-working-copy-saves.md) (working copies in the
  app's user data), [0010](0010-3d-view.md) amendment "reads as one snapshot" (a resolver never
  sees half an edit), [0012](0012-timeline-motion-model.md) §5 (change-log batches).
- Replaces the row-change design of the October spike (`research/collab-spike`, REPORT.md §4).
- Reviewed before building by an outside expert pass (14 findings, all folded in) and by research
  into Replicache, Figma, Linear, lockstep games and Durable Objects
  (`docs/collaboration/research/`).

## Context

Several people should be able to edit or watch one show at once. The owner settled the shape
before this record (brief of 2026-12-21):

- Collaboration is opt-in. A show stays local until someone chooses **Make collaborative**, which
  uploads it. A collaborative show needs a connection; there is no offline editing in a session.
- No CRDTs. A referee orders every edit. Positions are never sent; every client computes them.
- What travels is a **command**: one named, atomic, undoable edit with typed parameters (the
  registry commands of ADR 0022 §3). Row values and field values never travel. Merging fields is
  wrong for this model: stacking levels are derived, holds reach back to earlier pages, and
  inserting counts rewrites the beat positions of every later move.
- The referee only orders. It doesn't run edits or know the schema.
- Your own edits show at once. If the referee puts someone else's edit first, the client throws its
  local state away and reloads.
- Row ids stay as they are. The same snapshot plus the same commands in the same order should give
  the same ids on every client (tested, not assumed).
- A person can undo only their own newest step, refused if anyone edited after it.
- A session is pinned to one app version and one file version.
- The referee is plain TypeScript with an in-memory implementation, plus a thin Cloudflare Durable
  Object adapter.

The October spike synced row changes with last-writer-wins and passed its own bar. The owner chose
commands instead, because a row change records a _result_, and the motion model's results depend on
everything before them.

Most of the person's own edits in today's app don't go through a registry command yet: the
command layer is used by agents, Configure field and Align/Distribute, while drags, page edits and
most panels call `db-functions` directly inside `transactionWithHistory`. This record doesn't
refactor them (first-pass rule); §9 says what happens to them in a session.

## Decision

**In plain words**

- A session is a numbered list of edits kept by the referee, plus a copy of the show (a
  snapshot) taken at some point in that list.
- To join, a client downloads the newest snapshot and runs every edit after it, in order.
- To edit, a client runs the command at once and sends it. The referee gives it the next number
  and sends it to everyone, the sender included. Everyone runs it at that number.
- If someone else's edit got a number before yours, your copy is out of step. You reload: the
  snapshot plus the list, which now includes your edit at its real place.
- Every 50 edits, everyone sends a fingerprint (checksum) of the show. If fingerprints disagree,
  the clients reload.
- Who is where (page, playhead, playing, selected time, selected performers, cursor) is
  **presence**. It is sent separately, never stored in the list, and the referee passes it on
  without reading it.

Nothing in the protocol names moves, holds, shapes or any other part of the motion model. Commands
are opaque `{ id, params }` pairs to it, and presence is opaque JSON.

### 1. Words

- **Session**: one collaborative show on one referee. Identified by `sessionId` (10 characters,
  Crockford base32) and entered with a `token` (128 random bits, base64url) carried in the join
  link. Token = permission to join and edit; there are no accounts in v1.
- **Client**: one app window in a session. `clientId` is random, chosen by the client once per
  app run and per session, and kept across reconnects, so the referee recognises a resent submit.
  A restarted app is a new client (it can't undo the steps it made before).
- **Entry**: one numbered item in the session's log. `seq` starts at 1; the uploaded show is
  state 0. Kinds: `command`, `undo`, `redo`, `replace` (§9).
- **Head**: the highest `seq` the referee has given out.
- **Snapshot**: the show file (SQLite bytes) at some `seq`. An ordered `replace` is also a
  snapshot.
- **Confirmed state**: a client's show after running entries 1..n, in order, from a snapshot;
  `confirmed = n`. **Pending**: the client's own submits that have no confirmed place yet. A
  pending submit is **applied** if it is already in the client's local show.
- **Checksum** (state): the §8 hash of a show's authored tables. **Byte hash**: SHA-256 of a file's
  bytes, for transport. They are always separate, named fields.

### 2. Transport

- One WebSocket per client, `GET /sessions/:sessionId/socket?token=…`. Messages are JSON text
  frames, one message per frame, at most 1 MiB; bigger is refused with `too_large`.
- Files travel over HTTP, never over the socket:
  - `POST /sessions` with the show bytes creates a session (§3).
  - `GET /sessions/:sessionId/snapshots/:seq?token=…` downloads a snapshot.
  - `PUT /sessions/:sessionId/snapshots/:seq?token=…&clientId=…` uploads a snapshot the referee
    asked for (§7).
  - `PUT /sessions/:sessionId/uploads/:clientId/:clientSeq?token=…` uploads the file of a
    `replace` (§9). An upload no entry names is deleted after 10 minutes.
  - `GET /sessions/:sessionId?token=…` (the join preflight) returns the show name and the pinned
    `appVersion` and `fileVersion` (§11).
  - Both `PUT`s answer `200 { byteHash, size }`, so the client can check what arrived.
- At most 64 clients per session (a server option); one more is refused with `session_full`.
- Every client message has `type` and `v: 1` (protocol version). Another version is refused with
  `protocol_mismatch`.
- The referee sends `{ type: "head", head }` every 10 s on each socket (and answers a text
  `"ping"` with `"pong"`), so a client that missed an entry finds out (§5).

### 3. Making a show collaborative

`POST /sessions`, body = show bytes, headers:

```ts
interface CreateSessionHeaders {
    "x-openmarch-app-version": string; // "0.2.0": exact app version
    "x-openmarch-file-version": string; // the show's SQLite user_version, e.g. "21"
    "x-openmarch-show-name": string; // display only, URI-encoded
    "x-openmarch-checksum": string; // §8 checksum of the uploaded show
}
// 201 →
interface CreateSessionResponse {
    sessionId: string;
    token: string;
    joinUrl: string; // `${origin}/s/${sessionId}#${token}`, what people share
}
```

The uploader then joins like anyone else. Before uploading, the client:

- publishes its working copy (ADR 0018) so the show on disk is current;
- clears the undo and redo history of the copy it uploads, so no one can undo a step made before
  the session (it would have no owner);
- and from then on edits a **session copy** in `userData/collab/<sessionId>/`, not the person's
  file. The `.dots` file on disk stays as it was at upload. **Save a copy** writes the session's
  current show wherever the person picks.

### 4. Messages

Client → referee:

```ts
type ClientMessage =
    | {
          type: "join";
          v: 1;
          clientId: string;
          appVersion: string;
          fileVersion: string;
          user: { name: string }; // display only
      }
    | {
          type: "submit";
          v: 1;
          clientSeq: number; // per client: 1, 2, 3… with no gaps; (clientId, clientSeq) is the idempotency key
          baseSeq: number; // the client's `confirmed` when it applied this edit locally
          entry: SubmittedEntry;
      }
    | { type: "catchUp"; v: 1; fromSeq: number } // entries fromSeq.., paged
    | { type: "checksum"; v: 1; seq: number; checksum: string } // §8
    | { type: "snapshotUploaded"; v: 1; seq: number; checksum: string; byteHash: string } // §7
    | { type: "presence"; v: 1; state: unknown } // opaque, ≤ 8 KiB, §10
    | { type: "leave"; v: 1 };

type SubmittedEntry =
    | { kind: "command"; command: { id: string; params: unknown; context?: unknown } }
    | { kind: "undo"; targetSeq: number; expectGroup: number } // §6
    | { kind: "redo"; targetSeq: number; expectGroup: number } // §6
    | { kind: "replace"; byteHash: string; checksum: string }; // §9, file uploaded first
```

Referee → client:

```ts
type ServerMessage =
    | {
          type: "welcome";
          clientId: string;
          color: number; // index into the app's palette: lowest free index, kept on reconnect
          session: { sessionId: string; appVersion: string; fileVersion: string; showName: string };
          head: number;
          snapshot: { seq: number; checksum: string; byteHash: string; size: number };
          lastClientSeq: number; // the highest clientSeq of this clientId the referee has numbered
          members: Member[];
          presence: { clientId: string; state: unknown }[];
      }
    | {
          type: "refused"; // the join failed; the socket then closes with code 4001–4005, final
          code:
              | "version_mismatch" // 4002
              | "protocol_mismatch" // 4003
              | "session_not_found" // 4004
              | "bad_token" // 4001
              | "session_full"; // 4005
          message: string; // English, for logs; the app writes its own text from `code`
          required?: { appVersion: string; fileVersion: string };
      }
    | { type: "ordered"; entry: OrderedEntry } // to everyone, the submitter included (= its ack)
    | {
          type: "rejected"; // a submit that got no number
          clientSeq: number;
          code:
              | "stale_base" // replace whose baseSeq isn't the head (§9)
              | "not_newest_step" // undo/redo after someone else's edit (§6)
              | "unknown_upload" // replace whose file isn't there or doesn't match byteHash
              | "out_of_order" // clientSeq isn't lastClientSeq + 1
              | "too_large"
              | "rate_limited"
              | "malformed";
          message: string;
      }
    | { type: "catchUp"; entries: OrderedEntry[]; head: number; more: boolean } // ≤ 200 per page
    | { type: "catchUpFromSnapshot"; snapshot: { seq: number; checksum: string; byteHash: string; size: number } }
    | { type: "head"; head: number }
    | { type: "snapshotRequest"; seq: number } // §7
    | { type: "reload"; reason: "diverged"; seq: number } // §8
    | { type: "replaceRequest"; seq: number; reason: "diverged" } // §8: upload the whole show
    | { type: "members"; members: Member[] }
    | { type: "presence"; clientId: string; state: unknown } // relayed as is
    | { type: "error"; code: "malformed" | "too_large" | "rate_limited"; message: string };

interface OrderedEntry {
    seq: number;
    clientId: string;
    clientSeq: number;
    user: { name: string };
    at: number; // referee's clock, ms since epoch: display only, never read by a command
    entry: SubmittedEntry;
}

interface Member {
    clientId: string;
    user: { name: string };
    color: number;
    joinedAt: number;
    connected: boolean;
}
```

### 5. Ordering, "based on", and the reload rule

**The referee**, for each `submit`, in this order:

1. **Idempotency.** It keeps `lastClientSeq` for every clientId (stored, §12). `clientSeq ≤
lastClientSeq`: already numbered; it sends that entry back to this client only (or, if
   truncated, nothing: the client will see it in its catch-up, or, if it is older than the
   snapshot the client loads, inside that snapshot; see §7 Reconnecting). `clientSeq > lastClientSeq + 1`:
   `rejected out_of_order`. Only `lastClientSeq + 1` goes on.
2. Kind checks: `replace` needs `baseSeq === head` and its upload present with a matching byte
   hash (§9); `undo`/`redo` need no other client's entry after `targetSeq` (§6). A `command` is
   accepted at any `baseSeq ≤ head`: it is an intent and runs on whatever state it lands on.
3. It gives the entry `head + 1`, stores it with `lastClientSeq` and the sender's `lastSeq`, and
   only then sends `ordered` to every connected client in the session, in seq order. The sender's
   copy is its acknowledgement; there is no separate ack.

`baseSeq` says "I ran this on my confirmed state at `baseSeq`, plus my own pending edits before
it". It decides nothing for commands; it is kept for logs and for `replace`.

**The client** keeps `confirmed`, the list of pending submits (each: `clientSeq`, the entry,
whether it is applied) and a queue of received entries. It runs everything that touches the show
under one **session lock** (§5.1). For each received entry:

- `seq ≤ confirmed`: already have it; drop it.
- `seq > confirmed + 1`: a gap; hold it and send `catchUp { fromSeq: confirmed + 1 }`. The same
  happens when a `head` message says the referee is ahead.
- `seq === confirmed + 1`:
  1. It is my **oldest pending** submit and it is applied: it is confirmed. Nothing to run.
  2. Otherwise, if **no pending submit is applied**: run it (§5.1); it is confirmed. If it is mine,
     it leaves the pending list.
  3. Otherwise (I have an applied pending submit, and this entry isn't the oldest one): my copy ran
     things in another order than the referee. **Reload** (§5.2).
- A `rejected` for an applied pending submit: drop it from pending, reload, and tell the person
  (`stale_base` and `not_newest_step` have their own messages; anything else: "Your last change
  couldn't be sent and was undone").
- Submits are pipelined, so after one is rejected the referee answers every later one from the
  same client with `out_of_order` (its `lastClientSeq` didn't move). The client drops those too,
  waits until nothing it sent is outstanding, and numbers its next submit from the rejected
  `clientSeq` again.

**A command that refuses** when it runs (a typed refusal from its own checks, or `NothingChanged`)
is a no-op on every client, because every client refuses it from the same state. It keeps its
number. The client that sent it shows its refusal. **Anything else that fails** while running an
entry (an exception, `internal_error`, a second transaction) means this client may differ: it
reloads, and if the same entry fails again after a reload, it leaves the session with an error and
keeps a local copy.

#### 5.1 One path, one lock

- **The session lock** is held for the whole of: running an entry (from choosing its rule, through
  the command's reads and its write, to recording `confirmed`), and running a local edit (from the
  command's reads, through its write, to adding it to pending with its `baseSeq`). A command's
  reads happen inside it, so nothing lands between what a command read and what it wrote.
- **One code path.** A command in a session always runs as `runCommand(command, params, { surface:
"session" })`, both for the sender's own optimistic run and for everyone else's:
  1. The sender fills parameters from the selection and parses them as today (surface `person` or
     `agent`, with the mode checks of ADR 0022 §4 for the person who is acting).
  2. It sends `JSON.parse(JSON.stringify(parsed))` and runs **that**. If the round trip changes
     anything (`-0`, `NaN`, `Infinity`, `undefined`, a non-plain object), the edit is refused
     locally and not sent ("This edit can't be shared yet").
  3. Surface `session` parses the parameters with the command's schema, never fills from the
     selection, and skips every check that reads this client's UI (Basic/Expert, playing,
     Preview).
  4. What the sender's own state decided and the command can't take as a parameter yet travels in
     `command.context`, opaque to the referee: v1 sends the sender's Basic/Expert mode, which
     several commands read to choose what they write, and `idSalt`, a random string new ids are
     built from. Every client runs the entry as if in that mode, with that salt.
- An entry runs as **one** `transactionWithHistory` (ADR 0022 §4.5), so the resolver and the 3D
  View see it whole (ADR 0010, "reads as one snapshot"). Catch-up runs entries one at a time, each
  whole. A command that opens a second transaction in a session throws (`TwoStepsError`) and
  counts as a failure, not a refusal.

#### 5.2 Reloading

- The client blocks editing ("Catching up…"), drops its local copy, loads the newest snapshot it
  has or downloads one, runs every received entry after it, and resumes.
- Its pending submits are not lost: they were already sent, so they come back as `ordered`
  entries and run in their real place under rule 2. After a reload, every pending submit is
  **not applied**, and editing stays blocked until every submit sent before the reload is
  confirmed or rejected. The person may see their edit land a moment later, on top of the other
  person's.
- The reload keeps the person's view (page, playhead, selection of ids that still exist).
- Loading a snapshot (on join, reload or `replace`) opens the file as it is: no migrations and
  none of the data moves the app runs when it opens a show (default rows, figure baking,
  undo-trigger setup, change-log clearing). Those would write rows other clients never wrote. The
  session copy lives in `userData/collab/<sessionId>/show.dots` and is opened directly.

### 6. Undo and redo

- In a session, ⌘Z and Undo mean **undo my newest step**, ⇧⌘Z and Redo mean **redo my newest
  undone step**. The global undo of ADR 0022 §5 ("the newest step, whoever made it") is off.
- Each client keeps, in memory, the history group each of its **own** confirmed entries made (or
  none). A reload reproduces the same confirmed state, so the map stays right; an own entry that
  runs again after a reload records its group again.
- Undo is offered only when the client has no pending submits and its newest own step is on top of
  the undo stack. It submits `{ kind: "undo", targetSeq, expectGroup }`: `targetSeq` is the seq of
  the entry being undone, `expectGroup` its group. For redo, `targetSeq` is the seq of the undo
  entry being redone and `expectGroup` the top of the redo stack.
- **The referee refuses** `not_newest_step` if any other client has an entry after `targetSeq`. It
  checks this from each client's stored `lastSeq` (the seq of its newest entry), not by scanning
  the log, so it works after the log is truncated.
- **Every client**, when it runs the entry, checks that the top group of the undo stack (redo
  stack for redo) equals `expectGroup`, and otherwise treats the entry as a no-op. Group numbers
  are part of the show file and come out the same on every client (tested). Since every entry after
  `targetSeq` is the sender's own, the sender's view of the stack is exact and a reused group
  number can't belong to someone else.
- An undo is an entry like any other: it gets a number, everyone runs it, and the reload rule
  applies to it.

### 7. Snapshots and joining mid-session

- **When.** The referee asks for a snapshot every 200 entries, and 30 s after the last entry if
  there have been at least 20 since the newest snapshot. It sends `snapshotRequest { seq }` to one
  connected client (the one that joined first), naming a checkpoint seq (§8) at or after the head.
  If no upload has arrived by the next checkpoint, it asks the next client.
- **Taking it.** When that client's `confirmed` reaches `seq` with no pending submit applied, it
  computes the checksum and writes a copy of the show (`VACUUM INTO`) under the session lock, at
  exactly that seq, uploads it with `PUT …/snapshots/:seq` and sends `snapshotUploaded { seq,
checksum, byteHash }`. With an applied pending submit at that moment, it doesn't upload; the
  referee asks again.
- **Trusting it.** The referee keeps a snapshot only if its `checksum` matches the checksum another
  client reported for that seq (or the only one reported, when one client is connected) and its
  bytes match `byteHash`. A client that loads a snapshot computes its checksum before running
  anything after it; a mismatch is reported as a `checksum` for that seq and handled as §8.
- **Keeping.** The referee keeps the two newest snapshots and the log from the older one. A
  snapshot named in a `welcome` or `catchUpFromSnapshot` is kept at least 5 minutes after that,
  even if newer ones arrive. An ordered `replace` is a snapshot and counts in this.
- **Joining.** `welcome` names the newest snapshot. The client downloads it, checks it, sends
  `catchUp { fromSeq: snapshot.seq + 1 }`, runs the pages it gets until `more` is false, then
  follows the live stream (entries that arrive meanwhile are queued). If the log no longer holds
  `fromSeq`, the referee answers `catchUpFromSnapshot` and the client starts over from that one.
  The same happens when a client that fell behind is handed a `replace` whose file the referee
  has already dropped: it asks `catchUp` from that entry and gets the newest snapshot.
- **Reconnecting.** A reconnect is a `join` with the same `clientId`. The client keeps its show if
  `welcome.head ≥ confirmed` and the log still holds `confirmed + 1` (it asks `catchUp` from
  there); otherwise it reloads. It then resends its pending submits whose `clientSeq` is above
  `welcome.lastClientSeq`, in order, with their original `clientSeq`; the ones at or below it come
  back through the catch-up. One at or below it that hasn't come back once the client has caught
  up to the head was numbered before the snapshot it loaded, so it is already in the show: the
  client confirms it (without an undo group).

### 8. Staying in step: checksums

- **Checkpoints** are every `seq` divisible by 50.
- When a client's `confirmed` reaches a checkpoint with no pending submit applied, it computes the
  checksum under the session lock and sends `checksum { seq, checksum }`. Otherwise it skips that
  checkpoint.
- The checksum is SHA-256, hex, over:
  - the **authored tables**: every table except the excluded list (history, change logs,
    caches), in name order, rows in primary-key (or rowid) order, every column except the
    excluded columns (`created_at`, `updated_at`: clocks, never read by a command), each value
    written with its SQLite type (`null`, integer, real as the shortest round-trip decimal with
    `-0` written as `0`, text, blob as hex);
  - `sqlite_sequence`, if the file has one (no table uses `AUTOINCREMENT` today);
  - for each of the undo and redo stacks: the top group and the row count.

  The excluded tables and columns are listed in the client beside the checksum code and are part
  of the session's pinned app version.

- The referee keeps the first checksum it receives for a seq. When a later one differs, it sends
  `reload { reason: "diverged", seq }` to **every** client that reported for that seq and clears
  the recorded value. If the next checkpoint after that disagrees again, it sends
  `replaceRequest { seq, reason: "diverged" }` to the client that joined first, which uploads its
  whole show and submits it as a `replace` (§9); once ordered, it forces everyone onto one show.
  Every mismatch is logged with both values.

### 9. Writes that aren't commands: `replace`

Writes outside the registry commands can't be sent as commands. In a session each one is either
**blocked** with a message ("Not available in a collaborative session yet") or sent as a
**replacement** of the whole show:

1. Only with no pending submits. Editing is blocked from the start of the edit until the
   replacement is ordered or rejected.
2. The client runs the edit locally as today, then, under the session lock, computes the checksum
   and copies the show.
3. It uploads the copy with `PUT …/uploads/:clientId/:clientSeq` and submits `{ kind: "replace",
byteHash, checksum }` with `baseSeq = confirmed`.
4. The referee numbers it only if `baseSeq === head` (nobody edited in between) and the upload
   matches `byteHash`. Otherwise it rejects (`stale_base` or `unknown_upload`); the client
   reloads, which takes the person's edit back, and says so ("Someone else changed the show at
   the same moment. Your change wasn't kept; try again.").
5. Everyone else downloads that file (`GET …/snapshots/:seq`, since an ordered replace is a
   snapshot), checks its byte hash and checksum, loads it and continues.

A replacement is exact by construction (it is the sender's file), so it can't diverge. It is
heavy (the whole show, audio included) and refused on any concurrent edit, so with two busy people
it fails often. It exists so the app is usable while the person's edits move onto commands; each
path that moves to a command stops using it. Which paths replace and which are blocked is listed
in the findings doc and enforced in the client.

Writes that never run in a session (always blocked): opening, converting or repairing a file,
migrations, imports that make a new show, the app's own automatic writes on open, and writes that
change history in place (`amendLatestUndoEntry`, `flattenUndoGroupsAbove`).

### 10. Presence

- `presence { state }` from a client is relayed to everyone else as `presence { clientId, state }`.
  The referee keeps only the newest state of each client in memory, gives it to people who join
  (`welcome.presence`), and drops it when they leave. It never stores presence in the log or
  snapshots.
- At most 30 presence messages a second per client; extra ones are dropped (newest wins). Each
  state is at most 8 KiB.
- The state's shape belongs to the app and is versioned with it (the session pins the app
  version). Collaboration v1's shape is in `apps/desktop/src/collab/presence.ts`. Time in it is
  in beats plus the page's id (not seconds), so a tempo change by someone else moves everyone's
  marker with the music; a playing client also sends its speed so others can draw its playhead
  moving between messages. Clocks aren't corrected between machines in v1.

### 11. Versions

- A session is created with the creator's exact app version and the show's file version
  (`user_version`). `join` must match both exactly; otherwise `refused { code:
"version_mismatch", required }` and the socket closes with 4002, which the client treats as final
  (no reconnect loop). The app says: "This session needs OpenMarch {version}. You have {yours}.
  Update OpenMarch to join." (or, for a newer app: "This session was started with an older
  OpenMarch. Ask whoever started it to start a new one.").
- The joiner doesn't know the file version before it has the show, so it asks first: a `GET`
  of the session (the join link's preflight) returns `appVersion` and `fileVersion`, and the
  client joins with those. A `version_mismatch` after that is final.
- No migrations happen during a session.

### 12. What the referee stores, and restarts

- **Session meta:** sessionId, SHA-256 of the token, appVersion, fileVersion, showName, head,
  createdAt.
- **Clients:** per clientId: `lastClientSeq`, `lastSeq`, name, color.
- **Log:** one record per entry (`OrderedEntry`), from the older kept snapshot onward.
- **Snapshots and uploads:** bytes in chunks of at most 1 MiB, with seq, checksum and byte hash.
- **Checksums:** the first checksum per checkpoint seq, for the kept range.
- **Not stored:** presence, connections.
- An entry and the client's counters are stored together, before the entry is sent to anyone.
- **In-memory referee:** everything is lost when the process stops. Clients see the socket close,
  try to reconnect, get `session_not_found`, and say the session ended; the person keeps their
  local copy and can **Save a copy**.
- **Durable Object referee:** everything above lives in the object's SQLite storage. After a
  restart or eviction it loads from there; clients reconnect (§7). A submit that was stored before
  the restart is found again by `lastClientSeq`; one that wasn't is numbered after the restart.
  It uses WebSocket Hibernation and Alarms, never timers that keep it awake.

### 13. What every command must promise

A command is safe in a session only if its write depends on nothing but its parameters and the
show as it is inside its transaction:

- no clocks, random numbers or UUIDs in what it writes (an id or random value it needs is a
  parameter, or comes from a random salt the sender draws and sends in `command.context`, as
  new path point ids do, so an id that has left a route never comes back to it);
- no refusals that depend on this client's view: isolation (ADR 0022) ends when a session starts,
  and an edit that isolation would refuse is refused on the sender before it is sent;
- no reads of the selection, the playhead, settings, the window, the locale or any store, inside
  `run` (those belong in `fromSelection` or in parameters);
- no text from the app's language written into the show (default names are parameters);
- an `ORDER BY` on every multi-row read that feeds a write;
- no reads of the resolver except through a settled resolver inside the lock.

The findings doc lists which commands meet this today. The convergence harness runs with
`PRAGMA reverse_unordered_selects` flipped on one client to catch reads that rely on row order.

### 14. Left for later (deliberately)

- Accounts, sign-in, permissions, view-only links, removing people, session ownership.
- Claims or locks on parts of the show; presence only for now.
- Offline editing and divergence; reconnecting after a long gap is a reload.
- Smarter rollback than a full reload (undo own pending, run theirs, redo own).
- Trusting checksums by majority rather than first report; a server that can run commands to
  settle disputes.
- A short reservation so a `replace` isn't starved by a busy collaborator.
- Audio and images stored apart from the show file; snapshots carry them as they are.
- Migrations during a live session; upgrading a session to a new app version.
- Moving every person-facing edit onto commands, which retires `replace` for them.
- Keeping the session copy across app restarts (v1 rejoins from the referee as a new client).
- Production deployment, rate limits by account, size limits by plan.

## Consequences

- Correctness rests on **determinism**: the same snapshot plus the same entries must give the same
  show on every client. Checksums catch what slips through, and a reload repairs it.
- Every command becomes part of an outside contract: its id and parameters must mean the same thing
  to every client on the pinned version. Changing a command's parameters is a protocol change for
  sessions, handled by the version pin.
- Until person-facing edits move onto commands, many edits travel as whole-show replacements: heavy
  and refused on any concurrent edit.
- Undo in a session is per person. The global undo of ADR 0022 is unchanged outside sessions.
- The referee is small and schema-free; it can run anywhere.

## Verification

- `packages/collab` unit tests: ordering, idempotent and out-of-order resubmits, paged catch-up and
  catch-up from a snapshot, version refusal, undo refusal from stored `lastSeq`, `replace` with a
  stale base or a missing upload, snapshot trust and retention, the checksum mismatch path, and a
  restart of the Durable Object adapter from its storage.
- Convergence harness (`apps/desktop/src/collab/__test__`): two and three headless clients against
  the in-memory referee, scripted and randomised competing commands (counts inserted while
  someone moves performers, a held performer edited while someone works on a later page, undo
  after someone else's edit, reloads, reconnects). After every run all clients have identical
  checksums, byte-identical authored tables and the same resolved positions at every page
  boundary.
- Two desktop instances on one machine join one session through the in-memory referee and
  `wrangler dev`, and see each other's edits and presence.
- With the setting off, the existing suites pass unchanged.
