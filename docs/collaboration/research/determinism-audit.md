# Determinism audit: replaying registry commands on every client

Read-only audit of `apps/desktop/src/commands/*` (run through `runCommand.ts` / `writeStep.ts`), the
db-functions and timeline/shape modules they reach, `packages/core`, and the desktop schema. The
question: if every client runs the same command with the same params, in the same order, on the
same starting SQLite snapshot, do the authored tables come out byte-identical, and do the resolver
positions agree?

Worktree: `/mnt/ssd/worktrees/t3/OpenMarch/t3-b78b64b4-e344173ce1d033d7` (branch
`feat/cloud-collaboration-prototype`, base `c41ccbdfb`). Paths below are relative to `apps/desktop`
unless they start with `packages/`.

Method: an import-closure script from every `src/commands/*.ts` (527 files reachable, type imports
skipped), then targeted greps for clocks, randomness, store/cache reads, locale, sorts and resolver
reads. Hand-read every hit that sits on a command's write path. I didn't run anything, and I didn't
prove any finding with a two-client test. Each one comes from reading the code.

---

## 0. The headline (read this first)

1. **Most person edits never go through the registry.** Outside `src/commands/`, 151
   `transactionWithHistory(` call sites in 71 files write directly. Only 7 non-test callers use
   `runCommand`: the agent tools, Configure field, and the Align/Distribute/Swap shortcut handlers
   (`shortcuts/handlers/useAlignmentActionHandlers.ts:108,196`, `field/editMode/useConfigureField.ts:33`).
   Canvas drags, nudges, the path pen, the Shape tool's Place, timeline drags, cue edits, the
   inspector, tempo and the toasts' follow-ups ("Move them too", "Only Page N", the left-the-box
   refill) all call db-functions directly. A design built only on command replay therefore can't
   carry most of what a person does today. **This is the biggest risk**, and it's about coverage,
   not determinism.
2. Even inside the registry, a command's result depends on **per-client UI state**: Basic or Expert
   mode, the person's time selection and isolation, Coordinate rounding settings, the React Query
   cache, and in-memory context tokens. It also depends on the **resolver**, which every position
   edit reads *before* its transaction opens.
3. Some writes are **always different on each client**: the `created_at`/`updated_at` columns
   (`CURRENT_TIMESTAMP` and `new Date()`), the random path-point ids, and localized names written
   into rows (pit equipment names, cue labels).
4. **Row ids are deterministic.** No table uses `AUTOINCREMENT`, so there is no `sqlite_sequence`,
   and every tracked table has an `INTEGER PRIMARY KEY`. A new row gets `max(rowid)+1`, which is the
   same on every client with the same table content. That holds only under a strict total order of
   ops, though: optimistic local apply followed by a rebase reuses ids.

**Strategic alternative to weigh:** replicate the originator's **row after-images** instead of
re-running commands on every client. The history triggers and `timeline_change_log` already capture
row-level changes per transaction, and SQLite's session/changeset extension is another option. That
approach sidesteps every finding in sections 2 to 6 except the resolver/float ones, and it also
covers the 151 non-command write paths. Re-running commands is still useful for intent and conflict
messages, but the bytes would come from the originator.

---

## 1. Authored vs bookkeeping tables (for the checksum)

Source: `electron/database/migrations/schema.ts`, `electron/database/migrations/triggers.ts`, `electron/database/performerFigures.ts`, `electron/database/services/DrizzleMigrationService.ts`.

### Authored (should match across clients)

| Table | Exclude these columns from the checksum | Notes |
|---|---|---|
| `beats` | `created_at`, `updated_at` | |
| `measures` | `created_at`, `updated_at` | |
| `pages` | `created_at`, `updated_at` | |
| `marchers` | `created_at`, `updated_at` | Also stores items (`type = 'item'`) |
| `field_properties` | none | `json_data` and the `image` blob |
| `section_appearances` | `created_at`, `updated_at` | |
| `tags`, `tag_appearances`, `marcher_tags` | `created_at`, `updated_at` | |
| `utility` | `updated_at` | `utility.ts:47` writes ISO text here, a different format from `CURRENT_TIMESTAMP` |
| `tempo_settings` | none | |
| `view3d_venue` | none | |
| `view3d_silk_artwork` | `created_at`, `updated_at` | |
| `timelines`, `timeline_shapes`, `timeline_routes`, `timeline_transitions`, `timeline_lanes`, `timeline_route_sources`, `timeline_assignments`, `timeline_slot_destinations`, `timeline_held_marks` | none | The motion model |
| `timeline_shape_recipes` | `created_at` | |
| `timeline_shape_recipe_marchers` | none | |
| `items`, `item_geometry` | `created_at`, `updated_at` | |
| `cues`, `cue_marchers` | `cues.created_at`, `cues.updated_at` | `cues.label` holds localized text (see 4.1) |
| `cinema_sequences`, `cinema_shots` | `created_at`, `updated_at` | |
| `PRAGMA user_version` | n/a | Commands raise it (`markLaneModelInTransaction` and siblings in `db-functions/timelineLanes.ts:248-270`). Undo doesn't lower it, but it's still deterministic |

