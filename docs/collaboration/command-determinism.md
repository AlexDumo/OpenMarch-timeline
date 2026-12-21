# Registry commands on the session surface

In a collaborative session every client runs the same registry command with the same JSON
parameters, in the same order, from the same snapshot (ADR 0026 §5.1). This page says, command by
command, whether that produces the same authored tables on every client, and what was changed to
make it so. The audit behind it is [research/determinism-audit.md](research/determinism-audit.md);
the rules are ADR 0026 §13.

`created_at` and `updated_at` are wall-clock columns and are left out of the checksum (audit §1);
they are not listed again below.

## What the sender does, and what a session entry reads

**On the sender** (before the entry is sent), the engine calls
`paramsForSession(command, parsed)` (`apps/desktop/src/commands/sessionParams.ts`) with the
parameters `runCommand` parsed on the person's or agent's surface, and sends what it returns. It:

- turns a `when: { context }` token into the time selection it froze,
  `when: { selection: "home" | { start, end }, window_move }` (only the sender knows the token);
- gives a position edit that left `when` to the person's timeline (arrange, move, place and swap
  from a key or the palette) the timeline's time selection, written out the same way;
- refuses an edit inside an isolated move (`isolatedNotShared`): it reads a plan only that window
  has;
- runs the command's own `forSession`: Round to grid's Coordinate rounding settings (`rounding`),
  and the pit families' names in the sender's language (`base_names`).

These forms and parameters are marked `SESSION_ONLY` and stripped from agents' tool schemas
(`withoutSessionForms` in `registry.ts`); an agent that sends a written-out `selection` is refused.

**On every client** (`surface: "session"`), a command:

| Reads                       | From                                                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Basic or Expert             | `ctx.basic`, the sender's (`isBasicFor`)                                                                                       |
| Where it acts               | its `when` parameter; a context token is refused, a missing `when` on a position edit is refused                               |
| The field                   | the database (`fieldPropertiesFor` → `getFieldPropertiesInTransaction`), not the React Query cache                             |
| Basic's locks               | the database (`basicLocksFor`: `readBasicRows`, `readHeldMarks`, page boxes from `readShowTiming`), not the React-filled store |
| An isolated move's plan     | never (`isolationFor` gives `null`); the isolation refusal is skipped                                                          |
| Round to grid settings      | its `rounding` parameter; refused without it                                                                                   |
| Pit family names            | its `base_names` parameter; English without it                                                                                 |
| Cue label count fallback    | always English ("12 performers")                                                                                               |
| Toasts and follow-up offers | none (`quiet`): a follow-up would be a write nobody shares                                                                     |

On the person's and the agent's surfaces nothing changed: the same caches and stores are read, and
no extra statement runs per edit.

## Command by command

"Yes after" names the fix that made it deterministic. Every position-computing command also
depends on the resolver, and on the floating-point math listed under Large risks.

