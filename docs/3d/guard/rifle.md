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

| Cue value              | Kind     | Built      | Notes                                              |
| ---------------------- | -------- | ---------- | -------------------------------------------------- |
| `rifle.rightFlat`      | position | before     | the default                                        |
| `rifle.leftFlat`       | position | before     |                                                    |
| `rifle.vertical`       | position | before     |                                                    |
| `rifle.rightShoulder`  | position | box C      | first take                                         |
| `rifle.toss`           | toss     | before     | by number, 1 to 10; the dip's right elbow is fixed |
| `rifle.dropSpin`       | spin     | box C      | first take                                         |
| `rifle.leftSpin`       | spin     | box C      | first take                                         |
| `rifle.doubleTime`     | spin     | 2026-12-14 | first take; two turns a count                      |
| `rifle.leftDoubleTime` | spin     | 2026-12-14 | first take; the left spin at twice its speed       |
| `rifle.overheadFlat`   | position | 2026-12-14 | first take; both hands under, over the head        |
| flourish               | spin     | not built  | see "Not built"                                    |
| parallel toss          | toss     | not built  | see "Not built"                                    |

New cue values go last in the rifle's list (`rifle.rightShoulder`, label
"Shoulder", `rifle.leftSpin`, label "L spin", then `rifle.doubleTime`,
"Double", `rifle.leftDoubleTime`, "L double", and `rifle.overheadFlat`,
"Overhead"): shows store the ids, so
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

## Double time and left double time (first take, 2026-12-14)

The drop spin and the left spin at twice their speed: two turns a count,
out of the same flats, about the same grips, the same way round.

- **Two turns a count is my reading.** The drop spin already turns once a
  count (owner, 2026-10-10), so "double" is taken as twice that. One
  turn a count, the other reading of "double time", is what the drop spin
  does now. If the owner means the
  drop spin should be half a turn a count and double time one, both
  change by one number (`spinKeys`' turns, and the loop).
- The pushing hand is on its end only on the count, once every two turns.
  At this speed the end comes round at 0.12 m a sample and a wrist may go
  0.085, so the hand can't ride it down the last sixteenth as the drop
  spin's does: it comes in from just above and behind its grip.
- The free arm is by the side between counts. That is the owner's drop
  spin rule (2026-12-12) applied to double time: my reading.
- **The grips do not alternate bottom, top.** The written technique says
  they do. A hand under the rifle one turn and on top of it the next
  trades faces with no second hand holding, which the format can't say.
  Only the right palm shows it: flat under the rifle on the count and on
  the "and", on its edge a quarter turn after each. The left double time's
  palm stays flat, as the left spin's does.
- Out of another position it changes into its flat's grips over half a
  count first, as the single-time spins do.

## A spin out of another position

Every spin starts in its own flat's grips (`GuardMove.enters`, half a
count). Cued over that flat, a spin turns from its first click to its last.
Cued over vertical or right shoulder, the performer first changes into the
flat's grips over half a count, as a change of position goes, the spin
turns for the whole turns that fit, and the last half count changes into
the position after.

Why a change and not a spin's usual quarter-count blend: out of the other
flat both hands trade faces, and that takes two trips round the wood with
the other hand holding. In a quarter count the hand turns 47 to 54 degrees
a sample (the limit is 40), and the pushing hand is off the rifle then, so
nobody would be holding it.

### Over the other flat: in and out through a turn in the other hand (first take, 2026-12-14)

The coordinator's call of 2026-12-14, a first take and not an owner
ruling. Before it, a left spin or left double time cued over right flat
(the default), or a drop spin or double time over left flat, held the
rifle still for half of a two-count cue while the hands traded.

Now the spin has a way in and a way out (`GuardMove.ways`), each a count
long, and the rifle turns from the first click to the last:

- **In.** The hand that already has the rifle under it keeps it and
  turns it about its own grip, the way the spin turns, a turn a count.
  The spin's own hand, which was on top of its end, steps back off it,
  goes low across the front of the body and comes up under its grip, and
  takes the rifle on its under face 5/16 of a count in. It brings its
  grip to its own place by the half turn and turns the rifle from there
  as the spin does. The first hand lets go as the other takes it, goes
  down to the side, and is back under its grip as the rifle comes level
  on the count. That pose, the rifle level and both hands under it, is
  the handover.