### Shared, but not written by commands (sync as state, not by replay)

| Table | Notes |
|---|---|
| `workspace_settings` | Written outside history (`db-functions/workspaceSettings.ts:38-66`, with `updated_at: new Date().toISOString()` at :56). `json_data` contains `timelineConvertedAt`, a wall-clock stamp |
| `view3d_cameras` | No history; "view setup, not drill" |
| `show_assets`, `show_asset_blobs` | Content-addressed. `show_assets.id` is a `crypto.randomUUID()` minted at import (`db-functions/showAssets.ts:152`), so import once and ship the data. Exclude `show_assets.created_at`. No command reaches `addShowAssetInTransaction` today |
| `audio_files` | Exclude `selected` (per-person UI state stored in the file), `path` (platform-specific file path), `created_at` and `updated_at` (`electron/database/database.services.ts:695,775`) |

### Bookkeeping or caches (exclude entirely)

- `history_undo`, `history_redo`, `history_stats`: see section 7.
- `timeline_change_log`: drained inside every transaction, so it should be empty after each commit.
- `performer_figures`: a GPU-baked WebP cache, so its bytes depend on the GPU and driver. Never compare it.
- `__drizzle_migrations`: holds per-file migration timestamps.
- `sqlite_schema`/`sqlite_master`: undo and redo drop and recreate triggers
  (`switchTriggerModeInTransaction`), so row order changes even though the definitions match. Compare
  the set of definitions if anything.
- Views `timing_objects`, `timeline_commit_violations`, `timeline_route_violations`,
  `timeline_held_violations`: derived from other tables.
- `sqlite_sequence` doesn't exist, because no table uses `AUTOINCREMENT` (checked the schema and
  every migration `.sql`).

---

## 2. Clocks

| # | Where | Commands affected | Severity | Fix | Size |
|---|---|---|---|---|---|
| 2.1 | `electron/database/migrations/schema.ts:18-26` (`timestamps`: `DEFAULT (CURRENT_TIMESTAMP)` plus Drizzle `$onUpdate(() => CURRENT_TIMESTAMP)`). The same pattern appears in `measures` :113-121, `utility` :266-272, `show_assets` :~404, `performer_figures` :~443 and `timeline_shape_recipes` :893-895 | Every command that inserts into or updates (through Drizzle `.update()`) beats, measures, pages, marchers, tags, tag_appearances, marcher_tags, section_appearances, items, item_geometry, cues, cinema_*, view3d_silk_artwork or timeline_shape_recipes. That covers add/remove marchers, edit marchers, tags, props, pit equipment and presets, cues, place/edit shape, add/split/delete pages, tempo, time signature | **Always diverges** (wall clock, 1 s resolution) | Exclude these columns from the checksum (list in section 1). Longer term, drop `DEFAULT`/`$onUpdate` and pass an op timestamp from the originator | SMALL to exclude; LARGE to make deterministic (migration plus every insert) |
| 2.2 | `src/db-functions/utility.ts:47` `updated_at: new Date().toISOString()` | Page creation paths through `page.ts:1115` (not a registry command today) | Always diverges; also writes ISO text where SQLite writes `YYYY-MM-DD HH:MM:SS` | Exclude the column, or drop the explicit set and let it be | SMALL |
| 2.3 | `src/db-functions/workspaceSettings.ts:56` `updated_at: new Date().toISOString()` | None (not a command) | Always diverges | Exclude | SMALL |
| 2.4 | `src/db-functions/history.ts:466` `madeAt: Date.now()` | Every command (in-memory history step) | Cosmetic, never written to the database | None | n/a |
| 2.5 | `src/timeline/timelineWarm.ts:32` `performance.now()` | Resolver idle warming | Changes only which caches warm first. Answers should be the same (see 6.3) | None | n/a |

