/* eslint-disable max-lines-per-function */
import { afterAll, afterEach, expect } from "vitest";
import { betterSqliteTestWithProxy, getTempDotsPath } from "@/test/base";
import {
    assertConverged,
    Harness,
    HostPool,
    REVERSE_UNORDERED,
    run,
    replaceWrite,
    report,
    showInfo,
    uploadOf,
    type Client,
    type Params,
} from "./harness";

/**
 * The convergence harness's scripted scenarios (ADR 0026 Verification): two or three headless
 * clients against the in-memory referee run competing commands, and afterwards every client has
 * the same checksum, the same authored tables (hashed lines and a second dump), the same undo and
 * redo stacks, and the same resolved positions at every page boundary, bit for bit. Client B reads
 * unordered rows backwards (`PRAGMA reverse_unordered_selects`). The show is `marchersAndPages`.
 */

const pool = new HostPool();
let harness: Harness | null = null;

afterEach(() => {
    harness?.leaveAll();
    harness = null;
});
afterAll(() => pool.close());

const hosts = {
    A: (show: Uint8Array) => pool.get("A", show),
    B: (show: Uint8Array) => pool.get("B", show, [REVERSE_UNORDERED]),
    C: (show: Uint8Array) => pool.get("C", show),
};

async function start(
    task: { id: string },
    names: ("A" | "B" | "C")[] = ["A", "B"],
): Promise<Client[]> {
    const upload = uploadOf(getTempDotsPath(task));
    harness = await Harness.create(upload);
    const clients: Client[] = [];
    for (const name of names)
        clients.push(await harness.join(name, await hosts[name](upload)));
    return clients;
}

/** Runs a command and expects it to land on the sender's show */
async function applied(
    client: Client,
    id: string,
    params: Params,
    basic = false,
) {
    const outcome = await run(client, id, params, basic);
    expect(
        outcome.kind,
        `${client.name} ${id} ${JSON.stringify(outcome)}`,
    ).toBe("applied");
    return outcome;
}

/** Both clients run their command at the same moment: both applied locally before either is ordered */
async function atOnce(
    h: Harness,
    a: Client,
    b: Client,
    runA: () => Promise<unknown>,
    runB: () => Promise<unknown>,
) {
    for (const c of [a, b]) {
        c.up.hold();
        c.down.hold();
    }
    await Promise.all([runA(), runB()]);
    for (const c of [a, b]) {
        c.up.release();
        c.down.release();
    }
    await h.settled([a, b]);
}

const reloads = (h: Harness) =>
    Object.entries(h.noticeCounts())
        .filter(([k]) => k.startsWith("reloaded"))
        .reduce((n, [, v]) => n + v, 0);

betterSqliteTestWithProxy(
    "1. counts inserted by A while B moves performers on a later page",
    async ({ task, marchersAndPages: _ }) => {
        const [a, b] = await start(task);
        const h = harness!;
        const show = await showInfo(a.host);
        const [, p1, p2, , p4, p5] = show.pages;
        const someone = show.marchers.slice(0, 6);

        // A makes measure 2 a bar of 5 (one count more, the later measures move to follow) while
        // B moves six performers on page 4
        await atOnce(
            h,
            a,
            b,
            () =>
                applied(a, "setTimeSignature", {
                    measure: 2,
                    time_signature: "5/4",
                    only_this_measure: true,
                }),
            () =>
                applied(b, "movePerformers", {
                    performers: someone,
                    toward: "front",
                    steps: 4,
                    when: { page: p4!.id },
                }),
        );
        await assertConverged(h, [a, b], "time signature vs move");

        // A splits page 1 and changes the tempo of pages 1–2; B places performers on page 5
        await atOnce(
            h,
            a,
            b,
            async () => {
                await applied(a, "splitPage", { page: p1!.id, at_count: 3 });
                await applied(a, "setTempo", {
                    range: { first_page: p1!.id, last_page: p2!.id },
                    bpm: 144,
                });
            },
            () =>
                applied(b, "placePerformers", {
                    positions: someone.map((performer, i) => ({
                        performer,
                        x_steps: -10 + 4 * i,
                        y_steps: 20,
                    })),
                    when: { page: p5!.id },
                }),
        );
        await assertConverged(h, [a, b], "split and tempo vs place");

        // A adds pages and counts at once with B arranging on the last page
        const later = await showInfo(b.host);
        const last = later.pages[later.pages.length - 1]!;
        await atOnce(
            h,
            a,
            b,
            () => applied(a, "addPages", { counts: [8, 4] }),
            () =>
                applied(b, "arrangePerformers", {
                    performers: someone,
                    op: "line_front_to_back",
                    when: { page: last.id },
                }),
        );
        const state = await assertConverged(h, [a, b], "add pages vs arrange");
        expect(reloads(h)).toBeGreaterThanOrEqual(1);
        report(
            `scenario 1: head ${h.head()}, notices ${JSON.stringify(h.noticeCounts())}, positions ${state.positions.length}`,
        );
    },
);

