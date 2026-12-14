# 0026: A move can allow big steps

- Status: proposed
- Date: 2026-12-13
- Issue: fork #1773
- Related: [ADR 0012](0012-timeline-motion-model.md) §8 (moves and rows),
  [ADR 0017](0017-lanes-on-slots.md) §9 (when a file version is bumped),
  [ADR 0009](0009-show-issues.md) (show issues and their dismissals, proposed)

## Context

The show's step-size limit (`stepSizeWarningThresholdInches`, set in the Field panel) is a
difficulty limit: a warning, never a wall. A designer sometimes means a move to have big steps:
a run, a feature moment. Today that move warns for as long as it exists, and warnings that can't
be cleared teach people to ignore all of them. The owner decided on 2026-12-13 to add an
**Allow big steps** option on a move, so that the warnings left are ones the designer didn't
intend. Storing it is a persistent schema change, so this record comes first.

### Where step sizes are judged today

Every surface asks the same question, `StepSize.exceedsThreshold(threshold)` (more than half an
inch over the limit), but each measures something different:

| Surface | What it measures | Code |
| --- | --- | --- |
| Field, next paths | One marcher, the move into the selected page: the fastest stretch | `field/timelineOverlays.ts` via `evaluatePathWarning` |
| Field, start flag positions | One marcher, each stretch between the marcher's span edges, red and dashed per stretch | `field/startFlagOverlay.ts` (`warnedRoute`) |
| Inspector | One marcher (or the largest of several) from the previous page's end to the selected page's | `timeline/useTimelineStepSizes.ts`, `components/inspector/StepSizeWarningBadge.tsx` |
| Path bar, Big steps | A drawn path, group path or trail being edited, worst member named | `pathways/pathBigSteps.tsx` |
| Shape tools | Each marcher's walk into the shape, over the move's counts, drawn orange | `shapes/field/shapeFieldContext.ts` (`stepLimit`), `shapes/validate.ts` (`validateStepSizes`) |
| Agents' check tool | Every marcher over the show | `agents/tools/checkTools.ts` |

Two of these (the field and the inspector) measure a **page window**, which can hold parts of
several moves. Each stretch they sample comes from one resolver span, and a span knows its
`assignmentId` and `transitionId` (`SpanInfo` in `packages/core/src/timeline/types.ts`), so every
stretch can be traced to the move that made it.

No export reads step sizes: coordinate sheets, drill charts and video don't mention them.

### How moves are stored

- A **move** is a `timelines` row (CONTEXT.md, Motion). It already holds one thing the designer
  sets on the move: its name, changed by an undoable rename. `timelines` is not in
  `timeline_change_log` (R-1), so editing a move's own row never reaches the resolver.
- A **row** is one marcher's part in a move: a `timeline_assignments` row, under one of the
  move's transitions. Rows are logged and read by the resolver. Many procedures peel, recast,
  split or recreate them (ADR 0017, Consequences, lists them).
- A **page's move** usually covers every marcher on the page. A move drawn by hand, a trail
  (Follow) and a group path cover the marchers they were made for.
- Moves hold beat ordinals, and the app rewrites them when counts are added or removed
  (ADR 0012 §8.1). A record keyed by a move's id holds no count, so it needs no rewrite.

## Decision (proposed)

Each question from the issue has options and a recommendation. The recommendations together are
one design; the owner may pick differently on any of them.

### D-1. What the allowance belongs to

**Options:**

1. **The whole move.** A column on `timelines`. One switch; every marcher in the move is allowed,
   including every member of a trail or group path. On a page's move, which usually covers the
   whole band, it silences everyone on that page, including a marcher whose big step wasn't
   meant.
2. **Each marcher's row.** A column on `timeline_assignments`. Precise, but rows are logged and
   read by the resolver, and every procedure that rewrites rows would have to carry the flag.
   One that forgets drops the allowance without a word.
3. **The move, for named marchers.** A side table keyed by move and marcher. Turning it on for a
   move with no marchers picked allows every marcher in it; with marchers picked, only them. It
   survives row rewrites, because the key is the move and the marcher, not the row.

