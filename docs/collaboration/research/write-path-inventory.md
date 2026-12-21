# Write-path inventory: every way the desktop app writes the open show

Read-only audit of `apps/desktop` on branch `feat/cloud-collaboration-prototype`, started at
`c41ccbdfb`. While it ran, the branch gained five commits up to `a7b10610a` (ADR 0026, a `session`
command surface, `commands/mode.ts` `isBasicFor`). The only changed command files are
`commands/types.ts` and the new `commands/mode.ts`, so every other `file:line` below still holds.
Paths are relative to `apps/desktop/` unless they start with `docs/` or `packages/`.

This complements `docs/collaboration/research/determinism-audit.md`, which asks whether a
_registry command_ gives the same rows on every client. This file asks which writes are _not_
registry commands at all.

**v1 rule assumed:** a write that bypasses the registry is not refactored. In a session it is
blocked, or it runs on the host only and is followed by a full reload.

Legend for the **v1** column:

| Value           | Meaning                                                                                                                                                                                       |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **SEND**        | Already runs through `runCommand`, so it can go over the wire as is (subject to the determinism audit)                                                                                        |
| **SEND-REWIRE** | A registry command already does the same edit, but this UI path calls a db-function instead. Either point the handler at `runCommand` (a small change, the command exists), or BLOCK it in v1 |
| **BLOCK**       | No command does this edit. Grey it out in a session, with a reason ("Not available while collaborating")                                                                                      |
| **RELOAD**      | The host only, then every client reloads the show from the host's file                                                                                                                        |
| **LOCAL**       | A derived cache or per-person state: allow it on each client and never sync it                                                                                                                |
| **N/A**         | Runs outside a session: the new-show draft, or dev and test only                                                                                                                              |
| **—**           | No non-test caller (dead code or test-only)                                                                                                                                                   |

---

## 0. Headline findings

1. **The registry covers agents, not people.** There are 40 registry commands, but the person's UI
   runs only three of them through `runCommand`: `swapMarchers` and `arrangePerformers`
   (`src/shortcuts/handlers/useAlignmentActionHandlers.ts:108`, `:196`) and `configureField`
   (`src/field/editMode/useConfigureField.ts:33`). Every other person edit calls a db-function
   or mutation directly. That includes canvas drags, the inspector, the timeline, tempo, paths,
   shapes, tags, cues and props. The other 37 commands run only for agents
   (`src/agents/agentTools.ts:92`, `src/agents/tools/marcherRequestTools.ts:182`, `:477`, `:541`).
2. **About 144 `transactionWithHistory` call sites sit outside `src/commands/`**: 142 in the table
   in section 3 plus 2 in `src/drillImport`. About 95 distinct write functions are called from
   82 UI files (roughly 250 references).
3. Many of those UI paths have a matching command (47 rows marked SEND-REWIRE). The
   commands reuse the same `…InTransaction` helpers, so rewiring is mostly "call `runCommand` with
   the params the handler already has". Canvas drags (`moveMarchersInTarget`), page flags, path
   tools, holds and tempo drags are the big ones.
4. **Undo/redo is not a command.** It replays raw SQL from the local `history_undo`/`history_redo`
   tables (`src/db-functions/history.ts:847-1037`). See section 6.
5. **Opening a show writes**, even when nothing is pending: the main process writes a probe table,
   drops and recreates triggers, runs migrations and data moves, and may convert the file. The
   renderer then creates undo triggers (`src/App.tsx:256`), clears the change log
   (`src/App.tsx:292`), may pick an audio file (`audio:getSelected`), may insert default
   `workspace_settings`/`utility` rows on first read, and bakes performer figures. See section 9.
6. **Writes outside every path the registry can see:** `audio:*` (main process, no history, two
   separate autocommit statements), `figures:write`, `unsafeSql:proxy`, the show-asset tables
   (flags, imported models, uniforms), `workspace_settings` and `view3d_cameras`.
7. **The resolver never writes.** `TimelineResolverHost` and `timelineStore` only read. The only
   automatic data change inside an edit is `keepHeldMarksTrueInTransaction`, which runs inside
   every `transactionWithHistory` (`history.ts:334`). It is deterministic and part of the same
   step.
8. **Likely bug (from the main-process sweep, not run):** two open-time data moves clear history
   and then do an UPDATE while the undo triggers are still in place. That could leave a stray undo
   step right after opening (section 8, row 14/15).

---

## 1. How a write reaches SQLite

| Channel                                                                                  | Where                                                                                                                                      | Who uses it                                                 | Undo history?                                                                         | Visible to the registry?                                                                                      |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `sql:proxy` (Drizzle, one shared connection)                                             | renderer `src/global/database/db.ts:22-37` → main `electron/database/database.services.ts:456-474`, `electron/database/sqlProxy.ts:72-160` | every renderer Drizzle read and write                       | Yes, through triggers on the 34 tables in `src/db-functions/historyTriggers.ts:15-58` | Only when the caller is a command. The proxy sees statements (BEGIN … COMMIT as separate calls), not commands |
| `unsafeSql:proxy` (`db.exec` on a new connection each call)                              | `database.services.ts:516-527`                                                                                                             | `src/db-functions/historyTriggers.ts:331-332` (trigger DDL) | Creates the triggers                                                                  | No                                                                                                            |
| `audio:insert`, `audio:insertBytes`, `audio:select`, `audio:delete`, `audio:getSelected` | `database.services.ts:604-836`; `electron/main/index.ts:936-949`                                                                           | AudioSelector, TempoMusicFile, file menu, drill import      | No (`audio_files` has no triggers)                                                    | No                                                                                                            |
| `figures:write`                                                                          | `database.services.ts:429-439` → `electron/database/performerFigures.ts:102-131`                                                           | `src/field/three/figures/showFigures.ts:285`                | No                                                                                    | No                                                                                                            |
| Main process on open, publish, save and repair                                           | section 8                                                                                                                                  | —                                                           | Mostly no, or history is wiped                                                        | No                                                                                                            |

**Tables without undo triggers** (any write to them is invisible to undo and to the
history-based step machinery): `audio_files`, `performer_figures`, `show_assets`,
`show_asset_blobs`, `view3d_cameras`, `workspace_settings`, plus bookkeeping in
`timeline_change_log`, `history_undo`, `history_redo` and `history_stats`.

---

## 2. Registry commands (`src/commands/registry.ts:52-89`), 40 in all

"Person UI runs it" means a non-agent UI calls `runCommand(thisCommand, …)`. "All inputs as
params" means `run` reads nothing from this client's UI state. Reads of the resolver and the
database are fine because they're derived from shared data. Hidden inputs are listed with
file:line. The `session` surface and `ctx.basic` added in `fab1045c6` aren't used by any command
yet: `isBasicFor` has no callers, and commands still call `isBasicMode()` directly.

Shared by all commands: `runCommand.ts:278` and `:305` (Expert-only refusals) read this window's
`isBasicMode()`, and `runCommand.ts:286` (refused while playing or in Preview) applies only to the
`agent` surface. `writeStep.ts:63`, `holds.ts:180` and `cues.ts:344` check stale revisions on the
agent surface only.

| id                  | file:line                          | Agent tool                                                     | Person UI runs it?                            | All inputs as params? | Hidden local inputs inside `run` (file:line)                                                                                                                                               | v1                                                   |
| ------------------- | ---------------------------------- | -------------------------------------------------------------- | --------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| `swapMarchers`      | `commands/swapMarchers.ts:58`      | `swap_marchers`                                                | **Yes** (`useAlignmentActionHandlers.ts:196`) | Yes, once filled      | `fromSelection` fills `marchers` from the selection (`swapMarchers.ts:70`), for the person surface only. Send the filled params                                                            | SEND                                                 |
| `arrangePerformers` | `commands/arrange.ts:198`          | `arrange_performers`                                           | **Yes** (`useAlignmentActionHandlers.ts:108`) | **No**                | `fromSelection` (`arrange.ts:209`). Round-to-grid reads the person's coordinate rounding and lockX/lockY from `useUiSettingsStore` (`arrange.ts:110-123`)                                  | SEND, after moving the rounding settings into params |
| `movePerformers`    | `commands/arrange.ts:285`          | `move_performers`                                              | No                                            | Partly                | `when` (context token, `when.ts:159`). Isolation refusal (`when.ts:94`). Basic locks store (`positionEdit.ts:161`). The person surface snaps the playhead (`positionEdit.ts:211`, UI only) | SEND (resolve `when` at the sender)                  |
| `placePerformers`   | `commands/arrange.ts:376`          | `place_performers`                                             | No                                            | Partly                | Same as `movePerformers`                                                                                                                                                                   | SEND (same)                                          |
| `configureField`    | `commands/configureField.ts:642`   | `configure_field`                                              | **Yes** (`useConfigureField.ts:33`)           | Yes                   | Agent-only refusal while field edit mode is open (`configureField.ts:665`)                                                                                                                 | SEND                                                 |
| `setEquipment`      | `commands/cues.ts:424`             | `set_equipment`                                                | No                                            | Yes                   | Localized label text (determinism audit 4.1)                                                                                                                                               | SEND                                                 |
| `setFacing`         | `commands/cues.ts:498`             | `set_facing`                                                   | No                                            | Yes                   | Same                                                                                                                                                                                       | SEND                                                 |
| `setVisible`        | `commands/cues.ts:564`             | `set_visible`                                                  | No                                            | Yes                   | Same                                                                                                                                                                                       | SEND                                                 |
| `editCue`           | `commands/cues.ts:911`             | `edit_cue`                                                     | No                                            | Yes                   | Same                                                                                                                                                                                       | SEND                                                 |
| `deleteCues`        | `commands/cues.ts:948`             | `delete_cues`                                                  | No                                            | Yes                   | —                                                                                                                                                                                          | SEND                                                 |
| `editMarchers`      | `commands/editMarchers.ts:184`     | `edit_marchers`                                                | No                                            | Yes                   | —                                                                                                                                                                                          | SEND                                                 |
| `editProps`         | `commands/editProps.ts:408`        | `edit_props`                                                   | No                                            | Yes                   | —                                                                                                                                                                                          | SEND                                                 |
| `editShape`         | `commands/editShape.ts:1741`       | `edit_shape`                                                   | No                                            | Partly                | `when`/isolation. Basic locks store (`editShape.ts:1540`, via `basicLocks.ts:140-151`, a React-fed store). Resolver (`editShape.ts:1456`, derived)                                         | SEND (resolve `when`; send locks or Basic)           |
| `setFollow`         | `commands/follow.ts:260`           | `set_follow`                                                   | No                                            | **No**                | `isBasicMode()` picks the follow window (`follow.ts:146`). Random point ids (determinism audit 3.1)                                                                                        | SEND, after `isBasicFor` plus deterministic ids      |
| `setHold`           | `commands/holds.ts:544`            | `set_hold`                                                     | No                                            | Partly                | `isBasicMode()` (`holds.ts:565`). `whenSpan` context token                                                                                                                                 | SEND (same)                                          |
| `setHoldStyle`      | `commands/holds.ts:638`            | `set_hold_style`                                               | No                                            | Yes (span)            | `whenSpan` context token                                                                                                                                                                   | SEND                                                 |
| `defineAsShown`     | `commands/holds.ts:734`            | `define_as_shown`                                              | No                                            | Yes                   | Resolver (`holds.ts:337`, derived)                                                                                                                                                         | SEND                                                 |
| `unsetKeyframes`    | `commands/holds.ts:859`            | `unset_keyframes`                                              | No                                            | **No**                | `basicLockedAt` reads `isBasicMode()` (`holds.ts:813`). Also `holds.ts:909` and the resolver (`holds.ts:886`)                                                                              | SEND, after `isBasicFor`                             |
| `setLineOrder`      | `commands/marcherOrder.ts:147`     | `set_marcher_order`                                            | No                                            | Partly                | `when`/isolation plan                                                                                                                                                                      | SEND                                                 |
| `addMarchers`       | `commands/marchers.ts:327`         | `add_marchers`                                                 | No                                            | Yes                   | —                                                                                                                                                                                          | SEND                                                 |
| `removeMarchers`    | `commands/marchers.ts:590`         | via the person-approval request (`marcherRequestTools.ts:182`) | No                                            | Yes                   | —                                                                                                                                                                                          | SEND                                                 |
| `splitMove`         | `commands/moveEdits.ts:281`        | `split_move` (action `timelineSplitMoveAtPlayhead`)            | No                                            | Partly                | `when`                                                                                                                                                                                     | SEND                                                 |
| `mergeMoveIntoPage` | `commands/moveEdits.ts:422`        | `merge_move_into_page`                                         | No                                            | Partly                | `when`                                                                                                                                                                                     | SEND                                                 |
| `clearPositions`    | `commands/neighborPages.ts:302`    | `clear_positions`                                              | No                                            | Partly                | Basic locks store (`neighborPages.ts:199`), `when`                                                                                                                                         | SEND                                                 |
| `copyPositions`     | `commands/neighborPages.ts:341`    | `copy_positions`                                               | No                                            | Partly                | Same                                                                                                                                                                                       | SEND                                                 |
| `deletePages`       | `commands/pageDeletes.ts:110`      | `delete_pages`                                                 | No                                            | Yes                   | —                                                                                                                                                                                          | SEND                                                 |
| `addPages`          | `commands/pages.ts:59`             | `add_pages`                                                    | No                                            | Yes                   | —                                                                                                                                                                                          | SEND                                                 |
| `splitPage`         | `commands/pages.ts:175`            | `split_page`                                                   | No                                            | **No**                | `splitMoves: isBasicMode()` (`pages.ts:210`) changes what is written                                                                                                                       | SEND, after `isBasicFor`                             |
| `setPath`           | `commands/paths.ts:653`            | `set_path`                                                     | No                                            | Partly                | `when`. Resolver (`paths.ts:193`). Random point ids through `drawRoute`/`drawGroupRoute` (`paths.ts:599`)                                                                                  | SEND, after deterministic ids                        |
| `removePath`        | `commands/paths.ts:816`            | `remove_path`                                                  | No                                            | Partly                | `when`                                                                                                                                                                                     | SEND                                                 |
| `placeShape`        | `commands/placeShape.ts:854`       | `place_shape`                                                  | No                                            | Partly                | Basic locks store (`placeShape.ts:732`). Resolver (`placeShape.ts:681`). `when`                                                                                                            | SEND (same as `editShape`)                           |
| `addProps`          | `commands/props.ts:665`            | `add_props`                                                    | No                                            | Yes                   | —                                                                                                                                                                                          | SEND                                                 |
| `addPitEquipment`   | `commands/props.ts:783`            | `add_pit_equipment`                                            | No                                            | Yes                   | Localized names (determinism audit 4.2)                                                                                                                                                    | SEND                                                 |
| `applyPitPreset`    | `commands/props.ts:1147`           | via the person-approval request (`marcherRequestTools.ts:477`) | No                                            | Yes                   | Localized names (determinism audit 4.3)                                                                                                                                                    | SEND                                                 |
| `removeProps`       | `commands/props.ts:1243`           | via the person-approval request (`marcherRequestTools.ts:541`) | No                                            | Yes                   | —                                                                                                                                                                                          | SEND                                                 |
| `setTempo`          | `commands/setTempo.ts:256`         | `set_tempo`                                                    | No                                            | Yes                   | —                                                                                                                                                                                          | SEND                                                 |
| `setTimeSignature`  | `commands/setTimeSignature.ts:212` | `set_time_signature`                                           | No                                            | Yes                   | —                                                                                                                                                                                          | SEND                                                 |
| `tagMarchers`       | `commands/tags.ts:157`             | `tag_marchers`                                                 | No                                            | Yes                   | —                                                                                                                                                                                          | SEND                                                 |
| `editTags`          | `commands/tags.ts:248`             | `edit_tags`                                                    | No                                            | Yes                   | —                                                                                                                                                                                          | SEND                                                 |
| `ungroupShape`      | `commands/ungroupShape.ts:183`     | `ungroup_shape` (action `shapeUngroup`)                        | No                                            | Partly                | Basic locks store (`ungroupShape.ts:87`). Resolver (`ungroupShape.ts:72`)                                                                                                                  | SEND                                                 |

