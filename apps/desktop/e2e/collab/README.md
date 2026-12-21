# Two windows in one collaborative session, end to end

`two-instances.mjs` drives two copies of the built desktop app through one collaborative session
(ADR 0026), against a real referee, and records it. It is a scenario script, not part of the
Playwright test suite: it runs on demand and writes screenshots, a screen recording and
`results.json` (one row per step, with what it measured).

Steps, with Alex on the left (A) and Sam on the right (B):

1. Settings > Experimental > Collaboration on in both, names Alex and Sam.
2. Alex: File > Make Collaborative…, then reads the invite link.
3. Sam: Join Session… on the launch page with the link. Both chips say Live; each shows the other.
4. Alex selects performers and runs Align vertically from the palette (a command); then drags
   performers on the field (a whole-show replace). Sam's window shows both.
5. Sam: Create page at playhead (F). Alex's window shows the new page.
6. Presence: Sam's pointer and selection in Alex's window, Sam's page and playhead, Alex follows
   Sam by clicking the avatar, Sam plays and Alex plays along, Esc stops following.
7. Undo: Alex's own newest change undoes in both windows; after Sam edits, Alex's Ctrl+Z and the
   greyed-out Undo say why it can't.
8. Both align at the same moment (both kept, one window reloads), then both drag at the same moment
   (one kept, the other refused with a message).

After every edit the script waits until both windows have confirmed the same entry and compares
their ADR 0026 §8 checksums and every performer's resolved position at beats 0–63.
`STEPS=short` runs steps 1–5 only.

## Running it

On a machine with a display, from `apps/desktop`, after building the packages and the app
(`pnpm turbo run build --filter='./packages/*'`, then `pnpm run build`):

```sh
DOTS=path/to/show.dots OUT=/tmp/collab-e2e node e2e/collab/two-instances.mjs
REFEREE=wrangler STEPS=short OUT=/tmp/collab-e2e-wrangler node e2e/collab/two-instances.mjs
```

Headless, in Docker (Xvfb two windows wide, the referee inside the container, the NVIDIA GPU
passed in when there is one):

```sh
apps/desktop/e2e/collab/run.sh <out-dir> memory     # builds first; add --no-build to skip
STEPS=short apps/desktop/e2e/collab/run.sh <out-dir> wrangler --no-build
```

`run.sh` uses the image named by `OM_E2E_IMAGE` (default `openmarch-e2e`): Debian with Node 24,
Xvfb, ffmpeg and Electron's libraries. The coordinates the script presses on the field fit the
fixture it was written against (76 performers on six pages, timeline mode) at the default window
size (`WIN=1280x880`); another show needs other coordinates.

## How it works

- **Two instances.** Each Electron gets its own user data folder through
  `OPENMARCH_USER_DATA_DIR` (`electron/main/collab/userDataDir.ts`). The override works in any
  unpackaged app, which includes this built-but-not-packaged one, so nothing extra is needed. The
  app is launched from the `apps/desktop` folder so it reports its real version, which a session
  pins.
- **The referee** is `node packages/collab/dist/cli.js` (`REFEREE=memory`) or `wrangler dev` with
  the Durable Object adapter (`REFEREE=wrangler`, local only: no account, no deploy). The script
  starts it unless `REFEREE_RUNNING=1`.
- **Reading state.** Under Playwright only (`PLAYWRIGHT_SESSION`), the app installs
  `window.openmarchCollab` (`src/collab/session/scenarioHooks.ts`): the session's status, the
  checksum under the session lock, and the engine's notices. Positions come from
  `window.openmarchResolver`. Where to grab a selection for a drag is read from the other window's
  presence halos, which draw it at the same place.
- **Output.** `screen.mp4` (both windows side by side), `screen-captioned.mp4` (with each step's
  name under it, from `captions.srt`), numbered PNGs, `results.json`, both apps' logs and the
  referee's log.
