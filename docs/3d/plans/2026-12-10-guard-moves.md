# Guard moves: flag, rifle and sabre animations and their cues

- Status: approved in outline by the owner, 2026-12-10 ("written moves", first move set);
  revised the same day after a builder's read (rulings marked "my call" are the planner's)
- Decision record: a draft that extends ADR 0015 (moves are built in, keyed in counts, no
  move data in the show file). It is not in the repo until Alex agrees to it and it gets a number.
- Issues: #1411 (draw the guard Position cues in 3D), #1297 (Position lane and editor)
- References: move vocabulary, counts, hand positions, equipment sizes and videos are in
  a reference pack kept outside the repo (ask the owner). It is not in the repo because it
  names source media. The rules that matter are copied into
  [technique.md](../technique.md), in words, as each move is built.

## Why

A designer can already say "rifle single toss on count 5": the cue library has the value
and the show file stores it. The 3D View ignores it. Every guard performer stands in one
fixed pose for the whole show, so a guard feature, a toss on a hit, or a flag phrase can't
be seen or timed. This work makes the guard's equipment move, and gives the designer a
place on the timeline to put those moves.

## Goals

1. Guard Position cues draw in the 3D View: the positions (set, port, present and the new
   ones below) and the momentary moves (spins and tosses).
2. A move is on time the way staff count it: a toss releases on its first count and is
   caught on its last, and the hold resumes on the next count (technique.md, "Counting
   and facing").
3. A move works at any cue length and any tempo without a separate asset per length.
4. A designer can place, stretch, move and delete Position cues on the timeline.
5. Each move can be checked by eye against a reference video, count by count.

## Non-goals (this round)

- Exchanges (a piece passed or thrown to another performer).
- Double swing flag work and left-hand-only tosses. The renderer has one prop bone, on
  the right hand.
- Importing work from `.3dz` or `.drl`. Those files carry no toss or spin data.
- Cloth simulation. The silk stays a shader effect (ADR 0010 D-17).
- A user-facing format for writing new moves. Moves are built in.
- Body choreography under the equipment (lunges, turns, dance). The feet keep following
  the drill.

## Anti-goals

- A move that floats: a catch that lands off the count, or a piece that slides in the
  hand while the performer marches.
- A piece that passes through the body or the head on a normal-size performer.
- A cost per guard performer that drops the frame rate of a full band.

## What exists (timeline/main at c3c701124)

- Models: `view3d/core/instruments/guard.ts` builds `flag6`, `swingFlag`,
  `doubleSwingFlag`, `rifle`, `sabre` in an instrument frame: origin at the right-hand
  grip, +Z along the pole or blade.
- Holds: `view3d/core/instruments/holds.ts`. `HoldState` is `up | carry | trail`; each
  family has one arm pose per state. `poseArms` (`window/performers/marchers/armPose.ts`)
  turns a `Hold` into arm bone rotations.
- Channel: `core/marchers/hornChannel.ts` turns compiled Position segments into
  `HornEvent`s. `hornHoldOf` knows only the three horn values, so every guard value
  "keeps the hold underneath".
- Bake: `render/channelBake.ts`. A Horn row is a hold (one sample) or a slerp between two
  holds. `HornRowSpec.propPath` lets the prop bone leave the hand, played with
  `propInBody`. Only tests use it. Rows are baked lazily by name (`hold:…`, `trans:…`,
  `window/performers/marchers/hornRows.ts`).
- Silk: a stateless vertex-shader wave driven by the show clock, ground speed and turn
  rate (`core/instruments/silkWave.ts`). It follows the prop bone.
- Cues: `packages/core/src/cues/library.ts` has `flag.set`, `flag.port`,
  `flag.dropSpin`, `flag.toss1`, `rifle.portArms`, `rifle.present`, `rifle.dropSpin`,
  `rifle.toss1`, `rifle.toss2`, `sabre.set`, `sabre.toss1`. Values are checked in code,
  so a new value needs no migration.
- Timeline lanes: `moves | equipment | facing | visible`. No Position lane.
- Known wrong today: a flag performer draws the present pose although the cue default is
  `flag.set`. The window's default hold is `up` (`DEFAULT_HOLD` in `windowHorn.ts`, also
  read in `performerChannel.ts`, `Performers.tsx` and `figureLooks.ts`), and
  `planHornChannel` ignores a default segment's value.
