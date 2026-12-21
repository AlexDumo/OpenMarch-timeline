/* eslint-disable max-lines-per-function */
import { describe, expect, it } from "vitest";
import type {
    ClientMessage,
    OrderedEntry,
    ServerMessage,
    SubmittedEntry,
} from "@openmarch/collab";
import { byteHash } from "../../checksum";
import type {
    CollabHost,
    CollabNotice,
    CollabTransport,
    RunOutcome,
} from "../contract";
import { CollabEngine, survivesJson, type EngineClock } from "../engine";

/**
 * The client engine's rules (ADR 0026 §5–§10) against a fake show and a scripted referee. The
 * fake show is a list of operations with undo and redo stacks numbered as the app's history
 * numbers groups; its file is its JSON.
 */

interface ShowState {
    ops: string[];
    undo: { group: number; op: string }[];
    redo: { group: number; op: string }[];
}

class FakeHost implements CollabHost {
    show: ShowState = { ops: [], undo: [], redo: [] };
    runs: string[] = [];
    loads = 0;
    /** Command ids that fail this many more times */
    failures = new Map<string, number>();

    runCommand(command: { id: string; params: unknown }): Promise<RunOutcome> {
        const params = (command.params ?? {}) as { refuse?: boolean };
        this.runs.push(command.id);
        const left = this.failures.get(command.id) ?? 0;
        if (left > 0) {
            this.failures.set(command.id, left - 1);
            return Promise.resolve({
                kind: "failed",
                error: new Error("boom"),
            });
        }
        if (params.refuse)
            return Promise.resolve({ kind: "noop", reason: "edit_refused" });
        const group = Math.max(0, ...this.show.undo.map((u) => u.group)) + 1;
        this.show.ops.push(command.id);
        this.show.undo.push({ group, op: command.id });
        this.show.redo = [];
        return Promise.resolve({ kind: "applied", group });
    }

    runHistory(
        action: "undo" | "redo",
        expectGroup: number,
    ): Promise<RunOutcome> {
        this.runs.push(`${action}:${expectGroup}`);
        const from = action === "undo" ? this.show.undo : this.show.redo;
        const to = action === "undo" ? this.show.redo : this.show.undo;
        const top = from[from.length - 1];
        if (!top || top.group !== expectGroup)
            return Promise.resolve({ kind: "noop", reason: "not_on_top" });
        from.pop();
        if (action === "undo")
            this.show.ops.splice(this.show.ops.lastIndexOf(top.op), 1);
        else this.show.ops.push(top.op);
        const group = Math.max(0, ...to.map((u) => u.group)) + 1;
        to.push({ group, op: top.op });
        return Promise.resolve({ kind: "applied", group });
    }

    loadShow(bytes: Uint8Array): Promise<void> {
        this.loads++;
        this.show = JSON.parse(new TextDecoder().decode(bytes)) as ShowState;
        return Promise.resolve();
    }

    copyShow(): Promise<Uint8Array> {
        return Promise.resolve(fileOf(this.show));
    }

    checksum(): Promise<string> {
        return Promise.resolve(JSON.stringify(this.show));
    }

    historyTops() {
        const top = (s: { group: number }[]) => s[s.length - 1]?.group ?? null;
        return Promise.resolve({
            undo: top(this.show.undo),
            redo: top(this.show.redo),
        });
    }
}

const fileOf = (show: ShowState) =>
    new TextEncoder().encode(JSON.stringify(show));
const EMPTY: ShowState = { ops: [], undo: [], redo: [] };

