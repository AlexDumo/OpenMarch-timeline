# Swing flags: positions and moves

A swing flag's and double swing flags' positions and moves as built in
`apps/desktop/src/view3d/core/guard/swing.ts`, with the rules each follows.
How the move system works is in [README.md](README.md). Everything here is
dated 2026-12-19 and is a **first take** until the owner or a guard
instructor has checked it against video. The names are modern color guard
(WGI and DCI). Directions are the performer's own: "right" is the
performer's right.

## What a swing flag is here

A swing flag is a 52 in pole held in one fist at its end, with a 44 by 66 in
silk sleeved along the top 44 in (`SWING_FLAG` in
`core/instruments/guard.ts`). A single swing flag is in the right hand and
the left arm hangs relaxed by the side. Double swing flags put one in each
hand; the left flag rides the left hand, the right one's mirror image.

Swing flags are a guard equipment of their own for cues: an Equipment cue
for a swing flag or for double swing flags gives the performer the `swing`
carry (`PerformerCarry` in `packages/core`), and the Position values that fit
them are the `swing.*` values below. The 6 ft flag's values don't fit them:
its positions and moves are two hands on a long pole, and on a swing flag
they put the second pole of a pair through the body. A cue a show stored
before this, such as a flag drop spin for a performer handed a swing flag,
still loads: compile leaves it out for that performer with an
`equipment_mismatch` note, the note any Position cue for other equipment
gets. If it fits nobody, compile also flags `fits_nobody`. The performer
keeps the position underneath, down 45 by default.

One set of values serves both. In the 3D View they are two guard families,
`swingFlag` and `doubleSwingFlag`, that share their values' prefix (`swing`,
`GUARD_VALUE_FAMILIES` in `core/guard/index.ts`). Each plays a value its
own way (`guardMoveIn`): a single flag with the right hand, a pair with
both. A move's counts are the same in both, so the planner, which doesn't
know the piece, plans by the single flag's.

## How every pose is built

Each pose is the right arm's: which way the arm points from the shoulder
(the wrist 0.45 m out, the elbow bent a little), which way the pole points
from the fist, and from those the elbow's side, the silk's face and the
fist's roll (`aimed`). Those three are turned from down 45's by the least
turn that takes "out to the right" to the arm (the elbow) or the pole (the
silk and the fist). A right arm never points to the performer's left, the
one way that turn is not one turn, so each way the arm points has one
roll: the same whatever pose came before, and near for near ways. Built
otherwise, a blend from one pose into another turned the upper arm over,
up to 175 degrees in a sample.

A pair's left hand is the mirror image of the right's: its wrist, the way
its fingers point (along its pole) and its elbow, and its thumb the
mirror's opposite, since the second pole is fixed to the left fist as it is
at down 45 (`leftMirror`). The left hand is never carried by the right
pole in a change (`Pose.free` in `pose.ts`): it goes its own way through
the body's space.

## Positions

| Position | Id             | The right arm and pole                                       |
| -------- | -------------- | ------------------------------------------------------------ |
| Down 45  | `swing.down45` | Out and down at 45 degrees and a little forward: the default |
| Up 45    | `swing.up45`   | Out to the right and up at 45 degrees                        |
| Side     | `swing.side`   | Straight out to the right at shoulder height                 |
| Front    | `swing.front`  | Straight ahead at shoulder height, a little to the right     |

The pole runs on along the arm in each. A pair holds both, mirrored: up 45
is a high V, side a T.

Down 45 changed on 2026-12-19 in two ways, so every swing flag in every
show looks a little different at rest:

- The elbow bends a little back, at the arm's own lengths. It sat on the
  straight line from shoulder to wrist with the forearm 1.4 cm short, so
  nothing said which way the arm's bones rolled, and a swing out of down 45
  turned the upper arm 100 degrees in a sample.
- A single flag's free left hand points a touch out from straight down.
  Straight down is exactly away from straight up, and a hand going between
  them flipped over.

## Moves

Each circle is a spin: it loops from its first click and settles back into
the position underneath, or the one that arrives as it ends, over its last
quarter count. Each starts at its lowest point, the nearest to down 45, so
the quarter count into it never turns the pole the long way. Inside a loop
the whole arm and flag turn about the circle's axis from the shoulder, so
the silk keeps trailing the pole and the fist keeps its roll. A pair plays
every circle mirrored, both hands at once.

| Move            | Id                     | A loop  | What it does                                                                                                                                                                          |
| --------------- | ---------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Front circle    | `swing.frontCircle`    | 1 count | The pole circles in front, out to the right: in under the bottom, up the inside, out over the top (clockwise as the performer sees it)                                                |
| Side circle     | `swing.sideCircle`     | 2       | A forward windmill beside the body: back past the hip, up behind, forward over the top and down in front. Its circle is tipped up 30 degrees, so the pole clears the turf             |
| Overhead circle | `swing.overheadCircle` | 1       | The pole circles over the right side of the head: out, forward, up and back. It never goes past straight up, so a pair's two never meet                                               |
| Figure eight    | `swing.figureEight`    | 2       | An eight on its side in front: out to the right, up over the outer loop, in across the front and round the inner loop. A single flag's crosses in front of the middle; a pair's don't |
| Swing toss      | `swing.toss`           | —       | Thrown by its number, 1 or 2: the arm sweeps up the right side and lets the pole go above the shoulder turning over toward the left. Caught in down 45                                |

