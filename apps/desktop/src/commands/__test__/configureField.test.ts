import { expect } from "vitest";
import { describeDbTests, type DbConnection } from "@/test/base";
import {
    applyFieldEdits,
    getFieldPropertiesInTransaction,
} from "@/db-functions/fieldEdits";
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

    it("changes the field's settings and lines as one undo step, as the Field panel's edits do", async ({
        db,
    }) => {
        await configure(db, { template: COLLEGE, keep: "none" });
        const before = await fieldJson(db);
        const group = await getCurrentUndoGroup(db);
        const field = await getFieldPropertiesInTransaction({ tx: db });
        // The back sideline, as agents place y lines: steps from the front toward the back
        const back = Math.min(
            ...field.yCheckpoints.map((c) => c.stepsFromCenterFront),
        );
        const params = {
            settings: { step_size_inches: 30, use_hashes: false },
            lines: [
                {
                    op: "remove",
                    lines: [{ axis: "x", steps: 80 }],
                    mirror: true,
                },
                {
                    op: "update",
                    lines: [{ axis: "y", steps: -back }],
                    name: "Back line",
                },
            ],
        };
        const outcome = await configure(db, params);
        expect(outcome.result).toMatchObject({
            ok: true,
            summary: "Changed the field, and its size.",
            warnings: expect.arrayContaining([
                expect.objectContaining({ code: "field_resized" }),
            ]),
        });
        expect(isValidResult(outcome.result)).toBe(true);
        expect(await getCurrentUndoGroup(db)).toBe(group + 1);
        const byCommand = await fieldJson(db);
        const after = await getFieldPropertiesInTransaction({ tx: db });
        expect(after.stepSizeInches).toBe(30);
        expect(after.useHashes).toBe(false);
        expect(
            after.xCheckpoints.some(
                (c) => Math.abs(Math.abs(c.stepsFromCenterFront) - 80) < 0.01,
            ),
        ).toBe(false);
        expect(
            after.yCheckpoints.find((c) => c.stepsFromCenterFront === back)!
                .name,
        ).toBe("Back line");

        // Again: nothing changes, so no step
        const again = await configure(db, {
            settings: params.settings,
        });
        expect(again.committed).toBe(false);

        await performUndo(db);
        expect(await fieldJson(db)).toBe(before);

        // The person's path: the panel's field edits, by line id
        const id = (axis: "x" | "y", steps: number) =>
            (axis === "x" ? field.xCheckpoints : field.yCheckpoints).find(
                (c) => Math.abs(c.stepsFromCenterFront - steps) < 0.01,
            )!.id;
        await applyFieldEdits({
            db,
            edits: [
                {
                    edit: "setFieldSettings",
                    args: { patch: { stepSizeInches: 30, useHashes: false } },
                },
                {
                    edit: "removeCheckpoints",
                    args: {
                        ids: [{ axis: "x", id: id("x", 80) }],
                        mirror: true,
                    },
                },
                {
                    edit: "updateCheckpoints",
                    args: {
                        ids: [{ axis: "y", id: id("y", back) }],
                        patch: { name: "Back line" },
                    },
                },
            ],
        });
        expect(await fieldJson(db)).toBe(byCommand);
    });

    it("refuses a line that isn't there, saying where the lines are, and writes nothing", async ({
        db,
    }) => {
        const before = await fieldJson(db);
        const { result } = await configure(db, {
            lines: [
                { op: "add", axis: "x", steps: 3 },
                { op: "remove", lines: [{ axis: "x", steps: 2 }] },
            ],
        });
        expect(result).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "lines.1.lines.0.steps",
            // The line the edit before added counts
            expected: expect.stringContaining(", 3,"),
        });
        expect(await fieldJson(db)).toBe(before);
    });
});
