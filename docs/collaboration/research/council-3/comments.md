# Council 3, track `comments`: comments and drawings pinned to the field

Branch `collab/comments` in `/mnt/ssd/worktrees/t3/OpenMarch/t3-1b36580b-57aefc81fb62baba`, made
from `feat/cloud-collaboration-prototype` at 06545b4d5.

## What I built

**Protocol** (`packages/collab/src/protocol.ts`, additive only):

- Client → referee: `{ type: "comment", v: 1, op }`. The op is one of `add` (id, anchor, text,
  strokes), `reply` (commentId, id, text), `resolve`, `reopen`, `delete` (author only).
- Referee → clients: `{ type: "comment", comment }` (the whole comment as it is now, to everyone,
  the sender included as its confirmation), `{ type: "commentDeleted", commentId }`, and, to the
  sender only, `{ type: "commentRefused", commentId, code, message }` (`malformed`, `too_large`,
  `too_many`, `not_found`, `not_author`).
- `welcome` has a new optional `comments?: SessionComment[]` holding every comment, resolved ones
  too. A latecomer gets them there, and a reconnect replaces its copy from there. There is no
  comment catch-up message: the whole set is small (capped below), so the welcome is the catch-up.
- `SessionComment`: id (client-made, so a resent add is recognised), author `{ clientId, name,
color }`, `at` (referee clock), `anchor` (opaque), `text`, `strokes: { points: number[] }[]`
  (field units, flat x/y pairs), `replies[]`, `resolved: { by, at } | null`.
- Caps: 500 comments per session, 4000 characters of text, 200 replies, 2 KiB anchor, 50 strokes
  and 8000 numbers of drawing per comment.

**Referee** (`packages/collab/src/comments.ts` + a small dispatch in `referee.ts`):
`applyCommentOp(store, author, op, now)` runs inside the store's transaction and returns what to
broadcast. The referee **never reads the anchor**: it is opaque JSON with a size cap, just as
presence is. Comments are not in the ordered log, not in snapshots, not in checksums, and never
touch `head` (a test checks this). Author name and color come from the stored client, not from
the message. A resent `add` or `reply` with the same id is idempotent. Only the author may
`delete`. Anyone may reply, resolve or reopen.

**Storage**: `SessionStore` gains `listComments / getComment / putComment / deleteComment`.
`InMemorySessionStore` keeps a map. `DurableObjectSessionStore` adds a `comments (id, at,
comment_json)` table (`CREATE TABLE IF NOT EXISTS`, so existing Durable Objects pick it up). This
is referee storage, not the show file: no show migration.

**Client engine** (`apps/desktop/src/collab/engine`): a new `CollabCommentsApi` in `contract.ts`
(`comments()`, `sendComment(op)` returning `"sent" | "offline" | "ended"`, `onCommentRefused`),
implemented by `CollabEngine`. The engine keeps a map, updates it on
`comment`/`commentDeleted`, replaces it from `welcome.comments`, and notifies subscribers through
the existing `changed()`. Nothing is queued while offline: the UI says it wasn't sent and keeps
the draft.

**UI** (`apps/desktop/src/collab/comments/`), connected in `sessionRuntime.ts` beside presence
(`connectCollabComments(engine, clientId)`). It renders nothing outside a session.

- Title bar (`CommentsButtons`, beside the facepile): **Comment** turns on the comment tool.
  **Comments** shows a badge with the open count and opens a popover list with Open/Resolved
  tabs. Each row has the author's color dot, name, "Page 3 · count 5", the text (or "(drawing)")
  and the reply count. Picking a row seeks the playhead to the comment's beat (its page and
  count) and opens its thread. The list also has a "Show resolved on field" checkbox. A row whose
  page was deleted is greyed out and says why.
- Field (`FieldComments`, in `FieldOverlay` after `FieldPresence`): pins show only on the page
  the playhead is on. They are faded when the playhead isn't on the count they were made at.
  Resolved pins are hidden unless "show resolved" is on or the thread is open. Each comment's
  strokes are drawn in its author's presence color.
- Comment tool: the next press on the field drops a pin and opens the composer card. The card has
  words, a **pen** toggle (drags draw freehand strokes), **Undo last line**, **Clear drawing**,
  Cancel and **Comment** (Ctrl/⌘+Enter sends). With the pen off, another press moves the pin. Esc
  cancels. The anchor records page id, beat, x/y in field units and the performers selected at
  the time.
