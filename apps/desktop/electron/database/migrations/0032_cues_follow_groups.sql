-- A cue can follow a tag or a section (ADR 0015, amendment 2026-12-08; fork #1621), and tags get
-- one order. Dated after 0031_camera_lane.
ALTER TABLE `cues` ADD `tag_id` integer REFERENCES tags(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE `cues` ADD `section` text;--> statement-breakpoint
ALTER TABLE `tags` ADD `sort_order` integer;