Note: the cue UI uses `(id, created_at)` as a guard against reused ids
(`src/cues/cueSelectionStore.ts:29-35`, `src/cues/facingKeys.ts:162-192`). If 2.1 is ever made
deterministic with second-resolution op times, two cues made in the same second with a reused id
could match by mistake. It's local only, so low risk.

---

## 3. Randomness and generated ids

| # | Where | Commands affected | Severity | Fix | Size |
|---|---|---|---|---|---|
| 3.1 | `src/db-functions/timelineRoutes.ts:395-401` `freshPointId`: `Math.random()` over 8 base-36 characters. Called from `timelineRoutes.ts:499` (`drawRouteInTransaction`) and `timelineGroupRoutes.ts:254-268` (`pointsToStore`), which is used by `drawGroupRouteInTransaction` (:342), `timelineTrails.ts:434` (`trailGeometry`, so every Follow) and `timelinePathEdits.ts:95,281` | **`set_path`** (`commands/paths.ts:599-618`), **`set_follow`** (`commands/follow.ts`, through `dragTrailInTransaction`, `followTrailInTransaction` and `trailGeometry`). The person's path pen and path edits use the same functions outside the registry | **Always diverges.** The point ids live in `timeline_routes` geometry JSON. A later op that names a point id from the originator (edit or keep a point) is refused on the other clients with "point X is not a point of this route" (`timelineRoutes.ts:497`, `timelineGroupRoutes.ts:262`), so the divergence compounds | Make ids deterministic. Either thread a seeded generator through (seed = op id + call index), or derive each id from state: `hash(routeId, sorted taken ids, index)` rendered in the same alphabet, retrying with a counter on collision. "An id that has left a route never comes back" only needs the id to be absent from `taken`, which a counter salt also guarantees. Or have the originator mint the ids and pass them in params | SMALL (one function; seed plumbing optional) |
| 3.2 | `src/db-functions/showAssets.ts:152` `crypto.randomUUID()` for a new asset id | None today (only `view3dUniformPack.ts:84` and imports) | Always diverges if replayed | Originator mints the id and ships it (the function already accepts `asset.id`) | SMALL |
| 3.3 | `src/db-functions/historySteps.ts:94-99` `newStepId` (`crypto.getRandomValues`) | Agent commands | In memory only, returned to the agent | Treat as local; never put it in a shared op | n/a |
| 3.4 | `src/agents/contextToken.ts:39-45` random context tokens, stored in an in-memory map (`tokens`, :37) | Every command whose `when` is `{context}` (`commands/when.ts:159`) or whose span is a context span (`commands/whenSpan.ts:164`): arrange/move/place performers, place/edit/ungroup shape, set_path, set_follow, set_marcher_order, set_hold, define_as_shown, unset_keyframes and more | **Always diverges.** Other clients don't have the token (`unknown_context` refusal), and even with it they would compare it against *their own* selection (`context_changed`) | The originator resolves `when: {context}` to a concrete form before broadcasting. Add a `when` form such as `{range: {start, end, window_move?}}` or `{home: true}` that carries `resolved.snapshot.time` and `windowMoveId` | SMALL to MEDIUM (one schema union arm plus the resolver branch in `when.ts`/`whenSpan.ts`) |
| 3.5 | `src/shapes/distribute/spread.ts:107-137`, `src/shapes/geometry/naturalFill.ts:126-193` `random()` | place/edit shape (spread and natural fill) | Deterministic: seeded mulberry32, with the seed from the shape params (default 1, `distribution.ts:257`) | None | n/a |
| 3.6 | `packages/core/src/path-utility/ControlPointManager.ts:305` `uuidv4()` | Not on a command write path (the legacy path editor) | n/a | Watch if path-utility objects are ever serialized into the database | n/a |

---

## 4. Locale and i18n written into rows