Commands that take `when`/`whenSpan` and so can carry an agent-local context token:
`arrange.ts`, `editShape.ts`, `follow.ts`, `holds.ts`, `marcherOrder.ts`, `moveEdits.ts`,
`neighborPages.ts`, `paths.ts`, `placeShape.ts`, `positionEdit.ts`, `swapMarchers.ts`,
`ungroupShape.ts`. Every one of them also refuses while this client has a move isolated
(`when.ts:92-103`). A replayed command would then be refused on a peer that has a move isolated,
which is a divergence unless the `session` surface skips that check.

---

## 3. `transactionWithHistory` call sites outside `src/commands/`

Found with `grep "transactionWithHistory("`, excluding `__test__`, `*.test.*` and `src/test/`.
Callers were checked with a whole-word search over `src/`. "Registry command for the same edit"
means a command does the same kind of change, usually through the same `…InTransaction` helper.
"Over the wire?" asks whether this path, as the UI calls it today, goes through `runCommand`.
Except `deletePages`, it never does.

Three generic wrappers stand for several functions each:

- `cameraCuts.ts:164` `asOneStep`: add, move, set camera, set transition and delete a cut
  (`cameraCuts.ts:219-334`), from `useCameraCuts.ts:55-67`, `CamerasLane.tsx:165` and
  `useDirectorCameras.ts:106`.
- `timelinePathAdjust.ts:215` `undoable`: `adjustLane`, `setAdjustKey`, `removeAdjustKey`,
  `resetLaneAdjust` and `acknowledgeRehomed` (`timelinePathAdjust.ts:219-229`), from
  `pathPenStore.ts:1910-2012`.
- `timelineCommands.ts:562` `transactionWithHistoryUnlessUnchanged`, used at
  `timelineCommands.ts:642` and `:747`.

#### `apps/desktop/src/components/inspector/PageEditorUtils.ts`

| line | function (step name)       | tables                  | registry command for the same edit | over the wire? | v1          | notes                           |
| ---- | -------------------------- | ----------------------- | ---------------------------------- | -------------- | ----------- | ------------------------------- |
| 66   | `_splitPage` ("splitPage") | pages, beats, timelines | splitPage                          | partial        | SEND-REWIRE | Inspector split; command exists |

#### `apps/desktop/src/components/launchpage/newShowCompletion.ts`

| line | function (step name)                                                            | tables                            | registry command for the same edit | over the wire? | v1           | notes                                              |
| ---- | ------------------------------------------------------------------------------- | --------------------------------- | ---------------------------------- | -------------- | ------------ | -------------------------------------------------- |
| 363  | `applyPreviousDotsCoordinates` ("applyPreviousDotsCoordinates")                 | timelines/transitions (positions) | -                                  | N              | N/A (wizard) | New-show wizard writes a draft before it is a show |
| 414  | `applyPreviousDotsMarcherTags` ("createTags")                                   | tags, marcher_tags                | -                                  | N              | N/A (wizard) | wizard                                             |
| 519  | `createBeatsAndPages` ("createBeatsAndPages")                                   | beats, measures, pages            | -                                  | N              | N/A (wizard) | wizard                                             |
| 777  | `createTempoOnlyBeatsMeasuresAndPages` ("createTempoOnlyBeatsMeasuresAndPages") | beats, measures, pages            | -                                  | N              | N/A (wizard) | wizard                                             |

#### `apps/desktop/src/components/music/MusicXmlImport.ts`

| line | function (step name)                         | tables                                 | registry command for the same edit | over the wire? | v1                   | notes                                                      |
| ---- | -------------------------------------------- | -------------------------------------- | ---------------------------------- | -------------- | -------------------- | ---------------------------------------------------------- |
| 104  | `_importMusicXmlFile` ("importMusicXmlFile") | beats, measures, pages, tempo_settings | -                                  | N              | N/A (wizard) / BLOCK | Only reachable from the New show wizard (MusicXmlSelector) |

#### `apps/desktop/src/components/music/TempoGroup/TempoGroup.ts`

| line | function (step name)                             | tables                 | registry command for the same edit  | over the wire? | v1    | notes                     |
| ---- | ------------------------------------------------ | ---------------------- | ----------------------------------- | -------------- | ----- | ------------------------- |
| 467  | `_createFromTempoGroup` ("createFromTempoGroup") | beats, measures, pages | setTempo/setTimeSignature (partial) | N              | BLOCK | legacy Tempo group editor |
| 573  | `_updateTempoGroup` ("updateTempoGroup")         | beats, measures        | setTempo (partial)                  | N              | BLOCK | legacy Tempo group editor |
| 635  | `_updateManualTempos` ("updateManualTempos")     | beats                  | setTempo (partial)                  | N              | BLOCK | legacy Tempo group editor |

#### `apps/desktop/src/components/timeline/audio/EditableAudioPlayerUtils.ts`

| line | function (step name)                                   | tables                                     | registry command for the same edit | over the wire? | v1    | notes                           |
| ---- | ------------------------------------------------------ | ------------------------------------------ | ---------------------------------- | -------------- | ----- | ------------------------------- |
| 425  | `_performDatabaseOperations` ("replaceAllBeatObjects") | beats, measures, pages (+ timeline ripple) | -                                  | N              | BLOCK | audio beat editor "replace all" |
| 480  | `_createBeatsWithResult` ("createBeats")               | beats                                      | -                                  | N              | BLOCK | audio beat editor               |
| 595  | `_replaceAllBeatObjects` ("replaceAllBeatObjects")     | beats, measures                            | -                                  | N              | BLOCK | audio beat editor               |

#### `apps/desktop/src/db-functions/appendPages.ts`

| line | function (step name)                        | tables                          | registry command for the same edit | over the wire? | v1          | notes                                          |
| ---- | ------------------------------------------- | ------------------------------- | ---------------------------------- | -------------- | ----------- | ---------------------------------------------- |
| 56   | `appendPageOfCounts` ("appendPageOfCounts") | beats, pages (+ endless counts) | addPages                           | partial        | SEND-REWIRE | Append page; addPages uses appendPages helpers |
| 107  | `appendPagesToEnd` ("appendPagesToEnd")     | beats, pages                    | addPages                           | partial        | SEND-REWIRE |                                                |

#### `apps/desktop/src/db-functions/beat.ts`

| line | function (step name)            | tables | registry command for the same edit | over the wire? | v1    | notes |
| ---- | ------------------------------- | ------ | ---------------------------------- | -------------- | ----- | ----- |
| 194  | `shiftBeats` ("shiftBeats")     | beats  | -                                  | N              | BLOCK |       |
| 265  | `flattenOrder` ("flattenOrder") | beats  | -                                  | N              | BLOCK |       |
| 327  | `createBeats` ("createBeats")   | beats  | -                                  | N              | BLOCK |       |
| 446  | `updateBeats` ("updateBeats")   | beats  | -                                  | N              | BLOCK |       |
| 511  | `deleteBeats` ("deleteBeats")   | beats  | -                                  | N              | BLOCK |       |

#### `apps/desktop/src/db-functions/cameraCuts.ts`

| line | function (step name) | tables                         | registry command for the same edit | over the wire? | v1    | notes                                                                                                        |
| ---- | -------------------- | ------------------------------ | ---------------------------------- | -------------- | ----- | ------------------------------------------------------------------------------------------------------------ |
| 164  | `asOneStep` (name)   | cinema_sequences, cinema_shots | -                                  | N              | BLOCK | camera lane (ADR 0021): addCameraCut/moveCameraCut/setCameraCutCamera/setCameraCutTransition/deleteCameraCut |