A cue's default length is 4 counts for each circle: from down 45 back
to down 45, four front or overhead circles, two side circles or eights.
The extra changes below take time out of the cue. For example, from up 45
back to up 45 a four-count figure eight has room for one full eight; allow
five counts for two. A toss defaults to 1 count, as every toss does; its
natural length at 120 bpm is 2 for a 1 and a 2.

Where each departs from the plain blend:

- **Into or out of up 45 a figure eight changes over half a count**
  (`entersFor`). Up 45's silk trails the other way from the eight's start,
  and in a quarter count the pole turned 20 degrees in a sample (the checks
  allow 17); in half a count, 12.
- **Into or out of front an overhead circle changes over half a count.**
  Front is far below the circle: in a quarter count the upper arm turned 71
  degrees in a sample on the real body (the limit is 40).
- **A pair's figure eights are narrower and each stays on its own side of
  the middle.** The single flag's inner loop crosses in front of the middle;
  two of them mirrored would cross each other.
- **The swing toss**: its prep is a count, from low and out to the right
  (25 degrees below level) half a count before the release, to 10
  degrees above level a quarter count before, to 45 degrees up on the
  release. It turns in the
  plane across the body, about the middle of the pole (0.6 m from the fist,
  `TOSS_BALANCE`), to 8 ft for a 1 and 11 ft for a 2 (`TOSS_PEAKS`). A pair
  throws the right flag and brings the left to down 45 during the prep.
  With no prep, both arms start in the position underneath. A single
  flag's free arm stays by the side while the flag is up, where every other
  toss raises the left arm straight up (`READY_ARMS`): for a one-count toss
  it went up and back down and the hand turned 63 degrees in a sample on the
  real body. The builder's call, for the owner to rule on.

## Not built

- **Canon** (one hand half a figure behind the other). A spin's loop starts
  and ends both hands at its first key, so the hand behind starts and ends
  half a figure from down 45, over a quarter count: out of down 45 into a
  windmill in canon the left upper arm turned 111 degrees in a sample. It
  needs a way in for one hand while the other starts, which the move format
  doesn't have.
- **A toss of both flags at once**, and a toss caught in another position.
- **Flips, wraps and wrist rolls** (a figure the fist turns in): the hand
  mesh has no wrist joint to show them.
- **The 6 ft flag's moves on a swing flag.** Not filtered one by one: the
  6 ft flag's values don't fit a swing flag at all (above).

## How they are checked

- `core/guard/__test__/swing.test.ts`: every circle passes `checkMove` at 3,
  4 and 8 counts between any two positions, in both families, and the toss
  out of every position as a 1 and a 2 with every prep; a pair's two poles,
  butt to tip, stay out of the checks' body and off the ground and apart
  through every move between any two positions (measured: 0.12 m from the
  body at the nearest, 0.21 m off the ground, the poles 0.40 m apart); and a
  flag move plays nothing on a swing flag.
- The registry tests (`positions.test.ts`, `guardArms.test.ts`,
  `hornRows.test.ts`) take both families in with the others.
- `window/performers/__test__/swingSilks.test.ts`: through the real bake,
  standing and marching, each silk of a swing flag and of a pair stays out
  of the body and the ground, and each pole out of the body, in every
  circle and the toss; a pair's two silks draw the same at a count jumped to
  as played.

## With the silks on

Looked at on the scrub page, 2026-12-19, at 120 bpm, standing and marching:

- Side circle: a windmill; a pair's two flags go up together, overhead on
  the count, and out low between.
- Front circle: the silks trail in over the top and hang in a V in front of
  the chest for a moment on each turn, in front of the body, not in it. At
  30 degrees out from the middle (the first take) a pair's two silks met in
  front of the chest; the circle sits 45 degrees out now.
- Overhead circle: both flags high over the head, out to the sides between.
- Figure eight: a single flag's silk wraps in front of the chest as the
  inner loop crosses the middle.
- The silk sim takes both of a pair's silks as it takes one: a pair's silk
  costs twice one flag's (measured on the silk stage, one performer: 0.069
  ms a frame against 0.033 playing, 2.9 ms against 1.5 for a jump).
- Measured on the silk stage (`silkMeasures.ts`) at 120 bpm, standing and
  marching 8 to 5, every circle and the toss as a 1 and a 2, both
  families: no point of either silk in the body, none below 0.02 m off
  the ground. The free end turns at most 21.1 degrees a frame (a pair's
  front circle; the 6 ft flag's bar in a move is 20), 13.5 in a toss. An
  arm goes through the cloth for one frame in an overhead circle and in a
  toss as a 2, and a single flag's eight carries its silk's first strip
  across the pole once, where it should go round.

## For the owner to look at

- The vocabulary: whether front, side and overhead circles, the figure eight
  and the toss are the names a guard uses, and what's missing.
- Each circle's size, tilt and speed, and which way it turns.
- A single flag's free arm by the side in the toss.
- The toss's heights, and whether a swing flag is thrown higher than a 2.
- Down 45's slight bend at the elbow.
