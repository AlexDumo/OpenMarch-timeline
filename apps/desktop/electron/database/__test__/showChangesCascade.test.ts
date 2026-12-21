import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { applyShowChanges, startShowCapture } from "../showChanges";

/**
 * A sender that moves a child to another parent and then deletes the old parent (deleting a count
 * carries its cues to the next count; deleting a page moves its tag appearances) must not lose
 * the child on the receiver through ON DELETE CASCADE (council 3 review).
 */
function show(): DatabaseSync {
    const db = new DatabaseSync(":memory:");
    db.exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE history_stats (id INTEGER PRIMARY KEY, cur_undo_group INTEGER);
        INSERT INTO history_stats VALUES (1, 0);
        CREATE TABLE history_undo (seq INTEGER PRIMARY KEY, history_group INTEGER);
        CREATE TABLE beats (id INTEGER PRIMARY KEY);
        CREATE TABLE cues (
            id INTEGER PRIMARY KEY,
            beat_id INTEGER NOT NULL REFERENCES beats(id) ON DELETE CASCADE
        );
        INSERT INTO beats (id) VALUES (95), (96);
        INSERT INTO cues (id, beat_id) VALUES (1, 96);
    `);
    return db;
}

describe("applyShowChanges and cascades", () => {
    it("keeps a child the sender moved before deleting its parent", () => {
        const sender = show();
        const receiver = show();
        const capture = startShowCapture(sender);
        sender.exec("BEGIN");
        sender.exec("UPDATE cues SET beat_id = 95 WHERE beat_id = 96");
        sender.exec("DELETE FROM beats WHERE id = 96");
        sender.exec("COMMIT");
        const changes = capture.end();
        expect(changes).not.toBeNull();

        applyShowChanges(receiver, changes!);

        const rows = (db: DatabaseSync) =>
            db.prepare("SELECT id, beat_id FROM cues ORDER BY id").all();
        expect(rows(receiver)).toEqual(rows(sender));
        expect(rows(receiver)).toEqual([{ id: 1, beat_id: 95 }]);
        // Foreign keys are back on afterwards
        expect(receiver.prepare("PRAGMA foreign_keys").get()).toEqual({
            foreign_keys: 1,
        });
    });
});