betterSqliteTestWithProxy(
    "2. a held performer edited by A while B works on a later page",
    async ({ task, marchersAndPages: _ }) => {
        const [a, b] = await start(task);
        const h = harness!;
        const show = await showInfo(a.host);
        const [, , p2, p3, p4, p5] = show.pages;
        const held = show.marchers.slice(0, 3);
        const others = show.marchers.slice(3, 9);

        // A holds three performers over pages 2 and 3; B moves them (and others) on page 5
        await atOnce(
            h,
            a,
            b,
            () =>
                applied(a, "setHold", {
                    performers: held,
                    when: { pages: [p2!.id, p3!.id] },
                }),
            () =>
                applied(b, "movePerformers", {
                    performers: [...held, ...others],
                    toward: "side_1",
                    steps: 3,
                    when: { page: p5!.id },
                }),
        );
        await assertConverged(h, [a, b], "hold vs later move");

        // A moves a held performer on page 3 (its hold's arrival moves) and marks time; B places
        // them on page 4
        await atOnce(
            h,
            a,
            b,
            async () => {
                await applied(a, "movePerformers", {
                    performers: [held[0]!],
                    toward: "back",
                    steps: 2,
                    when: { page: p3!.id },
                });
                await applied(a, "setHoldStyle", {
                    performers: held,
                    when: { page: p3!.id },
                    style: "mark_time",
                });
            },
            () =>
                applied(b, "placePerformers", {
                    positions: held.map((performer, i) => ({
                        performer,
                        x_steps: 8 * i - 8,
                        y_steps: 30,
                    })),
                    when: { page: p4!.id },
                }),
        );
        await assertConverged(h, [a, b], "held edit vs place");

        // A clears a held performer's page 3 (its hold goes too); B sets facing on page 5
        await atOnce(
            h,
            a,
            b,
            () =>
                applied(a, "clearPositions", {
                    performers: [held[1]!],
                    page: p3!.id,
                    later_pages: "follow_back",
                }),
            () =>
                applied(b, "setFacing", {
                    performers: held,
                    facing: "side1",
                    at: { page: p5!.id, count: 1 },
                }),
        );
        await assertConverged(h, [a, b], "clear vs facing");
        // A defines page 3 as shown for it again; B hides the held performers on page 4
        await atOnce(
            h,
            a,
            b,
            () =>
                applied(a, "defineAsShown", {
                    performers: [held[1]!],
                    when: { page: p3!.id },
                }),
            () =>
                applied(b, "setVisible", {
                    performers: held,
                    visible: false,
                    at: { page: p4!.id, count: 2 },
                }),
        );
        const state = await assertConverged(
            h,
            [a, b],
            "define as shown vs visible",
        );
        report(
            `scenario 2: head ${h.head()}, notices ${JSON.stringify(h.noticeCounts())}, positions ${state.positions.length}`,
        );
    },
);

const nameOf = (client: Client, id: number) =>
    (
        client.host.file.raw
            .prepare("SELECT name FROM marchers WHERE id = ?")
            .get(id) as { name: string | null }
    ).name;

