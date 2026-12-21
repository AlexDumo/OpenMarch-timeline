# Trying a collaborative session on one computer

Two OpenMarch windows, each with its own settings and user data, editing one show through a
referee on `127.0.0.1:8787` (ADR 0026). Development builds only.

## Quick start

```sh
pnpm install
pnpm turbo run build --filter='./packages/*'
apps/desktop/scripts/collab-two-instances.sh
```

The script starts three things and stops them all on Ctrl+C:

1. The referee: `pnpm --filter @openmarch/collab serve` (in memory, `127.0.0.1:8787`). Needs the
   referee's `serve` script; until it is merged the script stops and says so. With a referee
   already running elsewhere, set `REFEREE_RUNNING=1`.
2. Instance A: `pnpm run dev` in `apps/desktop` on port 5199, with
   `OPENMARCH_USER_DATA_DIR=$TMPDIR/openmarch-collab-demo/a`.
3. Instance B: a second Electron on A's dev server, with
   `OPENMARCH_USER_DATA_DIR=$TMPDIR/openmarch-collab-demo/b`.

Each instance's user data starts empty every run. `KEEP_DATA=1` keeps it (settings, recent
files). `DATA_ROOT`, `DEV_PORT`, `REFEREE_HOST` and `REFEREE_PORT` change the folders and ports.

## In the windows

1. In both: Settings > Experimental > **Collaboration** on. The server field defaults to
   `http://127.0.0.1:8787`. Give each a different **Your name**.
2. In A: open or create a show, then **File > Make Collaborative…**. The dialog says the show is
   uploaded and the file on disk stays as it was. After it uploads, the window reloads into the
   shared copy (title "<show> (shared)") and shows the invite link with **Copy**.
3. In B: **File > Join Session…** (also on the launch page and in the command palette), paste the
   link, **Join**. B downloads the show and opens it as "<show> (shared)".
4. Edit in either window. The title bar chip says **Live**, **Catching up…**,
   **Reconnecting…** or **Session ended**; its menu has Copy invite link, Save a copy… and Leave
   session.

Undo in a session undoes only your own newest change, and only while nobody has edited after it;
otherwise Undo is greyed out with that reason. Show settings, music, flags, imported models and
3D View cameras say "Not available in a collaborative session yet" (see
[write-policy.md](write-policy.md)).

## How it works

- **Separate user data.** `OPENMARCH_USER_DATA_DIR` (or `--openmarch-user-data-dir=<dir>`) points
  the instance at its own folder before anything reads it, and the instance skips the
  single-instance lock (`electron/main/collab/userDataDir.ts`). A packaged app ignores both.
- **The session's show** is `userData/collab/<sessionId>/show.dots`, opened in place without a
  working copy, so the working-copy publisher (ADR 0018) never sees it and the person's own
  `.dots` is never written. It isn't added to recent files. The folder is removed when the session
  ends on this computer, and every `collab/` folder is cleared at startup (v1 never resumes a
  session after a restart).
- **Networking is in the main process.** The renderer's Content Security Policy allows no outside
  connections, so the WebSocket and the snapshot uploads and downloads run in main
  (`electron/main/collab/`) and are relayed over IPC (`src/collab/session/ipc.ts`). Main only
  talks to the server in the session's own link.

## Without the engine

Until the session engine (`src/collab/engine/`) is merged, Make collaborative and Join session
work up to opening the shared copy, but no edits travel: the chip stays on **Catching up…** and
the console says no engine is registered. `registerCollabEngine` in
`src/collab/session/sessionRuntime.ts` is where it plugs in.
