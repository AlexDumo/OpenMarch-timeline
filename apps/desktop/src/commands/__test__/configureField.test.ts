import { expect } from "vitest";
import { describeDbTests, type DbConnection } from "@/test/base";
import { getFieldPropertiesInTransaction } from "@/db-functions/fieldEdits";
import { getCurrentUndoGroup, performUndo } from "@/db-functions/history";
import FieldPropertiesTemplates from "@/global/classes/FieldProperties.templates";
import { configureFieldCommand } from "../configureField";
import { runCommand } from "../runCommand";
import { isValidResult } from "../result";

/**
 * Configure the field run headless, as an agent would call it (fork #1503): explicit parameters,
 * a result, no React.
 */

const configure = (db: DbConnection, params: unknown, dryRun = false) =>
    runCommand(configureFieldCommand, params, {
        surface: "agent",
        db,
        dryRun,
    });

const fieldJson = async (db: DbConnection) =>
    JSON.stringify(await getFieldPropertiesInTransaction({ tx: db }));

const COLLEGE = "COLLEGE_FOOTBALL_FIELD_WITH_END_ZONES";
const collegeName = FieldPropertiesTemplates[COLLEGE].name;

describeDbTests("configureField command", (it) => {
    it("bases the field on a template as one undo step, and again changes nothing", async ({
        db,
    }) => {
        const before = await fieldJson(db);
        const group = await getCurrentUndoGroup(db);

        const outcome = await configure(db, {
            template: COLLEGE,
            keep: "none",
        });
        expect(outcome.result).toMatchObject({
            ok: true,
            summary: `The field now uses the ${collegeName} template.`,
        });
        expect(isValidResult(outcome.result)).toBe(true);
        expect(outcome.committed).toBe(true);
        expect(await getCurrentUndoGroup(db)).toBe(group + 1);
        const field = await getFieldPropertiesInTransaction({ tx: db });
        expect(field.name).toBe(collegeName);

        // Idempotent: the same call again writes nothing and makes no step
        const again = await configure(db, { template: COLLEGE, keep: "none" });
        expect(again.result).toMatchObject({
            ok: true,
            summary: "Nothing changed: it was already that way.",
        });
        expect(again.committed).toBe(false);
        expect(await getCurrentUndoGroup(db)).toBe(group + 1);

        await performUndo(db);
        expect(await fieldJson(db)).toBe(before);
    });

    it("a dry run says what it would do and writes nothing", async ({ db }) => {
        const before = await fieldJson(db);
        const group = await getCurrentUndoGroup(db);
        const outcome = await configure(db, { template: COLLEGE }, true);
        expect(outcome.result).toMatchObject({
            ok: true,
            dryRun: true,
            summary: `The field would use the ${collegeName} template.`,
        });
        expect(isValidResult(outcome.result)).toBe(true);
        expect(outcome.committed).toBe(false);
        expect(await getCurrentUndoGroup(db)).toBe(group);
        expect(await fieldJson(db)).toBe(before);
    });

    it("refuses bad parameters, naming them, and writes nothing", async ({
        db,
    }) => {
        const before = await fieldJson(db);
        for (const [params, param] of [
            [{ template: "MOON_FIELD" }, "template"],
            [{}, "template"],
            [{ template: COLLEGE, keep: "colors" }, "keep"],
            [{ template: COLLEGE, size: 3 }, "size"],
        ] as const) {
            const { result } = await configure(db, params);
            expect(result).toMatchObject({
                ok: false,
                code: "invalid_params",
                param,
            });
            expect(isValidResult(result)).toBe(true);
        }
        expect(await fieldJson(db)).toBe(before);
    });
});