**Recommendation: 3.** It reads as "on a move" to the designer, it works on a page's move without
silencing the whole band, and it stays out of the resolver's tables. A trail or group path is one
move, so allowing it allows every member; picking members narrows it.

A marcher added to an allowed move later isn't allowed until the designer says so. The allowance
lists marchers; it never means "whoever is in the move".

### D-2. What happens when an edit makes steps bigger

**Options:**

1. **It stays until turned off**, whatever the edit.
2. **It remembers the step it allowed.** When it's turned on, each marcher's biggest step in the
   move is saved with it. An edit that makes a step bigger than that brings the warning back,
   saying it's bigger than the allowed step ("3.5 to 5, allowed 4 to 5"). Allowing again takes
   the new size.
3. **Any edit to the move's counts or path clears it.**

**Recommendation: 2.** Option 1 hides a run that was shortened from 16 counts to 8. Option 3 brings
the warning back for edits that didn't make anything harder, which is the noise this feature
removes. Option 2 also makes every edit safe without special rules: a split, a recast or a merge
that carries the allowance to a walk it wasn't made for warns as soon as that walk is bigger. An
edit that makes steps smaller keeps it.

The saved step is in inches per step, as the show's limit is (`StepSize.inchesPerStep`), with the
same half-inch tolerance. Changing the show's limit doesn't touch it.

What an edit to the move does with it:

| Edit | The allowance |
| --- | --- |
| Change counts, path, end spots; insert or delete counts | Stays; D-2 guards it |
| Split at a count | Both halves keep it |
| Split by marchers | Each marcher's allowance goes with that marcher's new move |
| Merge moves | Kept for a marcher only if every merged part allowed it; the larger saved step wins |
| Delete the move | Deleted with it |
| Recast or swap marchers in the move | Stays with the marcher; D-2 guards the new walk |
| Delete a marcher | Deleted with the marcher |
| Paste, drill import, page conversion | A new move starts without it |
| Undo, redo | Restored like any edit |

### D-3. How an allowed big step stays visible

The step size is always shown. Only the alarm goes. **Recommendation:**

- **Field:** an allowed stretch is drawn in the path's own color with the warning's dash, at normal
  width. It isn't forced to show when paths are turned off.
- **Inspector:** the step size keeps its number. The red icon becomes a gray one whose tip says the
  move allows big steps and offers to stop allowing them. With several marchers selected, the
  largest step names the largest one that isn't allowed, and the allowed ones are counted.
- **Path bar, trails:** the step readout keeps its number, gray instead of yellow. The mark where a
  trail crosses the limit (planned for the readout work) stays, muted.
- **Shape tools:** allowed marchers aren't drawn orange and aren't counted in the "steps longer than
  the limit" note.
- **Timeline:** the move menu shows **Allow big steps** checked. No badge on the move's block, to
  keep the timeline quiet; the owner may want one.
- **Agents' check tool:** allowed moves are reported apart from problems, as allowed.

If ADR 0009's Issues panel is built, its step-size check skips allowed steps the same way. An
allowance is a drill decision and undoes with the drill; a dismissal is a review judgement outside
undo. They stay separate.

### D-4. Where it's turned on

One registered action, **Allow big steps** (a checked toggle), with one handler, as
[tablet parity](../conventions/tablet-parity.md) §1 requires. It runs on the selected move, for
the selected marchers when any are in it. Every control below runs that action, and the palette
lists it, so touch has a path from the start.

**Recommendation, first build:**

1. **The move menu** on the timeline (right-click; a long press, or the selected page box's "…"
   chip, on a tablet), beside Rename and Split.
2. **The inspector's step-size warning:** its tip gets an **Allow big steps** button. On a page
   window it allows the moves whose stretches are over the limit, for the selected marchers. The
   tip opens with a tap, so this works by touch.

**Later, with the path bar's step readout** (the owner's 2026-12-13 order puts Allow big steps
last): an **Allow** button beside the readout when it's over the limit, for the move being edited.
A path or trail that isn't saved yet has no move to hold the allowance, so the button appears
once the move exists.

