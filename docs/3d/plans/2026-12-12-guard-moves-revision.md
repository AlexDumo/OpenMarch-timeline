# Guard moves, revision 1: modern positions, tosses by number, catch into the position

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rifle positions use modern color guard names and grips, a rifle or sabre toss is chosen by its number (rotations = counts), every toss is caught into a position the performer stays in, and two moves back to back never pop.

**Architecture:** The move system from box A stays. A move gains an end position; the planner keeps the performer there after the move. A toss's turns come from the cue's length. The rifle's positions are rewritten as right flat, left flat and vertical.

**Tech stack:** TypeScript, Vitest, the scrub page for contact sheets.

**Spec:** [2026-12-10-guard-moves.md](2026-12-10-guard-moves.md), as amended by the owner's rulings below (they override it where they differ). Author guide: [../guard/README.md](../guard/README.md).

## The owner's rulings (2026-12-11 and 2026-12-12)

1. References and vocabulary come from modern color guard and WGI or DCI choreography, never military color guard. Older military-derived names and poses may be rewritten.
2. When a piece is caught, the arms are already down in the catch position. The performer does not catch and then settle, and the hands do not go back to an earlier grip: "it should stay in the catch grip after a catch."
3. On rifle and sabre a toss is chosen by its number, and the number is its rotations. The number sets the height ("the height needs to be dynamic; it changes based on the height of the toss"; 30 ft is "way too high for a 6"). The time in the air follows from the height, so the catch count depends on the tempo: "they could just rotate the rifle faster", and a 6 at 120 bpm "would not take the full 6 counts". At fast tempos the counts usually match the number. Every catch is on a beat, never on an and.
4. While a piece is in the air the left arm is straight up and the right arm straight down outside the right leg (already built, `READY_ARMS`).
5. Rifle toss grips (already built): at the release the left hand is under the rifle a third back from the tip and the right hand on top of the butt; at the catch the left hand is on top of the edge of the tip and the right hand under at the neck.

Ruling 3 replaces the 2026-10-10 rule in technique.md that "a 3-count toss on 1 releases on 1 and catches on 3". Record the new rule there, dated, and mark the old one superseded. A cue of length L on count c now releases on the click of c and is caught on the click of c + L.

Later work the owner has named (2026-12-12), not built here, which this revision must not make harder: the performer turning or doing other body work under the equipment while it is in the air, and catching in positions other than right flat. So a move's catch position is data (`ends`), never assumed by the sampler or the planner, and nothing may assume the feet stand still during a move.

## Global constraints

- Work in the worktree `OpenMarch-3d-guard-moves`, branch `3d/guard-moves`. Don't push; don't open a pull request.
- `apps/desktop/src/view3d/core/` imports no three.js, React, Electron or database code.
- No migration and no change to `packages/core/src/cues/compile.ts`.
- No visible change for winds, battery, flag, swing flag or sabre performers with no Position cue. A rifle performer with no cue changes on purpose: the default becomes right flat.
- Never loosen a `checkMove`, `checkChange` or `guardArms` limit to make a move pass. Arms keep their thickness.
- The repo never names a reference video, channel or URL, and holds no home-directory path.
- Never use `git stash`. Don't run the whole suite: `pnpm --dir apps/desktop exec tsc --noEmit`, `pnpm --dir apps/desktop exec vitest run src/view3d src/field/three/figures`, `pnpm --filter @openmarch/core exec vitest run`, `pnpm format:check`, `NODE_OPTIONS=--max-old-space-size=12288 pnpm lint:check`, `pnpm spellcheck`.
- Commit messages describe the change. No AI attribution or co-author lines. American spelling.

## Review focus

