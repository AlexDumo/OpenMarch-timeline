/**
 * Visible replaces the appearance eye (fork #1245, owner 2026-12-06). Files saved before that hid
 * marchers with a section style's or tag appearance's `visible` = 0, which this build no longer
 * offers. Opening such a file moves them into Visible cues, written as the file opens like the
 * prop-turn move (`propTurnsToFacing.ts`):
 *
 * - `planVisibleFromAppearances` reads who was hidden on which counts as the field did, and plans
 *   one Visible cue per count and value: off where they were hidden, on where they came back. A
 *   section hidden all show becomes Visible off from the first count.
 * - Every appearance is then shown (`visible` = 1), so nothing hides a marcher twice. Its colors,
 *   shape and drill-number switch stay.
 * - The file is written as {@link VISIBLE_USER_VERSION}: a build that doesn't know Visible cues
 *   would draw those marchers.
 *
 * Run with the history triggers dropped, so the move is no undo step. The open backs the file up
 * first (`versionMarkPending`).
 */
import type { DatabaseSync } from "node:sqlite";
import { planVisibleFromAppearances } from "@/services/appearance/hiddenAppearances";
import { VISIBLE_USER_VERSION } from "./fileVersion";

const VISIBLE_OFF = "builtin:visible.off";
const VISIBLE_ON = "builtin:visible.on";

/** Whether `table` exists in the file. */
const hasTable = (db: DatabaseSync, table: string): boolean =>
    db
        .prepare(
            "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?",
        )
        .get(table) !== undefined;

const TABLES = [
    "section_appearances",
    "tag_appearances",
    "marcher_tags",
    "marchers",
    "pages",
    "beats",
    "cues",
    "cue_marchers",
];

/** Whether the file has a section style or tag appearance that hides its marchers. */
export function hiddenAppearancesPending(db: DatabaseSync): boolean {
    for (const table of TABLES) if (!hasTable(db, table)) return false;
    return (
        db
            .prepare(
                `SELECT 1 FROM section_appearances WHERE visible = 0
                 UNION ALL SELECT 1 FROM tag_appearances WHERE visible = 0 LIMIT 1`,
            )
            .get() !== undefined
    );
}

/**
 * Moves every hidden appearance into Visible cues (see the file comment) and writes the file as
 * {@link VISIBLE_USER_VERSION}. Nothing when no appearance hides. One transaction.
 */
export function moveHiddenAppearancesToVisible(db: DatabaseSync): void {
    if (!hiddenAppearancesPending(db)) return;
    const beats = db
        .prepare("SELECT id FROM beats ORDER BY position")
        .all() as unknown as { id: number }[];
    const indexOfBeat = new Map(beats.map((b, i) => [b.id, i]));
    const pages = (
        db.prepare("SELECT id, start_beat FROM pages").all() as unknown as {
            id: number;
            start_beat: number;
        }[]
    )
        .flatMap((p) => {
            const startIndex = indexOfBeat.get(p.start_beat);
            return startIndex === undefined ? [] : [{ id: p.id, startIndex }];
        })
        .sort((a, b) => a.startIndex - b.startIndex);
    const marchers = db
        .prepare(
            "SELECT id, section FROM marchers WHERE type <> 'item' ORDER BY id",
        )
        .all() as unknown as { id: number; section: string }[];
    const sections = (
        db
            .prepare(
                "SELECT section, visible FROM section_appearances ORDER BY id",
            )
            .all() as unknown as { section: string; visible: number }[]
    ).map((s) => ({ section: s.section, visible: s.visible !== 0 }));
    const tagAppearances = (
        db
            .prepare(
                "SELECT id, tag_id, start_page_id, priority, visible FROM tag_appearances",
            )
            .all() as unknown as {
            id: number;
            tag_id: number;
            start_page_id: number;
            priority: number;
            visible: number;
        }[]
    ).map((a) => ({ ...a, visible: a.visible !== 0 }));
    const marcherIdsByTagId = new Map<number, number[]>();
    for (const row of db
        .prepare("SELECT tag_id, marcher_id FROM marcher_tags")
        .all() as unknown as { tag_id: number; marcher_id: number }[]) {
        const list = marcherIdsByTagId.get(row.tag_id) ?? [];
        list.push(row.marcher_id);
        marcherIdsByTagId.set(row.tag_id, list);
    }
    const lastPageCounts = hasTable(db, "utility")
        ? ((
              db
                  .prepare("SELECT last_page_counts FROM utility LIMIT 1")
                  .get() as { last_page_counts: number } | undefined
          )?.last_page_counts ?? 8)
        : 8;
    const cues = planVisibleFromAppearances({
        beatCount: beats.length,
        pages,
        lastPageCounts,
        marchers,
        sections,
        marcherIdsByTagId,
        tagAppearances,
    });

    const insertCue = db.prepare(
        `INSERT INTO cues (type, beat_id, value, settings_json, length, transition)
         VALUES ('visible', ?, ?, '{}', NULL, NULL)`,
    );
    const insertMarcher = db.prepare(
        "INSERT INTO cue_marchers (cue_id, marcher_id) VALUES (?, ?)",
    );
    db.exec("BEGIN IMMEDIATE");
    try {
        for (const cue of cues) {
            const row: { lastInsertRowid: number | bigint } = insertCue.run(
                beats[cue.beatIndex]!.id,
                cue.hidden ? VISIBLE_OFF : VISIBLE_ON,
            );
            for (const id of cue.marcherIds)
                insertMarcher.run(Number(row.lastInsertRowid), id);
        }
        db.exec("UPDATE section_appearances SET visible = 1 WHERE visible = 0");
        db.exec("UPDATE tag_appearances SET visible = 1 WHERE visible = 0");
        const version = (
            db.prepare("PRAGMA user_version").get() as { user_version: number }
        ).user_version;
        if (version < VISIBLE_USER_VERSION)
            db.exec(`PRAGMA user_version = ${VISIBLE_USER_VERSION}`);
        db.exec("COMMIT");
    } catch (error) {
        db.exec("ROLLBACK");
        throw error;
    }
}
