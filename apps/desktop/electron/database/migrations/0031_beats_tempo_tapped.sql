-- Tap along (fork #1557): a count tapped along to the music is flagged, so the tempo lane shows its
-- tempo as approximate ("≈ 112"). Display only (ADR 0007): the count's duration is still the
-- timing, and a build without this column plays the show the same. Every existing count is typed
-- (0). The history triggers name their columns and are rebuilt on open.
ALTER TABLE `beats` ADD `tempo_tapped` integer DEFAULT 0 NOT NULL;