# Rifle: positions and moves

What box C built on top of the rifle toss, and the technique it follows. The
author guide is [README.md](README.md); the owner's rules are in
[technique.md](../technique.md), "Color guard and props". Everything dated
2026-12-12 here is a **first take**: nobody has checked it against video or
with a guard instructor yet. Box I folds what survives into technique.md.

The code is `apps/desktop/src/view3d/core/guard/rifle.ts`, its tests
`core/guard/__test__/rifle.test.ts`, and the cue values
`packages/core/src/cues/library/guardRifle.ts`.

## What there is

| Cue value             | Kind     | Built     | Notes                                              |
| --------------------- | -------- | --------- | -------------------------------------------------- |
| `rifle.rightFlat`     | position | before    | the default                                        |
| `rifle.leftFlat`      | position | before    |                                                    |
| `rifle.vertical`      | position | before    |                                                    |
| `rifle.rightShoulder` | position | box C     | first take                                         |
| `rifle.toss`          | toss     | before    | by number, 1 to 10; the dip's right elbow is fixed |
| `rifle.dropSpin`      | spin     | box C     | first take                                         |
| `rifle.leftSpin`      | spin     | box C     | first take                                         |
| double time           | spin     | not built | see "Not built"                                    |
| flourish              | spin     | not built | see "Not built"                                    |
| parallel toss         | toss     | not built | see "Not built"                                    |

New cue values go last in the rifle's list (`rifle.rightShoulder`, label
"Shoulder", then `rifle.leftSpin`, label "L spin"): shows store the ids, so
the list is in the order values were added, not grouped by kind.

## Right shoulder (first take, 2026-12-12)

The carried rest. The rifle stands upright at the right shoulder, muzzle
up, its top toward the performer, leaning back 6 degrees. The butt is in the
right hand: the arm hangs nearly straight, the hand cupped under the butt
plate, palm up along the rifle, fingers forward under the toe. The left arm
hangs at the side, the fingers a little forward of straight down.

- The rifle stands about 5 inches in front of the shoulder joint, not
  against it. The checks keep the whole rifle out of a box for the chest
  that is 0.11 m deep, and a toss with no time for its prep leaves from the
  position itself and crosses the front of the body: any closer and it cuts
  the corner of that box. On the model it reads as a rifle held at the
  shoulder with a hand's gap. The owner should look at the side view.
- It is a one-handed position. A toss or a change of position out of it
  brings the left hand straight to the rifle in front of the body
  (`changePose` in `pose.ts`; see "Shared files").
- The right hand goes between the neck (the flats) and the butt plate by
  sliding along the underside of the butt. It is on neither face at the
  butt plate, so it does not go round the wood, and for a few samples it
  shows inside the butt's lower edge.

## The toss's dip: the right elbow (first take, 2026-12-12)

This is the builder's change, not an owner ruling: the owner asked for the
elbow out to the side with the forearm near level under the chin, and has
not yet looked at what was built.

At the dip the right elbow now sits out to the performer's right, level
with the shoulder (0.04 m above it), and the forearm runs near level (17
degrees) from it forward to the hand on the raised butt. It was hanging
under the hand, because swinging it out on the hand's way up to the butt
turned the hand 44 degrees in one sample (the limit is 40).

What got it inside the limit is the side the elbow bends to at the dip:
out and as far back (`DIP_ELBOW_RIGHT`), not out alone. On its way up the
right wrist passes close in front of its shoulder, the arm folded, and an
elbow told only "out" whips round behind the wrist's line in two samples.
Leaning back, it goes out and back steadily as the arm folds and comes
level as it opens. Measured over the prep out of every rifle position, the
arms now turn 28 degrees a sample at most with the whole prep and 30 with
half a count of it (the prep's own limit is 32, the arms' 40); the heights,
grips, dip timing and waiting arms are as they were.

The forearm is level and at chin height, but it points forward from the
elbow, not across under the chin: the dip's grips put the right hand beside
the right shoulder, 0.37 m from the center line. A forearm across under the
chin needs the deeper dip the written technique describes for quads (the
rifle near vertical on the center line), which is not the owner's 45
degrees.

## Drop spin (first take, 2026-12-12)

One turn a count in the plane across the body, the tip counterclockwise as
the performer sees it (owner, 2026-10-10): out of right flat the nose goes
down first. Following the written technique (modern-guard reference pack,
rifle spins):

- the left hand, on top of the tip on the count, pushes the nose down and
  lets go;
- the rifle turns about the right hand's grip at the neck, which stays
  where right flat has it: at the waist, not the chest. The right hand
  stays under the grip and the rifle rolls over it;
- the right palm goes horizontal, vertical, horizontal: flat on the count,
  on its edge a quarter turn on, flat again as the nose comes round;
- the right elbow stays still (within 5 cm);
- the free arm is by the performer's side (owner, 2026-12-12: "the drop
  spin for flag and rifle, the free arm should be by their side"). As the
  left hand lets go its arm drops straight down outside the leg, a relaxed
  blade hand, palm to the thigh. It is down by five sixteenths of the turn
  and stays until nine sixteenths; then it comes back up beside the circle
  the tip goes round, lifts over the tip an eighth of a turn before the
  count, comes in on top of it and rides it down onto the count. The trips
  are inside the limits at every tempo: the limits are per sample of a
  count, and the arm and move checks pass with none changed.

