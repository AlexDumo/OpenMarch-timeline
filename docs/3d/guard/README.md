# Color guard moves: how to add one

The 3D View draws guard equipment (flag, rifle, sabre) from Position cues. A
cue names either a **position** (a lasting hold) or a **move** (a toss or spin
that plays over the position underneath it). This guide is for the people who
add positions and moves to one family. It describes the code as built. Where
the design in [plans/2026-12-10-guard-moves.md](../plans/2026-12-10-guard-moves.md)
says more, the code wins.

Built so far: the rifle's `rifle.rightFlat`, `rifle.leftFlat` and
`rifle.vertical`, the rifle single toss
(`rifle.toss1`) and the flag drop spin (`flag.dropSpin`). The sabre has holds
and no positions or moves yet. Counts and technique rules are in
[technique.md](../technique.md); the channel and bake are in
[performer-behavior.md](../performer-behavior.md) sections 2.2 and 8.3.

## What lives where

| What                     | Where                                                                                          |
| ------------------------ | ---------------------------------------------------------------------------------------------- |
| A position's hold        | `apps/desktop/src/view3d/core/guard/<family>.ts`, in `positions`                               |
| A move                   | the same file, in `moves`                                                                      |
| The cue value for either | `packages/core/src/cues/library/guard<Family>.ts` (`position(...)` or `toss(...)`)             |
| The registry             | `core/guard/index.ts`: `GUARD_FAMILIES` joins the three family files                           |
| The sampler              | `core/guard/sample.ts` (`sampleMove`, `sampleChange`), with `pose.ts`, `frame.ts` and `arc.ts` |
| The format's types       | `core/guard/move.ts` (`GuardMove`, `MoveKey`, `HandKey`)                                       |
| The checks               | `core/guard/__test__/checkMove.ts` (`checkMove`, `checkChange`)                                |
| The piece's model        | `core/instruments/guard.ts`: where its origin, ends and landmarks are                          |
| A family's pinned ids    | `packages/core/src/cues/__test__/guard<Family>.test.ts`                                        |

Everything is pure data and pure functions: no three.js in `core/guard/`.

**A position** is a `Hold` (both arms' targets and the piece's frame), the
same type the horn holds use. It is filed under its cue value's id without the
`builtin:` prefix: `"rifle.vertical"`. Its `family` is the family's id and its
`state` is its own id. The one exception is a family's `defaultPosition`: the
position that is the family's own `up` (the rifle's `rifle.rightFlat`) keeps
the state `"up"`, and the channel names it `up`.

A position may be built from a move's grips: the rifle's two flats are
`RIFLE_GRIPS` (hand keys on the rifle) on one line, turned into a hold with
`poseOfKey` and `holdOfPose`, and the single toss releases from left flat's
grips and is caught in right flat's. One definition, so they can't drift.

**A move** is keyed poses of the piece and both hands, in counts, in a
`GuardMove`. It is filed under its cue value's id: `"rifle.toss1"`,
`"flag.dropSpin"`. `kind` is `"toss"` or `"spin"`.

## What each author edits

Box B (flag), C (rifle) and D (sabre) each work in their own family's files.

- **A position:** add the `Hold` to `core/guard/<family>.ts` and list it in
  that file's `positions`. Add `position("<family>.<id>", name, label, FLAG)`
  (the cue file's own constant: `FLAG`, `RIFLE` or `SABRE`) to
  `packages/core/src/cues/library/guard<Family>.ts` if the cue value does
  not exist yet. The flag's `flag.set` and `flag.port` and the sabre's
  `sabre.set` have values and no hold yet.
- **A move:** add the `GuardMove` to `core/guard/<family>.ts` and list it in
  `moves` under its id. Its cue value must exist. Today these do:
  `flag.dropSpin`, `flag.toss1`, `rifle.dropSpin`, `rifle.toss1`,
  `rifle.toss2`, `sabre.toss1`. A new one is
  `toss("<family>.<id>", name, label, RIFLE, 2)` in the family's cue file.
- **A new cue value's id:** add it to the family's pinned list in
  `packages/core/src/cues/__test__/guard<Family>.test.ts`, at the same place
  as in the cue file. Shows store these ids, so never rename, reorder or
  remove one. A move or hold for a value that already exists does not touch
  it. The one exception was the owner's (2026-12-12: modern color guard
  names): `rifle.portArms` became `rifle.rightFlat` and `rifle.present`
  became `rifle.vertical`. A renamed id stays in `CUE_VALUE_ALIASES`
  (`packages/core/src/cues/library.ts`), which every value lookup goes
  through, so compile and the 3D View see the new id for a stored old one
  and no picker offers the old one.