| Command (agent tool)                         | Deterministic on `session`?                                                                                                                                                                             | Notes                                                                                                                                                                                               |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `swapMarchers` (`swap_marchers`)             | Yes after: written-out `when` from the sender; Basic from `ctx`; Basic locks from the database; no isolation; quiet                                                                                     | The sender's `fromSelection` (selection less locked items, from the React Query cache) runs only on the sender, and the parsed result is what is sent                                               |
| `configureField` (`configure_field`)         | Yes                                                                                                                                                                                                     | Reads the stored field inside its write. The Field-panel refusal is agent-only. A receiving client with its Field panel open still has the panel's "put back" state; that's the engine's UI concern |
| `addPages` (`add_pages`)                     | Yes                                                                                                                                                                                                     | Database only                                                                                                                                                                                       |
| `splitPage` (`split_page`)                   | Yes after: `splitMoves` from `isBasicFor(ctx)`                                                                                                                                                          |                                                                                                                                                                                                     |
| `deletePages` (`delete_pages`)               | Yes                                                                                                                                                                                                     | Database only                                                                                                                                                                                       |
| `splitMove` (`split_move`)                   | Yes after: isolation refusal skipped (it also ran inside the write)                                                                                                                                     |                                                                                                                                                                                                     |
| `mergeMoveIntoPage` (`merge_move_into_page`) | Yes after: same as `splitMove`                                                                                                                                                                          |                                                                                                                                                                                                     |
| `setTempo` (`set_tempo`)                     | Yes                                                                                                                                                                                                     | Database only                                                                                                                                                                                       |
| `setTimeSignature` (`set_time_signature`)    | Yes                                                                                                                                                                                                     | Database only                                                                                                                                                                                       |
| `arrangePerformers` (`arrange_performers`)   | Yes after: written-out `when`; field from the database; `rounding` parameter for `round_to_grid`; Basic from `ctx`; Basic locks from the database; no isolation; quiet                                  | Resolver positions (float)                                                                                                                                                                          |
| `movePerformers` (`move_performers`)         | Yes after: as `arrangePerformers`, without rounding                                                                                                                                                     |                                                                                                                                                                                                     |
| `placePerformers` (`place_performers`)       | Yes after: as `movePerformers`                                                                                                                                                                          |                                                                                                                                                                                                     |
| `clearPositions` (`clear_positions`)         | Yes after: `neighborPageTarget(page, isBasicFor(ctx))`; Basic locks from the database; no isolation in placed-box membership; quiet                                                                     |                                                                                                                                                                                                     |
| `copyPositions` (`copy_positions`)           | Yes after: as `clearPositions`                                                                                                                                                                          |                                                                                                                                                                                                     |
| `setEquipment` (`set_equipment`)             | Yes after: label count fallback in English on `session`; drill-number sort with `localeCompare(…, "en")`                                                                                                | Stored label text is "display-only" (ADR 0015 D-4)                                                                                                                                                  |
| `setFacing` (`set_facing`)                   | Yes after: as `setEquipment`                                                                                                                                                                            |                                                                                                                                                                                                     |
| `setVisible` (`set_visible`)                 | Yes after: as `setEquipment`                                                                                                                                                                            |                                                                                                                                                                                                     |
| `editCue` (`edit_cue`)                       | Yes after: as `setEquipment` (relabels)                                                                                                                                                                 |                                                                                                                                                                                                     |
| `deleteCues` (`delete_cues`)                 | Yes                                                                                                                                                                                                     |                                                                                                                                                                                                     |
| `setHold` (`set_hold`)                       | Yes after: Basic from `ctx` for the counts refusal; isolation skipped; `selection` form                                                                                                                 | The `expertOnly` check in `runCommand` is the engine's (see below)                                                                                                                                  |
| `setHoldStyle` (`set_hold_style`)            | Yes after: isolation skipped; `selection` form                                                                                                                                                          |                                                                                                                                                                                                     |
| `defineAsShown` (`define_as_shown`)          | Yes after: as `setHoldStyle`                                                                                                                                                                            |                                                                                                                                                                                                     |
| `unsetKeyframes` (`unset_keyframes`)         | Yes after: Basic locks from the database in the sender's mode; `tidyShared` from `ctx`; isolation skipped                                                                                               | Resolver read after settling                                                                                                                                                                        |
| `editProps` (`edit_props`)                   | Yes                                                                                                                                                                                                     | Database only                                                                                                                                                                                       |
| `addProps` (`add_props`)                     | Yes                                                                                                                                                                                                     | Database only                                                                                                                                                                                       |
| `addPitEquipment` (`add_pit_equipment`)      | Yes after: `base_names` from the sender (English when missing on `session`)                                                                                                                             | Numbering reads every name, order doesn't matter                                                                                                                                                    |
| `applyPitPreset` (internal)                  | Yes after: `base_names`; seating sort tie-breakers (x, then y, then id); `ORDER BY id` on the performer and preset-item reads                                                                           | Trigonometry and distances on spots (float)                                                                                                                                                         |
| `removeProps` (internal)                     | Yes                                                                                                                                                                                                     |                                                                                                                                                                                                     |
| `addMarchers` (`add_marchers`)               | Yes                                                                                                                                                                                                     | Names and numbers come from parameters or the database                                                                                                                                              |
| `removeMarchers` (internal)                  | Yes                                                                                                                                                                                                     |                                                                                                                                                                                                     |
| `editMarchers` (`edit_marchers`)             | Yes                                                                                                                                                                                                     |                                                                                                                                                                                                     |
| `tagMarchers` (`tag_marchers`)               | Yes                                                                                                                                                                                                     |                                                                                                                                                                                                     |
| `editTags` (`edit_tags`)                     | Yes                                                                                                                                                                                                     |                                                                                                                                                                                                     |
| `placeShape` (`place_shape`)                 | Yes after: field from the database; Basic from `ctx`; Basic locks from the database; no isolation (positions, placed lines, the write); a changed show between read and write fails instead of refusing | Spread and natural fill use a seeded generator (audit 3.5). Arc and circle trigonometry (float). See "two transactions" below                                                                       |
| `editShape` (`edit_shape`)                   | Yes after: as `placeShape`                                                                                                                                                                              | See "two transactions" below                                                                                                                                                                        |
| `ungroupShape` (`ungroup_shape`)             | Yes after: as `placeShape`                                                                                                                                                                              |                                                                                                                                                                                                     |
| `setPath` (`set_path`)                       | Yes after: new point ids from the entry's `idSalt` (`withPointIdSalt`; random outside a session); field from the database; Basic from `ctx`; no isolation                                               |                                                                                                                                                                                                     |
| `removePath` (`remove_path`)                 | Yes after: Basic from `ctx` (`resolvePathWhen`)                                                                                                                                                         |                                                                                                                                                                                                     |
| `setFollow` (`set_follow`)                   | Yes after: `followWindowIn(…, isBasicFor(ctx))`; field from the database; point ids as `setPath`                                                                                                        |                                                                                                                                                                                                     |
| `setLineOrder` (`set_marcher_order`)         | Yes after: Basic from `ctx`; no isolation                                                                                                                                                               |                                                                                                                                                                                                     |

