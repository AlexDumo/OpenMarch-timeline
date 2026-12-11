import { beforeEach, expect } from "vitest";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import { getCurrentUndoGroup, performUndo } from "@/db-functions/history";
import { resetHistorySteps } from "@/db-functions/historySteps";
import { meterScope, planMeter, writeMeter } from "@/tempo/meterWrites";
import { parseMeter } from "@/tempo/meters";
import { readTempo } from "../setTempo";
import { setTimeSignatureCommand } from "../setTimeSignature";
import { runCommand } from "../runCommand";
import { isValidResult } from "../result";

/**
 * Set the time signature as agents call it (council plan 2026-12-11): the show is
 * `marchersAndPages`, Home and pages 1 to 6 of 8 counts each.
 */

const agent = (db: DbConnection, params: unknown, dryRun = false) =>
    runCommand(setTimeSignatureCommand, params, {
        surface: "agent",
        db,
        dryRun,
    });

/** The stored measures and count lengths, as the write leaves them */
const stored = async (db: DbConnection) =>
    JSON.stringify({
        measures: await db
            .select({
                start: schema.measures.start_beat,
                meter: schema.measures.meter,
                grouping: schema.measures.grouping,
            })
            .from(schema.measures)
            .orderBy(schema.measures.start_beat),
        beats: await db
            .select({ duration: schema.beats.duration })
            .from(schema.beats)
            .orderBy(schema.beats.position),
    });

/** Each measure's number, first count and time signature, as Edit music reads them */
const measuresNow = async (db: DbConnection) =>
    (await readTempo(db)).data.measures
        .filter((m) => m.id !== null)
        .map((m) => ({
            number: m.number,
            start: m.start,
            counts: m.counts,
            meter: m.meter ?? null,
        }));

describeDbTests("set_time_signature", (it) => {
    beforeEach(() => resetHistorySteps());

    it("sets a time signature from a measure on as one undo step, and again changes nothing", async ({
        db,
        marchersAndPages: _,
    }) => {
        const before = await stored(db);
        const group = await getCurrentUndoGroup(db);
        const outcome = await agent(db, {
            measure: 2,
            time_signature: "3/4",
        });
        expect(isValidResult(outcome.result)).toBe(true);
        expect(outcome.result).toMatchObject({
            ok: true,
            summary: "Set 3/4 from measure 2.",
        });
        expect(outcome.committed).toBe(true);
        expect(await getCurrentUndoGroup(db)).toBe(group + 1);
        const measures = await measuresNow(db);
        const second = measures.find((m) => m.number === 2)!;
        expect(second).toMatchObject({ counts: 3, meter: "3/4" });
        // The measures after it are 3/4 too, until the end
        expect(
            measures
                .filter((m) => m.number > 2)
                .slice(0, -1)
                .every((m) => m.counts === 3),
        ).toBe(true);

        const again = await agent(db, { measure: 2, time_signature: "3/4" });
        expect(again.result).toMatchObject({
            ok: true,
            summary: "Nothing changed: it was already that way.",
        });
        expect(again.committed).toBe(false);
        expect(await getCurrentUndoGroup(db)).toBe(group + 1);

        await performUndo(db);
        expect(await stored(db)).toBe(before);
    });

    it("writes what Edit music's time signature menu writes", async ({
        db,
        marchersAndPages: _,
    }) => {
        const before = await stored(db);
        expect(
            (
                await agent(db, {
                    measure: 3,
                    time_signature: "7/8",
                    grouping: "3+2+2",
                    only_this_measure: true,
                })
            ).result,
        ).toMatchObject({
            ok: true,
            summary:
                "Set measure 3 to 7/8 (3+2+2). The measures after it moved 1 count earlier.",
        });
        const byCommand = await stored(db);
        await performUndo(db);
        expect(await stored(db)).toBe(before);

        // The person's path: TempoBand's setMeter
        const { data } = await readTempo(db);
        const start = data.measures.find((m) => m.number === 3)!.start;
        const scope = meterScope({
            measures: data.measures,
            storedCount: data.storedCount,
            timelineCount: data.durations.length,
            start,
        });
        const plan = planMeter({
            durations: data.durations,
            holds: data.holds,
            measures: scope.measures,
            beatCount: scope.beatCount,
            start,
            meter: parseMeter("7/8 3+2+2")!,
            only: true,
        });
        await writeMeter({
            plan,
            before: data.durations,
            storeThrough: scope.storeThrough,
        });
        expect(await stored(db)).toBe(byCommand);
    });

    it("a dry run says what it would do and writes nothing", async ({
        db,
        marchersAndPages: _,
    }) => {
        const before = await stored(db);
        const group = await getCurrentUndoGroup(db);
        const outcome = await agent(
            db,
            { measure: 1, time_signature: "6/8" },
            true,
        );
        expect(outcome.result).toMatchObject({
            ok: true,
            dryRun: true,
            summary: "Would set 6/8 from measure 1.",
        });
        expect(await getCurrentUndoGroup(db)).toBe(group);
        expect(await stored(db)).toBe(before);
    });

    it("refuses a measure the show doesn't have and a grouping that doesn't add up, naming them", async ({
        db,
        marchersAndPages: _,
    }) => {
        const before = await stored(db);
        expect(
            (await agent(db, { measure: 999, time_signature: "3/4" })).result,
        ).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "measure",
            expected: expect.stringMatching(/^a measure number, 1 to \d+$/),
        });
        expect(
            (
                await agent(db, {
                    measure: 1,
                    time_signature: "7/8",
                    grouping: "3+3",
                })
            ).result,
        ).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "grouping",
        });
        expect(
            (await agent(db, { measure: 1, time_signature: "5/16" })).result,
        ).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "time_signature",
        });
        expect(await stored(db)).toBe(before);
    });
});