- **Its test:** add or extend `core/guard/__test__/<family>.test.ts` (`rifle`
  and `flag` exist; the sabre's does not). It calls `checkMove`.

No shared file changes, code or test. The channel, the bake, the scrub
page's pickers and the registry tests read `GUARD_FAMILIES`, so a new entry
shows up everywhere, and the shared library test
(`packages/core/src/cues/__test__/library.test.ts`) pins only the ids around
the guard values and the order of the three families.

### A move, in outline

```ts
const MY_TOSS: GuardMove = {
    id: "rifle.toss2",
    family: "rifle",
    kind: "toss",
    lead: 0.5,
    keys: [
        { at: -0.25, piece: /* frame */, right: { on: 0 }, left: { on: 0.3 } },
        { at: 0, piece: /* frame */, right: { on: 0 }, left: { on: 0.3 } }, // the release
    ],
    air: { turns: -2, plane: "toaster", balance: 0.125, catchEarly: 0,
           minLength: 3, catch: { /* a MoveKey */ } },
};
export const RIFLE: GuardFamily = {
    positions: { /* ... */ },
    moves: { "rifle.toss1": SINGLE, "rifle.toss2": MY_TOSS },
};
```

`rifle.ts` and `flag.ts` are the working examples. Read their comments: they
say which grips and frames each move follows.

## The piece's frame and landmarks

A piece is placed by a frame in body space (`Hold["instrument"]`, and a
key's `piece`): an `origin` and two axes. Body space is meters, as in
`holds.ts`: +X the performer's left, +Y up, +Z the way they face.

- The piece's **+Z** is `bellAxis`: along the pole, barrel or blade, toward
  the tip, muzzle or point.
- The piece's **+Y** is `capsAxis`, squared to +Z (`frameOf` in `frame.ts`
  takes out whatever part of it lies along the piece): the silk's face, the
  rifle's top, the blade's flat.
- +X is what is left, `+Y × +Z`: a flag's silk hangs from the pole toward it.

So "a rifle level across the body, muzzle to the performer's left, top up" is
`bellAxis: [1, 0, 0]`, `capsAxis: [0, 1, 0]`. A hand's `on` and
`air.balance` are meters along +Z from the origin; `lift` is along +Y.

Each piece's origin and landmarks are defined by its model in
`apps/desktop/src/view3d/core/instruments/guard.ts`, and each family file
names the ones its moves use in an `ON` table (`flag.ts`, `rifle.ts`):

| Piece | Origin                                                          | Along +Z, meters from the origin                                                                                                    |
| ----- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Flag  | The right hand's grip in the default hold, 0.6 m above the butt | bottom cap -0.6; the tape where the silk starts (`ON.tab`) 0.345; tip 1.23. The pole is 1.83 m (6 ft)                               |
| Rifle | The wrist of the stock (the neck), where the right hand carries | butt plate -0.3; neck 0; bolt plate 0.045 to 0.205, its middle (`ON.bolt`) 0.125; muzzle 0.61. `RIFLE_STATIONS` has the wood's edge |
| Sabre | The grip, at the guard                                          | grip to -0.12, pommel -0.14; blade to 0.8, point 0.82. No `ON` table yet: the first sabre move adds it                              |

**Choosing `air.balance`.** A tossed piece turns about its balance point,
and that point follows the arc. The rifle's is the middle of its bolt plate,
0.125 (`ON.bolt`). The flag's is not set yet. Estimate it from the model: the
pole's middle is 0.315 m up from the origin (halfway from -0.6 to 1.23), the
silk adds weight above that, and a spinning flag is weighted at its ends to
balance near the tape, so start at `ON.tab` (0.345). The first flag toss
sets the number; mark it a first take in its comment until the owner has
seen the toss turn.

## The move format

Body space and the piece's frame are as above.

**Keys.** A `MoveKey` is `{ at, piece, right, left, head? }`: counts from the
move's first click (negative in a prep), the piece's frame (`origin`,
`bellAxis`, `capsAxis`, as `Hold["instrument"]`) and what each hand does. The
sampler goes from key to key at a steady rate and turns the piece the short
way round, so two keys in a row must be less than half a turn apart. Every
key needs at least one hand on the piece. Keys are strictly in order.

**Hand keys** (`HandKey`):

- On the piece: `on` is meters along the piece's +Z from its origin to the
  grip point. The wrist sits a palm's length (0.075 m, `PALM`) back from that
  point against `fingers`, a body-space direction. With no `fingers` the hand
  reaches across the piece from its own shoulder.
- `lift` moves the grip point off the piece's line toward its top (the
  frame's +Y), meters: positive for a hand on top of the piece, negative for
  one cradling it. Without it the hand's middle is on the line, in the wood.
- `palm` is the way the palm faces. The sampler turns it into a hand turn in
  degrees about the fingers (`handTurn`) so blends do not jump.
- `out` is the side the elbow bends to. Without it, out to the hand's own
  side and down.
- Free: `{ wrist, fingers, out? }` in body space. A free hand is not on the
  piece.

**A toss** (`kind: "toss"`):

- `lead`: counts of prep before the first click. A toss needs one above 0,
  and every move's must be under a count: a prep a count or more long can
  end before a change of piece it releases after, and then plays nothing.
- `keys`: the prep. The first key is after `-lead` (at `-lead` the piece is
  still in the position before). The last is at 0: the release.
- `air.turns`: whole turns, signed. In the toaster plane (across the body) a
  positive turn is counterclockwise as the performer sees it. In the
  `parallel` (level) and `45` planes a positive turn is counterclockwise seen
  from above; on the 45 plane the performer sees that as clockwise. The rifle
  single is `-1`: clockwise from the performer's view.
- `air.balance`: meters along +Z from the origin to the balance point. The
  piece turns about it and it follows the arc.
- `air.catchEarly`: `0` or `0.5` counts before the cue's last click that the
  piece is caught.
- `air.minLength`: the shortest cue it plays at. A shorter cue plays at this
  length. It must leave time in the air.
- `air.catch`: a `MoveKey` for the piece's frame and hands as it lands (its
  `at` is ignored). It must be less than 90 degrees from the release, because
  whole turns can't land it further round.