What it does not show, and why:

- **The right hand never leaves the neck.** One hand has to hold the rifle
  at every sample, and the left can only reach the nose near the count. So
  the letting go and taking again read only as the palm turning back.
- **The rifle rolls through the edge of the hand.** A hand may not go from
  one face of the piece to the other except round the outside, and a key
  can only place a hand along the rifle's top and bottom, not beside it. So
  as the rifle turns over, the hand sinks from under the neck into the wood
  and stops just short of the top face.
- **It turns about the neck in front of the right hip**, where right flat
  holds it, 0.15 m to the performer's right of the belly button. Centered,
  the left hand could not reach the tip.

## Left spin (first take, 2026-12-12)

The drop spin's mirror, out of left flat: the rifle turns in the left hand,
a third of its length back from the tip, clockwise as the performer sees
it; the right hand pushes the butt down. That reading of "left spin" (the
spin in the left hand, the other way round) is mine; the written technique
only names it.

The right arm, the free one here, is by the side as the drop spin's left
is. The owner's ruling names the drop spin; applying it mirrored to the
left spin is my reading.

The left palm stays flat under the rifle all the way round. In left flat
the model's left hand is already turned as far as its arm allows, and
turning it on with the rifle wrings the forearm (106 degrees against a
limit of 100).

## A spin out of another position

Both spins start in their own flat's grips (`GuardMove.enters`, half a
count). Cued over that flat, a spin turns from its first click to its last.
Cued over any other position, the performer first changes into the flat's
grips over half a count, as a change of position goes (the hands going
round the rifle one at a time when they trade faces), the spin turns for
the whole turns that fit, and the last half count changes into the position
after. So a two-count drop spin cued over left flat turns once, and a
one-count one does not turn at all.

Why: a spin's usual quarter-count blend cannot do it. Out of the other
flat both hands trade faces, and that takes two trips round the wood with
the other hand holding. In a quarter count the hand turns 47 to 54 degrees
a sample (the limit is 40), and the pushing hand is off the rifle then, so
nobody would be holding it.

## Not built

- **The hand that trades faces for the toss still turns over beside the wood**
  (item 1b). A hand trading faces hugs the wood 0.03 m off it with its
  fingers across the rifle, so mid-trip the fingers point into the wood.
  For the whole hand to clear it has to come about 0.08 m off. Measured on
  the toss's prep out of right flat: at 0.05 m the arms turn 31 degrees a
  sample, at 0.065 m 33.5, at 0.08 m 36 and at 0.095 m 43, against the
  prep's limit of 32. 0.05 m fits but still cuts the wood, so nothing was
  changed. It needs more than the half count the two trips have now, or a
  hand mesh with fingers. In the air the catch is already as the technique
  says: the right hand comes up from underneath to the neck, the left down
  from on top to the tip, both on the grips a quarter count before the
  rifle lands.
- **Parallel toss.** Dropped: it cannot be made to read right with the
  toss rules as they stand. A level rifle turning about its bolt sweeps
  0.43 m (butt) and 0.49 m (muzzle) around it, and each whole turn points
  both ends at the performer. Caught in right flat, 0.22 m in front of the
  body, and peaking at the table's 5 ft and 6 ft, the last of those passes
  happens at chest height with the bolt under 0.3 m from the chest: the
  rifle goes through the body, and the checks say so. It needs a catch
  position of its own held out in front, or heights of its own. Both are
  the owner's call.
- **Double time.** Dropped. Its grips alternate bottom, top, and a hand
  that is under the rifle one turn and on top of it the next trades faces
  every half count, with no second hand on the rifle to hold it meanwhile.
  The format has no way to say that without the hand passing through the
  wood.
- **Flourish.** Dropped. The reference pack has it only as a chapter title:
  there is no written technique to build from, and a guessed one would be
  wrong.

## For the owner to look at

1. Right shoulder from the side: the gap between the rifle and the shoulder.
2. The dip: the right elbow out, the forearm level but pointing forward.
3. The drop spin: where it turns (right hip, not the center line), the
   right hand staying on the neck, the left arm down by the side.
4. The left spin: whether "left spin" is this, and its flat left palm.
5. A spin cued over another position spending half a count changing first.

## Shared files this box touched

- `core/guard/move.ts`: `GuardMove.enters` (optional, spins only).
- `core/guard/sample.ts`: `sampleEnteredSpin`, used only when a spin sets
  `enters`.
- `core/guard/pose.ts`: in `changePose`, a hand that is on the piece at one
  end and away from it at the other goes straight through body space
  instead of being carried in the piece's frame. Carried, an arm hanging at
  the side swung with the rifle through the chest. "Away" comes in
  steadily between 0.2 m and 0.4 m from the piece's line, so a hand on its
  way out to the side changes how it travels without a step. Also
  `SIDE_ARMS`, the arm by the side that the drop spins' free arm uses.
- `core/marchers/equipmentSpans.ts` and `window/performers/performerChannel.ts`:
  `heldHornEvents` takes the tempo and reckons a toss's height nudge again
  when a swap cuts its prep.
- Tests: `positions.test.ts` (the drop spin is no longer "a value with no
  move"), `hornChannel.test.ts` (the same value in "stays through a spin and
  a second toss"), `equipmentSpans.test.ts` (the nudge).