betterSqliteTestWithProxy(
    "3. undo after someone else's edit is refused; undo and redo with nobody in between apply everywhere",
    async ({ task, marchersAndPages: _ }) => {
        const [a, b] = await start(task);
        const h = harness!;
        const show = await showInfo(a.host);
        const [mine, theirs] = show.marchers;
        const rename = (client: Client, id: number, name: string) =>
            applied(client, "editMarchers", { marchers: [{ id, name }] });
        const undoSubmits = () =>
            a.sent.filter(
                (m) =>
                    (m as { type: string; entry?: { kind: string } }).type ===
                        "submit" &&
                    (m as { entry: { kind: string } }).entry.kind === "undo",
            ).length;

        // A edits, B edits: A's undo isn't offered, and pressing it sends nothing
        await rename(a, mine!, "A one");
        await h.settled();
        await rename(b, theirs!, "B one");
        await h.settled();
        expect(a.engine.status().canUndo).toBe(false);
        await a.engine.undo();
        await h.settled();
        expect(undoSubmits()).toBe(0);

        // A edits; B edits before A hears of it; A's undo reaches the referee, which refuses it
        await rename(a, mine!, "A two");
        await h.settled();
        a.down.hold();
        const head = h.head();
        await rename(b, theirs!, "B two");
        await h.until(() => h.head() === head + 1, "B's edit ordered");
        expect(a.engine.status().canUndo).toBe(true);
        await a.engine.undo();
        expect(undoSubmits()).toBe(1);
        await h.until(() => a.down.waiting >= 2, "the refusal on its way to A");
        a.down.release();
        await h.settled();
        expect(a.notices).toContainEqual({
            kind: "rejected",
            code: "not_newest_step",
            label: "undo",
        });
        expect(h.head()).toBe(head + 1);
        for (const client of [a, b]) {
            expect(nameOf(client, mine!)).toBe("A two");
            expect(nameOf(client, theirs!)).toBe("B two");
        }
        await assertConverged(h, [a, b], "refused undo");

        // A edits and undoes with nobody in between: applied everywhere; then redo
        await rename(a, mine!, "A three");
        await h.settled();
        expect(a.engine.status().canUndo).toBe(true);
        await a.engine.undo();
        await h.settled();
        for (const client of [a, b])
            expect(nameOf(client, mine!)).toBe("A two");
        await assertConverged(h, [a, b], "undo");
        expect(a.engine.status().canRedo).toBe(true);
        expect(b.engine.status().canRedo).toBe(false);
        await a.engine.redo();
        await h.settled();
        for (const client of [a, b])
            expect(nameOf(client, mine!)).toBe("A three");
        await assertConverged(h, [a, b], "redo");
        // Undo twice: A three, then A two's step, which B's edit came after: refused locally
        await a.engine.undo();
        await h.settled();
        expect(a.engine.status().canUndo).toBe(false);
        report(
            `scenario 3: head ${h.head()}, notices ${JSON.stringify(h.noticeCounts())}`,
        );
    },
);

betterSqliteTestWithProxy(
    "4. A and B submit at the same moment, again and again: reloads, then the same show",
    async ({ task, marchersAndPages: _ }) => {
        const [a, b] = await start(task);
        const h = harness!;
        const show = await showInfo(a.host);
        const pages = show.pages.slice(1);
        const rounds: [string, Params, string, Params][] = [];
        for (let i = 0; i < 12; i++) {
            const page = pages[i % pages.length]!;
            const group = show.marchers.slice((i * 4) % 40, ((i * 4) % 40) + 4);
            const other = show.marchers.slice(40 + (i % 8), 44 + (i % 8));
            switch (i % 4) {
                case 0:
                    // Both insert rows from the same max id
                    rounds.push([
                        "addMarchers",
                        { marchers: [{ section: "Trumpet", count: 2 }] },
                        "addMarchers",
                        { marchers: [{ section: "Flute", count: 1 }] },
                    ]);
                    break;
                case 1:
                    // Both move performers on the same page
                    rounds.push([
                        "movePerformers",
                        {
                            performers: group,
                            toward: "front",
                            steps: 2,
                            when: { page: page.id },
                        },
                        "movePerformers",
                        {
                            performers: [...group.slice(2), ...other],
                            toward: "side_2",
                            steps: 1.5,
                            when: { page: page.id },
                        },
                    ]);
                    break;
                case 2:
                    rounds.push([
                        "addPages",
                        { counts: [4] },
                        "tagMarchers",
                        { new_tag: `Tag ${i}`, add: group },
                    ]);
                    break;
                default:
                    rounds.push([
                        "setTempo",
                        {
                            range: { first_page: page.id, last_page: page.id },
                            bpm: 100 + i,
                        },
                        "arrangePerformers",
                        {
                            performers: other,
                            op: "line_side_to_side",
                            when: { page: page.id },
                        },
                    ]);
            }
        }
        let bothApplied = 0;
        for (const [idA, paramsA, idB, paramsB] of rounds) {
            const kinds: string[] = [];
            await atOnce(
                h,
                a,
                b,
                async () => kinds.push((await run(a, idA, paramsA)).kind),
                async () => kinds.push((await run(b, idB, paramsB)).kind),
            );
            if (kinds.every((k) => k === "applied")) bothApplied++;
        }
        const state = await assertConverged(h, [a, b], "reorders");
        // Every round where both edits landed locally, one of the two clients reloaded
        expect(bothApplied).toBeGreaterThanOrEqual(8);
        expect(reloads(h)).toBe(bothApplied);
        report(
            `scenario 4: ${rounds.length} rounds, ${bothApplied} with both applied, head ${h.head()}, notices ${JSON.stringify(h.noticeCounts())}, last marchers ${JSON.stringify(state.dump.filter((l) => l.startsWith("## marchers")).length)}`,
        );
    },
);

