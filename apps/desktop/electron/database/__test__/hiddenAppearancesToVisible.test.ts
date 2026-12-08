// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import {
    hiddenAppearancesPending,
    moveHiddenAppearancesToVisible,
} from "../hiddenAppearancesToVisible";
import { readUserVersion, versionMarkPending } from "../fileVersion";

/**
 * The tables the move reads, cut down to the columns it uses. 13 beats; pages start on beats 1
 * (home), 2, 6 and 10, so their flags are the first count (beat 2), beats 6 and 10, and the last
 * beat (13).
 */
function file(version = 22): DatabaseSync {
    const db = new DatabaseSync(":memory:");
    db.exec(`
        CREATE TABLE beats (id INTEGER PRIMARY KEY, position INTEGER NOT NULL, duration REAL NOT NULL);
        CREATE TABLE pages (id INTEGER PRIMARY KEY, start_beat INTEGER NOT NULL);
        CREATE TABLE marchers (id INTEGER PRIMARY KEY, section TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'marcher');
        CREATE TABLE section_appearances (
            id INTEGER PRIMARY KEY, section TEXT NOT NULL, fill_color TEXT,
            visible INTEGER NOT NULL DEFAULT 1, label_visible INTEGER NOT NULL DEFAULT 1);
        CREATE TABLE tag_appearances (
            id INTEGER PRIMARY KEY, tag_id INTEGER NOT NULL, start_page_id INTEGER NOT NULL,
            priority INTEGER NOT NULL DEFAULT 0, visible INTEGER NOT NULL DEFAULT 1);
        CREATE TABLE marcher_tags (id INTEGER PRIMARY KEY, marcher_id INTEGER NOT NULL, tag_id INTEGER NOT NULL);
        CREATE TABLE cues (
            id INTEGER PRIMARY KEY, type TEXT NOT NULL, beat_id INTEGER NOT NULL, value TEXT NOT NULL,
            settings_json TEXT NOT NULL DEFAULT '{}', length INTEGER, transition INTEGER,
            label TEXT, notes TEXT);
        CREATE TABLE cue_marchers (id INTEGER PRIMARY KEY, cue_id INTEGER NOT NULL, marcher_id INTEGER NOT NULL);
    `);
    for (let i = 0; i < 13; i++)
        db.prepare(
            "INSERT INTO beats (id, position, duration) VALUES (?, ?, ?)",
        ).run(i + 1, i, i === 0 ? 0 : 0.5);
    for (const [id, start] of [
        [1, 1],
        [2, 2],
        [3, 6],
        [4, 10],
    ])
        db.prepare("INSERT INTO pages (id, start_beat) VALUES (?, ?)").run(
            id,
            start,
        );
    db.exec(`
        INSERT INTO marchers (id, section) VALUES (1, 'Trumpet'), (2, 'Trumpet'), (3, 'Snare');
        INSERT INTO marchers (id, section, type) VALUES (50, 'Trumpet', 'item');
    `);
    db.exec(`PRAGMA user_version = ${version}`);
    return db;
}

const visibleCues = (db: DatabaseSync) =>
    db
        .prepare(
            `SELECT c.beat_id AS beatId, c.value, group_concat(m.marcher_id) AS marchers
             FROM cues c JOIN cue_marchers m ON m.cue_id = c.id
             WHERE c.type = 'visible' GROUP BY c.id ORDER BY c.id`,
        )
        .all()
        .map((row) => ({ ...row }));

