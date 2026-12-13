-- Which moves a page made, and no stored shapes (ADR 0012 §8.2 and §8.8; fork #1458 and #505),
-- in one migration so the file format changes once.
--
-- - `timeline_page_moves` (new): one row per timeline that is a page's own move, naming the page
--   that made it. Every path that makes a page's move writes it, so nothing guesses from ranges.
--   A file from before this has no rows: the open labels it once (`labelPageMovesOnOpen`, a move
--   is a page's own if either old guess picks it) and works out every layer from the rule. A
--   v0.1.7 show is labelled by its conversion. The file version stays 26 (`fileVersion.ts`):
--   nothing at 26 had shipped, so this ships in the same version as shapes at a count (0032).
-- - `timeline_stacking_notice` (new): the marchers whose playback that open changed, until the
--   app has named them in its notice. Bookkeeping: no history, no change log.
-- - `timeline_shapes` and `timeline_transitions.dest_shape_id` go, with the CHECKs and index that
--   named them. Nothing a user can click made these rows, but the developer console's sample
--   loader did, so a tester's file may hold some. They are converted, not dropped: before this
--   migration runs, `convertStoredShapesToSpots` (`storedShapesToSpots.ts`) gives every slot of a
--   transition into a stored shape the spot the shape gave it, as a plain end spot in
--   `timeline_slot_destinations`, and clears `dest_shape_id`. SQL can't sample a circle, so that
--   step is code; the migration runner calls it on every path that runs this migration.
--   A follow-the-leader move into a shape had no trail route (I-T5 let the shape be its path);
--   with the shape gone it can't follow anything, so it becomes a `direct` move to the same spots
--   (reported on the PR as an open question).
--   SQLite can't drop a column that a foreign key, an index or a CHECK names, so
--   `timeline_transitions` is rebuilt (drizzle-kit's rebuild, checked by hand). Every other column
--   is copied, ids included, so every rowid is kept. I-T5′ now needs a trail route, and the
--   retired `route` style's CHECK no longer names the column.
-- - `timeline_assignments.rank_start_beat` and `rank_end_beat` (new, nullable): the counts a
--   part of a cut move ranks over when they aren't its own (ADR 0012 §8.2: a cut never changes
--   who plays). Null on every existing row, so nothing ranks differently until a cut sets them;
--   the count rewrite moves them with the row's own edges (§8.1).
-- - Undo and redo are cleared on every file. A stored step that updates or deletes a transition
--   names `dest_shape_id` and would fail to replay; and steps saved before this don't know which
--   moves are a page's or the worked-out layers, so replaying one could put back a layer the rule
--   wouldn't give or leave a label naming a timeline that is gone.
--
-- Its two new tables are made `IF NOT EXISTS`, and its rank columns are skipped where they
-- exist: a v0.1.7 file gets them before its conversion writes labels and rows
-- (`CONVERTER_SCHEMA_MIGRATION_TAGS`), then the whole migration with the other timeline
-- migrations, after 0024 and 0027, whose rebuilds still copy `dest_shape_id`.
-- Crash-safe: the runner applies this migration, the stored-shape conversion before it and the
-- labelling after it in one transaction with its journal row, so a file is either wholly before
-- it or wholly after it, and the journal row (not a table's presence) says whether the labelling
-- ran. The rebuild's work table is dropped first anyway, in case an older build left one.
-- Foreign keys are off for the whole run (a converting file defers them instead), so dropping
-- the old table deletes no assignment, destination or lane; the old table's history triggers go with it, and the renderer recreates them on open
-- (`createAllUndoTriggers`); the invariant and change-log triggers and views are rebuilt after
-- every migration run.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
DELETE FROM `history_undo`;--> statement-breakpoint
DELETE FROM `history_redo`;--> statement-breakpoint
UPDATE `history_stats` SET `cur_undo_group` = 1, `cur_redo_group` = 1;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `timeline_page_moves` (
	`timeline_id` integer PRIMARY KEY NOT NULL,
	`page_id` integer,
	FOREIGN KEY (`timeline_id`) REFERENCES `timelines`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`page_id`) REFERENCES `pages`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "timeline_page_moves_timeline_id_type_check" CHECK(typeof(timeline_id) = 'integer'),
	CONSTRAINT "timeline_page_moves_page_id_type_check" CHECK(page_id IS NULL OR typeof(page_id) = 'integer')
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `timeline_page_moves_page` ON `timeline_page_moves` (`page_id`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `timeline_stacking_notice` (
	`marcher_id` integer PRIMARY KEY NOT NULL,
	FOREIGN KEY (`marcher_id`) REFERENCES `marchers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
DROP TABLE IF EXISTS `__new_timeline_transitions`;--> statement-breakpoint
CREATE TABLE `__new_timeline_transitions` (
	`id` integer PRIMARY KEY NOT NULL,
	`timeline_id` integer NOT NULL,
	`path_style` text DEFAULT 'direct' NOT NULL,
	`path_params` text,
	`route_id` integer,
	`order_mode` text DEFAULT 'inherit' NOT NULL,
	`slot_count` integer NOT NULL,
	`start_beat` integer NOT NULL,
	`end_beat` integer NOT NULL,
	FOREIGN KEY (`timeline_id`) REFERENCES `timelines`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`route_id`) REFERENCES `timeline_routes`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "timeline_transitions_timeline_id_type_check" CHECK(typeof(timeline_id) = 'integer'),
	CONSTRAINT "timeline_transitions_path_style_check" CHECK(path_style IN ('direct', 'arc', 'follow_the_leader', 'route')),
	CONSTRAINT "timeline_transitions_path_params_check" CHECK(path_params IS NULL OR json_valid(path_params)),
	CONSTRAINT "timeline_transitions_order_mode_check" CHECK(order_mode IN ('inherit', 'slot')),
	CONSTRAINT "timeline_transitions_slot_count_type_check" CHECK(typeof(slot_count) = 'integer'),
	CONSTRAINT "timeline_transitions_slot_count_check" CHECK(slot_count BETWEEN 1 AND 10000),
	CONSTRAINT "timeline_transitions_start_beat_type_check" CHECK(typeof(start_beat) = 'integer'),
	CONSTRAINT "timeline_transitions_end_beat_type_check" CHECK(typeof(end_beat) = 'integer'),
	CONSTRAINT "timeline_transitions_start_beat_check" CHECK(start_beat BETWEEN 0 AND 2147483647),
	CONSTRAINT "timeline_transitions_end_beat_check" CHECK(end_beat BETWEEN 0 AND 2147483647),
	CONSTRAINT "timeline_transitions_range_check" CHECK(end_beat > start_beat),
	CONSTRAINT "timeline_transitions_ftl_route_check" CHECK(route_id IS NOT NULL OR path_style <> 'follow_the_leader'),
	CONSTRAINT "timeline_transitions_arc_bulge_check" CHECK(path_style <> 'arc' OR (coalesce(json_type(path_params, '$.bulge'), '') IN ('integer', 'real') AND abs(json_extract(path_params, '$.bulge')) <= 0.5)),
	CONSTRAINT "timeline_transitions_route_id_type_check" CHECK(route_id IS NULL OR typeof(route_id) = 'integer'),
	CONSTRAINT "timeline_transitions_route_check" CHECK(path_style <> 'route' OR (route_id IS NOT NULL AND slot_count = 1))
);
--> statement-breakpoint
INSERT INTO `__new_timeline_transitions`("id", "timeline_id", "path_style", "path_params", "route_id", "order_mode", "slot_count", "start_beat", "end_beat") SELECT "id", "timeline_id", "path_style", "path_params", "route_id", "order_mode", "slot_count", "start_beat", "end_beat" FROM `timeline_transitions`;--> statement-breakpoint
DROP TABLE `timeline_transitions`;--> statement-breakpoint
ALTER TABLE `__new_timeline_transitions` RENAME TO `timeline_transitions`;--> statement-breakpoint
DROP TABLE IF EXISTS `timeline_shapes`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `timeline_idx_tr_route` ON `timeline_transitions` (`route_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `timeline_idx_tr_timeline` ON `timeline_transitions` (`timeline_id`);--> statement-breakpoint
ALTER TABLE `timeline_assignments` ADD `rank_start_beat` integer;--> statement-breakpoint
ALTER TABLE `timeline_assignments` ADD `rank_end_beat` integer;