- `air.ready`: optional. The arms while the piece is up, and the head.
  Leave the arms out and they wait as every toss's do (`READY_ARMS` in
  `pose.ts`; owner, 2026-12-11): the left arm straight up from the
  shoulder, the right straight down by the outside of the right leg, the
  hands flat and in line with the forearms (blade hands), palms in toward
  the body. Do not retype it. A toss with free-hand work of its own gives
  that arm a `HandKey`: `ready: { left: { wrist, fingers, out?, palm? } }`
  overrides the left and keeps the right; `ready: { head: { pitch: 25,
roll: 0 } }` only tips the head. The arms take a quarter count (at most
  a quarter of the air time) to leave the release grips and as long to
  reach the catch grips, and are on them as the piece lands.

**A spin** (`kind: "spin"`):

- `lead` is 0. `loop` is counts per loop and `plane` the plane it turns in
  (absent: toaster). `keys` run from 0 to `loop` and the last key is the same
  frame as the first. A cue spins whole loops and holds the first key's pose
  for what is left. A cue shorter than a loop does not spin at all.
- A spin's `plane` only labels the turn, for the silk and for
  `MoveSample.turnRate`. It does not turn anything: the keys alone turn the
  piece, so they must be in the plane they name.
- Key often enough that the origin does not cut a corner: between keys it
  goes in a straight line. The drop spin keys every quarter count for that
  reason.