- **Out.** From the handover, one turn about the other hand's grip, the
  spin's own hand letting go and coming down on top of its end for the
  last click: the other flat.
- **Between**, the spin's own loops. The loop after the way in starts
  from the handover (the pushing hand under its end, not on top) and the
  loop before the way out ends there.

At two counts over the other flat that is the way in and the way out, two
turns in all. A cue from the other flat into the spin's own flat is the
way in and one loop. A cue too short for the ways (under two counts over
the other flat) changes in and out over half a count as before.

Share of a two-count cue the rifle is moving, and its turns, out of each
position and back to it:

| Spin, 2 counts   | right flat | left flat | vertical  | right shoulder |
| ---------------- | ---------- | --------- | --------- | -------------- |
| drop spin        | 100%, 2    | 100%, 2   | 100%, 1.7 | 100%, 1.7      |
| double time      | 100%, 4    | 100%, 3   | 100%, 2.7 | 100%, 2.7      |
| left spin        | 100%, 2    | 100%, 2   | 100%, 1.7 | 100%, 1.7      |
| left double time | 100%, 3    | 100%, 4   | 100%, 2.7 | 100%, 2.7      |

What to know about it:

- **Double time's way in is at single speed**: one turn in its count,
  then two turns a count from the handover. At two turns a count the hand
  that takes the rifle has to chase its grip at 0.064 m a sample and the
  take jumps; it was not forced.