- Skeleton: 23 bones, no fingers or wrists.

## Approaches

1. **Written moves (chosen).** A move is data keyed in counts: where the piece is, which
   hand holds it where, and for a toss the release, the turns and the catch. The player
   computes the arc from the time in the air and solves the arms onto the grip points.
   It stretches to any length and tempo, uses the bake hook that is already there, and
   can be unit-tested and reviewed as code.
2. **Capture from video through om-pose.** Rejected: om-pose tracks bodies only, a
   spinning rifle blurs at 30 frames a second, the skeleton has no hands to track, and
   tutorial footage is not ours to ship. Videos are used as timing references instead.
3. **Hand-keyed clips in Blender.** Rejected: it needs a new prop rig and exporter, one
   clip per move per length, and it can't be reviewed or tested as code.

The owner picked 1 on 2026-12-10.

## Design

### A move

A guard move is a plain-data description in `view3d/core/guard/` (no three.js, no React;
the `core/` boundary of ADR 0010 D-1). One file per family holds that family's moves, and
a registry maps a cue value id to its move. A move says:

- the cue value it plays (`builtin:rifle.toss`) and the family it fits;
- the position it starts from and the position it ends in;
- its natural length in counts and how it meets another length (below);
- keys at count offsets: the piece's pose in body space, and for each hand either a grip
  point along the piece or a free target (a follow-through, a ready-to-catch hand);
- for a toss, one air phase: release key, catch key, turns, and plane (toaster,
  parallel or 45).

A pure sampler answers, for a move, a cue length, a tempo and a point in the move: the
piece's pose, the two hand targets, and a head tilt. Everything else is built on that
function, including the tests and the scrub page.

The exact types are the builder's to settle. The requirement is that the three move
agents can each add a move by editing only their family's file.

### Lengths and counts

Rewritten 2026-12-12 for the owner's rulings of that day
([the revision plan](2026-12-12-guard-moves-revision.md)); the first version had a toss
caught on the cue's last click, with catches on an "and" and a settle after the catch.

- **Toss:** a rifle or sabre toss is chosen by its number, a whole number from 1 to 10:
  its rotations in the air. The number is a setting of the cue (`turns`), not a value
  of its own, so there is one toss value per piece.
- **Its counts:** a cue of length L on count c releases on the click of c and is caught
  on the click of c + L: L whole counts in the air, and every catch on a beat. The prep
  leads into c. The shortest toss is one count.
- **Its prep and the dip:** the rifle toss's prep is a count and a half. On the count
  before the release the rifle is at the dip (owner, 2026-12-12): 45 degrees to the
  ground, the tip and the left hand down, the butt and the right hand up. It gets there
  over the half count before, and swings up from it through level to the release over
  the count after, gathering speed. The dip's size is data on the move.
- **Its natural length:** a number's natural time in the air is free fall for the rise
  its height asks (below), and the length it takes at a tempo is that time in whole
  counts, never under one, an exact tie going to the fewer (`tossCounts`): at 120 bpm a
  six is 3 counts and a ten is 5. The Position lane (a later box) offers it as the length
  when a toss is placed; the cue library's default length stays 1.
- **The turns** are always the number, however long the air is: a shorter or longer cue
  spins the piece faster or slower.
- **The catch is a position.** A move names the position it leaves the performer in
  (`ends`). A toss is caught directly in that position's hold: the piece's frame and both
  hands are exactly the position's at the catch, the row ends there, and nothing settles
  afterward. The hands are on the catch grips, at the catch position's height, a quarter
  count before the piece arrives. The rifle toss ends in right flat.
- **Staying there.** After a move with an end position the performer holds it until their
  next lasting Position cue starts, and changes to that by the cue's own transition. The
  value the compile reports underneath the move does not bring the old position back.
  The cue compile is not changed: the planner tells the segment underneath going on (the
  same cue) from a new one.
- **Back to back.** A move starts from wherever the performer is. With less time than its
  prep since the move before it ended, the prep is shortened to the time there is, and
  with none the toss leaves from the position itself.
- **Spin:** loops. A cue of length L spins for L counts and stops in its end position.
  A drop spin is half a turn per count on flag and one turn per count on rifle and sabre
  (technique.md). A flag drop spin of odd length spins for L - 1 counts and stands
  upright on the last one. A spin has no end position of its own: it blends in from the
  position underneath and back to it, or into the one that arrives as its cue ends.