/** Edits from both clients, two at a time, until the referee's head is `seq` */
async function editUntil(h: Harness, a: Client, b: Client, seq: number) {
    const show = await showInfo(a.host);
    let i = 0;
    while (h.head() < seq) {
        const left = seq - h.head();
        const name = `N${i}`;
        const page = show.pages[1 + (i % (show.pages.length - 1))]!;
        const performers = show.marchers.slice(
            (i * 3) % 60,
            ((i * 3) % 60) + 3,
        );
        const move = (client: Client, toward: string) =>
            run(client, "movePerformers", {
                performers,
                toward,
                steps: 1,
                when: { page: page.id },
            });
        if (left >= 2)
            await atOnce(
                h,
                a,
                b,
                () => move(a, "front"),
                () =>
                    run(b, "editMarchers", {
                        marchers: [{ id: performers[0]!, name }],
                    }),
            );
        else {
            await move(a, "back");
            await h.settled([a, b]);
        }
        i++;
    }
}

betterSqliteTestWithProxy(
    "5. a third client joins after a snapshot at a checkpoint and after a replace",
    async ({ task, marchersAndPages: _ }) => {
        const [a, b] = await start(task);
        const h = harness!;
        await editUntil(h, a, b, 50);
        expect(h.head()).toBe(50);
        await assertConverged(h, [a, b], "before the snapshot");

        // 30 s idle: the referee asks A for a snapshot at 50, trusted by B's checksum there (§7)
        h.tick(31_000);
        for (let i = 0; i < 400 && !(await h.hasSnapshot(50)); i++)
            await new Promise((resolve) => setTimeout(resolve, 10));
        expect(await h.hasSnapshot(50)).toBe(true);

        // A writes outside the commands: the whole show goes as a replace, ordered at 51
        const show = await showInfo(a.host);
        // One editUntil doesn't rename
        const first = show.marchers[show.marchers.length - 1];
        await replaceWrite(a, [
            `UPDATE marchers SET name = 'Replaced' WHERE id = ${first}`,
            "UPDATE timeline_slot_destinations SET x = x + 16 WHERE id = (SELECT MIN(id) FROM timeline_slot_destinations)",
        ]);
        await h.settled([a, b]);
        expect(h.head()).toBe(51);
        expect(nameOf(b, first!)).toBe("Replaced");
        await assertConverged(h, [a, b], "after the replace");
        await editUntil(h, a, b, 55);

        // C joins: it loads the replace (the newest snapshot) and catches up from there
        const c = await harness!.join(
            "C",
            await hosts.C(uploadOf(getTempDotsPath(task))),
        );
        expect(c.engine.debugState().baseSeq).toBe(51);
        await editUntil(h, a, c, 58);
        const state = await assertConverged(h, [a, b, c], "C joined");
        expect(nameOf(c, first!)).toBe("Replaced");
        report(
            `scenario 5: head ${h.head()}, C's base ${c.engine.debugState().baseSeq}, notices ${JSON.stringify(h.noticeCounts())}, positions ${state.positions.length}`,
        );
    },
);