**At the ends.** A toss leaves the position before through its prep keys
(from `-lead`), and after the catch it settles into the position after,
reaching it a count after the catch (one and a half with `catchEarly: 0.5`),
on the click of count `L + 1`. A spin blends from the position before
over its first quarter count and into the position after over its last.

The position after is usually the position before. It is another one when a
Position cue brings one in as the move ends (see Timing), so every move must
work between any two of its family's positions.

A spin's blend carries each hand with the piece. A hand that cannot stay on
the piece without leaving the arm's reach lets go, its wrist goes straight
to where the other pose has it, and it takes the piece again when the blend
is over (`MoveSample.on` says which hands hold it at each instant). That
rule is for a spin's two blends only. A toss's prep and settle always carry
the hands with the piece, so a position too far from the toss's release or
catch grips takes a wrist out of reach and fails `checkMove`: move the
position or the grips.

## Timing

Counts are inclusive ([technique.md](../technique.md), "Counting and
facing"). A toss of length `L` on count 1:

- the prep starts `lead` counts before the click of 1;
- it is released on the click of 1 and caught on the click of `L`, or half a
  count earlier with `catchEarly: 0.5`. Time in the air is `L - 1 -
catchEarly` counts;
- it settles into the position after on the way to the next count, and the
  hold resumes on count `L + 1`;
- a cue shorter than `minLength` plays at `minLength`.

A longer cue is a higher, slower toss. The rise comes from the seconds in the
air at the tempo of the release count, rounded to a quarter second
(`airBucket`, never below one bucket): the balance point peaks `g t^2 / 8`
above the straight line from release to catch, kept between 0.3 m and 6 m
(about 1 ft to 20 ft). The rise stops growing at 2.21 s, so the buckets stop
at 2.25 s: every longer toss shares that arc. At 120 bpm a length-2 rifle single is in the air for
one count, 0.5 s, and rises about 1 ft. Tempos that round alike share one
baked row.

**A move settles into the position that arrives as it ends.** A toss on 5
for 2 counts covers counts 5 and 6. Cue `rifle.vertical` on 7 and the toss
does not come back to the position it left: it goes from the catch straight
into vertical and is there on the click of 7. The same happens for a
position cued inside the move, which the cue compile brings in on the count
after the move's last. The rule (`hornChannel.ts`): a position that takes
effect no later than the move has settled (`length` counts after its
release) is the move's position after. Its own snap or transition is not
played. The 2D figures show the old position until the click the new one
takes effect and the new one from it, never early.

A position that lands later is an ordinary change after the move, and
starts no sooner than the move has settled. A move cued inside another move
cuts it from its own start. A position that only renames the hold under the
move (right flat is the rifle's `up`) changes nothing.

For an author this means a move's row is baked for each pair of positions a
show uses (`work:rifle:rifle.toss1:up>rifle.vertical:L2:a0.5`), and the move
has to pass its checks between every two positions of its family, not only
over each one.

## What a position may not set

`core/guard/__test__/positions.test.ts` checks every registered position, on
both arms (the roll rules below also cover each family's `up`, `carry` and
`trail` holds):

- no `upperArm`, `halfTurn` or `stick`. They turn the upper arm off its bend
  plane or mean nothing on a guard piece. Say the hand's roll with
  `handTurn`, in degrees;
- a `palm` no more than 85 degrees from where the bend plane leaves the hand.
  Further, and the arm's own rule turns the upper arm over;
- each wrist within an arm's length of its shoulder (`UPPER_ARM + FOREARM`,
  0.205 + 0.264 m);
- the hold's `family` is the family's id, its `state` is its id (the default
  position: `"up"`).

A move's hand keys must also keep no two keys in a row, on the piece at both,
half a turn or more apart in their hand turn.

The sampler decides whether a position's hand is on the piece by where its
wrist is: within 0.095 m (`PALM` plus 0.02 m) of the piece's line. A position
that grips further off reads as not held, and the checks fail loudly.

The same file runs `checkChange` on every change between two of a family's
holds and positions (`up`, `carry`, `trail` and each position, each way), so
a new position is checked against all the others without a line of test:
every wrist stays within reach, a hand that holds the piece at both ends
stays on it, and the whole piece stays out of the head and the torso on the
way. It also runs `checkMove` on every registered move over each of those
holds and to and from `up`, as a floor under the family's own test.

## What the arms must stay inside

`apps/desktop/src/view3d/window/performers/marchers/__test__/guardArms.test.ts`
poses every registered move over every position of its family and from each
position into each other, and every change of position, on the real
skeleton, sample by sample as the bake poses them. Its header states the
limits:

- **No jump:** no arm bone turns more than 40 degrees between two samples in
  a row. The worst case today is 36, the left forearm coming down from overhead to
  a rifle toss's catch (34: a hand coming back to the flag's pole at
  the end of a drop spin).