#### `apps/desktop/src/db-functions/cues.ts`

| line | function (step name)        | tables                    | registry command for the same edit | over the wire? | v1          | notes                                                                         |
| ---- | --------------------------- | ------------------------- | ---------------------------------- | -------------- | ----------- | ----------------------------------------------------------------------------- |
| 731  | `createCues` ("createCues") | cues, cue_marchers        | setEquipment/setFacing/setVisible  | partial        | SEND-REWIRE |                                                                               |
| 747  | `updateCues` ("updateCues") | cues, cue_marchers        | editCue                            | partial        | SEND-REWIRE |                                                                               |
| 763  | `deleteCues` ("deleteCues") | cues, cue_marchers        | deleteCues                         | partial        | SEND-REWIRE | command deleteCues runs the InTransaction form                                |
| 787  | `editCues` ("editCues")     | cues, cue_marchers, items | set\*/editCue/deleteCues           | partial        | SEND-REWIRE | lanes (EquipmentLane/FacingLane), prop turns, useCueCommands call it directly |

#### `apps/desktop/src/db-functions/fieldEdits.ts`

| line | function (step name)                         | tables           | registry command for the same edit | over the wire? | v1          | notes                                                                                                              |
| ---- | -------------------------------------------- | ---------------- | ---------------------------------- | -------------- | ----------- | ------------------------------------------------------------------------------------------------------------------ |
| 67   | `applyFieldEdits` (name)                     | field_properties | configureField                     | partial        | SEND-REWIRE | useConfigureField runs the command; FieldEditOverlay/FieldSettings/LineDetail panels call applyFieldEdits directly |
| 137  | `restoreFieldSnapshot` ("fieldEdit:discard") | field_properties | -                                  | N              | BLOCK       | Field edit mode Discard                                                                                            |

#### `apps/desktop/src/db-functions/fieldImage.ts`

| line | function (step name)    | tables                 | registry command for the same edit | over the wire? | v1                          | notes                       |
| ---- | ----------------------- | ---------------------- | ---------------------------------- | -------------- | --------------------------- | --------------------------- |
| 29   | `setFieldImage` (image) | field_properties.image | -                                  | N              | BLOCK (or RELOAD host-only) | big blob; also drill import |

#### `apps/desktop/src/db-functions/history.ts`

| line | function (step name)       | tables | registry command for the same edit | over the wire? | v1    | notes                |
| ---- | -------------------------- | ------ | ---------------------------------- | -------------- | ----- | -------------------- |
| 497  | `runAgentStep` (operation) | any    | (agent tools)                      | N              | BLOCK | no live caller found |

#### `apps/desktop/src/db-functions/items.ts`

| line | function (step name)                  | tables               | registry command for the same edit | over the wire? | v1          | notes                                           |
| ---- | ------------------------------------- | -------------------- | ---------------------------------- | -------------- | ----------- | ----------------------------------------------- |
| 233  | `createItems` ("createItems")         | items, item_geometry | addProps                           | partial        | SEND-REWIRE | prop tool (fieldPropTool.ts:142)                |
| 299  | `setItemGeometry` ("setItemGeometry") | item_geometry        | editProps                          | partial        | SEND-REWIRE | prop drag/resize on the field                   |
| 445  | `updateItems` ("updateItems")         | items                | editProps                          | partial        | SEND-REWIRE | ItemEditor, EquipmentModelControl, item actions |

#### `apps/desktop/src/db-functions/marcher.ts`

| line | function (step name)                | tables                          | registry command for the same edit | over the wire? | v1          | notes                    |
| ---- | ----------------------------------- | ------------------------------- | ---------------------------------- | -------------- | ----------- | ------------------------ |
| 137  | `createMarchers` ("createMarchers") | marchers (+ home timeline rows) | addMarchers                        | partial        | SEND-REWIRE | MarcherForm              |
| 192  | `updateMarchers` ("updateMarchers") | marchers                        | editMarchers                       | partial        | SEND-REWIRE | MarcherForm, MarcherList |
| 283  | `deleteMarchers` ("deleteMarchers") | marchers (+ cascades)           | removeMarchers                     | partial        | SEND-REWIRE | MarcherList              |

#### `apps/desktop/src/db-functions/marcherOrder.ts`

| line | function (step name)                      | tables                                        | registry command for the same edit | over the wire? | v1          | notes                       |
| ---- | ----------------------------------------- | --------------------------------------------- | ---------------------------------- | -------------- | ----------- | --------------------------- |
| 113  | `setMarcherOrder` (operation)             | timeline_assignments order / remembered order | setLineOrder                       | partial        | SEND-REWIRE | Set order sweep, field menu |
| 123  | `clearMarcherOrder` ("clearMarcherOrder") | same                                          | setLineOrder                       | partial        | SEND-REWIRE |                             |

#### `apps/desktop/src/db-functions/measures.ts`

| line | function (step name)                | tables   | registry command for the same edit | over the wire? | v1    | notes |
| ---- | ----------------------------------- | -------- | ---------------------------------- | -------------- | ----- | ----- |
| 155  | `createMeasures` ("createMeasures") | measures | setTimeSignature (partial)         | N              | BLOCK |       |
| 203  | `updateMeasures` ("updateMeasures") | measures | setTimeSignature (partial)         | N              | BLOCK |       |
| 261  | `deleteMeasures` ("deleteMeasures") | measures | -                                  | N              | BLOCK |       |

#### `apps/desktop/src/db-functions/page.ts`

| line | function (step name)                                                              | tables                        | registry command for the same edit | over the wire?  | v1          | notes                            |
| ---- | --------------------------------------------------------------------------------- | ----------------------------- | ---------------------------------- | --------------- | ----------- | -------------------------------- |
| 231  | `createPages` ("createPages")                                                     | pages                         | addPages                           | partial         | SEND-REWIRE |                                  |
| 309  | `updatePages` ("updatePages")                                                     | pages (notes, subset, counts) | -                                  | N               | BLOCK       | Page notes, Subset switch        |
| 561  | `deletePages` ("deletePages")                                                     | pages                         | deletePages                        | Y (via command) | SEND        | only commands call it            |
| 645  | `deletePageYank` ("deletePageYank")                                               | pages                         | -                                  | N               | BLOCK       | only via deletePageYankWithMoves |
| 674  | `createLastPage` ("createLastPage")                                               | pages                         | -                                  | N               | —           | dead (no caller)                 |
| 1096 | `createTempoGroupAndPageFromWorkspaceSettings` ("createDefaultTempoGroupAndPage") | beats, measures, pages        | -                                  | N               | —           | dead (no caller)                 |

#### `apps/desktop/src/db-functions/pageDelete.ts`

| line | function (step name)                         | tables            | registry command for the same edit | over the wire? | v1          | notes                        |
| ---- | -------------------------------------------- | ----------------- | ---------------------------------- | -------------- | ----------- | ---------------------------- |
| 239  | `deletePagesWithMoves` ("deletePages")       | pages, timelines… | deletePages                        | partial        | SEND-REWIRE | Delete page in timeline      |
| 298  | `deletePageYankWithMoves` ("deletePageYank") | pages, timelines… | -                                  | N              | BLOCK       | Delete + pull later pages in |

#### `apps/desktop/src/db-functions/pageFlags.ts`

| line | function (step name)                  | tables                        | registry command for the same edit | over the wire? | v1          | notes                                   |
| ---- | ------------------------------------- | ----------------------------- | ---------------------------------- | -------------- | ----------- | --------------------------------------- |
| 270  | `addPageFlag` ("addPageFlag")         | pages, beats (endless counts) | addPages/splitPage                 | partial        | SEND-REWIRE | Create page at playhead, timeline panel |
| 367  | `deletePageFlags` ("deletePageFlags") | pages                         | deletePages                        | partial        | SEND-REWIRE |                                         |
| 736  | `movePageFlag` ("movePageFlag")       | pages, beats                  | -                                  | N              | BLOCK       | drag a page flag                        |

#### `apps/desktop/src/db-functions/pitPreset.ts`

| line | function (step name)                | tables                                | registry command for the same edit | over the wire? | v1          | notes                                                              |
| ---- | ----------------------------------- | ------------------------------------- | ---------------------------------- | -------------- | ----------- | ------------------------------------------------------------------ |
| 540  | `applyPitPreset` ("applyPitPreset") | marchers, items, item_geometry, tags… | applyPitPreset                     | partial        | SEND-REWIRE | PitPresets.tsx calls the mutation; command calls the same function |

#### `apps/desktop/src/db-functions/sectionAppearance.ts`

| line | function (step name)                                    | tables              | registry command for the same edit | over the wire? | v1    | notes |
| ---- | ------------------------------------------------------- | ------------------- | ---------------------------------- | -------------- | ----- | ----- |
| 143  | `createSectionAppearances` ("createSectionAppearances") | section_appearances | -                                  | N              | BLOCK |       |
| 187  | `updateSectionAppearances` ("updateSectionAppearances") | section_appearances | -                                  | N              | BLOCK |       |
| 242  | `deleteSectionAppearances` ("deleteSectionAppearances") | section_appearances | -                                  | N              | BLOCK |       |

#### `apps/desktop/src/db-functions/tag.ts`

| line | function (step name)                               | tables             | registry command for the same edit | over the wire? | v1          | notes     |
| ---- | -------------------------------------------------- | ------------------ | ---------------------------------- | -------------- | ----------- | --------- |
| 80   | `createTags` ("createTags")                        | tags               | editTags                           | partial        | SEND-REWIRE |           |
| 294  | `createTagAppearances` ("createTagAppearances")    | tag_appearances    | -                                  | N              | BLOCK       |           |
| 332  | `updateTagAppearances` ("updateTagAppearances")    | tag_appearances    | -                                  | N              | BLOCK       |           |
| 385  | `deleteTagAppearances` ("deleteTagAppearances")    | tag_appearances    | -                                  | N              | BLOCK       |           |
| 513  | `createNewTagFromMarcherIds` ("createMarcherTags") | tags, marcher_tags | tagMarchers                        | partial        | SEND-REWIRE | TagEditor |
| 549  | `createMarcherTags` ("createMarcherTags")          | marcher_tags       | tagMarchers                        | partial        | SEND-REWIRE | TagEditor |
| 587  | `updateMarcherTags` ("updateMarcherTags")          | marcher_tags       | tagMarchers                        | partial        | SEND-REWIRE |           |
| 651  | `deleteMarcherTags` ("deleteMarcherTags")          | marcher_tags       | tagMarchers                        | partial        | SEND-REWIRE | TagEditor |

#### `apps/desktop/src/db-functions/timelineAssignmentEdits.ts`

| line | function (step name)                                        | tables                                                                                                 | registry command for the same edit | over the wire? | v1  | notes                                          |
| ---- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------- | -------------- | --- | ---------------------------------------------- |
| 266  | `castMarchersIntoTransition` ("castMarchersIntoTransition") | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | -                                  | N              | —   | no caller outside its file (dead or test-only) |
| 359  | `recastTransition` ("recastTransition")                     | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | -                                  | N              | —   | no caller (dead/test)                          |
| 433  | `setAssignmentSlot` ("setAssignmentSlot")                   | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | -                                  | N              | —   | no caller (dead/test)                          |
| 501  | `updateAssignment` ("updateAssignment")                     | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | -                                  | N              | —   | no caller (dead/test)                          |
| 535  | `removeAssignment` ("removeAssignment")                     | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | -                                  | N              | —   | no caller (dead/test)                          |

#### `apps/desktop/src/db-functions/timelineCommands.ts`