1. **Two moves back to back.** A toss caught on a count and another released on that same count, half a count later, and one count later; a spin straight into a toss. No piece step above the jump limit anywhere. Test in Task 2.
2. **A show that stored an old value id** (`rifle.portArms`, `rifle.present`, `rifle.toss1`, `rifle.toss2`, `sabre.toss1`) still compiles and draws the renamed thing. Test in Task 1.
3. **A long toss at a slow tempo.** A 6 at 60 bpm is six seconds in the air: the rise is capped, the piece still turns six times and is caught on its count, nothing is NaN. Test in Task 2.
4. **A position cue while the performer is still in a catch position.** The catch position holds until the next lasting Position cue starts, then changes to it without a jump; the 2D figure shows the catch position, not the one before the toss. Test in Task 2.
5. **A toss cut short** by the show's end or an equipment change while the piece is in the air. No crash, no zero-length row. Test in Task 2.

---

### Task 1: Rifle positions in modern terms

**Files:**

- Modify: `apps/desktop/src/view3d/core/guard/rifle.ts`, `packages/core/src/cues/library/guardRifle.ts` and its per-family test, `packages/core/src/cues/library.ts` (the default Position for a rifle, and value aliases), `apps/desktop/src/view3d/core/guard/index.ts` if the default position hook needs it, the fixture behind `holdsUnchanged.test.ts` (rifle rows only), `docs/3d/technique.md`, `docs/3d/guard/README.md`, the scrub page's default URL state.
- Test: `apps/desktop/src/view3d/core/guard/__test__/rifle.test.ts`, `positions.test.ts`, the core library tests.

**What changes:**