- **The turns in the other hand go about that hand's grip**, not the
  spin's: about the neck for the left spins, about the fore-end for the
  drop spins. So for that count the rifle turns a hand's reach to the
  side of where the spin turns it, and the long end sweeps wider (the
  left spin's muzzle comes down to about 2 ft on the way out).
- **Tried and dropped**: a quarter-turn handover on the way out (the
  hand that holds is sunk in the wood's edge there, and the check for a
  hand passing through the piece refuses the other hand's trade); taking
  the rifle under a rising fore-end at the end of the turn (out of the
  left arm's reach); the taking hand going straight after its grip (it
  passes a hand's width in front of its own shoulder and the forearm
  turns 40 degrees in a sample, the limit; the low road is 35 at most).
- Vertical and right shoulder have no way; they still change over half
  a count.

## Overhead flat (first take, 2026-12-14)

The coordinator's call of 2026-12-14, a first take and not an owner
ruling: a position of its own, placeable like any other, and where a
parallel toss would be caught.

- The rifle is flat and level over the head, top up, the tip to the
  performer's left. Its line is at 5 ft 11 in, 1.5 inches over the top of
  the head, and 8 inches in front of the body's center.
- **Both hands are under it, palms up**: the right under the neck as in
  right flat, the left under the fore-end as in left flat, each as far
  from the center line. The call asked for the owner's catch grips (right
  flat's, the left on top of the tip). Over the head the arms come up
  under the rifle, and a hand laid on top of it is bent a quarter turn
  forward off its forearm; hooked over from behind instead, the trade to
  the toss's release grips turned the hand 53 degrees in a sample (limit
  40). With both under, one hand trades faces on the way to either flat.
- It is forward of straight up on purpose. Straight over the head (0.14 m
  forward) the upper arms turn 40 degrees in a sample in a spin's
  half-count change down to a flat; at 0.2 m forward the most any move out
  of the position turns an arm is 35.
- Every rifle move plays out of it and passes the move and arm checks: the
  toss with every prep, and the four spins (they change into their flat
  over half a count; there is no way in from here).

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
- **The drop spin's hand trade** (third look, 2026-12-14). Nothing
  changed in the plain drop spin. What reads wrong is the same: the
  spinning hand sinks into the wood's edge as the rifle rolls over it,
  because a key can place a hand over or under the rifle but not beside
  it. The ways in and out (above) did not need a hand beside the piece,
  so no such key was added and the trade is as it was.
- **Parallel toss.** Tried twice, still not built. Both calls below are
  first takes (2026-12-14), not owner-ruled.
  - _First call: a catch position of its own, the rifle's height table._
    The rifle flat and level in front of the chest in the owner's catch
    grips (left on top at the tip's edge, right under the neck). A level
    rifle turning about its bolt reaches 0.43 m (butt) and 0.49 m (muzzle)
    and points both ends at the performer every turn. With both hands on
    those grips the bolt is 0.45 to 0.51 m in front of the body at most,
    so the ends come to the body's center plane; at the table's 5 ft and
    6 ft they do so at 4 ft 10 in to 5 ft 3 in: through the top of the
    chest, the neck and the chin.
  - _Second call: heights of its own._ Built on a branch and measured:
    chest flat as the catch position, 7 ft for a 1 and 9 ft for a 2 (the
    lowest, in half feet, that carry every pass a hand's width over the
    head, a cue dragged short included; two is as far as the written
    technique takes a parallel toss). **With half a count of prep or more
    it clears the body** out of every rifle position, and reads as a
    helicopter over the head caught flat at the chest. It fails in two
    places, and no limit was changed to get past them:
    1. _A toss right behind another move._ With a quarter count of prep
       or none the rifle leaves from the position itself, or part way out
       of it: from a flat, 0.22 m in front of the body at the waist. It
       then turns through the chest and the head on its way up (a 1 out
       of right flat with no prep is in the chest at 4 ft 10 in, a 2 at
       4 ft 5 in). Every toss has to play with those short preps. Heights
       that clear it are 9.5 ft and 12.5 ft, which is about a rifle 4's and 5's height for a single and a double.
    2. _The arms, with the whole prep._ Out of right shoulder the right
       hand turns 44 degrees in a sample in the first half count of the prep
       (limit 40), and out of right flat the left hand is turned 116
       degrees about its length (limit 100). These are tuning, not
       geometry, and were not chased once the first failure stood.
    - Even at 9.5 ft and 12.5 ft one case still fails: thrown from
      vertical with no prep, the rifle makes a quarter turn more than its
      number as it tips level, and the turn check refuses it.
  - What would let it in, for the owner to choose: a
    rule that a parallel toss always has its half count of prep (the
    planner would hold it back or drop it when there isn't one), or the
    9.5 ft and 12.5 ft table with the vertical case looked at in the
    sampler. The work is on the local branch `3d/guard-rifle-parallel-wip`
    (one commit on top of this one; it does not pass and is not for
    merging as it is).
- **Flourish.** Still not built. The reference pack has no form to
  choose from: "flourishes" appears only as a chapter title for rifle,
  flag and sabre, and once as "the catch slurred into a flourish with a
  turn", with no description of what the rifle or the hands do. Building
  one would be inventing choreography. It needs the owner, or a watched
  reference, to say what a flourish is here.

## For the owner to look at

1. Right shoulder from the side: the gap between the rifle and the shoulder.
2. The dip: the right elbow out, the forearm level but pointing forward.
3. The drop spin: where it turns (right hip, not the center line), the
   right hand staying on the neck, the left arm down by the side.
4. The left spin: whether "left spin" is this, and its flat left palm.
5. A spin over the other flat: in and out through a turn in the other hand
   (double time's way in at single speed). Over vertical and right shoulder
   it still spends half a count changing first.
6. Double time: whether it is two turns a count (and the drop spin one),
   and the right palm standing in for the alternating grips.
7. Parallel toss: whether it may require half a count of prep, or should
   go as high as 9.5 ft and 12.5 ft, or stay out.
8. Flourish: what the move is.

## Shared files this box touched

- `core/guard/move.ts`: `GuardMove.enters` (optional, spins only), and
  `GuardMove.ways` with `SpinWays` (optional, only with `enters`).
- `core/guard/sample.ts`: `sampleEnteredSpin`, used only when a spin sets
  `enters`. It plays a way in or out where the spin has one for that end's
  position (`spinPlan`), and `wholeLoopCounts` counts a way's length in
  place of `enters` there. A spin without `ways` samples as before.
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