| line | function (step name)                               | tables                                                                                                        | registry command for the same edit | over the wire? | v1    | notes                                         |
| ---- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------- | -------------- | ----- | --------------------------------------------- |
| 281  | `shiftTimeline` ("shiftTimeline")                  | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks, beats | -                                  | N              | BLOCK | drag a move clip                              |
| 537  | `createTrack` ("createTrack")                      | timelines                                                                                                     | -                                  | N              | —     | no caller (dead/test)                         |
| 562  | `transactionWithHistoryUnlessUnchanged` (funcName) | timelines…                                                                                                    | -                                  | N              | BLOCK | wrapper used by timelineCommands.ts:642, :747 |
| 585  | `deleteTimeline` ("deleteTimeline")                | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks        | -                                  | N              | BLOCK | via deleteTimelineAndCompare                  |
| 606  | `deleteTimelineAndCompare` ("deleteTimeline")      | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks        | -                                  | N              | BLOCK | Delete move                                   |

#### `apps/desktop/src/db-functions/timelineExactPaths.ts`

| line | function (step name)            | tables                                                                        | registry command for the same edit | over the wire? | v1  | notes                                   |
| ---- | ------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------- | -------------- | --- | --------------------------------------- |
| 182  | `setExactPath` ("setExactPath") | timeline_routes, timeline_lanes, timeline_route_sources, timeline_transitions | -                                  | N              | —   | no caller outside file (recorded paths) |

#### `apps/desktop/src/db-functions/timelineGroupRoutes.ts`

| line | function (step name)                      | tables                                                                        | registry command for the same edit | over the wire? | v1          | notes                                                   |
| ---- | ----------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------- | -------------- | ----------- | ------------------------------------------------------- |
| 416  | `drawGroupRoute` ("drawGroupRoute")       | timeline_routes, timeline_lanes, timeline_route_sources, timeline_transitions | setPath                            | partial        | SEND-REWIRE | path pen; NOTE random point ids (timelineRoutes.ts:395) |
| 515  | `editGroupRoutePoints` ("editGroupRoute") | timeline_routes, timeline_lanes, timeline_route_sources, timeline_transitions | -                                  | N              | —           | no caller                                               |
| 668  | `detachFromGroupPath` ("detachPath")      | timeline_routes, timeline_lanes, timeline_route_sources, timeline_transitions | -                                  | N              | BLOCK       | path pen Detach                                         |
| 914  | `rejoinGroupPath` ("rejoinPath")          | timeline_routes, timeline_lanes, timeline_route_sources, timeline_transitions | -                                  | N              | BLOCK       | path pen Rejoin                                         |

#### `apps/desktop/src/db-functions/timelineHoldExtent.ts`

| line | function (step name)          | tables                                                                                                 | registry command for the same edit | over the wire? | v1    | notes            |
| ---- | ----------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------- | -------------- | ----- | ---------------- |
| 138  | `setHoldEdge` ("setHoldEdge") | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | -                                  | N              | BLOCK | drag a hold edge |
| 190  | `splitHoldAt` ("splitHold")   | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | -                                  | N              | BLOCK |                  |

#### `apps/desktop/src/db-functions/timelineHoldFromPrevious.ts`

| line | function (step name)                            | tables                                                                                                 | registry command for the same edit | over the wire? | v1          | notes |
| ---- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------- | -------------- | ----------- | ----- |
| 126  | `holdFromPreviousPage` ("holdFromPreviousPage") | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | setHold                            | partial        | SEND-REWIRE |       |

#### `apps/desktop/src/db-functions/timelineHoldOverWindow.ts`

| line | function (step name)                | tables                                                                                                 | registry command for the same edit | over the wire? | v1          | notes                   |
| ---- | ----------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------- | -------------- | ----------- | ----------------------- |
| 96   | `holdOverWindow` ("holdOverWindow") | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | setHold                            | partial        | SEND-REWIRE | shortcut + Expert holds |

#### `apps/desktop/src/db-functions/timelineHoldStyle.ts`

| line | function (step name)            | tables                                                                                                 | registry command for the same edit | over the wire? | v1          | notes        |
| ---- | ------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------- | -------------- | ----------- | ------------ |
| 79   | `setHoldStyle` ("setHoldStyle") | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | setHoldStyle                       | partial        | SEND-REWIRE | useHoldStyle |

#### `apps/desktop/src/db-functions/timelineLoosePaths.ts`

| line | function (step name)    | tables                                                                        | registry command for the same edit | over the wire? | v1          | notes    |
| ---- | ----------------------- | ----------------------------------------------------------------------------- | ---------------------------------- | -------------- | ----------- | -------- |
| 315  | `writeGroupPath` (name) | timeline_routes, timeline_lanes, timeline_route_sources, timeline_transitions | setPath                            | partial        | SEND-REWIRE | path pen |

#### `apps/desktop/src/db-functions/timelineMembership.ts`

| line | function (step name)                                            | tables                                                                                                 | registry command for the same edit | over the wire? | v1  | notes                  |
| ---- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------- | -------------- | --- | ---------------------- |
| 421  | `addMarchersToTimeline` ("addMarchersToTimeline")               | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | -                                  | N              | —   | no caller outside file |
| 748  | `removeMarchersFromTimeline` ("removeMarchersFromTimeline")     | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | -                                  | N              | —   | no caller outside file |
| 787  | `removeAssignmentFromTimeline` ("removeAssignmentFromTimeline") | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | -                                  | N              | —   | no caller outside file |

#### `apps/desktop/src/db-functions/timelineMoves.ts`

| line | function (step name)                                          | tables                                                                                                 | registry command for the same edit | over the wire? | v1          | notes                                                                                          |
| ---- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------- | -------------- | ----------- | ---------------------------------------------------------------------------------------------- |
| 420  | `moveMarchersOnPage` ("moveMarchersOnPage")                   | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | -                                  | N              | —           | no caller outside file                                                                         |
| 1032 | `moveMarchersFromFlagInstead` ("moveMarchersFromFlagInstead") | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | -                                  | N              | BLOCK       | pass-through                                                                                   |
| 1335 | `moveMarchersInTarget` ("moveMarchers")                       | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | movePerformers/placePerformers     | partial        | SEND-REWIRE | THE canvas drag/nudge write (canvasCoordinateWriter, ThreeField, fieldItemWrites, record path) |
| 1642 | `shiftSlotDestinations` ("shiftSlotDestinations")             | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | -                                  | N              | BLOCK       | Move them too                                                                                  |

#### `apps/desktop/src/db-functions/timelinePathAdjust.ts`

| line | function (step name) | tables                                                                        | registry command for the same edit | over the wire? | v1    | notes                                                                                                  |
| ---- | -------------------- | ----------------------------------------------------------------------------- | ---------------------------------- | -------------- | ----- | ------------------------------------------------------------------------------------------------------ |
| 215  | `undoable` (name)    | timeline_routes, timeline_lanes, timeline_route_sources, timeline_transitions | -                                  | N              | BLOCK | adjustLane/setAdjustKey/removeAdjustKey/resetLaneAdjust/acknowledgeRehomed (pathPenStore.ts:1910-2012) |

#### `apps/desktop/src/db-functions/timelinePathEdits.ts`

| line | function (step name)                | tables                                                                        | registry command for the same edit | over the wire? | v1    | notes                |
| ---- | ----------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------- | -------------- | ----- | -------------------- |
| 227  | `editPathPoints` ("editPathPoints") | timeline_routes, timeline_lanes, timeline_route_sources, timeline_transitions | setPath (partial)                  | N              | BLOCK | path pen             |
| 305  | `redrawPath` ("redrawPath")         | timeline_routes, timeline_lanes, timeline_route_sources, timeline_transitions | setPath (partial)                  | N              | BLOCK | path pen             |
| 386  | `refitPath` ("refitPath")           | timeline_routes, timeline_lanes, timeline_route_sources, timeline_transitions | -                                  | N              | BLOCK | field menu, path pen |

#### `apps/desktop/src/db-functions/timelinePointMoves.ts`

| line | function (step name)                            | tables                                                                                                 | registry command for the same edit | over the wire? | v1    | notes        |
| ---- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------- | -------------- | ----- | ------------ |
| 705  | `removePositionAtBeat` ("removePositionAtBeat") | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | clearPositions (partial)           | N              | BLOCK | Basic points |

#### `apps/desktop/src/db-functions/timelineResize.ts`

| line | function (step name)                | tables                                                                                                        | registry command for the same edit | over the wire? | v1    | notes              |
| ---- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------- | -------------- | ----- | ------------------ |
| 507  | `resizeTimeline` ("resizeTimeline") | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks, beats | -                                  | N              | BLOCK | resize a move clip |

#### `apps/desktop/src/db-functions/timelineRoutes.ts`

| line | function (step name)          | tables                                                                        | registry command for the same edit | over the wire? | v1          | notes                      |
| ---- | ----------------------------- | ----------------------------------------------------------------------------- | ---------------------------------- | -------------- | ----------- | -------------------------- |
| 610  | `drawRoute` ("drawRoute")     | timeline_routes, timeline_lanes, timeline_route_sources, timeline_transitions | setPath                            | partial        | SEND-REWIRE | path pen; random point ids |
| 696  | `removeRoute` ("removeRoute") | timeline_routes, timeline_lanes, timeline_route_sources, timeline_transitions | removePath                         | partial        | SEND-REWIRE | path pen                   |

#### `apps/desktop/src/db-functions/timelineSetAsShown.ts`

| line | function (step name)                    | tables                                                                                                 | registry command for the same edit | over the wire? | v1          | notes |
| ---- | --------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------- | -------------- | ----------- | ----- |
| 101  | `setAsShownOnPage` ("setAsShownOnPage") | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | defineAsShown                      | partial        | SEND-REWIRE |       |

#### `apps/desktop/src/db-functions/timelineShapes.ts`

| line | function (step name)                          | tables          | registry command for the same edit | over the wire? | v1  | notes                  |
| ---- | --------------------------------------------- | --------------- | ---------------------------------- | -------------- | --- | ---------------------- |
| 25   | `createTimelineShape` ("createTimelineShape") | timeline_shapes | -                                  | N              | —   | no caller outside file |
| 47   | `updateTimelineShape` ("updateTimelineShape") | timeline_shapes | -                                  | N              | —   | no caller outside file |
| 71   | `deleteTimelineShape` ("deleteTimelineShape") | timeline_shapes | -                                  | N              | —   | no caller outside file |

#### `apps/desktop/src/db-functions/timelineSplitAtBeat.ts`

| line | function (step name)                          | tables                                                                                                 | registry command for the same edit | over the wire? | v1          | notes                    |
| ---- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------- | -------------- | ----------- | ------------------------ |
| 220  | `splitTimelineAtBeat` ("splitTimelineAtBeat") | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | splitMove                          | partial        | SEND-REWIRE | split a move at playhead |

#### `apps/desktop/src/db-functions/timelineSplitMoves.ts`

| line | function (step name)                     | tables                                                                                                 | registry command for the same edit | over the wire? | v1          | notes |
| ---- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------- | -------------- | ----------- | ----- |
| 482  | `splitMarchersIntoNewMove` ("splitMove") | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | splitMove                          | partial        | SEND-REWIRE |       |
| 796  | `mergeMoves` ("mergeMoves")              | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | mergeMoveIntoPage                  | partial        | SEND-REWIRE |       |

#### `apps/desktop/src/db-functions/timelineTrailDrag.ts`

| line | function (step name)      | tables                                                                        | registry command for the same edit | over the wire? | v1          | notes            |
| ---- | ------------------------- | ----------------------------------------------------------------------------- | ---------------------------------- | -------------- | ----------- | ---------------- |
| 736  | `dragTrail` ("dragTrail") | timeline_routes, timeline_lanes, timeline_route_sources, timeline_transitions | setFollow                          | partial        | SEND-REWIRE | Follow tool drag |

#### `apps/desktop/src/db-functions/timelineTrailRipple.ts`

| line | function (step name)          | tables                                                                        | registry command for the same edit | over the wire? | v1    | notes |
| ---- | ----------------------------- | ----------------------------------------------------------------------------- | ---------------------------------- | -------------- | ----- | ----- |
| 224  | `rippleTrail` ("rippleTrail") | timeline_routes, timeline_lanes, timeline_route_sources, timeline_transitions | -                                  | N              | BLOCK |       |

