# Flag: positions and moves

The 6 ft flag's positions and moves as built in
`apps/desktop/src/view3d/core/guard/flag.ts`, with the rules each follows.
How the move system works is in [README.md](README.md). Everything here is
dated 2026-12-12 and is a **first take** until the owner or a guard
instructor has checked it against video.

Names and technique are modern color guard (WGI and DCI). Directions are the
performer's own: "right" is the performer's right.

## What changed for existing shows

- **Carry is the default.** A flag performer with no Position cue used to
  stand presented: the pole leaning forward from the belly button, both hands
  on it. They now stand at carry: the pole upright at the right side, one
  hand on it. Every flag performer in every existing show changes.
- `flag.set` is now `flag.carry`, and `flag.port` is `flag.rightShoulder`. A
  show that stored the old ids opens as before
  (`CUE_VALUE_ALIASES`). Port was read as right shoulder because both are the
  two-handed ready position in front of the body that work starts from.
- `flag.toss1` is now `flag.toss`, thrown as a 1.
- Swing flags and pairs of swing flags keep down 45 and play no flag move.

## Positions

The model's pole is 6 ft. Its tab (the tape where the silk starts) is 37 in
above the bottom cap, so the silk covers the top 35 in.

| Position       | Id                   | The pole                                                                                  | The hands                                                                 |
| -------------- | -------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Carry          | `flag.carry`         | Upright at the right side, the bottom cap 4 in off the ground                             | Right at the tab by the hip, arm hanging. Left arm down, off the pole     |
| Right shoulder | `flag.rightShoulder` | Upright on the center line, the bottom cap at the belly button                            | Left on the cap. Right up the pole at mouth height                        |
| Left shoulder  | `flag.leftShoulder`  | As right shoulder                                                                         | Traded: right on the cap, left at mouth height                            |
| Front angle    | `flag.frontAngle`    | Tipped 45 degrees forward from the belly button                                           | Left just above the cap, right a forearm up the pole                      |
| Back angle     | `flag.backAngle`     | Tipped 45 degrees back over the right shoulder, leaning further right than back           | In front of the chest, the right just under the tab                       |
| Right angle    | `flag.rightAngle`    | Tipped 45 degrees to the right, in the plane across the body                              | In front of the chest, 10 in up from the cap, the left the lower          |
| Left angle     | `flag.leftAngle`     | Right angle's mirror image                                                                | Right angle's, traded                                                     |
| Flat right     | `flag.flatRight`     | Across the front of the body at the waist, the tip to the right and 4 degrees above level | Right at the tab in front of the right hip, left a shoulder's width along |
| Flat left      | `flag.flatLeft`      | Flat right's mirror image                                                                 | Flat right's, traded                                                      |
| Slam           | `flag.slam`          | Across the front of the body, the tip driven down to the right, 35 degrees below level    | Right at the tab by the hip, left higher, in front of the chest           |

Rules every position follows:

- Each hand wraps the pole from the same side in every position: from behind
  it, fingers forward, when the pole stands or lies across the body. No hand
  turns over in a change between two positions.
- The elbows go out to the side, down and a little back in every position.
- The silk's face is toward the front, so the silk leaves an upright pole to
  the performer's right.

Where a position departs from the written technique, and why:

- **Right shoulder's right hand is not at the tab.** The written position has
  the right hand at the tab and the left on the cap at the belly button. On
  this model those two points are 37 in apart, more than the arms allow. The
  cap stays at the belly button and the right hand is at mouth height, 17 in
  up from the cap.
- **The flats are 4 degrees off level.** Exactly level, flat right and flat
  left would be half a turn apart, and nothing would say which way the pole
  goes between them. Tipped up, it goes over the top.
- **A slam stops 35 degrees below level.** A spin comes in by the short way
  round. From further round than that, the short way into a spin's first
  quarter count flips over on the way.
- **Back angle leans more to the right than back**, and the hands hold it
  near the tab. Straight back, or held lower, a toss thrown out of it with no
  time for a prep takes the tip through the head.
- **Right and left angle are held in front of the chest**, not from the cap
  at the waist. Held at the cap, a hand goes out of reach on the way to the
  flat on the other side.

## Drop spin (`flag.dropSpin`)

Built in box A; checked here against the written technique.

- Half a turn a count, in the plane across the body, counterclockwise as the
  performer sees it: the tip goes to the left first. Silk-down on the odd
  counts, upright on the even ones. This matches.