- **Position:** lasting, as today. Moving between two positions takes the cue's
  transition length.
- **Between two guard positions** the piece's pose is interpolated and both hands stay
  on their grip points, through the same sampler as a move. A hand that is on top of the
  piece in one position and under it in the other lets go and goes round the outside of
  it, one hand at a time. The plain arm slerp of the horn transition rows lets a hand
  leave a 6 ft pole, so guard positions don't use it.

### The arc

Rewritten 2026-12-12 with the section above.

The piece's balance point follows a parabola from release to catch while the piece turns
about it at a constant rate, its number of times. The height follows the number (owner,
2026-12-12, replacing a first rule that took the height from the time in the air and put
a ten at 40 ft): one table gives each number's peak above the floor, 5 ft for a single
to 27 ft for a ten, 15 ft for a six. The ten's 25 to 30 ft is the owner's cap; the rest
is a first take. The rise of the arc is what takes it from the performer's release and
catch heights to that peak. The time in the air only nudges it, in five steps up to a
tenth of the rise either way, so a six peaks at about 15 ft whether it is caught on 3 counts or 4.
At its natural length the vertical motion is free fall; at other lengths it reads slower
or faster than gravity, which is accepted, and the scrub page says when it is far off.

Bake rows are keyed in counts, and the row name carries the length, the number and the
nudge as one of five steps, so tempos that bake the same arc share a row. Balance points: rifle
near the bolt, sabre toward the hilt, flag near the middle of the pole.

### In the renderer

- `HornEvent` gains a kind for a move: which move, its length, where it starts. The
  planner emits one for a momentary Position segment whose value has a move, and a hold
  for a guard position value. Values with no move still keep the hold underneath.
- Guard positions stop being squeezed into `up | carry | trail`. A guard Position value
  maps to its own hold pose. Fix the default while there: a flag performer with no cue
  draws `flag.set`.
- A new kind of Horn row samples a move: at each sample the arms are solved onto the
  sampler's hand targets and the prop bone takes the sampler's pose. `poseArms` aims
  bones at a wrist and an elbow it is given; the elbow solve is private to `holds.ts`
  (`elbowFor`, `armTo`), so it is exported and each hand target carries a fingers
  direction and an elbow hint. Rows are named `work:…`, like `hold:` and `trans:`.
- **Requirement:** today the whole bake texture is rebuilt whenever the set of row names
  changes (`useMarcherBodies.ts`). Dragging a toss's end, or a tempo ramp, must not
  rebuild it at every step. The builder chooses how: coarse tempo buckets, a height
  scale applied when the row is played, a debounce, or an incremental bake.
- The piece is positioned by the move for the whole row, in the hand or in the air, so
  hand-to-hand passes need no second prop bone.
- **Requirement:** the piece must not slip against the hands while the performer marches,
  and a toss thrown on the move travels with the performer. `propInBody` as it stands
  takes the prop out of the chest's motion, so the builder decides whether the move's
  pose is chest-relative, body-relative, or switches at release and catch.
- The head tilts up to follow a toss; the neck and head already belong to this channel.

### Silk

_Revised 2026-12-12, after the owner's "silk needs some movement and should have some
physics" (2026-12-11)._

The silk stays a stateless vertex shader, with no simulation and nothing stored between
frames. Its droop and turn terms are replaced by a strip model driven by gravity and the
pole's recent motion. Per silk per frame, the CPU reads the silk's bone from its bake row
at the current count and at two earlier instants (0.12 s and 0.30 s back, converted to
counts by the local tempo) and hands the shader where the pole's two ends were. A
position difference over a window is an average velocity, so the silk has a short memory
without state: scrubbing, playing backward, jumping and video export all draw the same
silk for the same count.

_As built (2026-12-14) it reads five earlier moments, every 0.12 s back to 0.6 s in time
through the tempo map, and settles in about 0.6 s: [props-spec.md](../props-spec.md)
section 7 has what is built._

- It hangs toward the real ground at any pole angle, streams opposite the motion, curls
  behind in a spin, carries on briefly when the pole stops and settles in about a third
  of a second, and floats in a toss.
- It does not wrap the pole, fold, collide with itself or avoid the performer's body.
  The ground is a height clamp. No wind.
- It needs nothing from the move sampler: spins, tosses, preps and position changes all
  reach it through the baked rows.