#### `apps/desktop/src/db-functions/timelineTrails.ts`

| line | function (step name)                  | tables                                                                        | registry command for the same edit | over the wire? | v1          | notes        |
| ---- | ------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------- | -------------- | ----------- | ------------ |
| 775  | `followTrail` ("followTrail")         | timeline_routes, timeline_lanes, timeline_route_sources, timeline_transitions | setFollow (partial)                | N              | BLOCK       | Follow       |
| 835  | `editTrailPoints` ("editTrailPoints") | timeline_routes, timeline_lanes, timeline_route_sources, timeline_transitions | -                                  | N              | BLOCK       |              |
| 912  | `reverseTrail` ("reverseTrail")       | timeline_routes, timeline_lanes, timeline_route_sources, timeline_transitions | -                                  | N              | BLOCK       | Reverse path |
| 964  | `removeTrail` ("removeTrail")         | timeline_routes, timeline_lanes, timeline_route_sources, timeline_transitions | removePath                         | partial        | SEND-REWIRE |              |

#### `apps/desktop/src/db-functions/timelineTransitions.ts`

| line | function (step name)                                                    | tables                                                                                                 | registry command for the same edit | over the wire? | v1  | notes                  |
| ---- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------- | -------------- | --- | ---------------------- |
| 25   | `updateTimelineTransition` ("updateTimelineTransition")                 | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | -                                  | N              | —   | no caller outside file |
| 47   | `setTimelineTransitionDestination` ("setTimelineTransitionDestination") | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | -                                  | N              | —   | no caller outside file |

#### `apps/desktop/src/db-functions/timelineUnset.ts`

| line | function (step name)               | tables                                                                                                 | registry command for the same edit | over the wire? | v1          | notes |
| ---- | ---------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------- | -------------- | ----------- | ----- |
| 153  | `unsetMarchersAt` (keepLaterPages) | timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | unsetKeyframes                     | partial        | SEND-REWIRE |       |

#### `apps/desktop/src/db-functions/utility.ts`

| line | function (step name)              | tables  | registry command for the same edit | over the wire? | v1    | notes                    |
| ---- | --------------------------------- | ------- | ---------------------------------- | -------------- | ----- | ------------------------ |
| 72   | `updateUtility` ("updateUtility") | utility | -                                  | N              | BLOCK | show-wide utility values |

#### `apps/desktop/src/db-functions/view3dSilkArtwork.ts`

| line | function (step name)                | tables              | registry command for the same edit | over the wire? | v1    | notes                             |
| ---- | ----------------------------------- | ------------------- | ---------------------------------- | -------------- | ----- | --------------------------------- |
| 108  | `setSilkArtwork` ("setSilkArtwork") | view3d_silk_artwork | -                                  | N              | BLOCK | 3D View window → editor publisher |

#### `apps/desktop/src/db-functions/view3dUniformPack.ts`

| line | function (step name)                       | tables                                          | registry command for the same edit | over the wire? | v1    | notes                                                |
| ---- | ------------------------------------------ | ----------------------------------------------- | ---------------------------------- | -------------- | ----- | ---------------------------------------------------- |
| 128  | `setUniformPack` ("setUniformPack")        | show_assets (no history) + items/marchers looks | -                                  | N              | BLOCK | also amendLatestUndoEntry (view3dUniformPack.ts:191) |
| 228  | `saveUniformItemsPack` ("setUniformItems") | show_assets, items                              | -                                  | N              | BLOCK |                                                      |

#### `apps/desktop/src/db-functions/view3dVenue.ts`

| line | function (step name)                          | tables       | registry command for the same edit | over the wire? | v1    | notes                   |
| ---- | --------------------------------------------- | ------------ | ---------------------------------- | -------------- | ----- | ----------------------- |
| 102  | `updateVenueSettings` ("updateVenueSettings") | view3d_venue | -                                  | N              | BLOCK | venue pick from 3D View |

#### `apps/desktop/src/global/classes/FieldProperties.ts`

| line | function (step name)                                        | tables                 | registry command for the same edit | over the wire? | v1           | notes                              |
| ---- | ----------------------------------------------------------- | ---------------------- | ---------------------------------- | -------------- | ------------ | ---------------------------------- |
| 29   | `updateFieldsPropertiesJSON` ("updateFieldsPropertiesJSON") | field_properties       | configureField (partial)           | N              | BLOCK        | Import field file (FieldIoButtons) |
| 56   | `updateFieldPropertiesImage` ("updateFieldPropertiesImage") | field_properties.image | -                                  | N              | N/A (wizard) |                                    |
| 80   | `deleteFieldPropertiesImage` ("deleteFieldPropertiesImage") | field_properties.image | -                                  | N              | —            | no caller                          |

#### `apps/desktop/src/global/classes/Measure.ts`

| line | function (step name)                               | tables                 | registry command for the same edit | over the wire? | v1    | notes                 |
| ---- | -------------------------------------------------- | ---------------------- | ---------------------------------- | -------------- | ----- | --------------------- |
| 138  | `_cascadeDeleteMeasures` ("cascadeDeleteMeasures") | measures, beats, pages | -                                  | N              | BLOCK | TempoGroupCard delete |

#### `apps/desktop/src/hooks/queries/tags/mutations.ts`

| line | function (step name)                       | tables             | registry command for the same edit | over the wire? | v1          | notes     |
| ---- | ------------------------------------------ | ------------------ | ---------------------------------- | -------------- | ----------- | --------- |
| 52   | `updateTagsMutationOptions` ("updateTags") | tags               | editTags                           | partial        | SEND-REWIRE | TagEditor |
| 76   | `deleteTagsMutationOptions` ("deleteTags") | tags, marcher_tags | editTags                           | partial        | SEND-REWIRE | TagEditor |

#### `apps/desktop/src/hooks/queries/useMeasures.ts`

| line | function (step name)                                               | tables          | registry command for the same edit | over the wire? | v1    | notes                |
| ---- | ------------------------------------------------------------------ | --------------- | ---------------------------------- | -------------- | ----- | -------------------- |
| 111  | `createMeasuresAndBeatsMutationOptions` ("createMeasuresAndBeats") | measures, beats | -                                  | N              | BLOCK | no live caller found |
| 184  | `deleteMeasuresAndBeatsMutationOptions` ("deleteMeasuresAndBeats") | measures, beats | -                                  | N              | BLOCK | no live caller found |

#### `apps/desktop/src/hooks/queries/usePages.ts`

| line | function (step name)                                                | tables       | registry command for the same edit | over the wire? | v1    | notes             |
| ---- | ------------------------------------------------------------------- | ------------ | ---------------------------------- | -------------- | ----- | ----------------- |
| 164  | `updatePagesAndLastPageCounts` ("Update Page and Last Page Counts") | pages, beats | -                                  | N              | BLOCK | usePages mutation |

#### `apps/desktop/src/shapes/placed/ungroupShape.ts`

| line | function (step name)              | tables                    | registry command for the same edit | over the wire? | v1          | notes |
| ---- | --------------------------------- | ------------------------- | ---------------------------------- | -------------- | ----------- | ----- |
| 119  | `ungroupInPlace` ("ungroupShape") | timeline_shape_recipes, … | ungroupShape                       | partial        | SEND-REWIRE |       |

#### `apps/desktop/src/shapes/tool/shapePlacement.ts`

| line | function (step name)                   | tables                                                                                                                                                         | registry command for the same edit | over the wire? | v1          | notes                                                                                                                              |
| ---- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | -------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 374  | `writePlacementIn` ("editShapeRecipe") | timeline_shape_recipes, timeline_shape_recipe_marchers, timelines, timeline_transitions, timeline_assignments, timeline_slot_destinations, timeline_held_marks | placeShape/editShape               | partial        | SEND-REWIRE | shared with the commands; person shape tool calls writePlacement directly (shapePlacement.ts:423, commitBox.ts, splitShape.ts:811) |

#### `apps/desktop/src/tempo/audioOffset.ts`

| line | function (step name)               | tables         | registry command for the same edit | over the wire? | v1    | notes        |
| ---- | ---------------------------------- | -------------- | ---------------------------------- | -------------- | ----- | ------------ |
| 87   | `writeAudioOffset` ("audioOffset") | tempo_settings | -                                  | N              | BLOCK | music offset |

#### `apps/desktop/src/tempo/meterWrites.ts`

| line | function (step name)        | tables          | registry command for the same edit | over the wire? | v1          | notes     |
| ---- | --------------------------- | --------------- | ---------------------------------- | -------------- | ----------- | --------- |
| 41   | `writeMeter` ("tempoMeter") | beats, measures | setTimeSignature                   | partial        | SEND-REWIRE | TempoBand |

#### `apps/desktop/src/tempo/scoreImport.ts`

| line | function (step name)                        | tables                 | registry command for the same edit | over the wire? | v1    | notes                |
| ---- | ------------------------------------------- | ---------------------- | ---------------------------------- | -------------- | ----- | -------------------- |
| 155  | `importScoreTiming` ("tempoImportMusicXml") | beats, measures, pages | -                                  | N              | BLOCK | Tempo > Import score |

#### `apps/desktop/src/tempo/tempoWrites.ts`

| line | function (step name)                           | tables                     | registry command for the same edit | over the wire? | v1          | notes            |
| ---- | ---------------------------------------------- | -------------------------- | ---------------------------------- | -------------- | ----------- | ---------------- |
| 162  | `writeDurations` ("tempoEdit")                 | beats                      | setTempo                           | partial        | SEND-REWIRE | tempo lane drags |
| 256  | `writeMarks` ("tempoMarks")                    | measures (rehearsal marks) | -                                  | N              | BLOCK       |                  |
| 279  | `setMeasureNumber` ("tempoMeasureNumber")      | measures                   | -                                  | N              | BLOCK       |                  |
| 491  | `endMovesEarly` ("tempoHoldDrill")             | beats, timelines           | -                                  | N              | BLOCK       |                  |
| 535  | `insertCounts` ("tempoInsertCounts")           | beats, measures (+ ripple) | -                                  | N              | BLOCK       |                  |
| 959  | `deleteCounts` ("tempoDeleteCounts")           | beats, measures (+ ripple) | -                                  | N              | BLOCK       |                  |
| 1081 | `moveRehearsalMark` ("tempoMoveRehearsalMark") | measures                   | -                                  | N              | BLOCK       |                  |
| 1101 | `setRehearsalMark` ("tempoRehearsalMark")      | measures                   | -                                  | N              | BLOCK       |                  |

#### `apps/desktop/src/timeline/fixtures/loadTimelineFixture.ts`

| line | function (step name)                          | tables              | registry command for the same edit | over the wire? | v1               | notes       |
| ---- | --------------------------------------------- | ------------------- | ---------------------------------- | -------------- | ---------------- | ----------- |
| 214  | `loadTimelineFixture` ("loadTimelineFixture") | all timeline tables | -                                  | N              | BLOCK (dev only) | dev console |

#### `apps/desktop/src/drillImport/importDrill.ts` and `appendDrillImport.ts`

| line                       | function (step name)              | tables                                                                | registry command for the same edit | over the wire? | v1                          | notes                                                                                                                                                                                                     |
| -------------------------- | --------------------------------- | --------------------------------------------------------------------- | ---------------------------------- | -------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `importDrill.ts:66`        | `importDrillShow` ("importDrill") | everything: beats, measures, pages, marchers, items, timelines, cues… | -                                  | N              | N/A (wizard)                | New show from `.drl`/`.3dz` (`newShowCompletion.ts:810`)                                                                                                                                                  |
| `appendDrillImport.ts:381` | `addDrillToShow` ("importDrill")  | everything, appended after the last page                              | -                                  | N              | RELOAD (host only) or BLOCK | "Add drill to show" in an open show (`AddDrillDialog.tsx:113`). It also writes `show_assets` outside the step (prop pictures: `makePropPictureModels` → `drillPropPictures.ts:308` → `saveImportedModel`) |

