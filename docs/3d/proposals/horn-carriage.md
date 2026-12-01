# Horn carriage: Horns down and Briefcase (paused, ready to pick up)

Status on 2026-12-01: paused after review round 1. The round 2 poses are built but haven't been reviewed.

## The ask

Every wind instrument except the sousaphone needs three positions, with room to add more later:

- **Playing** (Horns up). This exists.
- **Carry** (Horns down).
- **Briefcase**: the horn in the right hand at the performer's side.

Cues set the position, and a change can be gradual over counts. #1297 tracks the cue and lane side.

## What already exists (no new API needed)

- `HoldState` is `"up" | "carry" | "trail"` in `apps/desktop/src/view3d/core/instruments/holds.ts`. Briefcase is the current `trail`.
- The cues `builtin:horn.up`, `builtin:horn.down` and `builtin:horn.trail` live in `packages/core/src/cues/library.ts`. Their labels are "Horns up", "HD" and "Trail".
- Blends work already:
  - `hornChannel.ts` plans the transitions.
  - `render/channelBake.ts` blends the arm bones (slerp) and eases the instrument grip.
  - A cue with no length snaps in 0.2 s (`SNAP_SECONDS`).
- Recommendation: rename the "Trail" label to "Briefcase" and keep the stored id `builtin:horn.trail`.

Problems found in the current holds:

- Brass carry and trail were one trumpet pose shared by every brass family, so the hands miss the baritone and euphonium valves.
- The contra stays up in every state.
- In the bass clarinet's carry, the left hand floats.

## The prototype on this branch

- `holds.ts` adds `proposed(family, hold)`, behind `setHoldProposal(true)`.
  - It is a review switch, not the final shape. When the poses pass, fold them into `TABLE` (replacing `BRASS.carry`/`trail` and the others) and delete the switch.
- The hold gallery (`apps/desktop/scripts/view3d-holds/`) takes two new flags:
  - `--proposal` renders the proposed poses.
  - `--glb` exports each pose as a `.glb` model (body and instrument) in place of the picture sheets.

From `apps/desktop`, on Node 24, with the GPU (see the GPU notes in `~/om-capture/README.md`):

```sh
node scripts/view3d-holds/shoot.mjs --out /mnt/ssd/om-capture/holds-audit/now --states up,carry,trail --look
node scripts/view3d-holds/shoot.mjs --out /mnt/ssd/om-capture/holds-audit/proposed --states carry,trail --look --proposal
node scripts/view3d-holds/shoot.mjs --out /mnt/ssd/om-capture/holds-audit/glb --states carry,trail --proposal --glb
```

## Review so far

Round 1 had 8 passes and 22 fails. The owner's notes are quoted below, and they are the spec.

| Instrument                               | Horns down                                                                                                                  | Briefcase                                                                                                                                                                              |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Trumpet, mellophone, baritone, euphonium | Fail: "Elbows should have the triangle that the horns up have. The previous was much closer."                               | Fail: "Bell should be back with the whole horn parallel with the ground."                                                                                                              |
| Trombone, bass trombone                  | Pass (turned 45°)                                                                                                           | Fail: "The first one was much closer." (the original bell-back pose)                                                                                                                   |
| Contra                                   | Fail: "The bottom of the bell should be parallel with the ground, and they should be holding it straight in front of them." | Fail: "The bell should be facing backwards and be closer to the ground. This should also be parallel with the ground. Imagine they're holding one of the pipes with their right hand." |
| Flute, piccolo, clarinet                 | Pass                                                                                                                        | Fail: "This should be parallel with the ground."                                                                                                                                       |
| Soprano sax                              | Pass                                                                                                                        | Fail: "The whole saxophone should be parallel with the ground."                                                                                                                        |
| Bass clarinet                            | Pass                                                                                                                        | Fail: "Same as barry sax."                                                                                                                                                             |
| Alto sax, tenor sax                      | Fail: "This should be parallel with the ground. The saxophone is…" (the note was cut off)                                   | Fail: "The right arm is usually bent at 90°, and the hand is in the bell. The bottom of the saxophone is tucked into their elbow."                                                     |
| Bari sax                                 | Fail: "Usually, the horns down is a twist where the mouthpiece is facing to the performer's right."                         | Fail: "Usually, it's just parallel with the ground. They don't really have a briefcase position."                                                                                      |

### Round 2 (built, not reviewed)

- **Valved brass**
  - Horns down: the old close placement, with the elbows re-solved into the playing triangle and the hands on each horn's own valves.
  - Briefcase: bell back and level, held at the valves.
- **Trombones**: Briefcase goes back to the original bell-back pose, now held at the bell brace.
- **Contra**
  - Horns down: bell up with its rim level, held straight in front.
  - Briefcase: bell back, low and level, with a pipe in the right hand.
- **Flute, piccolo, clarinet and soprano sax**: Briefcase is level at the side in the right fist.
- **Alto and tenor sax**
  - Horns down: level across the front, with the mouthpiece to the performer's left.
    - This is a guess, because the note was cut off. The other side crosses the arms. Confirm it with the owner.
  - Briefcase: right forearm at 90°, hand at the bell, bow tucked against the elbow.
- **Bari sax**
  - Horns down: twisted so the mouthpiece faces the performer's right.
  - Briefcase: level across the front.
- **Bass clarinet**: Briefcase is level across the front, like the bari sax.

## Left to do

1. Get round 2 reviewed and iterate. Ask the owner for the review page, which holds 3D models of every pose.
2. Check the long up→Briefcase blends for the horn swinging through the body.
   - Each blend eases between the two grips, so a big turn may need a waypoint.
3. Fold the passing poses into `TABLE` and remove `proposed()` and `setHoldProposal()`.
4. Rename the "Trail" label to "Briefcase". The label goes through the translation agent, so don't hand-translate it.
