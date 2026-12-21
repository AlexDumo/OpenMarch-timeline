# Council 3: shared brief (read first)

You are one of four builders working in parallel for about 75 minutes on OpenMarch's real-time
collaboration prototype. OpenMarch is an Electron + React + SQLite desktop app for designing
marching band drill: performers on a field, pages and counts on a timeline synced to music.

## Where things are

- Your checkout is a fresh worktree made from the prototype branch `feat/cloud-collaboration-prototype`
  at 06545b4d5. Create your own branch from it: `git switch -c collab/<your-track>`.
- Read before coding: `AGENTS.md`, `apps/desktop/AGENTS.md`, `docs/adr/0026-collaboration-protocol.md`,
  `docs/collaboration/first-pass-findings.md`, then `apps/desktop/src/collab/` (engine, presence,
  session, ui, headless, **test**) and `packages/collab/src/` (referee, protocol, memory, node-server,
  store, Durable Object adapter). The two-instance demo/e2e lives in `apps/desktop/e2e/collab/`
  and `apps/desktop/scripts/collab-two-instances.sh`.
- Earlier research: `/mnt/ssd/collab-research/council-2/verdict.md` (architecture verdict) and
  `/mnt/ssd/collab-research/reports/Timeline editors live collaboration.md`.
- UI work: read `docs/conventions/ui-styling.md` and `docs/conventions/tablet-parity.md`; use
  primitives from `packages/ui/src/components/base` and icons from `@phosphor-icons/react`.
  Disabled controls must say why (no dead clicks).

## The owner's decisions (2026-12-21), which shape all four tracks

- Typical show: one main drill writer (owns the winds, the hard part); percussion and guard
  instructors adjust their own performers, sometimes at the same time on other pages. 2–3 people
  common, 5 at most. Same performers at once is rare (e.g. one makes a shape, another cleans it up).
- Others should see each finished edit when it lands; seeing a drag live is a nice-to-have.
- A watch-only seat that follows the writer: "Yes certainly".
- Comments, maybe drawings on the field, like Google Docs/PowerPoint; someone resolves them.
- Counts, tempo and music change rarely once writing starts; a one-second pause for everyone else
  while counts change is fine.
- Warn before editing performers someone else is working on ("Sam has Guard · Edit anyway"); a
  soft warning, never a hard lock.
- The owner has accepted the council-2 direction: send each finished edit's row changes, the loser
  re-runs its edit; no CRDTs; the referee only orders and never reads show data.

## Tracks (each a separate builder; stay in yours)

1. `changesets` — row changes on the wire + loser re-runs (council-2 verdict steps 1–2).
2. `claims` — soft performer-group claims with warnings + the count-change pause.
3. `watch` — watch-only seat that follows the writer.
4. `comments` — comments and drawings pinned to the field, with resolve.

Other tracks touch the same protocol and presence files. Keep your changes additive (new message
types, new optional presence fields, new files) so the lead can merge all four. Don't reformat or
reorganise shared files.

## Rules

- Node 24: `export PATH=/home/alex/.nvm/versions/node/v24.22.1/bin:$PATH`. Run
  `pnpm install --prefer-offline` first if `node_modules` is missing.
- Commit often on your branch with plain conventional messages (`feat(collab): ...`). NEVER add
  `Co-Authored-By`, "Generated with", or any AI attribution to commits or files; strip any trailer
  your tooling adds. Do not push anywhere. Do not open PRs or issues. Do not deploy to Cloudflare,
  create accounts, spend money, or post to Discord/Linear/GitHub.
- Don't touch motion-model issues #1208, #1458, #1460, #505, #1459.
- No database migrations / schema changes to the show file.
- Run only focused tests for what you change (vitest on the touched folders, the collab harness,
  `packages/collab` tests), plus `tsc` for the desktop app and lint on changed files. Do not run the
  whole desktop suite.
- GPU rendering only for anything visual (see `apps/desktop/e2e/collab/README.md`; Electron under
  Xvfb with `--ignore-gpu-blocklist --use-gl=angle --use-angle=vulkan --enable-features=Vulkan`).
- If a UI exists in your track, capture at least two screenshots (PNG) of it working across two
  instances, extending `apps/desktop/e2e/collab/two-instances.mjs` or writing a sibling script.
- Write `/mnt/ssd/collab-research/council-3/<track>/NOTES.md`: what you built, decisions you made
  and why, what you tested (commands + results), what's open. Put screenshots in the same folder.
- Time box: aim to be committed and reported in about 75 minutes. Working and narrow beats broad and
  broken. If something fundamental blocks you, write it down and stop rather than hacking around it.

## Your final reply

Branch name, worktree path, head commit, a short list of what works, tests run with results, the
screenshot paths, and open problems. No marketing; say plainly what you did not finish.