| # | Where | Commands affected | Severity | Fix | Size |
|---|---|---|---|---|---|
| 4.1 | `src/commands/cues.ts:178-187` builds `words.performers` with `tolgee.t("cues.label.performers")`, which `describePerformers` (`src/cues/cueLabel.ts:73-100`) returns as the label. It's stored as `cues.label` (written at cues.ts:725, and by `relabel` at :852-887) | set_equipment, set_facing, set_visible and the other cue adds, `edit_cue` | **Diverges whenever clients use different app languages** and the label falls back to the count ("12 performers"). Section names and drill numbers aren't translated | Store `null` for the count fallback and word it at render time (the label is "display-only", ADR 0015 D-4). Or the originator computes the label and passes it in params | SMALL |
| 4.2 | `src/commands/props.ts:765-767` `nextEquipmentName(tolgee.t(family.labelKey), names)` writes a localized "Marimba 2" into `marchers.name` | `add_pit_equipment` | **Diverges across languages**, and later numbering diverges too, because `nextEquipmentName` parses existing names (`src/items/newEquipment.ts:60-70`) | Originator fills `entry.name` before broadcasting, or name with a language-neutral key and translate at display | SMALL |
| 4.3 | `src/commands/props.ts:929-937` `familyName: (family) => tolgee.t(\`pit.family.${family}\`)`, used by `pitPresetApplyArgs` and then `src/db-functions/pitPreset.ts:479` `nextEquipmentName(baseName, names)` | `apply_pit_preset` | **Diverges across languages** (equipment names) | Same as 4.2: resolve names at the originator, or use English/neutral base names | SMALL |
| 4.4 | `localeCompare` with the default locale: `src/cues/cueLabel.ts:28-30` (order of names inside a stored label such as "G1, B4, T7"), `src/commands/props.ts:944` (result ordering only), `src/db-functions/timelineHeldConflict.ts:67` (refusal text), `src/view3d/core/pit/catalog.ts:340` (variant order at module load, ASCII file ids) | cue labels; pit presets | Rare: only locale collation tailorings (Lithuanian `y`, for example) reorder ASCII letters | Use `localeCompare(b, "en")` or a plain code-unit comparison in the write paths | SMALL |
| 4.5 | `tolgee.t` in `stepLabel`, summaries, refusals and warnings (everywhere) | All | Cosmetic. History labels are in memory (`historySteps.ts`), not in the database | None | n/a |

Checked and fine: Configure field calls `runFieldEdits(fp, edits)` with no namer, so checkpoint names
use `ENGLISH_CHECKPOINT_NAMER` (`src/field/edits/naming.ts:88`). New move names are hard-coded
English, `Move N` (`src/db-functions/timelineMoveNames.ts:124-149`). Tag names and new marchers'
names come from params or the database.

---

## 5. Per-client UI and app state read inside commands

These are the **biggest determinism class inside the registry**. For each one, a replay on another
client reads *that* client's state.

