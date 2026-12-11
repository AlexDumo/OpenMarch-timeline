/* eslint-disable max-lines-per-function */
import { afterEach, beforeEach, expect } from "vitest";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import { getCues } from "@/db-functions/cues";
import { createItems } from "@/db-functions/items";
import { getCurrentUndoGroup, performUndo } from "@/db-functions/history";
import { resetHistorySteps } from "@/db-functions/historySteps";
import { showRevision } from "@/agents/showRevision";
import { agentResult } from "@/agents/agentResults";
import { runAgentCall } from "@/agents/runAgentCall";
import { allAgentTools } from "@/agents/agentTools";
import { showClosed, showOpened } from "@/agents/openShow";
import type { AgentCall } from "@/agents/protocol";
import { readShowTiming } from "@/timeline/showTiming";
import { pageFlags } from "@/timeline/timelinePlayhead";
import {
    deleteCuesCommand,
    editCueCommand,
    setEquipmentCommand,
    setFacingCommand,
    setVisibleCommand,
} from "../cues";
import { runCommand } from "../runCommand";
import { isValidResult } from "../result";
import type { CommandContext } from "../types";

/**
 * The cue tools as an agent calls them (fork #1600 plan, step "Cues"). The show is
 * `marchersAndPages`: Home and pages 1 to 6 of 8 counts each; page 2's box is beats 9 to 17, so
 * its count 1 is beat 10.
 */

afterEach(() => showClosed());

const agent = (
    db: DbConnection,
    command: Parameters<typeof runCommand>[0],
    params: unknown,
    dryRun = false,
) => runCommand(command, params, { surface: "agent", db, dryRun });

/** The pages by order (0 is Home), and each beat's id by its spec index */
async function showOf(db: DbConnection) {
    const { beats, pages } = await readShowTiming(db);
    const flags = pageFlags(pages);
    return {
        page: (n: number) => flags[n]!.page.id,
        beatAt: (index: number) => beats[index]!.id,
    };
}

/** Each cue as `[type, beat id, value, performers]` */
const cuesNow = async (db: DbConnection) =>
    (await getCues({ db })).map((c) => [
        c.type,
        c.beatId,
        c.value,
        c.marcherIds,
    ]);

async function addProp(db: DbConnection, kind: "prop" | "equipment") {
    const firstBeat = await db
        .select({ id: schema.beats.id })
        .from(schema.beats)
        .orderBy(schema.beats.position)
        .get();
    const [item] = await createItems({
        db,
        newItems: [
            {
                kind,
                home: [100, 100],
                beatId: firstBeat!.id,
                geometry: { outlineType: "rectangle", width: 2, depth: 1 },
            },
        ],
    });
    return item!.marcher_id;
}