class FakeTransport implements CollabTransport {
    sent: ClientMessage[] = [];
    uploads: { seq: number; bytes: Uint8Array }[] = [];
    replaceUploads: { clientSeq: number; bytes: Uint8Array }[] = [];
    closed = false;
    private messageListeners = new Set<(m: unknown) => void>();
    private closeListeners = new Set<(code: number, reason: string) => void>();
    constructor(private readonly files: Map<number, Uint8Array>) {}
    send(message: unknown) {
        this.sent.push(message as ClientMessage);
    }
    onMessage(listener: (m: unknown) => void) {
        this.messageListeners.add(listener);
        return () => this.messageListeners.delete(listener);
    }
    onClose(listener: (code: number, reason: string) => void) {
        this.closeListeners.add(listener);
        return () => this.closeListeners.delete(listener);
    }
    getSnapshot(seq: number) {
        const bytes = this.files.get(seq);
        return bytes
            ? Promise.resolve(bytes)
            : Promise.reject(new Error("none"));
    }
    putSnapshot(seq: number, bytes: Uint8Array) {
        this.uploads.push({ seq, bytes });
        return Promise.resolve();
    }
    putUpload(clientSeq: number, bytes: Uint8Array) {
        this.replaceUploads.push({ clientSeq, bytes });
        this.files.set(-clientSeq, bytes);
        return Promise.resolve();
    }
    close() {
        this.closed = true;
    }
    /** The referee says something */
    say(message: ServerMessage) {
        for (const l of [...this.messageListeners])
            l(JSON.parse(JSON.stringify(message)));
    }
    drop(code: number) {
        for (const l of [...this.closeListeners]) l(code, "dropped");
    }
    sentOf<T extends ClientMessage["type"]>(type: T) {
        return this.sent.filter((m) => m.type === type) as Extract<
            ClientMessage,
            { type: T }
        >[];
    }
}

class FakeClock implements EngineClock {
    time = 1000;
    timers: { at: number; fn: () => void; id: number }[] = [];
    private next = 0;
    now() {
        return this.time;
    }
    setTimeout(fn: () => void, ms: number) {
        const id = ++this.next;
        this.timers.push({ at: this.time + ms, fn, id });
        return id;
    }
    clearTimeout(handle: unknown) {
        this.timers = this.timers.filter((t) => t.id !== handle);
    }
    advance(ms: number) {
        this.time += ms;
        const due = this.timers.filter((t) => t.at <= this.time);
        this.timers = this.timers.filter((t) => t.at > this.time);
        for (const t of due) t.fn();
    }
}

const ME = "me";
const OTHER = "other";

const command = (
    id: string,
    extra: Record<string, unknown> = {},
): SubmittedEntry => ({
    kind: "command",
    command: { id, params: extra },
});

const ordered = (
    seq: number,
    clientId: string,
    clientSeq: number,
    entry: SubmittedEntry,
): ServerMessage => ({
    type: "ordered",
    entry: { seq, clientId, clientSeq, user: { name: clientId }, at: 0, entry },
});

async function setUp({
    snapshot = EMPTY,
    snapshotSeq = 0,
    catchUp = [] as OrderedEntry[],
} = {}) {
    const host = new FakeHost();
    const clock = new FakeClock();
    const files = new Map<number, Uint8Array>([
        [snapshotSeq, fileOf(snapshot)],
    ]);
    const transports: FakeTransport[] = [];
    const notices: CollabNotice[] = [];
    const engine = new CollabEngine({
        host,
        clock,
        clientId: ME,
        user: { name: "Me" },
        appVersion: "0.2.0",
        fileVersion: "21",
        connect: () => {
            const t = new FakeTransport(files);
            transports.push(t);
            return t;
        },
        log: () => undefined,
    });
    engine.onNotice((n) => notices.push(n));
    const settle = () => engine.withLock(() => Promise.resolve());
    const t = () => transports[transports.length - 1];
    const started = engine.start();
    const bytes = files.get(snapshotSeq)!;
    t().say({
        type: "welcome",
        clientId: ME,
        color: 0,
        session: {
            sessionId: "S",
            appVersion: "0.2.0",
            fileVersion: "21",
            showName: "x",
        },
        head: snapshotSeq + catchUp.length,
        snapshot: {
            seq: snapshotSeq,
            checksum: JSON.stringify(snapshot),
            byteHash: byteHash(bytes),
            size: bytes.length,
        },
        lastClientSeq: 0,
        members: [],
        presence: [],
    });
    await settle();
    t().say({
        type: "catchUp",
        entries: catchUp,
        head: snapshotSeq + catchUp.length,
        more: false,
    });
    await started;
    await settle();
    return { host, clock, files, transports, t, engine, notices, settle };
}

