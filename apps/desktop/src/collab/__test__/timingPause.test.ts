/* eslint-disable max-lines-per-function */
import { afterAll, afterEach, expect } from "vitest";
import { betterSqliteTestWithProxy, getTempDotsPath } from "@/test/base";
import { parsePresence } from "@/collab/presence";
import {
    createBusyWatch,
    createEditGate,
    type EditGate,
} from "../claims/editGate";
import { TIMING_CHANGED, timingFingerprint } from "../claims/timing";
import {
    assertConverged,
    Harness,
    HostPool,
    REVERSE_UNORDERED,
    report,
    showInfo,
    uploadOf,
    type Client,
} from "./harness";

/**
 * The count-change pause (council 3, `claims` track) through two headless clients and the
 * in-memory referee: busy travels in real presence, edits go through each client's edit gate.
 * An edit made while someone changes the counts is held until the change lands; one already on
 * its way is turned back on every client. Either way nothing lands on the wrong beats, and the
 * clients converge.
 */

const pool = new HostPool();
let harness: Harness | null = null;
afterEach(() => {
    harness?.leaveAll();
    harness = null;
});
afterAll(() => pool.close());

const timers = {
    now: () => performance.now(),
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
    clearTimeout: (handle: unknown) =>
        clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** A presence state with only what the pause needs */
const presence = (busy: boolean) => ({
    v: 1,
    time: { at: 0, pageId: null },
    playing: false,
    range: null,
    selection: { ids: [], count: 0 },
    cursor: null,
    activity: "active",
    following: null,
    ...(busy ? { busy: { what: "timing" } } : {}),
});

/** Who else is busy, as `client` sees it from the session's presence */
function busyWatchOf(client: Client) {
    const watch = createBusyWatch(() => performance.now());
    return () =>
        watch(
            client.engine.members().map((m) => ({
                clientId: m.clientId,
                name: m.name,
                color: "#000",
                isMe: m.isMe,
                connected: m.connected,
                presence: parsePresence(m.presence),
            })),
        );
}

function gateOf(client: Client): EditGate {
    const busy = busyWatchOf(client);
    client.engine.setPresence(presence(false));
    return createEditGate({
        engine: client.engine,
        othersBusy: busy,
        onOthersChange: (listener) => client.engine.subscribe(listener),
        setOwnBusy: (on) => client.engine.setPresence(presence(on)),
        fingerprint: () => timingFingerprint(client.host.db),
        editedIds: () => [],
        othersClaims: () => [],
        askClaim: () => Promise.resolve(true),
        noteEdit: () => {},
        currentWrite: () => null,
        timers,
    });
}

async function start(task: { id: string }) {
    const upload = uploadOf(getTempDotsPath(task));
    harness = await Harness.create(upload);
    const a = await harness.join("A", await pool.get("A", upload));
    const b = await harness.join(
        "B",
        await pool.get("B", upload, [REVERSE_UNORDERED]),
    );
    return { h: harness, a, b };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

betterSqliteTestWithProxy(
    "pause 1: a move on its way when A changes the counts is turned back on both clients",
    async ({ task, marchersAndPages: _ }) => {
        const { h, a, b } = await start(task);
        const gateA = gateOf(a);
        const gateB = gateOf(b);
        const show = await showInfo(a.host);
        const page = show.pages[3]!;
        const someone = show.marchers.slice(0, 4);
        const before = await timingFingerprint(b.host.db);

        // Both at the same moment: A adds counts, B moves performers it saw on the old counts
        for (const c of [a, b]) {
            c.up.hold();
            c.down.hold();
        }
        const [ranA, ranB] = await Promise.all([
            gateA.submitCommand({
                id: "addPages",
                params: { counts: [8, 4] },
                context: { basic: false },
            }),
            gateB.submitCommand({
                id: "movePerformers",
                params: {
                    performers: someone,
                    toward: "front",
                    steps: 4,
                    when: { page: page.id },
                },
                context: { basic: false },
            }),
        ]);
        expect(ranA.kind).toBe("applied");
        expect(ranB.kind).toBe("applied"); // optimistically, on B's old counts
        // A's count change is ordered first
        a.up.release();
        await wait(20);
        b.up.release();
        a.down.release();
        b.down.release();
        await h.settled([a, b]);

        // B's move was made against counts that changed: a no-op on both clients, and B is told
        expect(await timingFingerprint(b.host.db)).not.toBe(before);
        expect(
            b.notices.some(
                (n) => n.kind === "refused" && n.reason === TIMING_CHANGED,
            ),
            JSON.stringify(b.notices),
        ).toBe(true);
        expect(b.engine.status().canUndo).toBe(false);
        const state = await assertConverged(h, [a, b], "turned back");
        report(
            `pause 1: head ${h.head()}, notices ${JSON.stringify(h.noticeCounts())}, positions ${state.positions.length}`,
        );
    },
);

betterSqliteTestWithProxy(
    "pause 2: a move made while A changes the counts waits for the change, then lands on the new counts",
    async ({ task, marchersAndPages: _ }) => {
        const { h, a, b } = await start(task);
        const gateA = gateOf(a);
        const gateB = gateOf(b);
        const show = await showInfo(a.host);
        const page = show.pages[3]!;
        const someone = show.marchers.slice(0, 4);
        const seeBusy = busyWatchOf(b);

        // A starts a count change; B hears "busy" and then hears nothing more for a while
        const ranA = gateA.submitCommand({
            id: "setTimeSignature",
            params: {
                measure: 2,
                time_signature: "5/4",
                only_this_measure: true,
            },
            context: { basic: false },
        });
        await h.until(() => seeBusy() !== null, "B sees A busy");
        b.down.hold();

        // B moves performers meanwhile: held by B's gate, nothing sent, nothing run
        let bDone = false;
        const headBefore = b.engine.status().confirmed;
        const ranB = gateB
            .submitCommand({
                id: "movePerformers",
                params: {
                    performers: someone,
                    toward: "front",
                    steps: 4,
                    when: { page: page.id },
                },
                context: { basic: false },
            })
            .then((r) => {
                bDone = true;
                return r;
            });
        await wait(400);
        expect(bDone).toBe(false);
        expect(b.engine.status().pending).toBe(0);
        expect(b.engine.status().confirmed).toBe(headBefore);

        // A's change lands and A stops saying busy; B's move goes, after it, on the new counts
        expect((await ranA).kind).toBe("applied");
        b.down.release();
        const outcome = await ranB;
        expect(outcome.kind, JSON.stringify(outcome)).toBe("applied");
        await h.settled([a, b]);
        expect(b.notices.filter((n) => n.kind === "refused")).toEqual([]);
        const entries = h.entries();
        const sender = entries.map((e) => e.clientId);
        expect(sender.lastIndexOf("A")).toBeLessThan(sender.lastIndexOf("B"));
        expect(b.engine.status().canUndo).toBe(true);
        await assertConverged(h, [a, b], "held then landed");
        report(`pause 2: head ${h.head()}, entries ${sender.join(",")}`);
    },
);