### D-5. Storage

One migration adds a table:

```text
timeline_big_step_allowances
  id             INTEGER PRIMARY KEY
  timeline_id    INTEGER NOT NULL REFERENCES timelines(id)  ON DELETE CASCADE
  marcher_id     INTEGER NOT NULL REFERENCES marchers(id)   ON DELETE CASCADE
  allowed_inches REAL    NOT NULL CHECK (typeof(allowed_inches) IN ('integer','real')
                                         AND allowed_inches > 0 AND allowed_inches <= 1e6)
  UNIQUE (timeline_id, marcher_id)
```

- **History triggers: yes.** Allowing big steps is an edit to the drill and undoes like a rename.
- **Change log: no.** The resolver never reads it, as `timeline_held_marks` and the shape recipes
  aren't read.
- **Cascades** follow `timeline_route_sources`: this build deletes a move's allowances itself
  before deleting the move, and the cascade covers an older build that doesn't know the table.
- **A rowid key**, so undo restores the same row (C-2).
- Writes go through `transactionWithHistory` with `…InTransaction` helpers
  ([database interactions](../conventions/database-interactions.md)).

The renderer reads the table with one query and judges a stretch as: over the show's limit, and
either not allowed for that marcher in that stretch's move, or more than half an inch over the
allowed step. The move comes from the span's transition.

### D-6. File version, migration and exports

- **No new file version.** Under ADR 0017 §9 a version is for facts an older build would play or
  edit wrong. An older build plays the same positions and only shows the warnings again. Its edits
  can't move anyone: a move it deletes takes its allowances with it, and a move it splits loses
  the allowance on the new half, which only brings warnings back. ADR 0019 made the same call for
  performer figures.
- **Migration:** one `CREATE TABLE`, no table rebuild and no data to convert. Version 7 files have
  no allowances, so the page conversion writes none.
- **Exports:** unaffected. No export reads step sizes.
- **Public package APIs:** none change. The resolver and `@openmarch/core` are untouched; the
  judging lives in the desktop app.

## Consequences

- Warnings drop for moves a designer meant to be big, and come back on their own when an edit
  makes those moves harder than what was allowed.
- Every step-size surface gains one input, the allowances, and judges per stretch, through one
  shared function instead of six separate `exceedsThreshold` calls.
- The page-window surfaces (field and inspector) stop treating a page as one move: a page whose
  window holds an allowed move and one that isn't warns only for the one that isn't.
- Procedures that split or merge moves must carry allowances by D-2's table. One that forgets
  brings warnings back; it can't hide a new problem.
- One more table in the show file; older builds ignore it.
- The user guide's step size warnings page gains a section on allowing big steps.

## Questions for the owner

1. **D-1:** allow per marcher within a move (recommended), or the whole move only? With the whole
   move, allowing a page's move silences everyone on that page.
2. **D-2:** bring the warning back when an edit makes steps bigger than the step that was allowed
   (recommended), or keep it until turned off?
3. **D-3:** is the path's own color with the warning's dash the right quiet look on the field? Does
   the move's block on the timeline need a mark, or is the checked menu row enough?
4. **D-4:** move menu and the inspector's warning tip first, the path bar later: right order?

## Verification

When it's built:

- Migration test: the table, its CHECKs, cascades from a deleted move and a deleted marcher, and
  history triggers (allow, undo, redo restore the same row).
- Unit tests for the shared judging function: allowed and under the saved step; allowed and grown
  past it; allowed for one marcher and not another in one page window; two moves in one window,
  one allowed.
- Unit tests for each procedure in D-2's table: split at a count, split by marchers, merge,
  delete, recast.
- Browser scenarios: allow a run from the move menu and from the inspector's tip; the red dashed
  path turns quiet and the inspector keeps the number; shorten the move and the warning comes
  back; undo restores it. The same with the touch layout.
- Open a file with allowances in the previous release: it opens, plays the same, and warns.
- `pnpm check:i18n` for the new text; the step size warnings guide page and its pictures updated.