describeDbTests("cue commands", (it) => {
    beforeEach(() => resetHistorySteps());

    it("set_equipment puts a cue on the count of the page an agent names, as one step", async ({
        db,
        marchersAndPages: _,
    }) => {
        const show = await showOf(db);
        const group = await getCurrentUndoGroup(db);
        const outcome = await agent(db, setEquipmentCommand, {
            performers: [8, 9],
            equipment: "rifle",
            at: { page: show.page(2), count: 1 },
        });
        expect(isValidResult(outcome.result)).toBe(true);
        const [cue] = await getCues({ db });
        expect(outcome.result).toMatchObject({
            ok: true,
            target: { page: show.page(2), beat: 10, count: 1 },
            changed: { cues: [cue!.id] },
        });
        expect(cue).toMatchObject({
            type: "equipment",
            beatId: show.beatAt(10),
            value: "builtin:equipment.rifle",
            length: null,
            marcherIds: [8, 9],
        });
        expect(await getCurrentUndoGroup(db)).toBe(group + 1);
        // The agent sees the cue's id with its prefix
        expect(
            agentResult(outcome.result, setEquipmentCommand.params),
        ).toMatchObject({ changed: { cues: [`cu_${cue!.id}`] } });
        await performUndo(db);
        expect(await getCues({ db })).toEqual([]);
    });

    it("setting again replaces what they had on that count; the same again changes nothing", async ({
        db,
        marchersAndPages: _,
    }) => {
        const show = await showOf(db);
        const at = { page: show.page(2), count: 1 };
        await agent(db, setEquipmentCommand, {
            performers: [8, 9],
            equipment: "rifle",
            at,
        });
        const [rifles] = await getCues({ db });
        const swapped = await agent(db, setEquipmentCommand, {
            performers: [8, 9],
            equipment: "sabre",
            at,
        });
        expect(swapped.result).toMatchObject({
            ok: true,
            changed: { removed_cues: [rifles!.id] },
        });
        expect(await cuesNow(db)).toEqual([
            ["equipment", show.beatAt(10), "builtin:equipment.sabre", [8, 9]],
        ]);
        const group = await getCurrentUndoGroup(db);
        const again = await agent(db, setEquipmentCommand, {
            performers: [8, 9],
            equipment: "sabre",
            at,
        });
        expect(again.result).toMatchObject({ ok: true, changed: { cues: [] } });
        expect(again.committed).toBe(false);
        expect(await getCurrentUndoGroup(db)).toBe(group);
    });

    it("a beat and a page's count name the same moment; Home is count 0 of the first page", async ({
        db,
        marchersAndPages: _,
    }) => {
        const show = await showOf(db);
        await agent(db, setVisibleCommand, {
            performers: [8],
            visible: false,
            at: { beat: 10 },
        });
        await agent(db, setVisibleCommand, {
            performers: [9],
            visible: false,
            at: { page: show.page(2), count: 1 },
        });
        // Joined: the same value on the same count is one cue
        expect(await cuesNow(db)).toEqual([
            ["visible", show.beatAt(10), "builtin:visible.off", [8, 9]],
        ]);
        const home = await agent(db, setFacingCommand, {
            performers: [8],
            facing: "back",
            at: { page: show.page(0), count: 0 },
        });
        expect(home.result).toMatchObject({
            ok: true,
            target: { page: show.page(0), beat: 0, count: 0 },
        });
        // Home sits on the first count, as the person's cue at the start does
        expect((await getCues({ db }))[1]).toMatchObject({
            beatId: show.beatAt(1),
        });
    });

    it("refuses a moment that isn't in the show, naming its part", async ({
        db,
        marchersAndPages: _,
    }) => {
        const show = await showOf(db);
        const group = await getCurrentUndoGroup(db);
        const asAgentSees = async (at: unknown) =>
            agentResult(
                (
                    await agent(db, setEquipmentCommand, {
                        performers: [8],
                        equipment: "flag",
                        at,
                    })
                ).result,
                setEquipmentCommand.params,
            );
        expect(
            await asAgentSees({ page: show.page(2), count: 9 }),
        ).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "at.count",
        });
        expect(
            await asAgentSees({ page: show.page(2), count: 0 }),
        ).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "at.count",
        });
        expect(
            await asAgentSees({ page: show.page(0), count: 1 }),
        ).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "at.count",
        });
        expect(await asAgentSees({ page: 9999, count: 1 })).toMatchObject({
            ok: false,
            code: "not_found",
            param: "at.page",
            ids: ["pg_9999"],
        });
        expect(await asAgentSees({ beat: 9999 })).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "at.beat",
        });
        expect(await getCurrentUndoGroup(db)).toBe(group);
    });

    it("Equipment reaches performers only; Facing and Visible reach props, not equipment items", async ({
        db,
        marchersAndPages: _,
    }) => {
        const show = await showOf(db);
        const prop = await addProp(db, "prop");
        const flag = await addProp(db, "equipment");
        const at = { page: show.page(1), count: 4 };
        expect(
            agentResult(
                (
                    await agent(db, setEquipmentCommand, {
                        performers: [8, prop],
                        equipment: "rifle",
                        at,
                    })
                ).result,
                setEquipmentCommand.params,
            ),
        ).toMatchObject({
            ok: false,
            code: "edit_refused",
            param: "performers",
            ids: [`m_${prop}`],
        });
        expect(
            (
                await agent(db, setFacingCommand, {
                    performers: [8, flag],
                    facing: "side2",
                    at,
                })
            ).result,
        ).toMatchObject({ ok: false, code: "edit_refused", ids: [flag] });
        expect(
            (
                await agent(db, setEquipmentCommand, {
                    performers: [8, 99999],
                    equipment: "rifle",
                    at,
                })
            ).result,
        ).toMatchObject({ ok: false, code: "not_found", ids: [99999] });
        // A prop's facing is its turn: an angle, turning over the 2 counts before
        const turned = await agent(db, setFacingCommand, {
            performers: [8, prop],
            facing: 45,
            at,
            turn_counts: 2,
        });
        expect(turned.result).toMatchObject({ ok: true });
        expect(
            (await getCues({ db })).find((c) => c.type === "facing"),
        ).toMatchObject({
            value: "builtin:facing.angle",
            settings: { degrees: 45 },
            transition: 3,
            marcherIds: [8, prop],
        });
    });

    it("edit_cue moves a cue, makes it momentary, and changes who and what", async ({
        db,
        marchersAndPages: _,
    }) => {
        const show = await showOf(db);
        await agent(db, setEquipmentCommand, {
            performers: [8, 9],
            equipment: "rifle",
            at: { page: show.page(2), count: 1 },
        });
        await agent(db, setEquipmentCommand, {
            performers: [10],
            equipment: "sabre",
            at: { page: show.page(3), count: 1 },
        });
        const [rifles, sabre] = await getCues({ db });
        const group = await getCurrentUndoGroup(db);
        const moved = await agent(db, editCueCommand, {
            cue: rifles!.id,
            at: { page: show.page(2), count: 5 },
            length: 8,
            add_performers: [11],
            remove_performers: [9],
        });
        expect(moved.result).toMatchObject({
            ok: true,
            target: { page: show.page(2), count: 5, beat: 14 },
            changed: { cues: [rifles!.id] },
        });
        expect(await getCurrentUndoGroup(db)).toBe(group + 1);
        expect((await getCues({ db }))[0]).toMatchObject({
            beatId: show.beatAt(14),
            length: 8,
            marcherIds: [8, 11],
        });
        // Moved onto the sabre's count as a sabre: the two merge, and the agent is told which went
        const merged = await agent(db, editCueCommand, {
            cue: rifles!.id,
            at: { page: show.page(3), count: 1 },
            length: null,
            equipment: "sabre",
        });
        expect(merged.result).toMatchObject({
            ok: true,
            changed: { cues: [rifles!.id], removed_cues: [sabre!.id] },
        });
        expect(await cuesNow(db)).toEqual([
            [
                "equipment",
                show.beatAt(18),
                "builtin:equipment.sabre",
                [8, 10, 11],
            ],
        ]);
    });

    it("edit_cue refuses fields that don't fit the cue's type, and leaving it empty", async ({
        db,
        marchersAndPages: _,
    }) => {
        const show = await showOf(db);
        await agent(db, setFacingCommand, {
            performers: [8],
            facing: "back",
            at: { page: show.page(2), count: 1 },
        });
        const [cue] = await getCues({ db });
        const group = await getCurrentUndoGroup(db);
        for (const [params, param] of [
            [{ length: 4 }, "length"],
            [{ equipment: "rifle" }, "equipment"],
            [{ visible: true }, "visible"],
            [{ remove_performers: [8] }, "remove_performers"],
        ] as const)
            expect(
                (
                    await agent(db, editCueCommand, {
                        cue: cue!.id,
                        ...params,
                    })
                ).result,
            ).toMatchObject({ ok: false, code: "invalid_params", param });
        expect(
            (await agent(db, editCueCommand, { cue: cue!.id })).result,
        ).toMatchObject({ ok: false, code: "invalid_params" });
        expect(
            agentResult(
                (await agent(db, editCueCommand, { cue: 9999, facing: 90 }))
                    .result,
                editCueCommand.params,
            ),
        ).toMatchObject({
            ok: false,
            code: "not_found",
            param: "cue",
            ids: ["cu_9999"],
        });
        // A Facing cue's own fields work
        expect(
            (
                await agent(db, editCueCommand, {
                    cue: cue!.id,
                    facing: "turn_left",
                    turn_counts: 3,
                })
            ).result,
        ).toMatchObject({ ok: true });
        expect(await getCurrentUndoGroup(db)).toBe(group + 1);
        expect((await getCues({ db }))[0]).toMatchObject({
            value: "builtin:facing.turnLeft",
            transition: 4,
        });
    });

    it("delete_cues deletes, refuses unknown ids, and a dry run writes nothing", async ({
        db,
        marchersAndPages: _,
    }) => {
        const show = await showOf(db);
        await agent(db, setVisibleCommand, {
            performers: [8, 9],
            visible: false,
            at: { page: show.page(4), count: 2 },
        });
        const [cue] = await getCues({ db });
        const group = await getCurrentUndoGroup(db);
        const dry = await agent(
            db,
            deleteCuesCommand,
            { cues: [cue!.id] },
            true,
        );
        expect(dry.result).toMatchObject({
            ok: true,
            dryRun: true,
            changed: { removed_cues: [cue!.id] },
        });
        expect(await getCues({ db })).toHaveLength(1);
        expect(
            agentResult(
                (await agent(db, deleteCuesCommand, { cues: [cue!.id, 9999] }))
                    .result,
                deleteCuesCommand.params,
            ),
        ).toMatchObject({
            ok: false,
            code: "not_found",
            param: "cues",
            ids: ["cu_9999"],
        });
        expect(await getCurrentUndoGroup(db)).toBe(group);
        expect(
            (await agent(db, deleteCuesCommand, { cues: [cue!.id] })).result,
        ).toMatchObject({ ok: true, changed: { removed_cues: [cue!.id] } });
        expect(await getCues({ db })).toEqual([]);
        await performUndo(db);
        expect(await getCues({ db })).toHaveLength(1);
    });

    it("an agent's cue isn't written when the show changed after its call arrived", async ({
        db,
        marchersAndPages: _,
    }) => {
        const show = await showOf(db);
        const ctx: CommandContext = {
            db,
            surface: "agent",
            dryRun: false,
            committed: () => false,
            // As if a step landed between the call and its write
            revisionAtStart: showRevision() - 1,
        };
        const result = await setEquipmentCommand.run(
            {
                performers: [8],
                equipment: "rifle",
                at: { page: show.page(2), count: 1 },
            },
            ctx,
        );
        expect(result).toMatchObject({ ok: false, code: "stale_revision" });
        expect(await getCues({ db })).toEqual([]);
    });

    it("over the agent boundary: set with prefixed ids, then list_cues reads the cue back", async ({
        db,
        marchersAndPages: _,
    }) => {
        const show = await showOf(db);
        const opened = showOpened("Show");
        const tools = new Map(
            allAgentTools().map((tool) => [tool.listing.name, tool]),
        );
        let calls = 0;
        const call = (tool: string, args: unknown): AgentCall => ({
            callId: `c${++calls}`,
            tool,
            args,
            client: "Test Agent",
        });
        const signal = new AbortController().signal;
        const set = await runAgentCall(
            call("set_facing", {
                show: opened.id,
                performers: ["m_8", "m_9"],
                facing: "side2",
                at: { page: `pg_${show.page(3)}`, count: 2 },
                turn_counts: 1,
            }),
            tools,
            signal,
        );
        expect(set.result).toMatchObject({
            ok: true,
            target: { page: `pg_${show.page(3)}`, count: 2 },
        });
        const id = (set.result as { changed: { cues: string[] } }).changed
            .cues[0]!;
        expect(id).toMatch(/^cu_\d+$/);
        const listed = await runAgentCall(
            call("list_cues", { type: "facing", performers: ["m_9"] }),
            tools,
            signal,
        );
        expect(listed.result).toMatchObject({
            ok: true,
            cues: [
                {
                    id,
                    type: "facing",
                    value: "side2",
                    lasting: true,
                    length: null,
                    turn_counts: 1,
                    at: {
                        beat: 19,
                        page_id: `pg_${show.page(3)}`,
                        count: 2,
                    },
                    performers: ["m_8", "m_9"],
                },
            ],
            equipment: { catalog: expect.arrayContaining(["rifle", "usual"]) },
        });
        // A bare number where a cue id belongs is refused
        expect(
            (
                await runAgentCall(
                    call("delete_cues", { show: opened.id, cues: [1] }),
                    tools,
                    signal,
                )
            ).result,
        ).toMatchObject({
            ok: false,
            code: "invalid_params",
            expected: "a cue id like cu_41",
        });
        const deleted = await runAgentCall(
            call("delete_cues", { show: opened.id, cues: [id] }),
            tools,
            signal,
        );
        expect(deleted.result).toMatchObject({
            ok: true,
            changed: { removed_cues: [id] },
        });
    });
});