describe("CollabEngine", () => {
    it("joins: downloads the snapshot, checks it, catches up from after it and goes live", async () => {
        const { host, t, engine } = await setUp({
            snapshot: { ops: ["a"], undo: [], redo: [] },
            snapshotSeq: 3,
            catchUp: [
                (ordered(4, OTHER, 1, command("b")) as { entry: OrderedEntry })
                    .entry,
            ],
        });
        expect(t().sentOf("join")[0]).toMatchObject({ clientId: ME, v: 1 });
        expect(t().sentOf("catchUp")[0]).toEqual({
            type: "catchUp",
            v: 1,
            fromSeq: 4,
        });
        expect(host.show.ops).toEqual(["a", "b"]);
        expect(engine.status()).toMatchObject({
            phase: "live",
            confirmed: 4,
            head: 4,
        });
        // The loaded snapshot's checksum matched: nothing reported
        expect(t().sentOf("checksum")).toEqual([]);
    });

    it("reports a snapshot whose checksum doesn't match once loaded", async () => {
        const host = new FakeHost();
        const bytes = fileOf(EMPTY);
        const t = new FakeTransport(new Map([[0, bytes]]));
        const engine = new CollabEngine({
            host,
            clientId: ME,
            user: { name: "Me" },
            appVersion: "1",
            fileVersion: "1",
            connect: () => t,
            log: () => undefined,
        });
        void engine.start();
        t.say({
            type: "welcome",
            clientId: ME,
            color: 0,
            session: {
                sessionId: "S",
                appVersion: "1",
                fileVersion: "1",
                showName: "x",
            },
            head: 0,
            snapshot: {
                seq: 0,
                checksum: "not-it",
                byteHash: byteHash(bytes),
                size: 1,
            },
            lastClientSeq: 0,
            members: [],
            presence: [],
        });
        await engine.withLock(() => Promise.resolve());
        expect(t.sentOf("checksum")).toEqual([
            { type: "checksum", v: 1, seq: 0, checksum: JSON.stringify(EMPTY) },
        ]);
    });

    it("rule 1: my own applied submit is confirmed without running again", async () => {
        const { host, t, engine, settle } = await setUp();
        const outcome = await engine.submitCommand({ id: "x", params: {} });
        expect(outcome).toMatchObject({ kind: "applied", group: 1 });
        const submit = t().sentOf("submit")[0];
        expect(submit).toMatchObject({
            clientSeq: 1,
            baseSeq: 0,
            entry: command("x", {}),
        });
        expect(engine.status().pending).toBe(1);
        t().say(ordered(1, ME, 1, submit.entry));
        await settle();
        expect(host.runs).toEqual(["x"]);
        expect(engine.status()).toMatchObject({ confirmed: 1, pending: 0 });
    });

    it("rule 2: someone else's entry runs; duplicates are dropped", async () => {
        const { host, t, engine, settle } = await setUp();
        t().say(ordered(1, OTHER, 1, command("y")));
        t().say(ordered(1, OTHER, 1, command("y")));
        await settle();
        expect(host.runs).toEqual(["y"]);
        expect(engine.status().confirmed).toBe(1);
    });

    it("a gap holds the entry and asks for a catch-up; a head ahead does too", async () => {
        const { host, t, engine, settle } = await setUp();
        t().say(ordered(3, OTHER, 3, command("c")));
        await settle();
        expect(host.runs).toEqual([]);
        expect(t().sentOf("catchUp").at(-1)).toEqual({
            type: "catchUp",
            v: 1,
            fromSeq: 1,
        });
        // Editing waits while it catches up
        expect(await engine.submitCommand({ id: "x", params: {} })).toEqual({
            kind: "blocked",
            reason: "catching_up",
        });
        t().say({
            type: "catchUp",
            entries: [1, 2].map(
                (seq) =>
                    (
                        ordered(seq, OTHER, seq, command(`e${seq}`)) as {
                            entry: OrderedEntry;
                        }
                    ).entry,
            ),
            head: 3,
            more: false,
        });
        await settle();
        expect(host.runs).toEqual(["e1", "e2", "c"]);
        expect(engine.status().confirmed).toBe(3);

        const asked = t().sentOf("catchUp").length;
        t().say({ type: "head", head: 5 });
        await settle();
        expect(t().sentOf("catchUp").length).toBe(asked + 1);
        expect(t().sentOf("catchUp").at(-1)).toMatchObject({ fromSeq: 4 });
    });

    it("rule 3: another client's entry ordered before mine reloads, then mine runs in its place", async () => {
        const { host, t, engine, notices, settle } = await setUp();
        await engine.submitCommand({ id: "mine", params: {} });
        expect(host.show.ops).toEqual(["mine"]);
        t().say(ordered(1, OTHER, 1, command("theirs")));
        await settle();
        expect(host.loads).toBe(2);
        expect(host.show.ops).toEqual(["theirs"]);
        expect(notices).toContainEqual({
            kind: "reloaded",
            because: "reordered",
        });
        // Editing waits for the submit sent before the reload
        expect(engine.status().phase).toBe("reloading");
        expect(
            await engine.submitCommand({ id: "next", params: {} }),
        ).toMatchObject({
            kind: "blocked",
            reason: "reloading",
        });
        t().say(ordered(2, ME, 1, command("mine", {})));
        await settle();
        expect(host.show.ops).toEqual(["theirs", "mine"]);
        expect(engine.status()).toMatchObject({
            phase: "live",
            confirmed: 2,
            pending: 0,
        });
    });

    it("after a reload, my own entries run (not skipped) and nothing newer is applied meanwhile", async () => {
        const { host, t, engine, settle } = await setUp();
        await engine.submitCommand({ id: "a", params: {} });
        await engine.submitCommand({ id: "b", params: {} });
        expect(engine.debugState().pending.map((p) => p.applied)).toEqual([
            true,
            true,
        ]);
        t().say(ordered(1, OTHER, 1, command("x")));
        await settle();
        expect(engine.debugState().pending.map((p) => p.applied)).toEqual([
            false,
            false,
        ]);
        t().say(ordered(2, ME, 1, command("a", {})));
        await settle();
        // B was sent before the reload: still blocked, so no newer edit can be applied
        expect((await engine.submitCommand({ id: "c", params: {} })).kind).toBe(
            "blocked",
        );
        t().say(ordered(3, ME, 2, command("b", {})));
        await settle();
        expect(host.show.ops).toEqual(["x", "a", "b"]);
        expect(engine.status().phase).toBe("live");
    });

    it("an own entry that arrives while a newer own edit is applied reloads rather than runs", async () => {
        // A reconnect resends A and B; A comes back after a reload made both unapplied, and the
        // referee then orders someone else's entry while B... the engine must never run A on
        // top of an applied B: here B is applied and A isn't (a crafted state)
        const { host, t, engine, settle } = await setUp();
        await engine.submitCommand({ id: "a", params: {} });
        t().say(ordered(1, OTHER, 1, command("x")));
        await settle();
        // A unapplied, blocked: B can't be applied by the person
        expect((await engine.submitCommand({ id: "b", params: {} })).kind).toBe(
            "blocked",
        );
        t().say(ordered(2, ME, 1, command("a", {})));
        await settle();
        expect(host.show.ops).toEqual(["x", "a"]);
        expect(engine.status().phase).toBe("live");
    });

    it("rejected: an applied submit is dropped, the show reloads, and the person is told", async () => {
        const { host, t, engine, notices, settle } = await setUp();
        await engine.submitCommand({ id: "a", params: {} });
        t().say({
            type: "rejected",
            clientSeq: 1,
            code: "too_large",
            message: "",
        });
        await settle();
        expect(host.show.ops).toEqual([]);
        expect(notices).toContainEqual({
            kind: "rejected",
            code: "too_large",
            label: "a",
        });
        expect(engine.status()).toMatchObject({ phase: "live", pending: 0 });
        // The next submit reuses the clientSeq that got no number
        await engine.submitCommand({ id: "b", params: {} });
        expect(t().sentOf("submit").at(-1)).toMatchObject({ clientSeq: 1 });
    });

    it("a failed run reloads; the same entry failing again ends the session", async () => {
        const { host, t, engine, notices, settle } = await setUp();
        host.failures.set("bad", 1);
        t().say(ordered(1, OTHER, 1, command("bad")));
        await settle();
        expect(notices).toContainEqual({
            kind: "reloaded",
            because: "diverged",
        });
        expect(host.show.ops).toEqual(["bad"]);
        expect(engine.status().phase).toBe("live");

        host.failures.set("worse", 2);
        t().say(ordered(2, OTHER, 2, command("worse")));
        await settle();
        expect(engine.status()).toMatchObject({
            phase: "ended",
            endedBecause: "entry_failed",
        });
        expect(notices).toContainEqual({ kind: "ended", code: "entry_failed" });
        expect(t().closed).toBe(true);
    });

    it("a command that refuses when it runs is a no-op that keeps its number; its sender hears why", async () => {
        const { host, t, engine, notices, settle } = await setUp();
        await engine.submitCommand({ id: "a", params: {} });
        t().say(ordered(1, OTHER, 1, command("x")));
        await settle();
        // A runs again in its place and refuses there
        t().say(ordered(2, ME, 1, command("a", { refuse: true })));
        await settle();
        expect(engine.status().confirmed).toBe(2);
        expect(notices).toContainEqual({
            kind: "refused",
            reason: "edit_refused",
            label: "a",
        });
        expect(host.show.ops).toEqual(["x"]);
    });

    it("refuses params a JSON round trip would change, and sends nothing", async () => {
        const { t, engine } = await setUp();
        for (const params of [
            { x: -0 },
            { x: NaN },
            { x: undefined },
            { x: new Date(0) },
            { x: Infinity },
        ])
            expect(await engine.submitCommand({ id: "a", params })).toEqual({
                kind: "blocked",
                reason: "not_shareable",
            });
        expect(t().sentOf("submit")).toEqual([]);
        expect(
            survivesJson(
                { a: [1, "b", null, { c: true }] },
                { a: [1, "b", null, { c: true }] },
            ),
        ).toBe(true);
    });

    it("replace: blocked with a pending submit; otherwise writes, uploads, submits, and blocks editing until ordered", async () => {
        const { host, t, engine, settle } = await setUp();
        await engine.submitCommand({ id: "a", params: {} });
        expect(
            await engine.submitReplace(() =>
                Promise.reject(new Error("never runs")),
            ),
        ).toEqual({ kind: "blocked", reason: "pending" });
        t().say(ordered(1, ME, 1, command("a", {})));
        await settle();

        const sent = await engine.submitReplace(async () => {
            host.show.ops.push("drag");
            host.show.undo.push({ group: 2, op: "drag" });
        });
        expect(sent).toEqual({ kind: "sent" });
        expect(t().replaceUploads).toHaveLength(1);
        const submit = t().sentOf("submit").at(-1)!;
        expect(submit).toMatchObject({ clientSeq: 2, baseSeq: 1 });
        expect(submit.entry).toMatchObject({
            kind: "replace",
            byteHash: byteHash(t().replaceUploads[0].bytes),
            checksum: JSON.stringify(host.show),
        });
        expect((await engine.submitCommand({ id: "b", params: {} })).kind).toBe(
            "blocked",
        );
        t().say(ordered(2, ME, 2, submit.entry));
        await settle();
        expect(engine.status()).toMatchObject({
            confirmed: 2,
            pending: 0,
            phase: "live",
        });
        // The replace is my step: I can undo it
        expect(engine.status().canUndo).toBe(true);
    });

    it("a rejected replace reloads, which takes the edit back", async () => {
        const { host, t, engine, notices, settle } = await setUp();
        await engine.submitReplace(async () => {
            host.show.ops.push("drag");
        });
        t().say({
            type: "rejected",
            clientSeq: 1,
            code: "stale_base",
            message: "",
        });
        await settle();
        expect(host.show.ops).toEqual([]);
        expect(notices).toContainEqual({
            kind: "rejected",
            code: "stale_base",
            label: "replace",
        });
        // One message for one refused change: nobody replaced the whole show
        expect(notices).not.toContainEqual({
            kind: "reloaded",
            because: "replace",
        });
    });

    it("someone else's replace loads their file", async () => {
        const { host, t, files, settle } = await setUp();
        const theirs: ShowState = {
            ops: ["big"],
            undo: [{ group: 1, op: "big" }],
            redo: [],
        };
        files.set(1, fileOf(theirs));
        t().say(
            ordered(1, OTHER, 1, {
                kind: "replace",
                byteHash: byteHash(fileOf(theirs)),
                checksum: JSON.stringify(theirs),
            }),
        );
        await settle();
        expect(host.show).toEqual(theirs);
    });

    it("their replace ordered before my replace: one message, the rejection's", async () => {
        const { host, t, engine, files, notices, settle } = await setUp();
        await engine.submitReplace(async () => {
            host.show.ops.push("my drag");
        });
        const theirs: ShowState = {
            ops: ["their drag"],
            undo: [{ group: 1, op: "their drag" }],
            redo: [],
        };
        files.set(1, fileOf(theirs));
        t().say(
            ordered(1, OTHER, 1, {
                kind: "replace",
                byteHash: byteHash(fileOf(theirs)),
                checksum: JSON.stringify(theirs),
            }),
        );
        t().say({
            type: "rejected",
            clientSeq: 1,
            code: "stale_base",
            message: "",
        });
        await settle();
        expect(host.show).toEqual(theirs);
        expect(notices).toEqual([
            { kind: "rejected", code: "stale_base", label: "replace" },
        ]);
    });

    it("undo is offered only with no pending submit and my own step on top, and runs when ordered", async () => {
        const { host, t, engine, settle } = await setUp();
        expect(engine.status().canUndo).toBe(false);
        await engine.submitCommand({ id: "a", params: {} });
        // Pending: not offered
        expect(engine.status().canUndo).toBe(false);
        t().say(ordered(1, ME, 1, command("a", {})));
        await settle();
        expect(engine.status().canUndo).toBe(true);

        await engine.undo();
        const undo = t().sentOf("submit").at(-1)!;
        expect(undo).toMatchObject({
            clientSeq: 2,
            entry: { kind: "undo", targetSeq: 1, expectGroup: 1 },
        });
        // Nothing runs until the referee orders it
        expect(host.show.ops).toEqual(["a"]);
        expect(engine.status().canUndo).toBe(false);
        t().say(ordered(2, ME, 2, undo.entry));
        await settle();
        expect(host.show.ops).toEqual([]);
        expect(engine.status()).toMatchObject({
            canUndo: false,
            canRedo: true,
        });

        await engine.redo();
        const redo = t().sentOf("submit").at(-1)!;
        expect(redo.entry).toEqual({
            kind: "redo",
            targetSeq: 2,
            expectGroup: 1,
        });
        t().say(ordered(3, ME, 3, redo.entry));
        await settle();
        expect(host.show.ops).toEqual(["a"]);
        expect(engine.status()).toMatchObject({
            canUndo: true,
            canRedo: false,
        });

        // Someone else edits after it: no longer mine to undo
        t().say(ordered(4, OTHER, 1, command("b")));
        await settle();
        expect(engine.status().canUndo).toBe(false);
        const before = t().sentOf("submit").length;
        await engine.undo();
        expect(t().sentOf("submit").length).toBe(before);
    });

    it("an undo whose group isn't on top any more is a no-op on every client", async () => {
        const { host, t, settle } = await setUp();
        t().say(ordered(1, OTHER, 1, command("a")));
        t().say(
            ordered(2, OTHER, 2, {
                kind: "undo",
                targetSeq: 1,
                expectGroup: 99,
            }),
        );
        await settle();
        expect(host.show.ops).toEqual(["a"]);
    });

    it("sends a checksum at every 50th seq, but not with an applied pending submit", async () => {
        const { t, engine, settle } = await setUp();
        for (let seq = 1; seq <= 50; seq++)
            t().say(ordered(seq, OTHER, seq, command(`c${seq}`)));
        await settle();
        expect(t().sentOf("checksum")).toEqual([
            {
                type: "checksum",
                v: 1,
                seq: 50,
                checksum: expect.any(String) as string,
            },
        ]);
        await engine.submitCommand({ id: "mine", params: {} });
        for (let seq = 51; seq <= 100; seq++)
            t().say(ordered(seq, OTHER, seq, command(`c${seq}`)));
        await settle();
        // Seq 51 reloaded (mine wasn't first); mine is now unapplied, so seq 100 counts
        expect(
            t()
                .sentOf("checksum")
                .map((m) => m.seq),
        ).toEqual([50, 100]);
    });

    it("skips a checkpoint while its own submit is applied", async () => {
        const { t, engine, settle } = await setUp({ snapshotSeq: 49 });
        await engine.submitCommand({ id: "mine", params: {} });
        t().say(ordered(50, ME, 1, command("mine", {})));
        await settle();
        // Rule 1 confirmed it: nothing of mine is applied any more, so 50 is checked
        expect(
            t()
                .sentOf("checksum")
                .map((m) => m.seq),
        ).toEqual([50]);
        await engine.submitCommand({ id: "again", params: {} });
        t().say({ type: "snapshotRequest", seq: 50 });
        await settle();
        // At 50 already but with an applied submit: no snapshot
        expect(t().uploads).toEqual([]);
    });

    it("takes the snapshot the referee asks for at exactly its seq, and uploads it", async () => {
        const { host, t, settle } = await setUp();
        t().say({ type: "snapshotRequest", seq: 2 });
        t().say(ordered(1, OTHER, 1, command("a")));
        await settle();
        expect(t().uploads).toEqual([]);
        t().say(ordered(2, OTHER, 2, command("b")));
        await settle();
        await Promise.resolve();
        expect(t().uploads.map((u) => u.seq)).toEqual([2]);
        expect(
            JSON.parse(new TextDecoder().decode(t().uploads[0].bytes)),
        ).toEqual(host.show);
        expect(t().sentOf("snapshotUploaded")).toEqual([
            {
                type: "snapshotUploaded",
                v: 1,
                seq: 2,
                checksum: JSON.stringify(host.show),
                byteHash: byteHash(t().uploads[0].bytes),
            },
        ]);
    });

    it("reconnects with the same clientId and resends the submits the referee never numbered", async () => {
        const { t, transports, clock, engine, settle } = await setUp();
        await engine.submitCommand({ id: "a", params: {} });
        await engine.submitCommand({ id: "b", params: {} });
        t().drop(1006);
        await settle();
        expect(engine.status().phase).toBe("reconnecting");
        expect((await engine.submitCommand({ id: "c", params: {} })).kind).toBe(
            "blocked",
        );
        clock.advance(500);
        expect(transports).toHaveLength(2);
        expect(t().sentOf("join")[0]).toMatchObject({ clientId: ME });
        t().say({
            type: "welcome",
            clientId: ME,
            color: 0,
            session: {
                sessionId: "S",
                appVersion: "0.2.0",
                fileVersion: "21",
                showName: "x",
            },
            head: 1,
            snapshot: { seq: 0, checksum: "", byteHash: "", size: 0 },
            lastClientSeq: 1,
            members: [],
            presence: [],
        });
        await settle();
        // A (clientSeq 1) was numbered: it comes back by catch-up. B goes again, as it was
        expect(t().sentOf("submit")).toEqual([
            {
                type: "submit",
                v: 1,
                clientSeq: 2,
                baseSeq: 0,
                entry: command("b", {}),
            },
        ]);
        expect(t().sentOf("catchUp")[0]).toMatchObject({ fromSeq: 1 });
        t().say({
            type: "catchUp",
            entries: [
                (ordered(1, ME, 1, command("a", {})) as { entry: OrderedEntry })
                    .entry,
            ],
            head: 1,
            more: false,
        });
        t().say(ordered(2, ME, 2, command("b", {})));
        await settle();
        expect(engine.status()).toMatchObject({
            phase: "live",
            confirmed: 2,
            pending: 0,
        });
    });

    it("a final close code ends the session with no reconnect", async () => {
        const { t, transports, clock, engine, notices, settle } = await setUp();
        t().say({ type: "refused", code: "version_mismatch", message: "" });
        t().drop(4002);
        await settle();
        clock.advance(60_000);
        expect(transports).toHaveLength(1);
        expect(engine.status()).toMatchObject({
            phase: "ended",
            endedBecause: "version_mismatch",
        });
        expect(notices).toContainEqual({
            kind: "ended",
            code: "version_mismatch",
        });
    });

    it("replaceRequest: uploads the confirmed show as a replace once nothing of mine is pending", async () => {
        const { host, t, engine, settle } = await setUp();
        await engine.submitCommand({ id: "a", params: {} });
        t().say({ type: "replaceRequest", seq: 50, reason: "diverged" });
        await settle();
        // Waits: my submit is applied
        expect(t().replaceUploads).toEqual([]);
        t().say(ordered(1, ME, 1, command("a", {})));
        await settle();
        await Promise.resolve();
        expect(t().replaceUploads).toHaveLength(1);
        const submit = t().sentOf("submit").at(-1)!;
        expect(submit).toMatchObject({
            clientSeq: 2,
            baseSeq: 1,
            entry: { kind: "replace", checksum: JSON.stringify(host.show) },
        });
        t().say(ordered(2, ME, 2, submit.entry));
        await settle();
        expect(engine.status()).toMatchObject({
            confirmed: 2,
            pending: 0,
            phase: "live",
        });
        // Not a step of mine: Undo still takes back "a"
        expect(engine.debugState().undoSteps).toEqual([{ seq: 1, group: 1 }]);
    });

    it("throttles presence to 30 a second, newest wins", async () => {
        const { t, clock, engine } = await setUp();
        engine.setPresence({ n: 1 });
        engine.setPresence({ n: 2 });
        engine.setPresence({ n: 3 });
        expect(
            t()
                .sentOf("presence")
                .map((m) => m.state),
        ).toEqual([{ n: 1 }]);
        clock.advance(34);
        expect(
            t()
                .sentOf("presence")
                .map((m) => m.state),
        ).toEqual([{ n: 1 }, { n: 3 }]);
    });
});
