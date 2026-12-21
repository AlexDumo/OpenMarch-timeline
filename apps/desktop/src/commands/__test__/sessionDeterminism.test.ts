import { afterEach, describe, expect, it as plainIt } from "vitest";
import { eq } from "drizzle-orm";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import { issueContextToken } from "@/agents/contextToken";
import { freshPointId, withPointIdSalt } from "@/db-functions/timelineRoutes";
import { reseatPlayers } from "@/db-functions/pitPreset";
import { queryClient } from "@/global/queryClient";
import { fieldPropertiesQueryOptions } from "@/hooks/queries/useFieldProperties";
import { useEditorModeStore } from "@/stores/EditorModeStore";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { useUiSettingsStore } from "@/stores/UiSettingsStore";
import { readShowTiming } from "@/timeline/showTiming";
import { useIsolationPlanStore } from "@/timeline/timelineIsolationPlan";
import { pageFlags } from "@/timeline/timelinePlayhead";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import { arrangePerformersCommand, movePerformersCommand } from "../arrange";
import { setHoldCommand } from "../holds";
import { isBasicFor } from "../mode";
import { addPitEquipmentCommand } from "../props";
import { agentToolOf, COMMANDS } from "../registry";
import { paramsForSession } from "../sessionParams";
import { basicLocksFor, fieldPropertiesFor } from "../sessionReads";
import { swapMarchersCommand } from "../swapMarchers";
import type { AnyCommand, CommandContext } from "../types";
import { resolveWhen } from "../when";

/**
 * Registry commands on the `session` surface (ADR 0026 §5.1, §13): what a command reads besides
 * its parameters and the show comes from the entry (the sender's mode, its written-out `when`,
 * its settings), never from the receiving window. The show is `marchersAndPages`: Home and pages 1
 * to 6 of 8 counts each; page 2's box is beats 9 to 17.
 */

const initialUiSettings = useUiSettingsStore.getState().uiSettings;

afterEach(() => {
    useUiSettingsStore.setState({ uiSettings: initialUiSettings });
    stopTimelineResolver();
    useTimelineSelectionStore.getState().reset();
    useIsolationPlanStore.getState().set(null);
    useEditorModeStore.setState({ mode: "expert" });
});

const session = (db: DbConnection, basic = false): CommandContext => ({
    db,
    surface: "session",
    basic,
    dryRun: false,
    committed: () => false,
});

const positionAt = (marcherId: number, beat: number) =>
    useTimelineResolverStore.getState().resolver!.positionAt(marcherId, beat);

const pageStarting = async (db: DbConnection, start: number) =>
    pageFlags((await readShowTiming(db)).pages).find(
        (f) => f.range?.start === start,
    )!.page.id;

describe("session surface, without a show", () => {
    plainIt("reads Basic from the entry, never this window's mode", () => {
        useEditorModeStore.setState({ mode: "basic" });
        expect(isBasicFor({ surface: "session", basic: false })).toBe(false);
        expect(isBasicFor({ surface: "session" })).toBe(false);
        useEditorModeStore.setState({ mode: "expert" });
        expect(isBasicFor({ surface: "session", basic: true })).toBe(true);
        // The other surfaces keep reading the window's mode
        expect(isBasicFor({ surface: "person", basic: true })).toBe(false);
    });

    plainIt(
        "a new point id is the same on two copies of the same route, in one session entry",
        async () => {
            const taken = new Set(["abcd1234", "zz99zz99"]);
            const inEntry = <T>(fn: () => T) =>
                withPointIdSalt("entry-1", async () => fn());
            const a = await inEntry(() =>
                freshPointId(new Set(taken), "2:10,20"),
            );
            const b = await inEntry(() =>
                freshPointId(new Set([...taken].reverse()), "2:10,20"),
            );
            expect(a).toBe(b);
            expect(a).toMatch(/^[a-z0-9]{8}$/);
            expect(taken.has(a)).toBe(false);
            // Another point, the same one among other points, or another entry: another id
            expect(
                await inEntry(() => freshPointId(taken, "3:10,20")),
            ).not.toBe(a);
            expect(
                await inEntry(() =>
                    freshPointId(new Set(["abcd1234"]), "2:10,20"),
                ),
            ).not.toBe(a);
            expect(
                await withPointIdSalt("entry-2", async () =>
                    freshPointId(taken, "2:10,20"),
                ),
            ).not.toBe(a);
            // It never returns a taken id
            expect(
                await inEntry(() =>
                    freshPointId(new Set([a, ...taken]), "2:10,20"),
                ),
            ).not.toBe(a);
        },
    );

    plainIt(
        "outside a session entry a new point id is random, so a redrawn point never gets its old id back",
        () => {
            const taken = new Set(["abcd1234"]);
            const ids = new Set(
                Array.from({ length: 20 }, () =>
                    freshPointId(taken, "2:10,20"),
                ),
            );
            expect(ids.size).toBe(20);
        },
    );

    plainIt(
        "pit players side by side are seated the same whatever order the show lists them",
        () => {
            const player = (id: number, y: number) => ({
                id,
                section: "Marimba",
                home: [100, y] as [number, number],
                hasMoves: false,
            });
            const spots = [
                { section: "Marimba", home: [200, 5] as [number, number] },
                { section: "Marimba", home: [200, 0] as [number, number] },
            ];
            const old = [
                { section: "Marimba", home: [100, 0] as [number, number] },
                { section: "Marimba", home: [100, 5] as [number, number] },
            ];
            const one = reseatPlayers(
                [player(1, 0), player(2, 5)],
                old,
                spots,
                1,
            );
            const two = reseatPlayers(
                [player(2, 5), player(1, 0)],
                old,
                spots,
                1,
            );
            expect(two.moves).toEqual(one.moves);
            expect(one.moves).toEqual([
                { id: 1, home: [200, 0] },
                { id: 2, home: [200, 5] },
            ]);
        },
    );

    plainIt(
        "agents' tools never list the session-only forms and parameters",
        () => {
            for (const command of COMMANDS) {
                const tool = agentToolOf(command);
                if (!tool) continue;
                const text = JSON.stringify(tool.inputSchema);
                expect(text, command.id).not.toContain("sessionOnly");
                expect(text, command.id).not.toContain('"selection"');
                expect(text, command.id).not.toContain('"rounding"');
                expect(text, command.id).not.toContain('"base_names"');
            }
            // The page and context forms are still there
            const swap = JSON.stringify(
                agentToolOf(swapMarchersCommand)!.inputSchema,
            );
            expect(swap).toContain('"page"');
            expect(swap).toContain('"context"');
        },
    );
});