- **Thickness:** neither the forearm nor the hand is turned more than 100
  degrees about its length from the bone before it (worst today: 82),
  and the upper arm's thumb side stays on its bend plane's side at every
  sample. The skin between bones wrings flat as they turn half a turn apart.

An arm rolls with `handTurn`, never with `upperArm`, `halfTurn` or a far
`palm`.

## How to check a move

1. **`checkMove`** (`core/guard/__test__/checkMove.ts`), from the family's own
   test file:

   ```ts
   checkMove(move, {
     from: holdOf("rifle", "rifle.rightFlat"),
     to: holdOf("rifle", "rifle.vertical"),
   });
   ```

   It plays the move at several lengths and at 0.25, 0.5 and 1.0 s a count,
   60 samples a count, and throws on the first sample that breaks a rule,
   naming the move, length, tempo and count (`t`, counts after the first
   click). It checks:
   - the keys: order, a lead under a count, release at 0, whole turns, the
     catch's distance from the release, a spin's closed loop;
   - that it starts in `from` and ends in `to`;
   - that a toss is released on a click and caught on a click or an "and";
   - that the wrists reach their shoulders, that at least one hand is on
     the piece whenever it is not in the air and none while it is, and that
     each hand the sampler calls on has its wrist within `PALM + SLACK`
     (0.095 m) of the piece, end to end: past the butt or the tip counts as
     off;
   - that the whole piece, a point every 0.1 m from end to end, stays out
     of the head (a 0.14 m sphere at 1.62 m) and the torso (a box 0.34 m
     wide and 0.22 m deep from 0.95 m to 1.5 m up), in the hand and in the
     air;
   - that nothing goes faster between two samples than about one and a half
     times today's fastest move: 0.085 m for a wrist, and in the hand
     0.13 m for the piece's origin and 17 degrees of turn;
   - that nothing jumps: no step is more than 0.01 m, or 1.5 degrees, above
     the steps on both sides of it;
   - that the air follows the arc and turns `turns` times.

   The speed limits and what was measured are beside the constants in
   `checkMove.ts`. If a move trips one for a reason that is not a defect,
   say so in the pull request and raise it there, with the new measurement
   in the comment; do not work around it in the move.

   `lengths` defaults to the toss's `minLength`, one more and 6; for a spin
   1, 2, 3 and 6. Pass the lengths a cue will use: the value's
   `defaultLength` (2) and a length that is not a whole number of loops.
   Check over every position the family has, and from each into each other
   (the rifle's test checks every pair of its three positions): a move settles
   into whatever position arrives as it ends.

   A new position needs no call of its own: the registry test runs
   `checkChange(from, to)` on every pair (above).

2. **The registry tests** run on a new entry without any change: that every
   move is filed under its own id and family, that every move and position
   has a bake row, the change and move checks above, and the arm limits. Run them with
   `pnpm --dir apps/desktop exec vitest run src/view3d`.

3. **The scrub page** shows it. From `apps/desktop`:

   ```bash
   pnpm run view3d-web:dev
   # http://localhost:5173/scrub/?piece=rifle&move=rifle.toss1&from=rifle.rightFlat&length=2&bpm=120&t=0.5&view=both
   ```

   The query string holds the whole state (`piece`, `move`, `from`, `to`,
   `length`, `bpm`, `t`, `view`, `feet`, `zoom`, `step`), so a link is one
   frame. `move` takes a move or a position. `to` is the position a move
   settles into when it is not the one underneath (`from`). The pickers list `GUARD_FAMILIES`.
   The page draws through the window's own bake and playback. Details are in
   `apps/desktop/view3d-web/README.md`.

4. **A contact sheet:** one PNG, front views over side views, a frame every
   half count, labeled with the count and what the sampler says.

   ```bash
   pnpm run view3d-scrub:sheet --move rifle.toss1 --from rifle.rightFlat --length 2 --bpm 120 --out /abs/path/.scratch/guard-moves/sheets/rifle-toss1-L2-120.png
   ```

   Give `--out` an absolute path: it resolves from the directory you run in.
   Useful flags: `--to rifle.vertical` (the position the move settles into),
   `--step 0.25`, `--zoom close` (the hands), `--feet forward` (marching),
   `--start`, `--end`, `--tile 600x640`. The command drives Playwright's
   Chromium. If it says the browser is missing, install it once:
   `pnpm --dir apps/desktop exec playwright install chromium`. Open the sheet and look
   at it: at the release, the catch, and quarter counts through the air and
   the blends. Sheets go in `.scratch/guard-moves/sheets/` at the worktree's
   root. They are not committed: check `git status` before you commit. Attach the ones that show the move to its pull request.

A move is a first take until the owner or a guard instructor checks it. Mark
it so in a comment on the move and with a dated line in
[technique.md](../technique.md), "Color guard and props".

## Known gaps

- **A length-1 pop toss can't be written.** `catchEarly` is `0 | 0.5`, and a
  toss needs time in the air (`minLength - 1 - catchEarly > 0`), so a toss
  that is caught on the click it was released on has no way to be said.
- **The flag's default hold is far from a spin.** From `up` into
  `flag.dropSpin`, the pole drops through the hands in the first quarter
  count. The hands let go and take it again (the blend above), which is
  honest but not pretty. A flag position nearer the spin (the pole at the
  right shoulder) is the answer, in box B.
- **`ON.tab` (0.345 m, `flag.ts`) assumes the default silk header.** Another
  silk shape moves the tape the drop spin turns about.
- **The silk is rigid** until the silk work lands. The silk reaches the
  ground at `t` = 1.5 and 3.5 of the drop spin: counts after the first click,
  as the scrub page and `checkMove` number them, which staff count as the
  "and" of 2 and of 4.
- **The head tips 25 degrees during a toss** in `ready`, an absolute pitch.
  The default is 15.
- **A hold's `on` is a guess** from the wrist's place (see above).
- **First takes the owner has not confirmed:** the rifle single turns
  clockwise from the performer's view; `rifle.vertical` (center line, hands
  at belly and chest, muzzle at about nose height); the elbows flared at
  shoulder height at the catch.
- **A second move right behind a move still cuts it.** A toss cued on the
  count after a toss starts its prep half a count early, inside the first
  one's settle, and the first ends there, not yet in its position.
- **A change between right flat and left flat passes the hands through the
  wood.** Each hand holds the rifle at both ends, so the change carries it
  straight from over to under (or back) on its line, and halfway it is in
  the rifle. A hand that trades sides should go round the wood.
- **A position's own transition is not played when it arrives as a move
  ends.** The move's settle takes its place, a count long.
- **Cue values with no move yet:** `flag.toss1`, `rifle.dropSpin`,
  `rifle.toss2` and `sabre.toss1` are cues that keep the hold underneath
  until their move is registered. [technique.md](../technique.md) has the
  owner's rifle drop spin direction (2026-10-10).