describe("moveHiddenAppearancesToVisible (fork #1245)", () => {
    let db: DatabaseSync;
    afterEach(() => db?.close());

    it("does nothing when no appearance hides", () => {
        db = file();
        db.exec(
            "INSERT INTO section_appearances (section, fill_color) VALUES ('Trumpet', 'red')",
        );
        expect(hiddenAppearancesPending(db)).toBe(false);
        expect(versionMarkPending(db)).toBe(false);
        moveHiddenAppearancesToVisible(db);
        expect(visibleCues(db)).toEqual([]);
        expect(readUserVersion(db)).toBe(22);
    });

    it("turns a hidden section into Visible off from the first count, keeping its colors", () => {
        db = file();
        db.exec(
            "INSERT INTO section_appearances (section, fill_color, visible) VALUES ('Trumpet', 'red', 0)",
        );
        expect(hiddenAppearancesPending(db)).toBe(true);
        expect(versionMarkPending(db)).toBe(true);
        moveHiddenAppearancesToVisible(db);
        // Props (type item) had no eye
        expect(visibleCues(db)).toEqual([
            { beatId: 2, value: "builtin:visible.off", marchers: "1,2" },
        ]);
        expect(
            db
                .prepare("SELECT fill_color, visible FROM section_appearances")
                .all(),
        ).toEqual([{ fill_color: "red", visible: 1 }]);
        expect(readUserVersion(db)).toBe(24);
        expect(hiddenAppearancesPending(db)).toBe(false);
        expect(versionMarkPending(db)).toBe(false);
    });

    it("hides a tag's marchers from its page's flag and brings them back at the next one", () => {
        db = file();
        db.exec(`
            INSERT INTO marcher_tags (marcher_id, tag_id) VALUES (1, 7), (3, 7);
            INSERT INTO tag_appearances (tag_id, start_page_id, visible) VALUES (7, 2, 0), (7, 3, 1);
        `);
        moveHiddenAppearancesToVisible(db);
        expect(visibleCues(db)).toEqual([
            { beatId: 6, value: "builtin:visible.off", marchers: "1,3" },
            { beatId: 10, value: "builtin:visible.on", marchers: "1,3" },
        ]);
        expect(
            db.prepare("SELECT visible FROM tag_appearances ORDER BY id").all(),
        ).toEqual([{ visible: 1 }, { visible: 1 }]);
    });

    it("shows an appearance that hid nobody, and keeps the file's version", () => {
        db = file();
        // No one is in the Flute section
        db.exec(
            "INSERT INTO section_appearances (section, visible) VALUES ('Flute', 0)",
        );
        moveHiddenAppearancesToVisible(db);
        expect(visibleCues(db)).toEqual([]);
        expect(
            db.prepare("SELECT visible FROM section_appearances").all(),
        ).toEqual([{ visible: 1 }]);
        expect(readUserVersion(db)).toBe(22);
        expect(hiddenAppearancesPending(db)).toBe(false);
    });

    it("empties the undo history when a step in it edits an appearance", () => {
        db = file();
        db.exec(`
            CREATE TABLE history_undo (sequence INTEGER PRIMARY KEY, history_group INTEGER NOT NULL, sql TEXT NOT NULL);
            CREATE TABLE history_redo (sequence INTEGER PRIMARY KEY, history_group INTEGER NOT NULL, sql TEXT NOT NULL);
            CREATE TABLE history_stats (id INTEGER PRIMARY KEY, cur_undo_group INTEGER NOT NULL, cur_redo_group INTEGER NOT NULL, group_limit INTEGER NOT NULL);
            INSERT INTO history_stats VALUES (1, 3, 1, 500);
            INSERT INTO history_undo (history_group, sql) VALUES
                (1, 'UPDATE "marchers" SET "section"=''Trumpet'' WHERE rowid=1'),
                (2, 'UPDATE "section_appearances" SET "visible"=0 WHERE rowid=1');
            INSERT INTO section_appearances (section, visible) VALUES ('Trumpet', 0);
        `);
        moveHiddenAppearancesToVisible(db);
        // Undoing the old step would hide the section again, with no eye to show it
        expect(
            db.prepare("SELECT count(*) AS n FROM history_undo").get(),
        ).toEqual({ n: 0 });
        expect(
            db
                .prepare(
                    "SELECT cur_undo_group, cur_redo_group FROM history_stats",
                )
                .get(),
        ).toEqual({ cur_undo_group: 1, cur_redo_group: 1 });
    });

    it("keeps an undo history that never edits an appearance", () => {
        db = file();
        db.exec(`
            CREATE TABLE history_undo (sequence INTEGER PRIMARY KEY, history_group INTEGER NOT NULL, sql TEXT NOT NULL);
            CREATE TABLE history_redo (sequence INTEGER PRIMARY KEY, history_group INTEGER NOT NULL, sql TEXT NOT NULL);
            CREATE TABLE history_stats (id INTEGER PRIMARY KEY, cur_undo_group INTEGER NOT NULL, cur_redo_group INTEGER NOT NULL, group_limit INTEGER NOT NULL);
            INSERT INTO history_stats VALUES (1, 2, 1, 500);
            INSERT INTO history_undo (history_group, sql) VALUES
                (1, 'UPDATE "marchers" SET "section"=''Trumpet'' WHERE rowid=1');
            INSERT INTO section_appearances (section, visible) VALUES ('Trumpet', 0);
        `);
        moveHiddenAppearancesToVisible(db);
        expect(
            db.prepare("SELECT count(*) AS n FROM history_undo").get(),
        ).toEqual({ n: 1 });
    });

    it("never lowers a newer version", () => {
        db = file(24);
        db.exec(
            "INSERT INTO section_appearances (section, visible) VALUES ('Snare', 0)",
        );
        moveHiddenAppearancesToVisible(db);
        expect(readUserVersion(db)).toBe(24);
        expect(visibleCues(db)).toEqual([
            { beatId: 2, value: "builtin:visible.off", marchers: "3" },
        ]);
    });

    it("leaves a file without the cue tables alone", () => {
        db = new DatabaseSync(":memory:");
        db.exec(
            "CREATE TABLE section_appearances (id INTEGER PRIMARY KEY, section TEXT, visible INTEGER)",
        );
        expect(hiddenAppearancesPending(db)).toBe(false);
    });
});