- The choke: when both hands hold the pole they touch at the tab. The left
  is on the tape ("two fingers into the silk, two fingers out") and the right
  is under it on the bare pole. Changed here: the hands were the other way
  up.
- **Not matched: the slide up to the choke on count 2.** The written
  technique drops on count 1 with the hands still where the position had
  them, and slides to the choke on count 2. As built, a spin leaves the
  position underneath over its first quarter count, so the pole comes down
  to the choke in that quarter count, the right hand carrying it and the
  left letting go. A two-count way in needs the move format to take keys
  before a spin's loop, which is the sampler's file, not the flag's.
- **The free arm is by the performer's side** (owner, 2026-12-12: "the
  drop spin for flag and rifle, the free arm should be by their side").
  The hand that is off the pole (the left on the way down, the right on
  the way up) no longer waits open at the belly button. Its arm drops as
  it lets go, hangs straight down outside the leg, a relaxed blade hand
  with the palm to the thigh, and comes back only to take the pole again.
  It is down three eighths of a count after it lets go, not a quarter: all
  the way down in a quarter count, out of left shoulder (the left hand
  starts at mouth height), the wrist went 0.088 m in a sample (the checks
  allow 0.085) and the left arm turned 44 to 70 degrees in one (limit 40).
  So it is by the side for the eighth of a count up to the half count, and
  the quarter count after that brings it back to the pole. No limit was
  changed. The toss, the pop and the other flag moves do not use this arm
  and are as they were.
- An odd length spins one count fewer and stands upright on the last.

## Toss, thrown by its number (`flag.toss`)

- The cue's `turns` setting is the toss's number, 1 to 4: its whole turns in
  the air. A higher number is thrown as a 4.
- The number sets the height, the tab above the floor: 8, 12, 16 and 20 ft
  for a 1 to a 4. First takes for the owner to tune (`air.peaks` on the
  move).
- It turns in the plane across the body the way the drop spin does: the tip
  up on the right and over the top.
- The right hand is the release hand, under the pole at the tab. The left is
  the push hand, a shoulder's width toward the cap.
- The prep is a count and a half. On the count before the release the pole
  is in flat right. Over the last count the left hand pushes the cap end
  down and the right lifts the tab, and the pole leaves the hands on the
  click with the tip 35 degrees above level.
- **It does not dip below level**, as the rifle's toss does. A swing from
  below level to above passes the direction straight opposite flat left, and
  a toss out of flat left with less than its whole prep would flip to the
  other way round. The rifle's written technique also has no dip on a
  single.
- In the air the arms wait as every toss's do: the left straight up, the
  right straight down outside the right leg.
- It is caught on a beat, directly in flat right, with the hands already
  there a quarter count before, and the performer stays in flat right.
- The balance point it turns about is the tab. A first take.
- At 120 bpm a 1 is 2 counts in the air, a 3 is 3 and a 4 is 4.

## Pop (`flag.pop`)

- A half turn that barely leaves the hands: a value of its own, with no
  number.
- On the count before the release the pole is in flat left. The left hand
  lifts the tab, the tip goes over the top, and the pole lands in flat right
  a count later.
- The tab peaks 1.6 m (5 ft 3 in) above the floor, half a meter over the
  hands.
- The hands do not go up and down. They are the same shoulder's width apart
  in both flats, so they stay where they are and the pole turns over between
  them.

## Not built

- **Double time.** At a whole turn a count the pole is a quarter turn on by
  the end of the quarter count a spin has to come in. From flat right that
  is a 176 degree swing in a quarter count, over the speed limit of the
  checks, and from a slam the pole flips the long way. It needs the sampler
  to bring a spin in the spin's own direction, over more time.
- **Cone, flutter and carve.** No count-by-count written source: the
  reference pack names them and gives a flutter 4 counts. They wait for the
  video pass.
- **45 toss and parallel toss.** Lowest priority; not started.

## For the owner to look at

- Carry, since it changes every show: is the hand at the right height, and
  should the left hand be on the hip?
- Which side a slam goes to, and how steep it should be.
- Back angle, which reads as back and right.
- Left angle and flat left: the silk now hangs from the pole toward the
  ground. At flat left and flat right a 54 in fly reaches the turf and lies
  flat along it; whether the flats should be held higher is open.
- The toss starting from flat right with no dip.
- The four toss heights.
