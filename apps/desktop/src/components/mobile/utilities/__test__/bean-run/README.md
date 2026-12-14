# The bean run's show

A small show with one of everything the bean run built (bean council P10, ADR 0018's amendment
of 2026-12-13), and its export to the phone.

| File            | What it is                                                               |
| --------------- | ------------------------------------------------------------------------ |
| `bean-run.dots` | The show, with no undo history (545 KB; the blank show alone is 385 KB)  |
| `bean-run.om`   | Its `.om` export, as `toOpenMarchJson` writes it (243 KB, 47 KB gzipped) |
| `bean-run.json` | Which performers are in each kind, and the counts the kinds move over    |

54 performers over 7 pages. Each kind has its own members, placed at count 9 and moving over
counts 9 to 17. The circles and the round arc are 60 field units in radius:

- **turningBox** (marchers 1–8): a filled 4 × 2 box that turns a quarter about its center (#355).
- **circleWalk** (9–20): twelve on a circle, walked 3 spots round it (#1208).
- **curveSlide** (21–30): ten on a smooth closed line, slid 4 spots round it with the Follow
  tool's slide.
- **bean** (31–42): twelve on a circle, walked 3 round it while the circle turns a quarter (#1174).
- **stretchedBean** (43–54): twelve on a closed round arc, walked 3 round it while it stretches
  into an oval.

## Who reads them

- `../dots-to-om.beanRunFixture.test.ts` opens the show as the app does, checks playback against
  the spots it stores, saves it and opens it again. It reads the `.om` back and checks it against its
  own coordinates. The `.om` and the show's export today must both play as the app plays the
  show, within 1/100 of a step; the export today needn't match the committed bytes.
- `e2e/browser/tests/bean-run-exports.spec.mts` exports the show's drill charts (full-field and
  individual) and video in the browser harness and checks dots and walked lines against
  playback.

## How they were made

`../dots-to-om.beanRun.test.ts` builds the show on the `marchersAndPages` test fixture with the
app's own writers (`src/db-functions/__test__/beanRunShow.ts`) and checks every kind's export.
With `BEAN_RUN_WRITE` set, it also writes the three files, clearing the undo history first:

```bash
BEAN_RUN_WRITE=<this folder> pnpm --dir apps/desktop exec vitest run \
    src/components/mobile/utilities/__test__/dots-to-om.beanRun.test.ts
```

Then format `bean-run.json` with prettier. Write them again when the show's file version
changes, or when the bean run's writers change what they store, and check the sizes in ADR 0018
still hold.
