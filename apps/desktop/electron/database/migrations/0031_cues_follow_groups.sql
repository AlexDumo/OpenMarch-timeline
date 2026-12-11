-- A cue can follow a tag or a section (ADR 0015, amendment 2026-12-08), and tags get one order.
-- Dated before shape-count/host's 0031 (1796580850646), so files that take this one still take
-- that one when it merges; whichever merges second renumbers its file, never its date.
ALTER TABLE `cues` ADD `tag_id` integer REFERENCES tags(id) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE `cues` ADD `section` text;--> statement-breakpoint
ALTER TABLE `tags` ADD `sort_order` integer;
