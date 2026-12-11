import { beforeEach, expect } from "vitest";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import { getCurrentUndoGroup, performUndo } from "@/db-functions/history";
import { resetHistorySteps } from "@/db-functions/historySteps";
import {
    createItems,
    getItemGeometry,
    getItems,
    setItemGeometry,
    updateItems,
} from "@/db-functions/items";
import { agentResult } from "@/agents/agentResults";
import { readShowTiming } from "@/timeline/showTiming";
import { pageFlags } from "@/timeline/timelinePlayhead";
import { editPropsCommand } from "../editProps";
import { runCommand } from "../runCommand";
import { isValidResult } from "../result";

/**
 * Edit props as agents call it (council plan 2026-12-11). The show is `marchersAndPages`: Home and
 * pages 1 to 6 of 8 counts; page 2's box is beats 9 to 17, so its count 1 is beat 10.
 */

const agent = (db: DbConnection, params: unknown, dryRun = false) =>
    runCommand(editPropsCommand, params, { surface: "agent", db, dryRun });

async function addItem(db: DbConnection, kind: "prop" | "equipment") {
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
                ...(kind === "prop" ? { surfaceType: "floor" as const } : {}),
                home: [100, 100],
                beatId: firstBeat!.id,
                geometry: { outlineType: "rectangle", width: 2, depth: 1 },
            },
        ],
    });
    return item!;
}

/** Everything the Inspector shows of the items, in the show file */
const itemsNow = async (db: DbConnection) =>
    JSON.stringify({
        items: (await getItems({ db })).map((i) => ({
            name: i.marcher.name,
            color: i.color,
            surface: i.surface_type,
            locked: i.locked,
        })),
        geometry: (await getItemGeometry({ db })).map((g) => ({
            item: g.item_id,
            beat: g.beat_id,
            width: g.width,
            depth: g.depth,
            height: g.height,
            transition: g.transition_length,
            rollsOut: g.rolls_out,
            edge: g.leading_edge,
        })),
    });

describeDbTests("edit_props", (it) => {
    beforeEach(() => resetHistorySteps());

    it("changes a prop's name, color, surface and lock as one undo step, and again changes nothing", async ({
        db,
        marchersAndPages: _,
    }) => {
        const prop = await addItem(db, "prop");
        const before = await itemsNow(db);
        const group = await getCurrentUndoGroup(db);
        const params = {
            props: [prop.marcher_id],
            name: "  Stage left riser ",
            color: "#ff8000",
            surface: "platform",
            locked: true,
        };
        const outcome = await agent(db, params);
        expect(isValidResult(outcome.result)).toBe(true);
        expect(outcome.result).toMatchObject({
            ok: true,
            summary: "Changed 1 prop.",
            changed: { props: [prop.marcher_id] },
        });
        expect(
            agentResult(outcome.result, editPropsCommand.params),
        ).toMatchObject({ changed: { props: [`m_${prop.marcher_id}`] } });
        expect(await getCurrentUndoGroup(db)).toBe(group + 1);
        const [item] = await getItems({ db });
        expect(item).toMatchObject({
            color: "rgba(255, 128, 0, 1)",
            surface_type: "platform",
            locked: true,
            marcher: { name: "Stage left riser" },
        });

        const again = await agent(db, params);
        expect(again.result).toMatchObject({
            ok: true,
            summary: "Nothing changed: it was already that way.",
        });
        expect(await getCurrentUndoGroup(db)).toBe(group + 1);

        await performUndo(db);
        expect(await itemsNow(db)).toBe(before);
    });

    it("writes what the Inspector writes", async ({
        db,
        marchersAndPages: _,
    }) => {
        const prop = await addItem(db, "prop");
        const before = await itemsNow(db);
        const { beats, pages } = await readShowTiming(db);
        const page2 = pageFlags(pages)[2]!.page.id;
        expect(
            (
                await agent(db, {
                    props: [prop.marcher_id],
                    color: "rgba(0, 0, 255, 0.5)",
                    outline: {
                        at: { page: page2, count: 1 },
                        width_m: 4,
                        transition_counts: 2,
                        rolls_out_from: "front",
                    },
                })
            ).result,
        ).toMatchObject({
            ok: true,
            target: { page: page2, count: 1, beat: 10 },
        });
        const byCommand = await itemsNow(db);
        await performUndo(db);
        expect(await itemsNow(db)).toBe(before);

        // The person's path: ItemEditor's color picker, then its Outline fields with the playhead
        // on beat 10
        await updateItems({
            db,
            modifiedItems: [{ itemId: prop.id, color: "rgba(0, 0, 255, 0.5)" }],
        });
        await setItemGeometry({
            db,
            itemId: prop.id,
            beatId: beats[10]!.id,
            geometry: {
                outlineType: "rectangle",
                customOutline: null,
                width: 4,
                depth: 1,
                height: 0,
                rotation: 0,
                transitionLength: 2,
                rollsOutFrom: "front",
            },
        });
        expect(await itemsNow(db)).toBe(byCommand);
    });

    it("refuses performers, equipment colors and a roll-out off the floor, writing nothing", async ({
        db,
        marchersAndPages: _,
    }) => {
        const equipment = await addItem(db, "equipment");
        const prop = await addItem(db, "prop");
        const before = await itemsNow(db);
        expect(
            (await agent(db, { props: [1], locked: true })).result,
        ).toMatchObject({ ok: false, code: "not_found", ids: [1] });
        expect(
            (
                await agent(db, {
                    props: [equipment.marcher_id],
                    color: "#000000",
                })
            ).result,
        ).toMatchObject({
            ok: false,
            code: "edit_refused",
            ids: [equipment.marcher_id],
        });
        expect(
            (
                await agent(db, {
                    props: [prop.marcher_id],
                    surface: "obstacle",
                    outline: { at: { beat: 0 }, rolls_out_from: "back" },
                })
            ).result,
        ).toMatchObject({
            ok: false,
            code: "edit_refused",
            ids: [prop.marcher_id],
        });
        expect(
            (await agent(db, { props: [prop.marcher_id], color: "red" }))
                .result,
        ).toMatchObject({ ok: false, code: "invalid_params", param: "color" });
        expect(await itemsNow(db)).toBe(before);
        // Equipment's name and lock are the Inspector's too
        expect(
            (
                await agent(db, {
                    props: [equipment.marcher_id],
                    name: "Marimba",
                    locked: false,
                })
            ).result,
        ).toMatchObject({
            ok: true,
            changed: { props: [equipment.marcher_id] },
        });
    });
});
