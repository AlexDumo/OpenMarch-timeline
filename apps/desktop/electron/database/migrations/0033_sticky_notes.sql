-- Sticky notes on the field (ADR 0029). Additive: an older build ignores the table, but would leave
-- notes on the wrong pages as it edits them, so the file version rises with the first note.
CREATE TABLE IF NOT EXISTS `sticky_notes` (
	`id` integer PRIMARY KEY NOT NULL,
	`x` real NOT NULL,
	`y` real NOT NULL,
	`width` real NOT NULL,
	`height` real NOT NULL,
	`text` text NOT NULL,
	`text_size` text DEFAULT 'medium' NOT NULL,
	`color` text DEFAULT 'yellow' NOT NULL,
	`beat_id` integer,
	`first_page_id` integer,
	`last_page_id` integer,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`updated_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`beat_id`) REFERENCES `beats`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`first_page_id`) REFERENCES `pages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`last_page_id`) REFERENCES `pages`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "sticky_notes_when_check" CHECK((first_page_id IS NULL) = (last_page_id IS NULL) AND (beat_id IS NULL OR first_page_id IS NULL)),
	CONSTRAINT "sticky_notes_size_check" CHECK(width > 0 AND height > 0)
);