- ADR 0010 D-17 ("no cloth simulation") still holds. Its list of the wave's inputs and
  its fixed defaults for turn coupling and droop stop being true, as does section 7 of
  [props-spec.md](../props-spec.md); the ADR's owner decides that change before box E
  merges.

### Cues and the timeline

- New library values for the first move set (below). No migration. An older build shows
  an unknown value as a flag, as ADR 0015 already accepts.
- A Position lane next to the Equipment lane, built the same way
  (`components/timeline/cues/EquipmentLane.tsx`, `cues/equipmentLane.ts`,
  `useCueCommands.ts`): place a cue for the selected performers, drag a momentary cue's
  end to change its length, move it, delete it, with ⌘K actions and the right-click menu.
  It covers every Position value, winds and battery included.
- The lane follows the Facing lane's keyframe model, as #1297 says, including an
  editable transition length on a lasting cue. Where the issue and the compile disagree
  about which side of the count a transition sits on, the compile wins.
- The 2D figures show the guard position through `LookState`
  (`window/performers/performerChannel.ts`, ADR 0019 rule 4). During a move they show
  the position underneath. A mark for a move in progress is left for later.

### First move set

_Revised 2026-12-12. The owner ruled on 2026-12-11 that names and technique follow
modern color guard, not military drill, and that older names may be rewritten; and on
2026-12-12 that a toss is chosen by its number. The first version of this table used
"port arms", "present" and one value per toss size._

| Piece | Positions                                                                                                                         | Spins and work                               | Tosses                                                       |
| ----- | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------ |
| Flag  | carry (the default), right shoulder, left shoulder, front angle, back angle, right angle, left angle, flat right, flat left, slam | drop spin, double time, cone, flutter, carve | pop, toss by number (1 to 4), 45, parallel                   |
| Rifle | right flat (the default), left flat, vertical, right shoulder                                                                     | drop spin, left spin, double time, flourish  | toss by number (1 to 10, built), parallel by number (1 to 2) |
| Sabre | right flat (the default), left flat, vertical                                                                                     | drop spin, left spin, flourish               | hilt toss by number (1 to 10), blade toss by number (1 to 3) |

- A renamed value keeps opening: the old id goes in `CUE_VALUE_ALIASES`, as the rifle's
  did. `flag.set` becomes carry and `sabre.set` becomes right flat; the flag agent says
  which new position `flag.port` is.
- Every toss follows the rifle's rules in [the author guide](../guard/README.md): the
  number sets the turns and the height from one table per piece, the catch is on a beat,
  the prep lands on the count before the release, the waiting arms are the owner's (left
  straight up, right straight down outside the leg, blade hands), and the piece is caught
  straight into its catch position and stays there.
- Heights for flag and sabre are first takes for the owner to tune. The sabre's hilt toss
  uses the rifle's table. The flag's peaks, pole center above the floor: 8, 12, 16 and
  20 ft for a 1 to a 4; a pop is a half turn that barely leaves the hands.
- Catches in other positions (vertical, catch tape, behind the back) and turns or body
  work under the piece are later work the owner has named; nothing in these boxes may
  make them harder.

Each agent may drop a move it can't make read correctly and must say so; a wrong move is
worse than a missing one.

### The scrub page

A new entry point in the 3D web preview (`pnpm --dir apps/desktop view3d-web:dev`, the
real renderer; today it only opens a demo show from `?demo=`) that shows one performer and lets the reviewer pick the piece, the move, the
length and the tempo, scrub by half counts, and look from the front and the side. It can
write a contact sheet: one frame per half count, front and side. The contact sheet is the
evidence each move PR attaches, and what the owner compares with the videos.

## Work packages

Each box gets its own worktree and branch off `timeline/main` (or off the branch it
depends on) and its own PR to `AlexDumo/OpenMarch-timeline`, with a GIF. Follow
[WORKER.md](../WORKER.md) for checks, except that these boxes are not phase packages and
don't use `coord.sh`.