betterSqliteTestWithProxy(
    "6. a dropped socket with pending submits: reconnect, resend, duplicates ignored, the same show",
    async ({ task, marchersAndPages: _ }) => {
        const [a, b] = await start(task);
        const h = harness!;
        const show = await showInfo(a.host);
        const [, , p2, p3] = show.pages;
        const move = (client: Client, i: number, page = p2!) =>
            applied(client, "movePerformers", {
                performers: show.marchers.slice(i * 2, i * 2 + 2),
                toward: "front",
                steps: 1 + i,
                when: { page: page.id },
            });
        await move(a, 0);
        await h.settled();
        const head = h.head();

        // A's acknowledgements stop arriving: its next two submits are ordered, unknown to A
        a.down.hold();
        await move(a, 1);
        await move(a, 2);
        await h.until(() => h.head() === head + 2, "A's two submits ordered");
        // Then its submits stop leaving too: two more stay with A
        a.up.hold();
        await move(a, 3, p3);
        await move(a, 4, p3);
        // B edits meanwhile
        await move(b, 5);
        await h.until(() => h.head() === head + 3, "B's edit ordered");
        expect(a.engine.status().pending).toBe(4);

        // The socket drops: what A had queued is lost; it reconnects, resends 4 and 5 only
        a.transport().drop();
        a.up.release();
        a.down.release();
        await h.settled();
        expect(h.head()).toBe(head + 5);
        const resent = a.sent.filter(
            (m) => (m as { type: string }).type === "submit",
        ) as { clientSeq: number }[];
        expect(resent.map((m) => m.clientSeq)).toEqual([1, 2, 3, 4, 5, 4, 5]);

        // A resubmit of something already numbered (a client resending after a lost ack) is
        // answered with its entry, not numbered again
        const firstSubmit = a.sent.find(
            (m) => (m as { type: string }).type === "submit",
        );
        a.transport().send(firstSubmit);
        a.transport().send(resent[3]);
        await new Promise((resolve) => setTimeout(resolve, 50));
        await h.settled();
        expect(h.head()).toBe(head + 5);
        const keys = h.entries().map((e) => `${e.clientId}:${e.clientSeq}`);
        expect(new Set(keys).size).toBe(keys.length);
        expect(keys.filter((k) => k.startsWith("A:"))).toEqual([
            "A:1",
            "A:2",
            "A:3",
            "A:4",
            "A:5",
        ]);
        const state = await assertConverged(h, [a, b], "reconnect");
        report(
            `scenario 6: head ${h.head()}, log ${keys.join(" ")}, notices ${JSON.stringify(h.noticeCounts())}, positions ${state.positions.length}`,
        );
    },
);

betterSqliteTestWithProxy(
    "7. a replace competing with a command: stale_base for the replace, or the command reloads after it",
    async ({ task, marchersAndPages: _ }) => {
        const [a, b] = await start(task);
        const h = harness!;
        const show = await showInfo(a.host);
        const [, , p2] = show.pages;
        const [first, second] = show.marchers;
        const moveB = () =>
            applied(b, "movePerformers", {
                performers: show.marchers.slice(10, 14),
                toward: "back",
                steps: 2,
                when: { page: p2!.id },
            });

        // B's command is ordered before A's replace reaches the referee: stale_base, A reloads
        a.down.hold();
        const head = h.head();
        await moveB();
        await h.until(() => h.head() === head + 1, "B's command ordered");
        await replaceWrite(a, [
            `UPDATE marchers SET name = 'Lost' WHERE id = ${first}`,
        ]);
        expect(nameOf(a, first!)).toBe("Lost");
        await h.until(() => a.down.waiting >= 2, "the rejection on its way");
        a.down.release();
        await h.settled();
        expect(a.notices).toContainEqual({
            kind: "rejected",
            code: "stale_base",
            label: "replace",
        });
        expect(h.head()).toBe(head + 1);
        for (const client of [a, b])
            expect(nameOf(client, first!)).not.toBe("Lost");
        await assertConverged(h, [a, b], "stale replace");

        // A's replace is ordered first; B's command, applied locally before it, reloads after it
        b.up.hold();
        b.down.hold();
        await moveB();
        await replaceWrite(a, [
            `UPDATE marchers SET name = 'Kept' WHERE id = ${second}`,
        ]);
        await h.until(() => h.head() === head + 2, "A's replace ordered");
        b.up.release();
        b.down.release();
        await h.settled();
        expect(h.head()).toBe(head + 3);
        expect(b.notices).toContainEqual({
            kind: "reloaded",
            because: "replace",
        });
        for (const client of [a, b])
            expect(nameOf(client, second!)).toBe("Kept");
        const state = await assertConverged(h, [a, b], "replace first");
        report(
            `scenario 7: head ${h.head()}, notices ${JSON.stringify(h.noticeCounts())}, positions ${state.positions.length}`,
        );
    },
);