| Old value                  | New value                   | Name / label          | The pose                                                                                                                                                                                                                    |
| -------------------------- | --------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rifle.portArms` (default) | `rifle.rightFlat` (default) | Right flat / "R flat" | Level across the waist, butt past the right hip, tip to the performer's left (the line the rifle has today). Right hand under at the neck, palm up. Left hand on top of the edge of the tip, palm down. Wrists below elbows |
| —                          | `rifle.leftFlat`            | Left flat / "L flat"  | The same line. Left hand under, a third of the rifle's length back from the tip, palm up. Right hand on top of the butt, palm down                                                                                          |
| `rifle.present`            | `rifle.vertical`            | Vertical / "Vert"     | Today's present pose, renamed                                                                                                                                                                                               |

- The rifle family's "up" (the hold a rifle performer has with no cue) is right flat. `carry` and `trail` become right flat too.
- Old ids keep working: a value alias map in the core library (`rifle.portArms` → `rifle.rightFlat`, `rifle.present` → `rifle.vertical`) is applied where a cue's value is looked up, so compile and the 3D View both see the new id. Aliased ids are not offered in pickers.
- `rifle.toss1`'s release and catch keys use the left flat and right flat grips (they already match the owner's ruling 5); its `from`/`to` in tests become right flat. Its behavior otherwise does not change in this task.
- `docs/3d/technique.md`: replace the 2026-10-09 rifle carry rule's grips with right flat, dated 2026-12-12; say that port arms and present were military terms and are gone. `docs/3d/guard/README.md`: the same names throughout.

- [ ] **Step 1: Write the failing tests** — right flat: right wrist below the rifle's line and at the neck landmark, left wrist above it within 0.05 m of the tip, the rifle level (|bellAxis.y| < 0.05), every hand within reach; left flat: left wrist below and a third back from the tip, right wrist above at the butt; `holdOf("rifle", "up")` equals `holdOf("rifle", "rifle.rightFlat")`; `guardPositionOf("builtin:rifle.portArms")` gives `"rifle.rightFlat"` and `"builtin:rifle.present"` gives `"rifle.vertical"`; the core library offers `rifle.rightFlat`, `rifle.leftFlat`, `rifle.vertical` and not the old ids; `defaultCueValue("position", "rifle")` is `builtin:rifle.rightFlat`; a compiled show with a stored `builtin:rifle.present` cue yields a segment the 3D planner draws as vertical; `checkChange` passes over every ordered pair of rifle positions; the fixture test still passes for every non-rifle family untouched.
- [ ] **Step 2: Run** the guard and core cue tests — FAIL
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run** the checks in Global constraints — PASS. Shoot `rifle.rightFlat`, `rifle.leftFlat`, `rifle.vertical` and the changes between them on the scrub page (sheets to `.scratch/guard-moves/sheets/`), open them, and confirm the grips read as over and under
- [ ] **Step 5: Commit** `feat(3d): rifle positions are right flat, left flat and vertical`

---

### Task 2: Tosses by number, caught into a position

**Files:**

- Modify: `apps/desktop/src/view3d/core/guard/move.ts`, `sample.ts`, `arc.ts`, `rifle.ts`, `index.ts`, `__test__/checkMove.ts`; `apps/desktop/src/view3d/core/marchers/hornChannel.ts`, `equipmentSpans.ts`; `apps/desktop/src/view3d/window/performers/performerChannel.ts`, `marchers/hornRows.ts`; `packages/core/src/cues/library/guardRifle.ts`, `guardSabre.ts` and their tests, the alias map; the scrub page; `docs/3d/technique.md`, `docs/3d/guard/README.md`, `docs/3d/performer-behavior.md`, `docs/3d/plans/2026-12-10-guard-moves.md` (the "Lengths and counts" section).
- Test: the tests beside each.

**Interfaces — the move format changes:**

```ts
// move.ts, in GuardMove.air
turns: number | "length";   // "length": one turn per count of the cue (rifle and sabre tosses)
turnSign?: 1 | -1;          // direction when turns is "setting"; default 1
// removed: catchEarly, minLength (a numbered toss needs neither). `turns: number | "setting"` — "setting" reads the cue's `turns` setting
// GuardMove
ends?: string;              // the position the move leaves the performer in, e.g. "rifle.rightFlat"
```

**Rules:**

- **The number.** `rifle.toss` has one cue setting, `turns` (a whole number from 1 to 10, default 1; 10 is the most for now, owner 2026-12-12): the toss's number. The move's `air.turns` is `"setting"`: the piece turns exactly `turns` whole turns in the air, however long the air is, so the spin rate is `turns / air seconds`. The setting travels from the compiled segment's settings to the work event (`work.turns`) and into the row name.
- **Timing.** A cue of length L on count c releases on the click of c and is caught on the click of c + L: L whole counts in the air, the catch always on a beat. The prep leads into c by `lead` counts. Minimum L is 1.
- **The natural length.** (Amended 2026-12-12 with the owner's height ruling, below.) A number's natural time in the air is free fall for the rise its height asks: `t = sqrt(8 * rise / G)`. `tossCounts` rounds that to whole counts at a tempo, a count at least, an exact tie going down; callers ask through `naturalCounts(move, { from, to, turns }, secondsPerCount)`, since the rise depends on the heights the toss leaves from and lands at. A rifle six out of right flat is 3 counts at 100 and 120 bpm and 5 at 180. The Position lane (a later box) uses it as the default length when a toss is placed; the scrub page uses it now. The cue library's `defaultLength` for `rifle.toss` stays 1. _The first version listed a nominal time per number (0.48 s for a 1 to 2.85 s for a 10) and took the height from it; that put a 10 at 40 ft._
- **One value per piece.** `rifle.toss` ("Toss", momentary, locked, default length 1) replaces `rifle.toss1` and `rifle.toss2`; `sabre.toss` replaces `sabre.toss1` (the value only: sabre has no move yet). Aliases map the old ids to the new ones. The move id is `rifle.toss`. `flag.dropSpin` and `flag.toss1` are untouched.
- **The catch is the position.** A move with `ends` is caught directly in that position's hold: at the catch the piece's frame and both hands are exactly `holdOf(family, ends)`. There is no settle phase after the catch for such a move; the row ends at the catch. `rifle.toss` ends in `rifle.rightFlat`. The hands leave the waiting arms and reach the catch grips, at the catch position's height, a quarter count before the catch and wait there: the arms are already down when the rifle arrives.
- **Staying there.** After a move with `ends`, the performer holds that position until the next lasting Position cue of theirs starts (a new compiled lasting segment from a different cue, or a different value), then changes to it by that cue's own transition. The value compile reports underneath the move does not bring the old position back. The 2D look follows the same rule. An equipment change still resets to the new piece's default.
- **Back to back.** A move starts from wherever the performer is: the catch position of the move before it, or the position underneath. When there is less time than `lead` between the previous event's end and this move's first click, the prep is shortened to the time there is; with no time at all (a release on the count of a catch) the toss releases from the position itself. No sample-to-sample step of the piece or a wrist may exceed `checkMove`'s limits across the join. A spin cut by a following move's prep ends the same way: from the pose it is in.
- **The arc: height follows the number.** (Amended 2026-12-12: the owner, "think about if a human could actually throw it 40 ft high. no, i'd guess max is more like 25-30 ft.") One table in `arc.ts` gives each number's peak, the balance point above the floor, in feet: 1: 5, 2: 6, 3: 7.5, 4: 9.5, 5: 12, 6: 15, 7: 18, 8: 21, 9: 24, 10: 27. The 10's cap is the owner's; the lower numbers are a first take. The arc's rise is what takes it from the performer's release and catch heights to that peak. The time in the air does not set the height: it nudges the rise in five steps (a tenth less, a twentieth less, none, a twentieth more, a tenth more), none within a quarter of the natural time and the most at one and three quarters times it. Between release, peak and catch the motion is a parabola in time for the time the cue gives: free fall at the natural length, slower or faster than gravity at others. _The first version took the rise from the time in the air inside a band of 0.6 to 1.5 times a nominal rise._
- **Rows.** The work row is named by move, start position, end position, length, the height's nudge step, a toss's number, and the prep when it is shorter than the lead (in quarter counts, rounded down): `work:rifle:rifle.toss:up>up:L3:h0:n6`. The nudge step is all the tempo changes about a row beyond its length in counts, so two rows that would bake the same have the same name.

- [ ] **Step 1: Write the failing tests**

```ts
// sample / rifle tests
it("a 4 cued for 3 counts takes three counts and turns four times", ...);   // inAir on (0, 3); net turn 4; caught at t = 3
it("a 1 is caught one count after its release", ...);
it("is caught exactly in right flat, and the row ends there", ...);   // hold at t = L equals holdOf("rifle","rifle.rightFlat"); moveSpan total = lead + L
it("has the hands at the catch grips a quarter count before the catch", ...);
it("tossCounts gives a six 6 counts at 200 bpm, 4 at 120 and 3 at 100", ...);
it("a six at its natural length peaks within 10% of its nominal rise (3.75 m)", ...);
it("a six stretched to twice its natural length stops rising at 1.5 times nominal and still turns six times", ...);
it("a single never rises more than 1.5 times its nominal 0.28 m", ...);
// planner tests (hornChannel / equipmentSpans / performerChannel)
it("stays in right flat after a toss from vertical until the next position cue", ...);
it("shows right flat on the 2D look from the catch", ...);
it("changes from the catch position by the next cue's own transition", ...);
// continuity through the real planner and sampler, 60 samples a count, at 90, 120 and 180 bpm
it.each([0, 0.5, 1])("two tosses %s counts apart never step above the jump limit", ...);
it("a drop spin straight into a toss never steps above the jump limit", ...);   // synthetic: a spin and a toss of one family in a test fixture
it("a toss cut by the show's end or an equipment change yields no zero-length event", ...);
// core
it("offers one toss value per weapon and resolves the old ids to it", ...);
```

- [ ] **Step 2: Run** — FAIL
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run** the checks in Global constraints — PASS. On the scrub page add a number (turns) control for a toss and a "natural length" button that sets the length from `tossCounts`; shoot `rifle.toss` for numbers 1, 2, 4 and 6 at their natural lengths at 120 and 180 bpm, a 6 at 120 bpm dragged to 6 counts, and two tosses back to back (add what the page needs to show a second move, or shoot through a small test show); open every sheet and confirm: the right number of turns, the peak where the ruler says that number belongs, left arm up and right arm down in the air, arms down at the catch grips before the rifle arrives, no movement after the catch
- [ ] **Step 5: Update the docs** named above, with the rulings dated and attributed to the owner; the guide's "known gaps" loses the back-to-back pop and the pop toss note, and its timing section is rewritten for numbered tosses
- [ ] **Step 6: Commit** `feat(3d): a toss is thrown by its number and caught into right flat`
