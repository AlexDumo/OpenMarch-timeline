# 0021: An MCP server in the desktop app lets agents edit the open show

- Status: proposed
- Date: 2026-12-06
- Scope: fork only (`AlexDumo/OpenMarch-timeline`), desktop app only.
- Spec: fork issue #1501, part of #357. Work it governs: #1502 (history actors and atomic
  steps), #1503 ("for agents" commands), #1504 (server, setting, read tools, preview), #1505
  (show setup tools). Related: #612 (agent undo and a proposal flow).
- Replaces the closed draft ADR 0008 (fork PR #373).

## Context

Band directors want an AI agent to do the slow parts of setting up a show: the field, marchers by
section, uniforms and colors, a background image, props. People who already use an agent (Claude,
Cursor, ChatGPT) want to point it at OpenMarch. A built-in assistant for everyone else comes later
and should use the same tools.

What the app has today:

- **No outside entry point.** ADR 0013 removed plugins because they ran with the editor window's
  full privileges, and asked that any new extension point be a new design with a defined API and a
  sandbox, in its own ADR. This is that ADR.
- **Actions are renderer code.** The action registry (`src/shortcuts/definitions.ts`,
  `registry.ts`) runs in the editor window. `runAction` returns only a "dispatched" boolean,
  `ActionArgs` is a flat string/number/boolean record, and handlers exist only while their React
  component is mounted. Basic mode hides an action by not registering it.
- **Edits and undo live in the renderer too.** `transactionWithHistory`
  (`src/db-functions/history.ts`) wraps each edit in one history group. The lock is not
  re-entrant. History rows are `(sequence, history_group, sql)`, with no actor or label.
- **ADR 0003 set the pattern for main asking the renderer to act:** one IPC channel, and the
  renderer runs only names on an allowlist.
- **The October spike** (branch `proto/command-contract`, findings in
  `apps/desktop/src/commands-proto/FINDINGS.md`) ran five commands from a dummy agent. Results
  with changed ids and refusals with reasons held up. Four things broke: flattening a batch into
  one undo group after the fact swallowed a person's edit made mid-batch, and an agent's undo took
  back the person's drag; a failed step left earlier steps applied; undo results carried `Set`s,
  which JSON turns into `{}`; and a raw SQLite error, SQL and all, reached the agent.

The draft ADR 0008 (#373) tried to settle the whole command system at once: dotted ids and
aliases, effects, a marcher query grammar, an adapter for all 103 actions, a few broad agent tools
including a generic "run these commands" batch, WebMCP and a hosted assistant. The spike showed
the batch and undo parts were wrong, and the owner has since decided the questions it left open.
This record is deliberately narrower: how outside agents reach the running app, what they may
touch, and the contract of a tool call. The registry's own shape is #1503's work.

## Decision

### 1. Where: an MCP server inside the running desktop app

- The Electron main process hosts a [Model Context Protocol](https://modelcontextprotocol.io)
  server. Agents connect to the app that's open and work on the show that's open. Their edits
  appear live and ⌘Z undoes them.
- It is **off by default**. A switch in a new **Agents** section of Settings turns it on. The
  choice is stored like other app settings and survives restarts. Turning it off closes the socket
  at once and ends every session; with it off, nothing listens.
- **Desktop only.** The web build and the iPad layout don't run it. They get the built-in
  assistant later. WebMCP (tools exposed by a web page to an agent in the browser) is a possible
  later addition, not part of this decision.
- **Main is only the transport.** The tools, their parameters, their checks and their results all
  live in the editor window's renderer, next to the registry, the history and the query cache.
  The built-in assistant will call that same renderer-side layer in-process, so the two clients
  can't drift apart.
- The server offers **tools only**. It doesn't offer resources or prompts and never asks the
  client for anything (no sampling, elicitation or roots), so a connected agent can't make the app
  start a model call.

### 2. Transport, port, discovery and authentication

- **Streamable HTTP** (the MCP spec's HTTP transport) at `http://127.0.0.1:<port>/mcp`, built on
  the official TypeScript SDK, `@modelcontextprotocol/sdk`, pinned in `apps/desktop/package.json`.
  It binds to `127.0.0.1` only: never `0.0.0.0`, `::` or a LAN address, so other machines can't
  reach it. It needs a client on MCP protocol version 2025-06-18 or later (the first with
  `structuredContent`, §6).
- **Port.** A fixed default port, chosen in #1504 and editable in the setting. If the port is
  taken, the server doesn't move to another one on its own, which would break the person's agent
  config without telling them. The setting says "Port … is in use" and offers to change it.
  Changing the port restarts the server, with a new token.
- **Token.** A random 256-bit token is made each time the server starts (each app launch, and each
  time the switch is turned on). It is held in main's memory and in the discovery file below, and
  never stored in the app's settings. Every request must carry `Authorization: Bearer <token>`.
  It is compared in constant time, and a missing or wrong token gets a bare `401` with no detail.
  While the server runs, the setting shows the token with a Copy button and a **New token**
  button. A new token rewrites the discovery file and ends every session; a call already running
  finishes, and anything sent with the old token after that gets `401`.
- **Browsers can't use it.** Three checks, each enough on its own against a web page:
  - A request that carries an `Origin` header is refused with `403`. Browsers send `Origin` on
    every cross-origin request and on every `POST`; MCP clients outside a browser don't. (The MCP
    spec asks servers to validate `Origin`; refusing all of them is the strictest form.)
  - A request whose `Host` isn't `127.0.0.1:<port>` or `localhost:<port>` is refused. A DNS
    rebinding page reaches the port under its own domain name, so its `Host` is that name.
  - `OPTIONS` gets `403` and no response carries CORS headers, so a browser never sends the
    cross-origin request that would carry an `Authorization` header, and a page can't read a
    reply. A page can't learn the token in any case.
- **Discovery file.** While the server runs, main writes `connection.json` (port, token, app
  version, process id) into an `agents` folder in the app's user data, readable only by the
  current user (mode `0600` on macOS and Linux; Windows user data is already per-user). It is
  written to a temp file and renamed into place, and deleted when the server stops. The app's
  single-instance lock means one app per user-data folder, so one file has one owner. A file a
  crash left behind is overwritten at the next start; until then the shim finds its process gone
  or its port refusing and reports the app as not running. Nothing else is written outside the
  show.
- **Stdio shim.** Some clients only start a local command and talk over stdin and stdout. For them
  the app's own executable runs with `--mcp-stdio`. Main checks for that flag first, before the
  single-instance lock and before any window, and then only relays. It pairs the SDK's stdio
  server transport with its Streamable HTTP client transport, so the HTTP session (the
  `Mcp-Session-Id` from `initialize`, the protocol-version header, replies streamed as events)
  is handled by the SDK, not by hand. One stdio connection is one HTTP session. It reads
  `connection.json` when it starts and again if the server answers `401` or stops answering
  (the app restarted), and then starts a new session; the client sees its next call fail once
  and reconnects. It exits when stdin closes. If the app isn't running or the setting is off, it
  answers with an error saying "Open OpenMarch and turn on Agents in Settings". It never starts
  the app or opens a show. Because it reads the current port and token, the stdio config never
  goes stale. The setting offers a ready-to-paste config for each kind of client.
- **Sessions and actors.** Each MCP session is one **actor**, keyed by an id main makes for the
  session and never reuses. Its display name is the client's `clientInfo.name` from `initialize`
  ("Claude Desktop"), trimmed to 40 characters with control characters removed; the name is only
  for showing. Undo ownership (§5) goes by the session id, so two windows of the same client are
  different actors and a client can't claim another's steps by using its name.
- **What the person sees.** While any session is connected, the app shows that an agent is
  connected and which one, with a way to open the setting and disconnect. Exactly where and how it
  looks is #1504's work.

### 3. One registry command per agent tool

- An agent **write** tool is a registry command flagged **for agents**. Keys, the palette and
  agents run the same code. Only flagged commands are listed, and a command is flagged only once
  it has typed parameters, returns a result, runs headless and has tests (#1503). There is no
  generic "run commands", "run script", SQL or action-by-name tool.
- **Read tools** (show summary, marchers and sections, positions on a page, props, uniforms, the
  person's current selection) and **`render_page_preview`** are agent-only tools in the same
  renderer layer (#1504). They aren't palette commands, they never open a history step, and a test
  checks that.
- **Undo** is one more tool, `undo_my_last_change`, with the rule in §5.
- The tool list is built from the registry and is the same for the whole run of the app; it doesn't
  change with the mode or the open show, so the server never sends `tools/list_changed`. A tool's
  input schema is JSON Schema generated from its declared parameters, and its description says
  when it is Expert-only.
- **No implicit selection.** Where the app's command acts on the selection by default, the agent's
  tool takes the ids as a required parameter. An agent that wants "what I've selected" reads it
  with the selection tool first, then passes those ids. So a person changing the selection while
  an agent works can't redirect a call already made.
- **Parameters are checked before anything runs.** Unknown parameters, wrong types and ids that
  don't exist in the open show are refused with `invalid_params` or `not_found`, naming the
  parameter.

### 4. How a call runs

1. Main checks the token, `Host` and `Origin`, and the body size (1 MB, or 14 MB for a tool that
   takes a file inline, since base64 adds a third).
2. Main queues the call. Calls from all sessions run one at a time, in order. A call that can't
   start within 30 s is refused with `busy`. Once started, a call isn't cut off: stopping it
   halfway through a write would leave the agent not knowing what happened.
3. Main sends it to the editor window over **one IPC channel pair**, `agents:call` (main to
   renderer, `{ callId, tool, args, actor }`) and `agents:result` (renderer to main), in ADR
   0003's style. The preload exposes `onAgentCall(callback)`, which returns an unsubscribe
   function, and `sendAgentResult(result)`. Main accepts results only from the editor window's
   `webContents`, and the renderer runs only names in its for-agents list. If the window reloads
   or closes mid-call, the call ends with `app_closed`.
4. The renderer checks, in order: a show is open (`no_show_open`); the session's show hasn't
   changed (`show_changed`, below); the mode allows it (`expert_only`); the command is available
   now (for example `playing`, or `read_only_view` in Preview); the parameters are valid.
5. A write tool runs as **one `transactionWithHistory`**: one atomic step. It either commits whole
   or leaves nothing applied. A command builds its step from `*InTransaction` bodies and never
   calls another command or opens a second transaction inside the first. The person's own edits
   land between agent steps, never inside one, because they wait on the same lock.
6. After the commit, the renderer awaits the query invalidations the write needs, so the next read
   sees the change, and then the tool's validators run, reading only. Their warnings go into the
   result (§6).
7. **The commit decides the result.** Anything that fails before or during the commit is a refusal
   and nothing was written. Once the commit has happened the result is `ok: true`, even if an
   invalidation or a validator fails afterwards; that failure becomes a `check_failed` warning
   and is logged. An agent is never told a write failed when it was applied.

**Which show.** A session is bound to the show open at its first call. If a different show is open
later, every call from that session is refused with `show_changed`, naming the show now open,
until the session reads the show summary. That read binds it to the show now open. So an agent
can't write into a show the person switched to without first looking at it.

**Mode.** Agents follow the app's Basic/Expert mode at the moment of the call. Expert-only tools
stay listed and are refused in Basic with `expert_only` and the reason. Agents can't change the
mode.

### 5. Undo: one shared history that records who made each step

As decided on #357 and #1502 (the 2026-11-01 decision on #612 still holds, with the actor added):

- There is **one history**. Each step records its **actor** (the person, an agent session, later
  the assistant) and a **label** ("Add 12 Trumpets"). Each agent tool call is exactly one step.
  Read tools make none.
- **⌘Z undoes the newest step, whoever made it.** The person's undo and redo are unchanged.
- **An agent may only undo its own newest step.** `undo_my_last_change` succeeds only if the
  newest step in the shared history belongs to that session. Otherwise it is refused with
  `not_your_step` ("The last change wasn't made by you") or `nothing_to_undo`. There's no agent
  redo; an agent that wants a change back runs the tool again.
- **Actor and label are kept in memory**, in the renderer, keyed by history group. They aren't
  written to the show file, so this needs no schema or file-version change. Sessions end when the
  show closes, so nothing needs ownership after a reopen; steps from before a reopen count as the
  person's. When a session ends, its steps keep their label and the client's name, but no session
  owns them any more, so only the person can undo them. If a later feature wants labels to survive a reopen (the Edit menu, say), storing them
  is a file-format change and needs its own decision.
- Batching after the fact (`flattenUndoGroupsAbove`) is not used for agent calls. Atomic steps
  come from running the call as one transaction (§4, step 5).

The Keep / Discard proposal flow in #612 is a later design pass. #1503 leaves room for it by
letting `run(ctx)` compute a result without writing it (a dry run), without building a preview.

### 6. Results and refusals

Every call returns an MCP tool result with `structuredContent` and the same JSON as text, for
clients that only read text. A refusal sets `isError: true`; it is still a tool result, not a
JSON-RPC error, so the agent's model sees the reason. JSON-RPC errors are kept for protocol
faults (an unknown tool, a malformed request). `render_page_preview` returns its picture as image
content (PNG, at most 1600 px on its long side) beside the JSON.

```jsonc
// Success
{
    "ok": true,
    "summary": "Added 12 Trumpets, T13 to T24.",
    "changed": { "marchers": [41, 42, 43] },
    "warnings": [
        { "code": "overlapping_marchers", "message": "T14 and T15 stand on the same spot.", "ids": [42, 43] }
    ],
    "show": "Fall 2027"
}

// Refusal
{
    "ok": false,
    "code": "expert_only",
    "reason": "Splitting a move is only in Expert mode. Ask the person to switch to Expert in Settings.",
    "show": "Fall 2027"
}
```

- **JSON-safe only.** Results contain plain objects, arrays, strings, finite numbers, booleans and
  `null`. No `Set`, `Map`, `Date` (dates are ISO strings), `undefined`, `NaN`, `Infinity` or
  `BigInt`. IPC's structured clone would carry a `Set` across intact and JSON would then turn it
  into `{}` silently, so main checks every result before sending it. A result that fails the check
  becomes `internal_error`, is logged, and fails tests.
- **Coded refusals.** `code` is a stable snake_case string an agent can act on. `reason` is one
  plain sentence in the app's language, written to be passed on to the person, and says what
  would make the call work. The codes this decision defines: `no_show_open`, `show_changed`,
  `expert_only`, `read_only_view`, `playing`, `invalid_params`, `not_found`, `not_your_step`,
  `nothing_to_undo`, `busy`, `cancelled`, `path_not_allowed`, `file_too_large`,
  `unsupported_file`, `app_closed` and `internal_error`; the warning code `check_failed` (§4, step
  7). Tools may add their own in their issue.
- **No raw errors.** An unexpected exception becomes `internal_error` with a generic reason. Its
  message and stack go to the app log (and to Sentry when the person allows error reports), never
  to the agent: they can hold SQL, file paths or show data.
- **Warnings** come from validators after each write: out of bounds, overlapping marchers, a
  section with no uniform, and so on (#1505). Each has a `code`, a `message` and the ids involved.
  They never fail the call. The agent can fix them itself and check with `render_page_preview`.
- `changed` lists the ids the step created or changed, by kind, so the agent doesn't have to read
  everything again.

### 7. What a tool may touch

- **The open show, through its command's own code**: the same code a person's click runs, and
  nothing else.
- **No other file access.** The only files a tool reads are an import's input, in the three ways
  below. No tool writes a file. There are no export tools in this decision; when they come,
  they write only to a place the person picks in a Save dialog.
- **Imports** (a background image, later a 3D model) get their file in one of three ways:
  - **The person picks it.** The tool opens the app's own Open dialog in front, titled with the
    agent's name ("Claude Desktop wants an image for the field background"). The call waits for the
    person and returns `cancelled` if they cancel.
  - **Inline bytes.** The agent passes the file's contents as base64 with its media type, up to
    10 MB. The same importer checks it as if the person had picked it (`unsupported_file`,
    `file_too_large`).
  - **A path in a folder the person allowed.** The Agents setting has a list of folders agents may
    read from, empty by default. The person adds one with a folder picker; it is stored with the
    app's settings. A path is accepted only if, after resolving symlinks and `..`, it lies inside
    one of them and is a file type the import takes. Anything else is `path_not_allowed`. The
    file is then opened once, checked to be the same file that was checked (device and inode), and
    read into memory with the size cap; the import works from those bytes, so swapping the file
    or a symlink after the check changes nothing.
- **No network.** No tool fetches a URL.
- **No shell, no code.** Nothing a tool receives is run as code, SQL or a shell command.
- **Not the app's settings.** Agents can't turn the server off or on, change the token, the allowed
  folders, the mode, privacy or any other app setting. They don't open, create, close, save or
  switch show files; the person opens the show they want the agent to work on.

### 8. Telemetry

When analytics aren't opted out, the app counts sessions and tool calls by tool name, result code
and client name. It never sends arguments, results or show content.

## Consequences

- **The desktop app can listen on a local port** for the first time. It is off by default, bound
  to `127.0.0.1`, behind a per-launch token and refuses browser requests. Anything running as the
  same user can read `connection.json` and connect; such a program could already read and change
  the show file directly, so the token mainly keeps out other users on the machine and web pages.
- **A confused or misled agent can only damage the open show, one undoable step at a time.** A
  show's text (marcher names, notes) reaches the agent's model and could carry instructions, so
  the limit of what tools can touch (§7) is the real safety boundary, not the agent's judgment.
  The working copy (ADR 0018) publishes edits to the show's folder within about 15 s, so undo, not
  closing without saving, is how a person takes back an agent's edits.
- **The token changes every launch.** Clients that use the stdio shim never notice. Clients set up
  with the URL and a header need the new token pasted after each launch.
- **Show content goes to whichever model the agent uses.** The setting says so where it's turned
  on.
- **The registry grows a contract.** A tool's name, parameters, result shape and refusal codes are
  an outside API once agents use them. Renaming a tool or a code breaks people's agents, so it
  needs a note in the release and, where cheap, an alias for a release.
- **Basic/Expert gating moves into commands.** Expert-only agent tools are listed and refused with
  a reason, instead of being absent, as #1503 requires of flagged commands.
- **New dependency:** `@modelcontextprotocol/sdk` in the desktop app's main process.
- **Calls are one at a time.** An agent can't run two edits in parallel; on this app's scale (one
  person, one show, a few calls a second at most) that costs nothing worth having.

## Verification

Each item lands with the issue that builds it.

- **Off means off (#1504):** with the setting off, a connection to the default port is refused;
  turning it off mid-session closes the socket and ends the session.
- **Transport (#1504):** unit tests that a missing or wrong token gets `401`; a request with an
  `Origin` header, a foreign `Host` or an `OPTIONS` preflight is refused, and a page on another
  origin in Electron's own Chromium can't get a reply; the server binds to `127.0.0.1` only;
  `connection.json` is written with owner-only permissions and deleted on stop; the stdio shim
  relays a whole session, including streamed replies, survives an app restart with one failed
  call, and fails with the "turn on Agents" message when the app isn't running.
- **Scripted client in CI (#1504):** an MCP client connects over HTTP and over the shim, lists
  tools, reads the show summary and gets a page preview.
- **Results (#1503, #1504):** a test runs every for-agents tool and read tool with valid and
  invalid parameters and checks each result is JSON-safe and each refusal has a known code and a
  reason. A thrown error with SQL in its message reaches the client as `internal_error` without it.
- **Commit boundary (#1503):** a validator that throws after the commit gives `ok: true` with a
  `check_failed` warning, and the step is in the history.
- **History (#1502):** a person's edit made while an agent call waits isn't folded into the agent's
  step; a tool that fails partway leaves nothing applied; `undo_my_last_change` is refused when the
  person edited last and succeeds when the agent did; read tools make no step. The desktop history
  tests pass.
- **Mode and show (#1503, #1504):** an Expert-only tool is refused in Basic with `expert_only`; the
  calls after switching shows are refused with `show_changed` until the session reads the show
  summary.
- **Imports (#1505):** a path outside the allowed folders, a symlink that escapes one, and `..` are
  refused with `path_not_allowed`; a file swapped for a symlink after the check is refused; an oversized inline file with `file_too_large`.
- **End to end (#1505):** from an external agent, "set up a 60-member show on an NCAA field with
  brass in red" works start to finish, each step one named undo step.

## Open questions for the owner's review

The record above takes a position on each; the owner's answer replaces it before acceptance.

1. **Token per launch** (§2). Clients set up with the URL and a header must paste a new token after
   each launch; the stdio shim isn't affected. The alternative keeps one token until **New token**
   is pressed.
2. **The switch survives restarts** (§1). The alternative turns it off when the app quits.
3. **No show files** (§7). Agents work only on the show the person opened. The alternative lets a
   tool create a new show through the Save dialog, as the AI brief's `create_show` did.
4. **Deletes are undoable, not confirmed.** When later slices add deleting tools, are undo and the
   live view enough, or does the app ask the person first?
5. **Allowed folders in slice 1** (§7). The alternative ships only the file picker and inline
   bytes, and adds allowed folders when someone needs them.