| Box | What                                                                                                                                                                                                             | Depends on | Owns                                                                                                                                                                                                                            |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A   | Move format, sampler, arc, move events, `work:` rows, guard positions as their own holds and on the 2D figures, the scrub page. Proven with rifle port arms, rifle present, rifle single toss and flag drop spin | –          | `view3d/core/guard/`, `hornChannel.ts`, `equipmentSpans.ts`, `hornRows.ts`, `channelBake.ts`, `marcherMotion.ts`, `performerChannel.ts`, `Performers.tsx`, `figureLooks.ts`, `bakeFigures.ts`, the splits below, the scrub page |
| B   | The rest of the flag positions and moves, and the flag default                                                                                                                                                   | A          | the flag move, hold and library files; `docs/3d/guard/flag.md`                                                                                                                                                                  |
| C   | The rest of the rifle positions and moves                                                                                                                                                                        | A          | the rifle move, hold and library files; `docs/3d/guard/rifle.md`                                                                                                                                                                |
| D   | Sabre positions and moves                                                                                                                                                                                        | A          | the sabre move, hold and library files; `docs/3d/guard/sabre.md`                                                                                                                                                                |
| E   | Silk physics from the bake                                                                                                                                                                                       | A          | `silkWave.ts`, `silkMotion.ts`, `silkSet.ts`, the silk's inputs in `Performers.tsx`                                                                                                                                             |
| F   | Position lane and commands (#1297)                                                                                                                                                                               | –          | `apps/desktop/src/cues/`, `components/timeline/cues/`, `timeline/timelineLanes.ts`, `shortcuts/definitions.ts`, `menuActions.ts`, `TimelineModePanel.tsx`, locale files, `docs:reference` output                                |
| H   | Review pass against the videos, each match recorded in the reference pack and not in the repo; fixes; frame budget with a full guard                                                                             | B to F     | –                                                                                                                                                                                                                               |
| I   | Fold `docs/3d/guard/*.md` into technique.md; performer-behavior.md, user guide, the decision record once agreed                                                                                                  | H          | docs                                                                                                                                                                                                                            |

So that B, C and D never edit the same file, A does three things before it finishes:

- splits the guard values out of `library.ts` into one file per family, joined into
  `CUE_LIBRARY` by one index that B, C and D don't touch;
- moves the guard holds out of `holds.ts` into one file per family, keyed by Position
  value, not by `HoldState`;
- pre-wires the move registry so adding a move is one entry in the family's own file.

A's sampler also exposes the pole's turn rate and plane, which is all E needs from it.
Swing flags and double swing flags keep down 45 and ignore flag moves.

The positions A builds: rifle port arms is today's pose, level at the waist (the owner's
ruling in technique.md); rifle present is a first take, vertical in front of the body
center with both hands. B decides what flag set looks like and shows it at review,
because it changes how every flag performer in every existing show stands.

The move agents work from the written tables in the reference pack. Matching each move to
video is H's job with the owner, in a browser. The video and time each move was matched
against are recorded in the reference pack, outside the repo: the repo never names a
video, a channel or a link. [technique.md](../technique.md) gets the rule in words, dated,
and marked "first take" until the owner confirms it.

Box F: each new cue length is a new bake row name (`work:…:L<length>:…`), and a new name
rebuilds the whole bake. So the Position lane commits a length when the drag is released,
and does not preview lengths through the 3D bake while dragging.

After A, the owner checks the rifle single and the flag drop spin before B to F start.

## Checks

- Sampler unit tests: the piece is in the hand at both ends and matches the start and end
  positions; release and catch land on their clicks; the apex matches the tempo; the
  turns are whole; hand targets stay within arm's reach; no sample puts the piece inside
  the torso or head volume.
- `pnpm --dir apps/desktop exec tsc --noEmit`, `vitest run src/view3d`, the core cue
  tests, `format:check`, `lint:check`, `spellcheck`. A new action needs
  `docs:reference` regenerated.
- A contact sheet per move in the PR, and a GIF from the running app.
- H: `view3d-bench` with 40 guard performers tossing together, against the bench's
  numbers on `timeline/main`.

## Left to the builder

- The move and key types, and the sampler's signature.
- How a `work:` row is named, bucketed by tempo, and evicted.
- Whether the piece rides the chest, the body, or switches at release and catch.
- Easing in the hands, the size of the prep dip, and the catch give.
- The scrub page's layout.

## Open

- Sabre has no count-by-count written source. D works from the listed videos and marks
  each move "first take" in technique.md until the owner or a guard instructor checks it.
- None of the reference videos has been watched yet. The video and time each move was
  matched against are recorded in the reference pack, outside the repo; technique.md gets
  the rule in words, dated, and marked "first take" until the owner confirms it.