| # | Where | Commands affected | Severity | Fix | Size |
|---|---|---|---|---|---|
| 5.1 | **Basic/Expert mode changes what is written.** `src/timeline/timelineCoordinateWrites.ts:96` `planCanvasEdit(state, basic = isBasicMode())`: Basic gives a `point` target inside the page box (:117-135), Expert a `range` target. Also `neighborPageTarget(page, basic = isBasicMode())` :406-413 | arrange_performers, move_performers, place_performers (`commands/positionEdit.ts:118-119`), swap, place_shape (`placeShape.ts:667`), edit_shape (`editShape.ts:1451`), ungroup_shape (`ungroupShape.ts:67`), set_path, set_marcher_order (`paths.ts:183`), copy/clear positions (`neighborPages.ts:167`) | **Always diverges** when the originator and a replica are in different modes: different rows are written (point writer vs range writer) | Put `basic: boolean` in the op envelope or `CommandContext`, set from the originator, and pass it explicitly (`planCanvasEdit(resolved.state, ctx.basic)`, `neighborPageTarget(page, ctx.basic)`) | SMALL (about 8 call sites) |
| 5.2 | Other `isBasicMode()` reads on write paths: `commands/pages.ts:210` (`splitMoves: isBasicMode()` in split_page), `commands/follow.ts:146` (`followWindowIn(..., isBasicMode())`), `commands/holds.ts:813` (`basicLockedAt`), `commands/holds.ts:909` (`tidyShared: basic` in unset_keyframes), `commands/holds.ts:565` (set_hold refusal) | split_page, set_follow, unset_keyframes, set_hold | Always diverges across modes | Same `ctx.basic` | SMALL |
| 5.3 | `src/commands/runCommand.ts:278,305` `expert_only` refusals from `isBasicMode()`, and :287,292 `isPreviewMode()`/`getIsPlaying()` (agent surface only) | Every expert-only command | A replica in Basic **refuses** an op the originator committed | A replay surface that skips `refusalBeforeRun`/`expertFormRefusal`. Mode is a permission of the originator, not of the replica | SMALL |
| 5.4 | **Basic locks come from a React-hook-fed store.** `src/timeline/basicLocks.ts:150-172` `withoutLockedMarchers(target, moves, state = useBasicLocksStore.getState())`, filled by `useBasicLocksHost` from a React Query read (`useBasicRows`) | Every position edit in Basic: `positionEdit.ts:161`, `timelineMoveThemToo.ts:357` (inside `moveMarchersAndOfferFollowUp`), `placeShape.ts:732`, `editShape.ts:1540`, `ungroupShape.ts:87`, `neighborPages.ts:199` | Diverges across modes, and **sometimes** even when both clients are in Basic: the store can lag the database after a remote op, because it refreshes through React effects | Compute locks from the transaction: `lockedMarchersByPage(await readBasicRows(tx), boxes, await readHeldMarks(tx))`, as `commands/holds.ts:808-825` already does. Pass that state explicitly | SMALL to MEDIUM |
| 5.5 | **Person surface without `when` edits the local selection.** `commands/positionEdit.ts:119` `planCanvasEdit()` defaults to `useTimelineSelectionStore.getState()` | arrange, move, place performers and swap from the person's shortcuts (`useAlignmentActionHandlers.ts`) | **Always diverges** unless the replica's selection happens to match | The originator fills `when` (a page, or the concrete range from 3.4) before broadcasting. `fromSelection` can do this | SMALL |
| 5.6 | **`fromSelection` fills params from local stores.** `src/commands/runCommand.ts:319-334`. The fillers are `arrange.ts:35-43,209` and `swapMarchers.ts:37-45,70` (selected marchers, less locked items from the React Query cache `getQueryData(allItemsQueryOptions)`) | arrange_performers, swap_marchers | Always diverges if raw params are shipped | **Broadcast `parsed.data`** (after the fill and zod defaults), never the caller's raw params | SMALL |
| 5.7 | **Isolation refusal reads the local timeline.** `commands/when.ts:92-101` `isolationRefusal()` uses `useTimelineSelectionStore.getState().isolation` and `useIsolationPlanStore`; also `when.ts:129`, `whenSpan.ts:215`, `moveEdits.ts:218` | Every command with `when` or a span, plus split/merge move | A replica whose person has a move isolated **refuses** the op | Skip it on the replay surface (it guards the local person's view, not the data) | SMALL |
| 5.8 | **Coordinate rounding settings.** `commands/arrange.ts:110-122` `useUiSettingsStore.getState()`: `coordinateRounding` (nearest X/Y steps, to lines) and `lockX`/`lockY` | arrange_performers `op: "round_to_grid"` | **Always diverges** when people's settings differ (localStorage per person) | Add `rounding: {x_steps, y_steps, to_lines_x, to_lines_y, lock_x, lock_y}` to the params, filled by `fromSelection`/the originator | SMALL |
| 5.9 | **Field properties from the React Query cache** (`staleTime: Infinity`, `hooks/queries/constants.ts:5`): `commands/arrange.ts:31-33`, `commands/paths.ts:119-121` (also used by `follow.ts:161`), `commands/placeShape.ts:673`, `commands/editShape.ts:1468` | arrange/move/place performers, set_path, set_follow, place_shape, edit_shape | **Sometimes**: after a remote configure_field, the replica uses the old field until something invalidates the cache (configure_field invalidates only on the client that ran it, `configureField.ts:701-707`) | Read inside the command from the database: `getFieldPropertiesInTransaction({ tx: ctx.db })` (`db-functions/fieldEdits.ts:16`). configure_field already does | SMALL |
| 5.10 | `commands/configureField.ts:665` `fieldEditMode.isActive()` refusal | configure_field (agent surface) | Refusal only on the agent surface | Replay surface skips it | SMALL |
| 5.11 | `src/timeline/timelineMoveThemToo.ts:447-454` `beatOfTarget` reads `storedTimelines` from the selection store for `kind: "timeline"` targets | Isolated edits only (commands refuse isolation) | Not reached by commands; person edits only | None for commands | n/a |

---

## 6. Resolver, reads before the transaction, and floating point

| # | Where | Commands affected | Severity | Fix | Size |
|---|---|---|---|---|---|
| 6.1 | **Positions are read from the resolver outside the transaction, then written.** `commands/positionEdit.ts:121-128` (`timelineResolverSettled()`, then `timelineCoordinateRecords`, then compute, then `moveMarchersAndOfferFollowUp`). The same pattern appears in `placeShape.ts:679-697`, `editShape.ts:1455-1458`, `ungroupShape.ts:71-75`, `paths.ts:189-197` (`settledResolver`, used by set_path, set_follow and set_marcher_order), `holds.ts:885-893` (unset_keyframes), `holds.ts:336-337` (dry run only), and `neighborPages` through `copyPagePositions` (`timelineCoordinateWrites.ts:368-388`) | All position-computing commands | **Sometimes.** The positions are correct only if nothing commits between the read and the history lock. The agent surface catches that with `showRevision`; the person surface doesn't. On a replica, a local edit (or another replayed op) landing in that gap makes it compute from a different state | Apply every op, local or remote, through **one serial queue** that holds the write lock across planning and writing. Or re-check a revision inside the write for all surfaces (`beforeWrite` already exists) and re-plan on mismatch | MEDIUM (queue) / SMALL (revision check on all surfaces) |
| 6.2 | **Resolver read inside the edit for placed-box membership.** `src/timeline/timelineMoveThemToo.ts:458-480` `membershipFor` uses `useTimelineResolverStore.getState().resolver` from inside `afterWrite` to decide recipe membership. The resolver only has *committed* writes, which is by design. During a cold build the store still holds the previous resolver (`timelineStore.ts:224-250` sets `host = null` but keeps `resolver` until the build ends) | Every position edit that isn't `writesShapes` | **Sometimes**: only if a cold build is pending. Today that's only a `reset` (file open or `resetTimelineChangeLog`, `history.ts:1055`) | Await `timelineResolverSettled()` before taking the lock (already done in the planning step). Or better, compute membership from database rows | SMALL (guard) / LARGE (database-based) |
| 6.3 | **The incremental resolver vs a cold build.** A replica that just opened the file has a cold-built resolver; a long-running one has applied incremental batches. `packages/core/src/timeline/resolver.ts:1-23` says it "must agree with the oracle" (fuzz tests: `test:fuzz`) | All reads in 6.1 | Agreement is claimed and fuzz-tested, not proven for every path | Add a collab test: replay N ops on A (incremental) and on B (cold build after each op), and compare `positionsAt` bit for bit over all beats | SMALL (test) |
| 6.4 | **Math functions that engines only approximate** feed written positions: `packages/core/src/timeline/geom.ts:96-97` (`Math.cos`/`Math.sin` for circles), :235-246 and :436-448 (`hypot`, `sin`, `atan2` for arcs), :643-644, :709. Shape geometry (arc and circle tools) and `pitPreset.ts:213` (`Math.hypot` against `reach`) too. `spread.ts:12-15` deliberately avoids these | Every command whose writes come from resolver positions or arc/circle shapes | **Never** within one Electron/V8 build. **Possible** across engines (web editor on Safari/JSC or Firefox) or across V8 versions (different app versions) | Require the same app build and engine per session, or quantize written coordinates (round to 1e-9 field units in `moveMarchersInTarget` and the shape writers) so last-ulp differences vanish | SMALL (session gate) / MEDIUM (quantize) |
| 6.5 | Sorts without a tie-breaker that rely on input order: `src/db-functions/pitPreset.ts:224,227` (by `home[0]` only, players at the same x), `commands/editShape.ts:513-516` (by distance from `drawn`, so equal distances tie; input is index order, so it's deterministic) | apply_pit_preset | Deterministic in one engine (stable `Array.prototype.sort`). Input order comes from an un-ordered database `SELECT`, see 6.6 | Add `|| a.home[1] - b.home[1] || a.id - b.id` | SMALL |
| 6.6 | **`SELECT` without `ORDER BY` where order matters.** The desktop uses Node's bundled `node:sqlite`; the web build uses `@sqlite.org/sqlite-wasm` 3.53.4 (`package.json:135`). Row order without `ORDER BY` follows the query plan, which can change with SQLite version or `sqlite_stat1`. Example: `existingItemNames`, and `existing` players feeding 6.5. Many `.all()` reads in db-functions have no `orderBy` | Mixed desktop and web sessions | Rare. Plans are usually rowid scans, and most callers sort or use Sets | Same-build sessions; add `orderBy(id)` where a read feeds a stable sort | SMALL each, broad to audit |
| 6.7 | Map/Set iteration, numeric object keys, `JSON.stringify` of doubles, float sums | All | Deterministic by spec (insertion order; integer keys ascending; shortest round-trip) | None | n/a |
| 6.8 | Is resolver output written back to the database? Yes, indirectly. 6.1 and 6.2 write positions and membership computed from it, and `placeShape`'s who-goes-where assignment uses resolver positions (`placeShape.ts:683-705`). The resolver itself never writes | See 6.1 | See 6.1 and 6.4 | See 6.1 and 6.4 | n/a |

---

## 7. History and undo machinery

- **Step ids** are random (`historySteps.ts:94-99`) and live in memory only. Labels and `madeAt` are in memory too. None of this reaches the database.
- **`history_undo`/`history_redo` rows differ across clients.** The triggers (`src/db-functions/historyTriggers.ts:154-204`)
  store `quote(old."col")` for every column, which includes the client's own `created_at`/`updated_at`
  (2.1). `sequence` and `history_group` depend on each client's own undo, redo and trimming (`group_limit` pruning,
  `history.ts:638-686`), on `flattenUndoGroupsAbove` (:1245) and on `amendLatestUndoEntry` (:1100,
  whose token is `historyEpoch` plus the latest entry, in memory). `history_stats.cur_undo_group`/`cur_redo_group` follow
  that. **Exclude all three tables from the checksum.** They don't affect authored tables unless an undo is replayed.
- **Undo restores by rowid.** INSERT is undone with `DELETE ... WHERE rowid=`; UPDATE and DELETE are undone by
  restoring every column including `id`. Every tracked table has `id INTEGER PRIMARY KEY` (= rowid), so this is
  deterministic *if the stacks match*. In collab they won't: any write (a remote op) clears the redo stack
  (the trigger side effect at `historyTriggers.ts:157-160`), per-person undo means popping somebody else's group, and
  UI merges (`amendLatestUndoEntry`, `flattenUndoGroupsAbove`) happen only on the originator. **"Every client presses Undo" is not
  a replicable op.** Make undo an op that carries the inverse rows, or the originator's after-images, or a
  selective "undo step S" that the originator resolves into row changes. **LARGE.**
- Undo and redo run with `PRAGMA foreign_keys = OFF` and DDL (trigger swaps, `history.ts:925-985`). Deterministic,
  but `sqlite_schema` row order churns (exclude it, section 1).
- `quote()` of REAL: modern SQLite emits a round-trip form when `%!.15g` loses precision, so restored doubles are exact. Older
  SQLite versions may format history text differently. That only affects bookkeeping. (Not verified against both
  bundled SQLite versions.)
- `transactionWithHistory` also runs `keepHeldMarksTrueInTransaction` and
  `checkAndDrainTimelineChangesInTransaction` inside every command's write (`history.ts:322-388`). Both
  read only the database, so they're deterministic.

---

## 8. Row ids

- No `AUTOINCREMENT` anywhere (schema plus all migration SQL), so there's **no `sqlite_sequence`**. Every
  authored table has `id INTEGER PRIMARY KEY`. A new row gets `max(rowid)+1`, so the same ordered inserts on two
  copies of the same file give the same ids. `db-functions/timelineMoveCuts.ts:172-212` even relies on
  this ("New moves get ids above every stored one, in the order the writes make them, as the database
  does").
- **Delete then reinsert:** deleting the highest-id row and then inserting reuses that id. That's still
  deterministic under a total order. But ids are *meaningful in later ops* (params name `m_41`, `pg_31`, shape
  ids, cue ids, route point ids). With optimistic local apply, a client that applied its own insert
  before a concurrent remote insert holds a different id → its queued ops reference the wrong row
  after a rebase. **Needs a total order before ids escape** (server-sequenced ops, rollback and replay of
  speculative local ops, and remapping of ids in pending ops) — **LARGE design point**, not a code fix.
- Tables with implicit rowids (`show_assets` composite PK, `show_asset_blobs`/`performer_figures` text PK,
  `__drizzle_migrations` `SERIAL` PK): `VACUUM INTO` (save worker, backups) renumbers them but keeps their
  order. `showAssets.ts:67` orders by `rowid`, so it's fine as long as everyone starts from the same snapshot.
- Undo restores rows with their explicit `id`, so restored ids are stable.

---

## 9. Other environment

- Platform paths: only `audio_files.path` (not written by commands). Exclude it.
- Window size, DPR, `navigator.platform` (`shortcuts/platform.ts:8`): UI only, never reaches writes.
- GPU: `performer_figures` bytes (exclude).
- `src/db-functions/page.ts:1100` reads `getLastBeat({ db })` on the outer connection inside a transaction
  (not a command path). It's serialized by the history lock, so it's harmless today.

---

## 10. Fix list

### SMALL (a few lines each)

1. **Checksum exclusions**: leave out the `created_at`/`updated_at` columns listed in section 1, plus
   `audio_files.selected`/`path` and the bookkeeping tables. Include `PRAGMA user_version`.
2. **`timelineRoutes.ts:395-401` `freshPointId`**: replace `Math.random()` with a deterministic id. For example, salt with a
   counter and hash `(routeId or a stable seed, [...taken].sort().join(), counter)` into 8 base-36 characters, retrying while it's
   `taken`. Or pass a seeded RNG from the op. This fixes set_path and set_follow.
3. **Broadcast `parsed.data`, not raw params** (`runCommand.ts:517`, after `parseParams`): fixes `fromSelection`
   (arrange, swap) and zod defaults.
4. **`ctx.basic` from the originator**: pass it to `planCanvasEdit` at `positionEdit.ts:118-119`, `placeShape.ts:667`,
   `editShape.ts:1451`, `ungroupShape.ts:67` and `paths.ts:183`, to `neighborPageTarget` in `neighborPages.ts:167`, and use it at
   `pages.ts:210`, `follow.ts:146`, `holds.ts:565,813,909`.
5. **Replay surface**: skip `refusalBeforeRun`/`expertFormRefusal` (`runCommand.ts:278-305`),
   `isolationRefusal` (`when.ts:92`, `whenSpan.ts:215`, `moveEdits.ts:218`), the `fieldEditMode` check
   (`configureField.ts:665`) and the `showRevision` checks (`writeStep.ts:63`, `holds.ts:180`, `positionEdit.ts:220`). Quiet output
   (no toasts, no playhead snap at `positionEdit.ts:211`).
6. **Concrete `when`**: the originator turns `{context}` (and a missing `when` on the person surface) into a page id or a new
   `{range:{start,end,window_move}}`/`{home:true}` form (`when.ts:28-50,158-184`, `whenSpan.ts:156-190`).
7. **Rounding as params**: arrange `round_to_grid` takes `coordinateRounding` and `lockX`/`lockY` as params
   (`arrange.ts:106-145`).
8. **Field properties from the database**: replace `queryClient.fetchQuery(fieldPropertiesQueryOptions())` with
   `getFieldPropertiesInTransaction({ tx: ctx.db })` at `arrange.ts:32`, `paths.ts:120`, `placeShape.ts:673`, `editShape.ts:1468`.
9. **Basic locks from the database**: pass `lockedMarchersByPage(readBasicRows, boxes, readHeldMarks)` state into
   `withoutLockedMarchers` (positionEdit :161, placeShape :732, editShape :1540, ungroupShape :87, neighborPages
   :199, timelineMoveThemToo :357), as `holds.ts:808-825` already does.
10. **Localized names out of rows**: cue label count fallback (`cues.ts:178-187` and `cueLabel.ts:100`): store null or
    let the originator compute it. Pit names (`props.ts:767`, `props.ts:936`, `pitPreset.ts:479`): the originator resolves names into params.
11. **Locale-free comparisons** in write paths: `cueLabel.ts:29` → `localeCompare(b, "en")` or a code-unit compare.
12. **Tie-breakers**: `pitPreset.ts:224,227` add `|| a.home[1] - b.home[1] || a.id - b.id`.
13. **Revision check on every surface** (`positionEdit.ts:218-224`, `placeShape.ts:801`, `writeStep.ts:63`): re-plan when
    something committed between the read and the lock.
14. **Collab tests**: replay the same op log on two in-memory databases (one cold-built resolver, one incremental) and compare
    the authored-table checksum and `positionsAt` bit for bit.

### LARGE

1. **Command coverage.** 151 non-command `transactionWithHistory` sites (canvas drag, path pen, shape tool,
   timeline drags, cues, tempo UI, inspector, toast follow-ups). Either turn them into registry commands or switch
   replication to row after-images (`history_undo`-style triggers or the SQLite session extension). **Biggest risk.**
2. **Undo/redo in collab.** The local history stack can't be replayed. It needs inverse-op or after-image undo, and a
   per-person undo policy.
3. **Ordering, id allocation and planning outside transactions.** A total op order before ids escape, one serial apply queue
   that holds the lock across planning and writing, and rollback/replay of speculative local ops with id remapping.
4. **Cross-engine float determinism** (resolver and shape trigonometry). Gate sessions to one build and engine, or quantize
   written coordinates.
5. **Deterministic timestamps**, if they're ever needed in the checksum: a migration to drop the `CURRENT_TIMESTAMP` defaults and
   `$onUpdate`, with op time passed in.