- Thread card (`CommentThread`): page/count and the performer count, **Resolve**/**Reopen**,
  Delete (greyed out for others' comments, with the tooltip "Only Sam can delete this comment"),
  close, the comment and replies with color dot, name and age, and a reply box (Enter sends).
- Tablet parity: everything uses pointer events (mouse, touch and pen alike). The capture layer
  is `touch-none`, buttons use the base `Button` with `touch:` sizes, and the pin button grows
  to 44 px on touch. Field controls carry `data-field-control`, so the field's own navigation
  leaves their presses alone (the wheel still zooms while commenting).
- i18n: 41 `collab.comments.*` keys in `en.json`, with translator context in
  `i18n-meta/context.json` (`check:i18n` passes). Other languages are left to the translation
  agent.

## Decisions and why

- **Comments are session data, not show data, and not ordered.** They don't change the drill, so
  they need no ordering against edits and no checksum, and a lost race on them can't diverge a
  show. Last write per comment wins at the referee, and the referee broadcasts the full comment
  after each op, so clients converge by replacing the whole comment.
- **Saving comments into the show file is a later decision.** Today they live only as long as the
  session's referee storage (the Durable Object). "Save a copy…" does not include them. The open
  questions are whether a show file should carry a comment table (that would be a migration),
  whether resolved ones should be kept, and what an offline copy should show.
- **Watchers can comment.** `handleComment` deliberately checks no role. The watch track's role
  should gate `submit` (and `snapshotUploaded`/replace uploads), not `comment`. Merge note: if the
  watch track adds a role check in `handleParsedMessage` before the switch, `case "comment"` must
  stay outside it.
- **The anchor is opaque to the referee** (council-2: "the referee only orders and never reads
  show data"). Only this client defines its shape (`readAnchor` in `commentsStore.ts`), and it
  drops anchors it can't read.
- **Pins hang off page id plus beat**, not a count number, so they stay correct when counts are
  inserted earlier as long as the page survives. If the page is deleted, the comment shows in the
  list as "Its page was deleted" and disappears from the field. It isn't re-pinned.
- **Drawing is kept simple**: pen strokes only, with undo-last and clear. There are no shapes,
  colors or editing after sending. Each stroke is stored in field units, so it pans and zooms
  with the field.
- **Delete is author-only, resolve is anyone's.** This follows Google Docs.

## Tests run

- `packages/collab`: `npx vitest run src/__test__/comments.test.ts src/__test__/referee.test.ts
src/__test__/durable-object-store.test.ts` gave **20 passed** (7 new). They cover add, reply,
  resolve, reopen, own delete, refusals (not_author, not_found, empty, too long, odd points,
  someone else's id), idempotent resend, latecomer welcome, "never touches the log, head,
  checksums", any member (watcher) can comment, and the Durable Object store persisting comments
  across a restart into the next welcome.
- The full `packages/collab` suite did **not** finish within 500 s under the box's load (~100,
  four builders plus their e2e containers). The three files above, which include the referee and
  Durable Object tests, passed.
- `apps/desktop`: `npx vitest run src/collab/__test__/comments.test.ts` gave **1 passed**. It
  runs the real engine against the in-memory referee with headless clients A, B and C: A's
  comment reaches B, B's reply and resolve reach A, B's delete of A's comment is refused to B
  only, latecomer C gets it in its welcome, `confirmed` and the show checksum don't move,
  `assertConverged` holds, and A's delete reaches C.
- `apps/desktop`: `npx tsc --noEmit -p tsconfig.json` is clean (after building the workspace
  packages). `eslint` on every changed file is clean. `pnpm check:i18n` passes. Pre-commit hooks
  (prettier, cspell, i18n) passed on every commit.
- No UI component tests (not done; see Open).

## Screenshots

`two-instances.mjs` has new steps C1–C4 (`STEPS=comments` runs steps 1–5, then these):

- C1: Alex turns on Comment, presses the field, types, draws an arrow and a circle, and sends.
  Sam sees the pin and the 4 strokes.
- C2: Sam opens the pin and replies. Alex's open thread shows the reply.
- C3: The Comments list in both windows. Alex jumps from page 4 back to the comment.
- C4: Sam resolves it. The pins leave both fields, and Alex's Resolved tab and thread show "Resolved
  by Sam".

**Run 5 (`e2e/`) has every step green: 1–5 and C1–C4.** Screenshots, with both windows side
by side (Alex on the left, Sam on the right) unless a name is given:

- `e2e/12-comment-composing.png` (Alex): the composer card, with the drawing on the field.
- `e2e/13-comment-pin-and-drawing.png`: Alex's pin, hand-drawn arrow and circle in both windows.
- `e2e/14-comment-thread.png`: the open thread, with Sam's reply "On it", in both windows.
- `e2e/15-comments-list.png`: the Comments list (Open 1, "Alex · Page 2", 1 reply). Alex is on
  page 4.
- `e2e/16-comments-list-jumped.png` (Alex): after picking the row on page 4, Alex is on Page 2
  with the thread open.
- `e2e/17-comment-resolved.png`: after Sam resolves it, the pin and drawing are gone from both
  fields, and Alex's list shows Resolved (1).
- `e2e/18-comment-resolved-thread.png` (Alex): the resolved thread from the list, with a ✓ pin,
  "Resolved by Sam" and Reopen.

Runs 3 and 4 (`e2e-run3/`, `e2e-run4/`) found a real bug in C3: picking a row in the list didn't
move the playhead off page 4. `goToPage(a, 4)` had selected a page range in an isolated move, and
`seek` to the page's flag beat didn't land on the page. Fixed in ec0385f1a: picking a row now
ends isolation, selects the page's range as a page box click does, then seeks to the count if the
comment was made mid-page.

Runs 1 and 2 (`e2e-run1-loadfail/`, `e2e-run2-loadfail/`) failed for environmental reasons
before any comment code ran. The load average was 80–117 with other tracks' e2e containers, and
Electron's GPU process died ("GPU process gone", then the app's "low-quality mode" notice). Step 1
(the Collaboration setting) timed out, so no session was made.

Run it on a quieter box with:

```sh
STEPS=comments DOTS=/mnt/ssd/collab-research/e2e/in-memory/input.dots \
  apps/desktop/e2e/collab/run.sh <out> memory --no-build
```

## Open

- The C-step coordinates (arrow at y≈510, circle round the U row at (230, 553), pin at (560,
  470)) fit the presence fixture at 1280×880 only.
- No UI component tests (CommentsList, CommentThread, the capture layer).
- Comments aren't in "Save a copy…" or the show file (decision deferred, above).
- No notification when someone comments on your page, no @mentions, and no unread state.
- A comment's performers are stored but not highlighted on the field when its thread opens.
- Ops sent while offline are dropped, not queued. The composer says so and keeps the draft; a
  reply box keeps its text.
- The "N min ago" label doesn't tick on its own (it updates on the next render).
- Translations for languages other than English are pending.