No registry command is left "no". Each "yes" assumes the engine does its part (next section).

## What the engine (runCommand, the session lock) must do

These are outside `src/commands/*` (other than `runCommand.ts`/`writeStep.ts`), so they are listed
here rather than fixed:

1. Call `paramsForSession` on the sender after parsing, and send its result (ADR §5.1 step 2).
2. Pass the sender's mode as `CommandContext.basic` on the `session` surface.
3. Skip `refusalBeforeRun`'s and `expertFormRefusal`'s `isBasicMode()` reads on `session`
   (`runCommand.ts:278,305`): Expert-only is the sender's permission, already checked on its own
   surface. Otherwise a receiving client in Basic refuses an entry the sender ran.
4. Call `runCommand` inside the session lock, so `revisionAtStart` and every read happen under it.
   A command that still sees the show change between its read and its write throws (an
   `internal_error`, so the client reloads) instead of refusing `stale_revision`.
5. Refuse or end local isolation while in a session (the sender refuses isolated edits; receiving
   clients ignore isolation, but the person's isolated view can then be out of date).

## Large risks left

- **Most person edits aren't registry commands** (audit §0.1): 151 `transactionWithHistory` sites
  write directly. They need commands or ADR §9 `replace`.
- **Floating point across engines.** Positions come from the resolver and from `Math.sin`, `cos`,
  `atan2` and the hypotenuse function in `packages/core/src/timeline/geom.ts`, the shape tools and the pit preset.
  V8 doesn't promise the last bit of these across versions or against other engines. Fine for v1,
  because a session pins one app version (ADR §11): one Electron, one V8. A web client on Safari or
  Firefox would need coordinates quantized before writing.
- **Resolver agreement.** The incremental resolver and a cold build are fuzz-tested to agree
  (`test:fuzz`), not proven. A client that just loaded a snapshot reads a cold build. A collaboration test
  should replay the same entries on both and compare `positionsAt` bit for bit.
- **Two transactions in one entry (folded).** `writePlacementIn` saved the edited recipe in a
  second `transactionWithHistory` (`editShapeRecipe`) when the move write saved it in no move. It
  now saves it inside the move's own transaction (`moveMarchersInTarget`'s `finishWrite`); the
  separate transaction is left only for an edit that opens none (nobody to write). The convergence
  harness never reached the old path (editShape's recipe-only edit already wrote one step).
- **Reads without `ORDER BY`.** The audit found the ones feeding the pit preset (fixed here). The
  convergence fuzz found `getMarcherRowsIncludingItems` (place a shape by section seated members in
  read order); it now reads by id. The rest of the db-functions' multi-row reads weren't checked
  one by one; most feed sets or sort afterwards. The convergence harness's
  `PRAGMA reverse_unordered_selects` client (`apps/desktop/src/collab/__test__`) is the check.
- **Stored text in one language.** In a session the cue label's count fallback is English, and new
  pit equipment is named in the sender's language. A later change could store no label for the
  count and word it when drawing.
- **Same-second timestamps** stay wall-clock (`CURRENT_TIMESTAMP`, `utility.updated_at`); they are
  excluded from the checksum. Making them deterministic needs a migration (audit §2.1).
- **`paramsForSession` picks the commands whose `when` comes from the timeline** by
  `forAgents.required` naming `when` (arrange, move, place, swap). A new command with an optional
  `when` and no agent tool would be missed; it is then refused on `session` (no `when`), not
  diverging.
