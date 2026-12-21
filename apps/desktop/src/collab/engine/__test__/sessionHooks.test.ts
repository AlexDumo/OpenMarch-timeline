/* eslint-disable max-lines-per-function */
import { afterEach, expect, vi } from "vitest";
import { count } from "drizzle-orm";
import { z } from "zod";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import {
    amendLatestUndoEntry,
    blockEverySessionWrite,
    flattenUndoGroupsAbove,
    getLatestUndoEntryToken,
    isSessionActive,
    NotInSessionError,
    performHistoryAction,
    performUndo,
    readHistoryTops,
    runHistoryIfTop,
    setSessionWriteGate,
    transactionWithHistory,
} from "@/db-functions/history";
import {
    runCommand,
    runSessionCommand,
    setCommandSessionRouter,
    succeed,
    TwoStepsError,
    type CommandSessionRouter,
} from "@/commands/runCommand";
import type { CommandContext, CommandDefinition } from "@/commands/types";
import { isBasicFor } from "@/commands/mode";
import { useEditorModeStore } from "@/stores/EditorModeStore";
import { SessionLock } from "../lock";

/** The hooks a collaborative session puts in the command and history paths (ADR 0026 §5.1, §6, §9) */

afterEach(() => {
    setSessionWriteGate(null);
    setCommandSessionRouter(null);
    useEditorModeStore.setState({ mode: "expert" });
});

const tagCount = async (db: DbConnection) =>
    (await db.select({ n: count() }).from(schema.tags).get())!.n;

const addTag = (db: DbConnection, name: string, funcName = "addTag") =>
    transactionWithHistory(db, funcName, async (tx) => {
        await tx.insert(schema.tags).values({ name }).run();
        return name;
    });

const params = z.object({ name: z.string() }).strict();
type Params = z.infer<typeof params>;
const tagCommand = (
    more: Partial<CommandDefinition<Params>> = {},
    run?: (p: Params, ctx: CommandContext) => Promise<void>,
): CommandDefinition<Params> => ({
    id: "testTag",
    params,
    writes: true,
    run: async (p, ctx) => {
        if (run) await run(p, ctx);
        else await addTag(ctx.db, p.name);
        return succeed("Done.");
    },
    ...more,
});