betterSqliteTestWithProxy(
    "8. shapes: place, edit and ungroup shapes, on their page and carried onto a later page",
    async ({ task, marchersAndPages: _ }) => {
        const [a, b] = await start(task);
        const h = harness!;
        const show = await showInfo(a.host);
        const [, , p2, p3, p4] = show.pages;
        const circle = show.marchers.slice(0, 8);
        const box = show.marchers.slice(8, 16);
        const shapeId = (outcome: unknown) =>
            (
                outcome as {
                    commandOutcome: {
                        result: { changed: { shapes: number[] } };
                    };
                }
            ).commandOutcome.result.changed.shapes[0]!;

        // A places a circle and B a box on page 2 at the same moment
        let circleId = 0;
        let boxId = 0;
        await atOnce(
            h,
            a,
            b,
            async () => {
                circleId = shapeId(
                    await applied(a, "placeShape", {
                        performers: circle,
                        when: { page: p2!.id },
                        shape: {
                            kind: "circle",
                            center: { x_steps: -16, y_steps: 30 },
                            radius_steps: 8,
                        },
                    }),
                );
            },
            async () => {
                boxId = shapeId(
                    await applied(b, "placeShape", {
                        performers: box,
                        when: { page: p2!.id },
                        shape: {
                            kind: "box",
                            center: { x_steps: 16, y_steps: 30 },
                            columns: 4,
                        },
                    }),
                );
            },
        );
        await assertConverged(h, [a, b], "two shapes placed");
        // The shapes' ids are the same on both clients (the reordered one ran again)
        const shapes = await showInfo(a.host);
        expect((await showInfo(b.host)).shapes).toEqual(shapes.shapes);
        expect(shapes.shapes).toHaveLength(2);
        [circleId, boxId] = shapes.shapes as [number, number];

        // A turns the circle while B edits the box and moves the circle's members on page 4
        await atOnce(
            h,
            a,
            b,
            () =>
                applied(a, "editShape", {
                    shape: circleId,
                    when: { page: p2!.id },
                    radius_steps: 10,
                    rotation_degrees: 30,
                }),
            async () => {
                await applied(b, "editShape", {
                    shape: boxId,
                    when: { page: p2!.id },
                    center: { x_steps: 12, y_steps: 24 },
                });
                await applied(b, "movePerformers", {
                    performers: circle,
                    toward: "front",
                    steps: 2,
                    when: { page: p4!.id },
                });
            },
        );
        await assertConverged(h, [a, b], "shapes edited");

        // Page 3 cleared: page 2's shapes carry onto it. Edited and ungrouped there (carried),
        // in Expert and in Basic
        await applied(a, "clearPositions", {
            performers: [...circle, ...box],
            page: p3!.id,
            later_pages: "keep",
        });
        await h.settled();
        await atOnce(
            h,
            a,
            b,
            () =>
                run(a, "editShape", {
                    shape: circleId,
                    when: { page: p3!.id },
                    radius_steps: 6,
                }),
            () =>
                run(
                    b,
                    "editShape",
                    {
                        shape: boxId,
                        when: { page: p3!.id },
                        rotation_degrees: 15,
                    },
                    true,
                ),
        );
        await assertConverged(h, [a, b], "carried edits");
        const latest = await showInfo(a.host);
        for (const shape of latest.shapes)
            await run(b, "ungroupShape", { shape, when: { page: p3!.id } });
        await h.settled();
        await applied(a, "ungroupShape", {
            shape: circleId,
            when: { page: p2!.id },
        });
        const state = await assertConverged(h, [a, b], "ungrouped");
        for (const client of [a, b])
            expect(client.engine.status().phase).toBe("live");
        report(
            `scenario 8: head ${h.head()}, shapes ${JSON.stringify(latest.shapes)}, notices ${JSON.stringify(h.noticeCounts())}, positions ${state.positions.length}`,
        );
    },
);
