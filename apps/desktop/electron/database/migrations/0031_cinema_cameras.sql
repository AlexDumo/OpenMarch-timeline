-- Stage cameras, camera sequences and shots (ADR 0021, fork #1518). Additive: an older build
-- ignores the tables. The file version rises only when a file first stores a shot (D-10).
CREATE TABLE IF NOT EXISTS `cinema_cameras` (
	`id` integer PRIMARY KEY NOT NULL,
	`venue` text NOT NULL,
	`name` text NOT NULL,
	`sort` real DEFAULT 0 NOT NULL,
	`rig_json` text NOT NULL,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`updated_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	CONSTRAINT "cinema_cameras_rig_json_check" CHECK(json_valid(rig_json) AND json_type(rig_json) = 'object')
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `cinema_cameras_venue_idx` ON `cinema_cameras` (`venue`,`sort`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `cinema_sequences` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`sort` real DEFAULT 0 NOT NULL,
	`notes` text,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`updated_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `cinema_shots` (
	`id` integer PRIMARY KEY NOT NULL,
	`sequence_id` integer NOT NULL,
	`beat_id` integer NOT NULL,
	`camera_id` integer,
	`transition` text DEFAULT 'cut' NOT NULL,
	`transition_counts` integer,
	`shot_json` text NOT NULL,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`updated_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`sequence_id`) REFERENCES `cinema_sequences`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`beat_id`) REFERENCES `beats`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`camera_id`) REFERENCES `cinema_cameras`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "cinema_shots_shot_json_check" CHECK(json_valid(shot_json) AND json_type(shot_json) = 'object'),
	CONSTRAINT "cinema_shots_transition_counts_check" CHECK(transition_counts IS NULL OR (typeof(transition_counts) = 'integer' AND transition_counts >= 1))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `cinema_shots_beat_id_idx` ON `cinema_shots` (`beat_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `cinema_shots_camera_id_idx` ON `cinema_shots` (`camera_id`);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cinema_shots_sequence_beat_unique` ON `cinema_shots` (`sequence_id`,`beat_id`);