describeDbTests("session surface", (it) => {
    it("takes a written-out selection, refuses a context token, and never reads this window's isolation", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const when = { selection: { start: 9, end: 17 } } as const;
        // Isolation on this window: the person's and agent's edits wait, a session entry doesn't
        useIsolationPlanStore.getState().set({
            timelineId: 1,
            members: new Set([8]),
            plan: useTimelineResolverStore.getState().resolver!,
        });
        expect(await resolveWhen(when, db, "agent")).toMatchObject({
            refusal: { code: "invalid_params" },
        });
        expect(await resolveWhen({ page: 2 }, db, "person")).toHaveProperty(
            "refusal",
        );
        expect(await resolveWhen(when, db, "session")).toMatchObject({
            state: { selection: { kind: "range", start: 9, end: 17 } },
        });
        expect(
            await resolveWhen({ context: "cx_unknown" }, db, "session"),
        ).toMatchObject({ refusal: { code: "invalid_params" } });
    });

    it("moves the same on a client with a move isolated as on one without", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const [x, y] = positionAt(8, 17);
        // An isolated plan that would put marcher 8 somewhere else entirely
        const elsewhere = {
            ...useTimelineResolverStore.getState().resolver!,
            positionAt: () => [0, 0] as [number, number],
        };
        useIsolationPlanStore.getState().set({
            timelineId: 1,
            members: new Set([8]),
            plan: elsewhere as never,
        });
        const result = await movePerformersCommand.run(
            {
                performers: [8],
                toward: "front",
                steps: 4,
                when: { selection: { start: 9, end: 17 } },
            },
            session(db),
        );
        expect(result).toMatchObject({ ok: true });
        await timelineResolverSettled();
        const field = await queryClient.fetchQuery(
            fieldPropertiesQueryOptions(),
        );
        expect(positionAt(8, 17)[0]).toBeCloseTo(x);
        expect(positionAt(8, 17)[1]).toBeCloseTo(y + 4 * field.pixelsPerStep);
    });

    it("a position edit on the session surface names where it acts", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        useTimelineSelectionStore.getState().selectRange(9, 17);
        expect(
            await movePerformersCommand.run(
                { performers: [8], toward: "front", steps: 1 },
                session(db),
            ),
        ).toMatchObject({ ok: false, code: "invalid_params", param: "when" });
    });

    it("set_hold over counts follows the sender's mode, not this window's", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        const when = { page: page2, counts: { from: 5, to: 8 } };
        // This window is in Expert; the sender was in Basic: refused on every client
        useEditorModeStore.setState({ mode: "expert" });
        expect(
            await setHoldCommand.run(
                { performers: [1], when },
                session(db, true),
            ),
        ).toMatchObject({ ok: false, code: "expert_only" });
        // This window is in Basic; the sender was in Expert: held on every client
        useEditorModeStore.setState({ mode: "basic" });
        expect(
            await setHoldCommand.run(
                { performers: [1], when },
                session(db, false),
            ),
        ).toMatchObject({ ok: true, changed: { marchers: [1] } });
    });

    it("reads the field and Basic's locks from the database", async ({
        db,
        marchersAndPages: _,
    }) => {
        const cached = await queryClient.fetchQuery(
            fieldPropertiesQueryOptions(),
        );
        // Another client's Configure field reached the database; this window's cache is stale
        const row = await db
            .select()
            .from(schema.field_properties)
            .where(eq(schema.field_properties.id, 1))
            .get();
        const json = JSON.parse(row!.json_data);
        await db
            .update(schema.field_properties)
            .set({ json_data: JSON.stringify({ ...json, name: "Changed" }) })
            .where(eq(schema.field_properties.id, 1));
        expect((await fieldPropertiesFor(session(db))).name).toBe("Changed");
        expect((await fieldPropertiesFor({ db, surface: "person" })).name).toBe(
            cached.name,
        );

        // Basic's locks: none in Expert, the database's in Basic, the store's elsewhere
        expect(await basicLocksFor({ db, surface: "person" })).toBeUndefined();
        expect((await basicLocksFor(session(db, false)))!.locked.size).toBe(0);
        const locks = (await basicLocksFor(session(db, true)))!;
        expect(locks.boxes.length).toBeGreaterThan(0);
    });

    it("Round to grid takes the sender's rounding, never this window's settings", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        // This window locks both axes: a run that read it would round nothing
        useUiSettingsStore.setState({
            uiSettings: { ...initialUiSettings, lockX: true, lockY: true },
        });
        expect(
            await arrangePerformersCommand.run(
                { performers: [8], op: "round_to_grid", when: { page: page2 } },
                session(db),
            ),
        ).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "rounding",
        });
        const field = await queryClient.fetchQuery(
            fieldPropertiesQueryOptions(),
        );
        // Off the grid by a third of a step
        await movePerformersCommand.run(
            {
                performers: [8],
                toward: "side_2",
                steps: 1 / 3,
                when: { page: page2 },
            },
            session(db),
        );
        await timelineResolverSettled();
        const [offX] = positionAt(8, 17);
        const result = await arrangePerformersCommand.run(
            {
                performers: [8],
                op: "round_to_grid",
                when: { page: page2 },
                rounding: {
                    x_steps: 1,
                    y_steps: 0,
                    x_to_lines: false,
                    y_to_lines: false,
                    lock_x: false,
                    lock_y: true,
                },
            },
            session(db),
        );
        expect(result).toMatchObject({ ok: true });
        await timelineResolverSettled();
        // Rounded onto a whole step side to side, though this window locks X
        expect(positionAt(8, 17)[0]).not.toBeCloseTo(offX);
        expect(Math.abs(positionAt(8, 17)[0] - offX)).toBeLessThan(
            field.pixelsPerStep,
        );
    });

    it("the sender writes what the entry needs into its parameters", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        useTimelineSelectionStore.getState().selectRange(9, 17);
        // A key's Swap: `when` from the sender's timeline
        expect(
            await paramsForSession(swapMarchersCommand as AnyCommand, {
                marchers: [8, 9],
            }),
        ).toMatchObject({
            params: { when: { selection: { start: 9, end: 17 } } },
        });
        // An agent's context token: the time selection it froze
        const token = issueContextToken({
            marcherIds: [],
            time: { kind: "range", start: 9, end: 17 },
            isolatedMoveId: null,
            windowMoveId: null,
        });
        expect(
            await paramsForSession(movePerformersCommand as AnyCommand, {
                performers: [8],
                toward: "front",
                steps: 1,
                when: { context: token },
            }),
        ).toMatchObject({
            params: {
                when: { selection: { start: 9, end: 17 }, window_move: null },
            },
        });
        // Round to grid: the sender's settings
        useUiSettingsStore.setState({
            uiSettings: { ...initialUiSettings, lockY: true },
        });
        expect(
            await paramsForSession(arrangePerformersCommand as AnyCommand, {
                performers: [8],
                op: "round_to_grid",
                when: { page: 2 },
            }),
        ).toMatchObject({ params: { rounding: { lock_y: true } } });
        // New pit equipment: the families' names in the sender's language
        const pit = await paramsForSession(
            addPitEquipmentCommand as AnyCommand,
            {
                equipment: [],
            },
        );
        expect(pit).toMatchObject({
            params: { base_names: { marimba: expect.any(String) } },
        });
        // An edit inside an isolated move can't be shared
        useIsolationPlanStore.getState().set({
            timelineId: 1,
            members: new Set(),
            plan: useTimelineResolverStore.getState().resolver!,
        });
        expect(
            await paramsForSession(swapMarchersCommand as AnyCommand, {
                marchers: [8, 9],
            }),
        ).toMatchObject({ refusal: { code: "edit_refused" } });
    });
});
