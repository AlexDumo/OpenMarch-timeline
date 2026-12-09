/**
 * TEMPORARY (see ../host.ts). The embed shows no performer's name, year or
 * notes. Nothing it draws reads them today (the scene, the video boards and
 * the embed's controls show drill numbers, the show's name and its credits
 * at most; the 3D View's overlay, which names a followed performer, isn't
 * part of the embed), but the file it opens may still hold them: Community's
 * share page sends the publisher's own file, before upload strips them, for
 * the thumbnail picker. So they're blanked in the open copy (in memory)
 * before anything draws, with the undo history that could hold them too.
 */

/** Blanks the performers' details; the undo tables may be missing. */
export function forgetPerformerDetails(run: (sql: string) => void): void {
    // Fails the open if it fails: better no view than names in a thumbnail
    run(
        "UPDATE marchers SET name = NULL, year = NULL, notes = NULL WHERE name IS NOT NULL OR year IS NOT NULL OR notes IS NOT NULL",
    );
    for (const table of ["history_undo", "history_redo"]) {
        try {
            run(`DELETE FROM ${table}`);
        } catch {
            // No such table in this file
        }
    }
}