**Summary of section 3 (144 sites):** 1 SEND (`page.ts:561`, reached only through
`deletePagesCommand`), 47 SEND-REWIRE, 68 BLOCK (including one dev-only fixture loader), 7 that
run only in the New show wizard (`importDrillShow` included), 1 RELOAD-or-BLOCK
(`addDrillToShow`), and 20 with no non-test caller: `castMarchersIntoTransition`, `recastTransition`,
`setAssignmentSlot`, `updateAssignment`, `removeAssignment`, `createTrack`, `setExactPath`,
`editGroupRoutePoints`, `addMarchersToTimeline`, `removeMarchersFromTimeline`,
`removeAssignmentFromTimeline`, `moveMarchersOnPage`, the three `timelineShapes.ts` writers, the
two `timelineTransitions.ts` writers, `createLastPage`,
`createTempoGroupAndPageFromWorkspaceSettings`, `deleteFieldPropertiesImage` and `runAgentStep`.

---

## 4. Renderer writes with no undo history (plain transactions or direct writes)

| file:line                                                                                                                                                                                                                                                                                                                               | What it writes                                                                                                                                                        | Started by                                                                                                                                                                                                                                                     | Through a command? | v1                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/db-functions/workspaceSettings.ts:38-66` (`updateWorkspaceSettings`, `withTimelineWriteLock` + `db.transaction`, `updated_at = new Date()` at :56); wrappers `:133` JSON and `:159` Parsed                                                                                                                                         | `workspace_settings` (page numbering offset, measurement offset, default tempo, project name, designer, OTM production id, performer defaults, `timelineConvertedAt`) | `WorkspaceSettingsModal.tsx:71`, `hooks/queries/useWorkspaceSettings.ts:34`, `:37`; mobile `EnsembleList.tsx:180`, `DetachButton.tsx:33` (OTM link); agents `agents/tools/showSettingsTools.ts:336`, `:411`; wizard `newShowCompletion.ts:239`, `:259`, `:270` | N                  | BLOCK, or RELOAD (host only) for Show settings. Wizard: N/A                                                                                             |
| `src/db-functions/workspaceSettings.ts:76-104` (`initializeWorkspaceSettings`), called by **`getWorkspaceSettings` (a read)** at `:28` and by update at `:49`                                                                                                                                                                           | INSERT of the default `workspace_settings` row when it's missing                                                                                                      | any read of workspace settings                                                                                                                                                                                                                                 | N                  | LOCAL is unsafe: two clients would insert different JSON. Make the host insert it before the session starts                                             |
| `src/db-functions/utility.ts:89-110` (`initializeUtility`), called by `getUtility` (a read) at `:26` and by `updateUtility` at `:70`                                                                                                                                                                                                    | INSERT of the default `utility` row (a table with history) outside `transactionWithHistory`                                                                           | any read of utility                                                                                                                                                                                                                                            | N                  | Host inserts it before the session (old files only)                                                                                                     |
| `src/db-functions/view3dCameras.ts:54-70` (`updateShowCameras`, INSERT … ON CONFLICT)                                                                                                                                                                                                                                                   | `view3d_cameras` (no history, "camera lists aren't undoable")                                                                                                         | `hooks/queries/useShowCameras.ts:42` ← `view3d/sync/useView3dPublisher.ts:201` (edits made in the 3D View window)                                                                                                                                              | N                  | BLOCK in v1. A good candidate for LOCAL per-person cameras later                                                                                        |
| `src/hooks/queries/useShowFlags.ts:57` → `showAssets.ts:105` `addShowAssetInTransaction` (plain `db.transaction`)                                                                                                                                                                                                                       | `show_assets`, `show_asset_blobs` (random UUID id, `showAssets.ts:152`)                                                                                               | `components/assets/AddFlag.tsx:38`                                                                                                                                                                                                                             | N                  | BLOCK, or RELOAD (host only)                                                                                                                            |
| `src/showAssets/modelImport/saveImportedModel.ts:29` (plain `db.transaction`)                                                                                                                                                                                                                                                           | `show_assets`, `show_asset_blobs`                                                                                                                                     | `showAssets/modelImport/review/modelImportSessionApp.ts:23` (Import 3D model); `drillImport/drillPropPictures.ts:308`                                                                                                                                          | N                  | BLOCK, or RELOAD (host only)                                                                                                                            |
| `src/hooks/queries/useShowAssets.ts:100-148` `removeUnusedShowAssets` (`db.transaction` :103)                                                                                                                                                                                                                                           | DELETE from `show_assets` and blobs                                                                                                                                   | `components/assets/AssetsView.tsx:707`                                                                                                                                                                                                                         | N                  | BLOCK                                                                                                                                                   |
| `src/hooks/queries/useShowAssets.ts:163-180` `setShowAssetCredits` (`db.transaction` :172)                                                                                                                                                                                                                                              | UPDATE `show_assets` credits                                                                                                                                          | Assets view                                                                                                                                                                                                                                                    | N                  | BLOCK                                                                                                                                                   |
| `src/db-functions/view3dUniformPack.ts:84` (asset add inside `setUniformPack`'s step) and `:191` `amendLatestUndoEntry`; `:219` `removeShowAssetsInTransaction`                                                                                                                                                                         | `show_assets` with no history, inside or amended onto a history step                                                                                                  | `useUniformPack.ts:312`, `:322`; `useView3dPublisher.ts:208`                                                                                                                                                                                                   | N                  | BLOCK                                                                                                                                                   |
| `src/field/three/figures/showFigures.ts:285` → IPC `figures:write` → `electron/database/performerFigures.ts:102-131`                                                                                                                                                                                                                    | `performer_figures` (baked figure atlas cache, ADR 0019); creates the table if it's missing                                                                           | **Automatic**: whenever the field needs a look the file lacks (on open, after a uniform or look change)                                                                                                                                                        | N                  | LOCAL: a derived cache keyed by fingerprint, so each client bakes its own. Leave it out of the session checksum                                         |
| `src/db-functions/historyTriggers.ts:109-111` (drop), `:331` (create, via `unsafeSql`); callers `App.tsx:256`, `db-functions/marcher.ts:47-59` (`ensureUndoTriggers`), `newShowCompletion.ts:195` (`ensureHistoryTriggers`), `NewShowDialog.tsx:245`                                                                                    | Trigger DDL (schema)                                                                                                                                                  | on open, before marcher writes, and in the wizard                                                                                                                                                                                                              | N                  | LOCAL (each client sets up its own copy)                                                                                                                |
| `src/db-functions/history.ts:1045-1058` `resetTimelineChangeLog`                                                                                                                                                                                                                                                                        | DELETE from `timeline_change_log`                                                                                                                                     | `App.tsx:292` on every open                                                                                                                                                                                                                                    | N                  | LOCAL (bookkeeping)                                                                                                                                     |
| `src/db-functions/history.ts:1245-1270` `flattenUndoGroupsAbove`; `:598` `incrementUndoGroup`                                                                                                                                                                                                                                           | `history_undo`, `history_stats`                                                                                                                                       | no live renderer caller found (preload `history:flatten…` has no `ipcMain` handler, per the main-process sweep)                                                                                                                                                | N                  | —                                                                                                                                                       |
| Audio, renderer side: `components/music/AudioSelector.tsx:41` (select), `:52` (delete); `tempo/TempoMusicFile.tsx:67` (delete); `shortcuts/handlers/useFileActionHandlers.tsx:183` (`audio:insert`); `drillImport/drillShowAssets.ts:275` (`insertAudioBytes`); `components/singletons/StateInitializer.tsx:47` (`getSelected` on load) | `audio_files` (main process, no history)                                                                                                                              | person, or automatic on load                                                                                                                                                                                                                                   | N                  | BLOCK add, delete and select. `getSelected`'s auto-select write: LOCAL. `selected` is per-person state stored in the file (determinism audit section 1) |

The `components/mobile/queries/useAudioFiles.ts` mutations (`addAudioFile`, `setActiveAudioFile`)
and the generated `api/` mutations write to the **online OTM service**, not the show database.
They are out of scope.

---

## 5. Imports, wizard and templates

| Path                                              | file:line                                                                                                                                                                                                                                                                                                                                        | Writes                                    | In an open show?                                                                                       | Through a command?                            | v1                                           |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------- | -------------------------------------------- |
| New show wizard (`completeNewShow`)               | `components/launchpage/newShowCompletion.ts:843-880`: triggers :858; project settings (workspace) :239-270; field template `updateFieldProperties` :861; field image :384; beats and pages :519/:777; performers :318 (`createMarchers`); previous-dots coordinates :363, appearances :397, tags :414/:453; front ensemble `applyPitPreset` :482 | everything                                | No: it writes a **draft** `.dots` in userData (`newShow:createDraft`), then `finalizeDraft` renames it | N                                             | N/A. A session starts from the finished file |
| MusicXML import (wizard Tempo step)               | `components/music/MusicXmlImport.ts:104` via `useImportMusicXml` :284 ← `MusicXmlSelector.tsx:8`                                                                                                                                                                                                                                                 | beats, measures, pages, tempo             | wizard only                                                                                            | N                                             | N/A                                          |
| Tempo > Import score (MusicXML into an open show) | `tempo/scoreImport.ts:155` ← `tempo/TempoImport.tsx:58`                                                                                                                                                                                                                                                                                          | beats, measures, pages (+ endless counts) | **Yes**                                                                                                | N                                             | BLOCK, or RELOAD (host only)                 |
| Drill import as a new show                        | `drillImport/importDrill.ts:66` ← `newShowCompletion.ts:810`; field picture `drillShowAssets.ts:228` (`setFieldImage`); music `drillShowAssets.ts:275` (`audio:insertBytes`)                                                                                                                                                                     | everything                                | wizard                                                                                                 | N                                             | N/A                                          |
| Add drill to the open show                        | `drillImport/appendDrillImport.ts:381` ← `drillImport/AddDrillDialog.tsx:113`; prop pictures through `saveImportedModel` (no history)                                                                                                                                                                                                            | everything, appended                      | **Yes**                                                                                                | N                                             | RELOAD (host only), or BLOCK                 |
| Field templates and field file import             | template: `commands/configureField.ts` (command) and `field/editMode/panel/TemplateSection.tsx` → `applyFieldEdits` (`fieldEdits.ts:67`); import field file: `components/field/FieldIoButtons.utils.ts:93` → `FieldProperties.ts:29`                                                                                                             | `field_properties`                        | Yes                                                                                                    | template via command: partial; file import: N | SEND-REWIRE (template) / BLOCK (file import) |
| Field image                                       | `field/editMode/useFieldImageActions.ts:68` → `db-functions/fieldImage.ts:29`                                                                                                                                                                                                                                                                    | `field_properties.image` (blob)           | Yes                                                                                                    | N                                             | BLOCK, or RELOAD (host only)                 |
| 3D model import                                   | `showAssets/modelImport/saveImportedModel.ts:29`                                                                                                                                                                                                                                                                                                 | `show_assets`                             | Yes                                                                                                    | N                                             | BLOCK                                        |
| Marcher CSV import                                | `components/marcher/csv/MarcherCsvImportForm.tsx` (shown in `MarcherForm.tsx:501`) → `MarcherForm.tsx:106` `createMarchers` / `:108` `updateMarchers` mutations                                                                                                                                                                                  | marchers                                  | Yes                                                                                                    | N (`addMarchers` exists)                      | SEND-REWIRE or BLOCK                         |
| Dev timeline fixtures                             | `timeline/fixtures/loadTimelineFixture.ts:214` (dev console, `TimelineResolverHost.tsx:106`)                                                                                                                                                                                                                                                     | timeline tables                           | dev                                                                                                    | N                                             | N/A                                          |

---

## 6. Undo and redo

| Path                                         | file:line                                                                                                                                                                               | Command?                                     | What it does                                                                                                                                                                                                                             |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Person's Undo/Redo (keys, title bar, toasts) | `shortcuts/handlers/useHistoryActionHandlers.ts:61` → `hooks/queries/useHistory.ts:222` → `db-functions/history.ts:1338` `performHistoryAction` → `:847` `executeHistoryActionUnlocked` | **No**                                       | Reads the top group's SQL from the local `history_undo` table, runs it raw with `PRAGMA foreign_keys=OFF` (`:928`), switches the triggers so the inverses go to the other stack (`:938-952`), and deletes the replayed rows (`:965-969`) |
| Toast "Undo" after a delete                  | `components/timeline/TimelineModePanel.tsx:516-517`; `components/timeline/useTimelineCommands.ts:360`, `:367`                                                                           | No                                           | The same `performHistoryAction("undo")`                                                                                                                                                                                                  |
| Set order sweep                              | `hooks/queries/useHistory.ts:213-216` → `pathways/orderSweepRoom.ts:50` `undoInOrderSweep`                                                                                              | No                                           | Closes the sweep instead of undoing                                                                                                                                                                                                      |
| Preview (camera-only undo)                   | `cameraLane/previewUndo.ts` (reads only); the undo itself is still `performHistoryAction`                                                                                               | No                                           | —                                                                                                                                                                                                                                        |
| Agent's undo tool                            | `agents/tools/undoTool.ts` → `hooks/queries/useHistory.ts:298` → `history.ts:1418` `undoAgentStep`                                                                                      | No (a separate tool, not a registry command) | Undoes the agent's own step only while it's on top. Otherwise it refuses with `not_newest_step` or `already_undone`                                                                                                                      |
| Amend the latest step                        | `history.ts:1100` `amendLatestUndoEntry` ← `view3dUniformPack.ts:191`                                                                                                                   | No                                           | Rewrites the top undo entry in place                                                                                                                                                                                                     |

**v1 recommendation.** A full undo stack lives in the shared show file, and every client that
replays the same commands builds an identical `history_undo`. Undo replays SQL text, not a
command, so it can't be sent as one.

- Simplest: **BLOCK** Undo/Redo in a session.
- Next step: allow **"undo my own step only while it's the newest"**, as `undoAgentStep` already
  does (`history.ts:1418-1446`). It goes over the wire as a sequenced op, and each client runs
  `performHistoryAction("undo")` at the same point in the order, so the result is deterministic.
  It refuses with a message when someone else's step is on top.

Any local-only write to a history-tracked table breaks the identical-stacks assumption. That
includes the open-time data moves in section 8 (rows 14/15) and `initializeUtility`.

---

## 7. Background and automatic writes (renderer)

| Trigger                                                            | file:line                                                                                                                                             | What it writes                                        | v1                                                          |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------- |
| Show opened (`databaseIsReady`)                                    | `App.tsx:254-259` `createAllUndoTriggers`                                                                                                             | trigger DDL                                           | LOCAL                                                       |
| Show opened                                                        | `App.tsx:288-294` `resetTimelineChangeLog`                                                                                                            | DELETE `timeline_change_log`                          | LOCAL                                                       |
| Show opened (no audio in state)                                    | `components/singletons/StateInitializer.tsx:44-50` → `audio:getSelected` → `electron/database/database.services.ts:617-627`                           | UPDATE `audio_files.selected` when no row is selected | LOCAL (exclude `selected` from the checksum)                |
| First read of settings                                             | `workspaceSettings.ts:28`, `utility.ts:26`                                                                                                            | INSERT the default row if it's missing                | The host creates it before the session                      |
| The field needs a figure look the file lacks                       | `field/three/figures/showFigures.ts:266-300` → `figures:write`                                                                                        | `performer_figures`                                   | LOCAL (cache)                                               |
| Inside every history edit                                          | `db-functions/history.ts:334` `keepHeldMarksTrueInTransaction`                                                                                        | `timeline_held_marks` upkeep                          | Part of the step (deterministic). Never runs in undo replay |
| Inside history edits that name counts past the end                 | `db-functions/endlessCounts.ts:173` `ensureCountsInTransaction` (callers in `pageFlags.ts:198`, `tempoWrites.ts:85`, `timelineMoves.ts:854` …)        | `beats`, `measures`                                   | Part of the step                                            |
| Inside route edits                                                 | `db-functions/timelineLanes.ts:171` `sweepOrphanRoutesInTransaction`                                                                                  | DELETE orphan `timeline_routes`                       | Part of the step                                            |
| Resolver settle, window focus, timers                              | none found. `TimelineResolverHost.tsx` and `timeline/timelineStore.ts` only read; renderer `focus`/`blur`/`setInterval` handlers don't write the show | —                                                     | —                                                           |
| Main process: working-copy publish on a timer, on blur and on quit | section 8 C                                                                                                                                           | replaces the `.dots` file                             | host-only concern (section 8)                               |

---

## 8. Electron main process and web worker

These came from a separate read-only sweep of `electron/` and `web/`. I spot-checked rows 3, 4,
6 and 14 and the trigger claim. None of them carry undo history unless noted, and none go
through the registry.

### A. Renderer-started IPC that writes directly

| #   | file:line                                                                                | Channel                                  | Writes                                                                                                               | Renderer caller                                                                               | v1                                        |
| --- | ---------------------------------------------------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------- |
| 1   | `electron/database/database.services.ts:456-474`, `electron/database/sqlProxy.ts:72-160` | `sql:proxy`                              | any SQL Drizzle sends                                                                                                | everything in sections 2-4                                                                    | the channel itself. Commands ride on it   |
| 2   | `database.services.ts:516-527`                                                           | `unsafeSql:proxy`                        | `db.exec` on a new connection (trigger DDL)                                                                          | `src/db-functions/historyTriggers.ts:332`                                                     | LOCAL                                     |
| 3   | `database.services.ts:429-439` → `electron/database/performerFigures.ts:102-131`         | `figures:write`                          | `performer_figures` (`writeQuietly`: never schedules a working-copy publish)                                         | `src/field/three/figures/showFigures.ts:285`                                                  | LOCAL                                     |
| 4   | `electron/main/index.ts:936-942` → `:2206-2256` → `database.services.ts:667-732`         | `audio:insert` (opens a file dialog)     | `UPDATE audio_files SET selected=0`, then `INSERT` with the blob: **two autocommit statements, not one transaction** | `src/shortcuts/handlers/useFileActionHandlers.tsx:183`                                        | BLOCK, or RELOAD (host only)              |
| 5   | `index.ts:943-949` → `:2263-2290`                                                        | `audio:insertBytes` (ADR 0023)           | same as #4                                                                                                           | `src/drillImport/drillShowAssets.ts:275`                                                      | wizard: N/A; open show: BLOCK             |
| 6   | `database.services.ts:604-634` (write at `:617-627`)                                     | `audio:getSelected` (a read that writes) | selects the first audio file if none is selected                                                                     | `StateInitializer.tsx:47` (on load), `AudioPlayer.tsx:340`, `ExportCoordinatesModal.tsx:1550` | LOCAL                                     |
| 7   | `database.services.ts:643-658`                                                           | `audio:select`                           | two UPDATEs on `selected`                                                                                            | `components/music/AudioSelector.tsx:41`                                                       | LOCAL (per-person "which music") or BLOCK |
| 8   | `database.services.ts:740-801`                                                           | `audio:update`                           | UPDATE `audio_files`                                                                                                 | no renderer caller (dead)                                                                     | —                                         |
| 9   | `database.services.ts:809-836`                                                           | `audio:delete`                           | DELETE, then re-select                                                                                               | `AudioSelector.tsx:52`, `tempo/TempoMusicFile.tsx:67`                                         | BLOCK                                     |

### B. Every open (startup, `database:load`, recent files, OS open-file, convert, recover)

All of these go through `setActiveDbNow` (`index.ts:2878`) → `openShowWithSaveMode` (`:2744`) →
`openShowDatabase` (`electron/main/openShow.ts:143`).

| #   | file:line                                                                                                              | Writes                                                                                                                                 | Notes                                                                                                                                                                                                            | v1                                                                                                    |
| --- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 10  | `database.services.ts:215-221` (`setDbPath`)                                                                           | write probe: CREATE then DROP `__om_write_probe__`                                                                                     | on every open, even read-only intent                                                                                                                                                                             | host and guests each run it on their own copy: LOCAL                                                  |
| 11  | `electron/database/fileVersion.ts:229-247`; `electron/database/parkedFloor.ts:144-170` (via `openShow.ts:201`, `:212`) | `user_version`; parked-floor recovery updates `field_properties`                                                                       | drops and recreates the `field_properties` triggers                                                                                                                                                              | host before the session, then RELOAD                                                                  |
| 12  | `electron/database/services/DrizzleMigrationService.ts:297-376` (via `openShow.ts:348-361`)                            | drops and recreates the guard and change-log triggers, applies pending migrations, `__drizzle_migrations`                              | runs even with nothing pending                                                                                                                                                                                   | host before the session. Guests must be on the same app and schema version (refuse to join otherwise) |
| 13  | `DrizzleMigrationService.ts:322-325` → `electron/database/legacyFork/legacyForkRepair.ts:543-560`                      | repairs a fork-saved file and **clears history**                                                                                       | —                                                                                                                                                                                                                | host before the session                                                                               |
| 14  | `DrizzleMigrationService.ts:351` → `electron/database/propTurnsToFacing.ts:144-203`                                    | INSERT `cues`/`cue_marchers`; `emptyHistory` (:188); **then** `UPDATE item_geometry SET rotation=0` (:189-192)                         | **Likely bug:** `dropAllTriggers` (`electron/database/migrations/triggers.ts:660`) drops only the guard and change-log triggers, so the undo triggers probably record that UPDATE as a stray undo step (not run) | host before the session, then RELOAD                                                                  |
| 15  | `DrizzleMigrationService.ts:354` → `electron/database/hiddenAppearancesToVisible.ts:169-275`                           | INSERT cues; clear history; then UPDATE appearances `visible=1` (:262-264)                                                             | same suspected stray step                                                                                                                                                                                        | same                                                                                                  |
| 16  | `DrizzleMigrationService.ts:357` → `electron/database/movesBeforeShowStart.ts:72-135`                                  | deletes early transitions, lanes and so on; `emptyHistory` last                                                                        | —                                                                                                                                                                                                                | same                                                                                                  |
| 17  | `fileVersion.ts:279-282`, `:305-308`                                                                                   | `user_version` 11/21                                                                                                                   | —                                                                                                                                                                                                                | same                                                                                                  |
| 18  | `DrizzleMigrationService.ts:443-464`, `electron/database/convertOnOpenGate.ts:123-145` (new file)                      | INSERT `field_properties`, `workspace_settings`; conversion marker                                                                     | new file only                                                                                                                                                                                                    | N/A                                                                                                   |
| 19  | `openShow.ts:218-244` → `electron/database/convertOnOpen.ts:265-320` (worker)                                          | converts a v0.1.x page-era file in one `BEGIN IMMEDIATE`; clears history; backup `VACUUM INTO` (`electron/database/backup.ts:360-377`) | after the person agrees                                                                                                                                                                                          | host before the session                                                                               |
| 20  | `index.ts:2682-2693`, `electron/database/workingCopy/WorkingCopySession.ts:591-596`                                    | hot-journal playback while opening the show read-write                                                                                 | —                                                                                                                                                                                                                | host only                                                                                             |

### C. Working copy (ADR 0018, on by default: `electron/main/workingCopyHost.ts:34-41`)

The open connection points at `userData/working-copies/<id>/…` (`database.services.ts:91-103`).
The `.dots` file is replaced wholesale by **publishing**:

| #   | file:line                                                                                                                                                                                                | Trigger                                                                      | v1                                                                                                            |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 22  | `WorkingCopySession.ts:1014-1026` (debounced 15 s, max wait 30 s at `:165-170`); poll every 2 s at `:723`; save `:1091-1260` (`VACUUM INTO` in `workingCopy/saveWorker.ts:91`, then a rename at `:1185`) | a timer after any commit                                                     | The session's "file" is up to 30 s behind. On guests, publish to a session-local copy, or turn publishing off |
| 23  | `index.ts:610-612`                                                                                                                                                                                       | window `blur`                                                                | same                                                                                                          |
| 24  | `index.ts:2592`, `:2656`                                                                                                                                                                                 | Save Now (`WorkingCopySaveStatus.tsx:140`)                                   | host only                                                                                                     |
| 25  | `index.ts:2593-2600`; `WorkingCopySession.ts:898-923`                                                                                                                                                    | Save As (`WorkingCopySaveStatus.tsx:121`)                                    | host only, or a guest's "Save a copy"                                                                         |
| 26  | `index.ts:2601-2627`; `WorkingCopySession.ts:861-892`                                                                                                                                                    | conflict: keep mine / keep theirs (`WorkingCopyConflictDialog.tsx:31`)       | BLOCK in a session. "Keep theirs" throws away the local copy                                                  |
| 27  | `index.ts:2139`, `:2651`, `:1183`                                                                                                                                                                        | close, quit, switch or restart → final publish                               | host only                                                                                                     |
| 28  | `index.ts:2631-2647`; `WorkingCopySession.ts:655-686`                                                                                                                                                    | recover or discard a crashed working copy (`RecoverableShows.tsx:54`, `:73`) | outside a session                                                                                             |

### D. File replace, copy and delete

| #   | file:line                                                               | Trigger                                                             | v1                            |
| --- | ----------------------------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------- |
| 29  | `index.ts:1943-1982`, `:2010-2023`                                      | `database:save` "Save a Copy" (`useFileActionHandlers.tsx:82`)      | allowed (writes another file) |
| 30  | `index.ts:1578-1595`                                                    | `database:create` / `createAtPath`                                  | outside a session             |
| 31  | `index.ts:1645-1659`, `:1749-1850`, `:646-647`                          | new-show draft create, finalize and discard                         | outside a session             |
| 32  | `index.ts:910-935` → `electron/database/repair.ts:318-415`              | `database:repair` (`DatabaseRepairSettings.tsx:54`)                 | BLOCK in a session            |
| 33  | `index.ts:745-787` → `electron/main/leftoverJournalRecovery.ts:207-262` | recover from a leftover journal (`useLoadFileErrorHandler.tsx:104`) | outside a session             |

### E. Web build (`web/worker/index.ts`)

The same handlers are wired at `:736`. The web build has its own open path (`:98-152`): no backup,
**no question before converting**, and an `INSERT workspace_settings … ON CONFLICT DO NOTHING` on
open (`:137-143`). It also has `web:insertAudio` (`:716-732`), open, restore and draft channels
(`:582-639`, `:562-576`, `:444-486`), and an OPFS export after every IPC call (`:260-361`,
`:754-782`, not a SQL write).

---

## 9. Answers

### (a) How many person-facing edits call db-functions directly instead of `runCommand`?

- **UI calls to `runCommand`: 3** (`useAlignmentActionHandlers.ts:108`, `:196`;
  `useConfigureField.ts:33`), covering swap, arrange and configure field.
- **Direct writes:** about **95 distinct show-writing functions** (history-wrapped db-functions,
  their mutation options, and the no-history writers in section 4), called from **82 UI files**
  (`components/`, `shortcuts/`, `field/`, `shapes/`, `timeline/`, `tempo/`, `pathways/`,
  `view3d/`, `cameraLane/`, `items/`, `cues/`, `drillImport/`) with about 250 references. Some
  references are a `useMutation(…)` declaration plus its `mutate` call, so the true number of
  distinct edit handlers is somewhat lower, roughly 150-200.
- **The 15 most common**, by UI references (file:line examples):

| #   | Write                                                                                                                                                                                  | UI refs                              | Examples                                                                                                                                                                                                                                 | Command that could replace it                  |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| 1   | `moveMarchersInTarget` (`db-functions/timelineMoves.ts:1335`). The canvas drag, nudge, drop and record path, also reached through `canvasCoordinateWriter`/`useUpdateSelectedMarchers` | 8 direct + about 10 through wrappers | `field/three/ThreeField.tsx:356`, `field/fieldItemWrites.ts:68`, `timeline/timelineCoordinateWrites.ts:432`, `shortcuts/handlers/useNudgeActionHandlers.ts`, `components/inspector/MarcherEditor.tsx`, `pathways/recordPathStore.ts:720` | `movePerformers` / `placePerformers` (partial) |
| 2   | `applyFieldEdits` (`fieldEdits.ts:67`)                                                                                                                                                 | 10                                   | `field/editMode/FieldEditOverlay.tsx:110`, `panel/FieldSettings.tsx:76`, `panel/LineDetail.tsx:52`                                                                                                                                       | `configureField`                               |
| 3   | `reverseTrail` (`timelineTrails.ts:912`)                                                                                                                                               | 10                                   | `field/three/FieldContextMenu.tsx:145`, `pathways/PathEditor.tsx:466`                                                                                                                                                                    | none                                           |
| 4   | `refitPath` (`timelinePathEdits.ts:386`)                                                                                                                                               | 8                                    | `FieldContextMenu.tsx:146`, `pathways/pathPenStore.ts:1991`                                                                                                                                                                              | none                                           |
| 5   | `addPageFlag` (`pageFlags.ts:270`)                                                                                                                                                     | 8                                    | `components/timeline/TimelineModePanel.tsx:841-873`                                                                                                                                                                                      | `addPages` / `splitPage`                       |
| 6   | `updateItems` (`items.ts:445`)                                                                                                                                                         | 7                                    | `components/items/ItemEditor.tsx:84`, `shortcuts/handlers/useItemActionHandlers.tsx:62`                                                                                                                                                  | `editProps`                                    |
| 7   | `setMarcherOrder` (`marcherOrder.ts:113`)                                                                                                                                              | 7                                    | `FieldContextMenu.tsx:220`, `pathways/marcherOrderCommands.ts:49`                                                                                                                                                                        | `setLineOrder`                                 |
| 8   | `followTrail` (`timelineTrails.ts:775`)                                                                                                                                                | 7                                    | `pathways/PathEditor.tsx:797`, `pathways/usePathPen.tsx:248`                                                                                                                                                                             | `setFollow` (partial)                          |
| 9   | `updateWorkspaceSettings*` (`workspaceSettings.ts:38`, no history)                                                                                                                     | 6 (+3 in the wizard)                 | `components/sidebar/WorkspaceSettingsModal.tsx:71`, `components/mobile/DetachButton.tsx:33`                                                                                                                                              | none                                           |
| 10  | `clearMarcherOrder` (`marcherOrder.ts:123`)                                                                                                                                            | 6                                    | `pathways/OrderButtons.tsx:60`                                                                                                                                                                                                           | `setLineOrder`                                 |
| 11  | `updatePages` (`page.ts:309`)                                                                                                                                                          | 5                                    | `components/inspector/PageNotesSection.tsx:18`, `TimelineModePanel.tsx:509`                                                                                                                                                              | none                                           |
| 12  | `updateMarchers` (`marcher.ts:192`)                                                                                                                                                    | 5                                    | `components/marcher/MarcherForm.tsx:108`, `MarcherList.tsx:46`                                                                                                                                                                           | `editMarchers`                                 |
| 13  | `holdOverWindow` (`timelineHoldOverWindow.ts:96`)                                                                                                                                      | 5                                    | `timeline/timelineExpertHolds.ts:103`, `shortcuts/definitions.ts:629`                                                                                                                                                                    | `setHold`                                      |
| 14  | `createMarcherTags` (`tag.ts:549`)                                                                                                                                                     | 5                                    | `components/inspector/marcher/TagEditor.tsx:376`                                                                                                                                                                                         | `tagMarchers`                                  |
| 15  | `editCues` (`cues.ts:787`)                                                                                                                                                             | 4                                    | `components/timeline/cues/EquipmentLane.tsx:318`, `FacingLane.tsx:306`, `cues/useCueCommands.ts:204`, `items/usePropTurnWrite.ts:63`                                                                                                     | `setEquipment` / `setFacing` / `editCue`       |

Close behind, with 4 references each: `movePageFlag`, `deleteMarchers`, `updateTagAppearances`,
`createTagAppearances`, `createSectionAppearances`, `deleteMarcherTags` and `setSilkArtwork`. The
whole tempo band (`tempo/TempoBand.tsx`: insert and delete counts, rehearsal marks, meter, measure
numbers) and the path pen store (`pathways/pathPenStore.ts`: about 15 write calls) are the two
biggest clusters with no command at all.

### (b) Does undo/redo go through a command?

**No.** `performHistoryAction` (`db-functions/history.ts:1338`) replays the SQL text stored by the
triggers in the local `history_undo`/`history_redo` tables, under the history lock. It is not in
the registry, and the agent's undo is a separate tool (`undoAgentStep`, `history.ts:1418`). In a
session, either block it, or send "undo" as a sequenced op that is valid only while the sender's
own step is on top (section 6).

### (c) Writes from merely opening a show, or from the resolver?

**Opening: yes, several.**

- Main process: write probe (8B #10), trigger drop and recreate plus migrations (#12) on every
  open, data moves (#13-#17, two of which may leave a stray undo step), convert-on-open (#19).
- Renderer: `createAllUndoTriggers` (`App.tsx:256`), `resetTimelineChangeLog` (`App.tsx:292`).
- Audio auto-select (`StateInitializer.tsx:47` → `database.services.ts:617-627`).
- Default `workspace_settings` and `utility` rows inserted by reads (`workspaceSettings.ts:28`,
  `utility.ts:26`).
- Performer figure baking (`showFigures.ts:285`).
- The web build also inserts `workspace_settings` on open (`web/worker/index.ts:137-143`).
- With a working copy, the `.dots` is later re-published on a 15-30 s timer and on window blur.

**Resolver: no.** The resolver and `timelineStore` only read. Commands _read_ the resolver
(`holds.ts:337`, `:886`, `paths.ts:193`, `placeShape.ts:681`, `editShape.ts:1456`,
`ungroupShape.ts:72`) after `timelineResolverSettled()`, which is derived state. The only
"automatic" data writes are deterministic upkeep inside each history step:
`keepHeldMarksTrueInTransaction` (`history.ts:334`), `ensureCountsInTransaction`, and
`sweepOrphanRoutesInTransaction`.

---

## 10. Method and gaps

- Found by `grep` over `apps/desktop/src` (excluding `__test__`, `*.test.*` and `src/test/`) for
  `transactionWithHistory(`, `db.transaction(`, Drizzle `.insert/.update/.delete` on the tables
  without history, `window.electron.*` write channels, `useMutation(`, `runCommand(` and imports
  of `@/commands/*`. Callers were found by whole-word search, which can over-count common words
  and miss calls made through re-exported aliases. The section 9(a) counts are approximate for
  that reason.
- Electron and web rows (section 8) came from a separate read-only sweep. I spot-checked
  `database.services.ts:425-439`, `:680-700` and `:600-635`, `propTurnsToFacing.ts:186-194`, and
  `triggers.ts:655-665`. The "stray undo step" in rows 14/15 is inferred from code; I didn't run
  it.
- "Issue dismissals": nothing found that stores dismissed issues or warnings in the show database
  (searched for dismiss, ignore and hidden-issue patterns). Dismissals appear to live in renderer
  memory or app settings.
- "Library embed": embedding a library or imported model means `show_assets`/`show_asset_blobs`
  through `addShowAssetInTransaction` (`showAssets.ts:105`), reached only from flags, model
  import, uniform packs and drill prop pictures. No registry command adds assets; commands only
  read them (`commands/cues.ts:173`, `editProps.ts:268`, `props.ts:589`).
- Nothing was built, run or tested.