describeDbTests("collaborative session hooks", (it) => {
    it("with no session, nothing is gated", async ({ db }) => {
        expect(isSessionActive()).toBe(false);
        await addTag(db, "a");
        expect(await tagCount(db)).toBe(1);
    });

    it("the gate blocks a write that bypasses commands, by its name, writing nothing", async ({
        db,
    }) => {
        const policy = vi.fn(blockEverySessionWrite);
        setSessionWriteGate({
            policy,
            submitReplace: () => Promise.reject(new Error("not called")),
        });
        expect(isSessionActive()).toBe(true);
        const error = await addTag(db, "a", "dragMarchers").catch(
            (e: unknown) => e,
        );
        expect(error).toBeInstanceOf(NotInSessionError);
        expect((error as NotInSessionError).funcName).toBe("dragMarchers");
        expect(policy).toHaveBeenCalledWith("dragMarchers");
        expect(await tagCount(db)).toBe(0);
    });

    it("a replaced write runs inside the engine's submitReplace, under its lock", async ({
        db,
    }) => {
        const lock = new SessionLock();
        const heldDuringWrite: boolean[] = [];
        setSessionWriteGate({
            policy: () => "replace",
            submitReplace: (write) =>
                lock.run(async () => {
                    await write();
                    heldDuringWrite.push(lock.held);
                    return { kind: "sent" as const };
                }),
        });
        expect(await addTag(db, "a")).toBe("a");
        expect(heldDuringWrite).toEqual([true]);
        expect(await tagCount(db)).toBe(1);

        setSessionWriteGate({
            policy: () => "replace",
            submitReplace: () =>
                Promise.resolve({ kind: "blocked", reason: "pending" }),
        });
        const error = await addTag(db, "b").catch((e: unknown) => e);
        expect(error).toMatchObject({
            name: "NotInSessionError",
            reason: "pending",
        });
        expect(await tagCount(db)).toBe(1);
    });

    it("a session command's own write passes the gate; it skips the mode checks and runs in the sender's mode", async ({
        db,
    }) => {
        setSessionWriteGate({
            policy: blockEverySessionWrite,
            submitReplace: () => Promise.reject(new Error("not called")),
        });
        useEditorModeStore.setState({ mode: "basic" });
        const seen: boolean[] = [];
        const command = tagCommand({ expertOnly: true }, async (p, ctx) => {
            seen.push(isBasicFor(ctx));
            await addTag(ctx.db, p.name);
        });
        const outcome = await runCommand(
            command,
            { name: "x" },
            {
                surface: "session",
                db,
                basic: false,
            },
        );
        expect(outcome.committed).toBe(true);
        expect(seen).toEqual([false]);
        // On the person's surface, Basic refuses it as before
        setSessionWriteGate(null);
        const refused = await runCommand(
            command,
            { name: "y" },
            { surface: "person", db },
        );
        expect(refused.result).toMatchObject({
            ok: false,
            code: "expert_only",
        });
    });

    it("runSessionCommand: applied with its group, noop for a refusal, failed for two transactions or a throw", async ({
        db,
    }) => {
        const commands = new Map<string, CommandDefinition<never>>([
            [
                "one",
                tagCommand({
                    id: "one",
                }) as unknown as CommandDefinition<never>,
            ],
            [
                "two",
                tagCommand({ id: "two" }, async (p, ctx) => {
                    await addTag(ctx.db, p.name);
                    await addTag(ctx.db, `${p.name}2`);
                }) as unknown as CommandDefinition<never>,
            ],
            [
                "throws",
                tagCommand({ id: "throws" }, () =>
                    Promise.reject(new Error("bug")),
                ) as unknown as CommandDefinition<never>,
            ],
        ]);
        const run = (id: string, p: unknown) =>
            runSessionCommand(
                {
                    id,
                    params: p,
                    context: { basic: false, idSalt: expect.any(String) },
                },
                {
                    db,
                    lookup: (x) => commands.get(x),
                    undoTop: async () => (await readHistoryTops(db)).undo,
                },
            );
        const applied = await run("one", { name: "a" });
        expect(applied).toMatchObject({ kind: "applied" });
        expect((applied as { group: number }).group).toBe(
            (await readHistoryTops(db)).undo,
        );
        expect(await run("one", { nope: 1 })).toMatchObject({
            kind: "noop",
            reason: "invalid_params",
        });
        const two = await run("two", { name: "b" });
        expect(two.kind).toBe("failed");
        expect((two as { error: unknown }).error).toBeInstanceOf(TwoStepsError);
        expect((await run("throws", { name: "c" })).kind).toBe("failed");
        expect((await run("unknown", {})).kind).toBe("failed");
    });

    it("the router takes the person's writing commands, parsed, with their mode; never a dry run or a session entry", async ({
        db,
    }) => {
        const router = vi.fn<CommandSessionRouter>(() =>
            Promise.resolve({ result: succeed("Sent."), committed: true }),
        );
        setCommandSessionRouter(router);
        useEditorModeStore.setState({ mode: "basic" });
        const command = tagCommand();
        const outcome = await runCommand(
            command,
            { name: "x" },
            { surface: "person", db },
        );
        expect(outcome.result).toMatchObject({ ok: true, summary: "Sent." });
        expect(router).toHaveBeenCalledWith(
            {
                id: "testTag",
                params: { name: "x" },
                context: { basic: true, idSalt: expect.any(String) },
            },
            { surface: "person" },
        );
        expect(await tagCount(db)).toBe(0);
        // Invalid parameters are refused here, before the session
        expect(
            (await runCommand(command, { name: 1 }, { surface: "person", db }))
                .result,
        ).toMatchObject({
            code: "invalid_params",
        });
        await runCommand(
            command,
            { name: "d" },
            { surface: "person", db, dryRun: true },
        );
        await runCommand(command, { name: "s" }, { surface: "session", db });
        expect(router).toHaveBeenCalledTimes(1);
        expect(await tagCount(db)).toBe(1);
    });

    it("in a session, undo and redo go only through the engine; history isn't changed in place", async ({
        db,
    }) => {
        await addTag(db, "a");
        const token = await getLatestUndoEntryToken(db);
        setSessionWriteGate({
            policy: blockEverySessionWrite,
            submitReplace: () => Promise.reject(new Error("not called")),
        });
        expect((await performUndo(db)).success).toBe(false);
        expect((await performHistoryAction("undo", db)).failure).toBeDefined();
        expect(await tagCount(db)).toBe(1);
        expect(
            await amendLatestUndoEntry(db, token!, ["tags"], () =>
                Promise.resolve(1),
            ),
        ).toEqual({ amended: false });
        await expect(flattenUndoGroupsAbove(db, 0)).rejects.toBeInstanceOf(
            NotInSessionError,
        );

        // The engine's own path: only the expected top group
        const tops = await readHistoryTops(db);
        expect(await runHistoryIfTop(db, "undo", tops.undo! + 5)).toMatchObject(
            {
                kind: "noop",
                reason: "not_on_top",
            },
        );
        const undone = await runHistoryIfTop(db, "undo", tops.undo!);
        expect(undone).toMatchObject({ kind: "applied" });
        expect(await tagCount(db)).toBe(0);
        const afterUndo = await readHistoryTops(db);
        expect((undone as { group: number }).group).toBe(afterUndo.redo);
        const redone = await runHistoryIfTop(db, "redo", afterUndo.redo!);
        expect(redone).toMatchObject({
            kind: "applied",
            group: (await readHistoryTops(db)).undo,
        });
        expect(await tagCount(db)).toBe(1);
        expect(await runHistoryIfTop(db, "redo", 1)).toMatchObject({
            kind: "noop",
            reason: "nothing_to_redo",
        });
    });
});
