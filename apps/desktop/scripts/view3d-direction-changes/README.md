<!-- cspell:ignore noleg NOLEG STOPGO calib -->

# Direction change test tools (paused work)

Tools behind the "no leg switch at any direction change" work in the 3D View.
The issue that tracks it has the findings and what's left. They were run on
the owner's machine, so paths point at `/mnt/ssd/crab-reverse/noleg` and the
om-pose worktree there. Change them before you run anything.

| File                            | What it does                                                                                                                                                                                                                                       |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `make_show.py`                  | Builds the test show from the app's `_blank.dots`: 4 lanes (12, 8, 6, 4 to 5), each a trumpet and a snare, one segment per catalog row (W1–W12, D1–D13). Every segment returns to its start. Writes `<show>.segments.json` and `<show>.probe.json` |
| `planner-probe.test.ts.example` | Runs the planner over `probe.json` and writes what every marcher plays. Copy it into `src/view3d/core/marchers/__test__/` to run it. `NOLEG_LIVE=1` builds live changes from the shipped GLBs                                                      |
| `summarize.py`                  | Reads the probe output and lists, per segment and lane, what each change plays: a built clip, `LIVE`, `FADE` or `STOPGO`                                                                                                                           |
| `capture-scenario.mjs`          | om-capture scenario that follows one lane's snare at half speed and records the whole show. Its settings come from `config.json` next to it                                                                                                        |
| `rec-lanes.sh`                  | Records all four lanes in a row (`BUILD=1` builds the app first)                                                                                                                                                                                   |
| `overlay.sh`, `calib.py`        | Line video time up with show time by reading the playback overlay at two times                                                                                                                                                                     |
| `cut.py`                        | Cuts the four lane recordings into one labeled 2×2 video per segment                                                                                                                                                                               |
| `catalog_update.py`             | Fills the catalog page's Before and After slots with links                                                                                                                                                                                         |
| `turn_report.py`                | Summarizes om-pose `turns` report.json per size class against the loops' own numbers                                                                                                                                                               |
| `drum_change_sweep.py`          | Sweeps om-pose `body.change` between drum moves (crab loops, plain march) and measures each change against its loops: foot slide, straight knees, pops, feet and knee clearance, time airborne                                                     |
