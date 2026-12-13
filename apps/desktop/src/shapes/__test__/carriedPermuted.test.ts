// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ShapeRecipeMember } from "@/db-functions/shapeRecipes";
import { boxShape } from "../box/boxShape";
import { drawBox } from "../box/boxGeometry";
import { circleTool } from "../circle/circleTool";
import { liveTargets } from "../placed/liveBox";
import {
    boxesAt,
    membersHere,
    membershipAfter,
    ontoOwnListing,
    placedOf,
    UNGROUPED_KIND,
    withoutMembers,
    type OpenSpot,
    type PlacedBox,
    type PlacedRecipe,
} from "../placed/placedBox";
import {
    openSpotStatus,
    type OpenSpotStatus,
    type StatusSpan,
} from "../placed/openSpotStatus";
import { shapeInIsolatedMove } from "../placed/isolatedShape";
import { shapeLock } from "../placed/shapeLock";
import { placementOf } from "../tool/shapePlacement";
import type { ToolEnv } from "../tool/toolKind";
import { openTool, pointerMove, press, release } from "../tool/toolMachine";
import type { ShapeContext, XY } from "../types";

/**
 * Carried shapes keep permuted members (ADR 0006 §9.3, bean council D2): at a count a shape is
 * only carried onto, a spot is filled by any listed member standing on it, and the shape read back
 * lists each member on the spot it stands on, so its first edit there keeps everyone where they
 * stand. At the shape's own count, and whenever every member stands on its own spot or on none,
 * nothing changes.
 */

const STEP = 10;
const half = STEP / 2;
const snapHalf = (v: number) => Math.round(v / half) * half;
const env: ToolEnv = {
    stepPx: STEP,
    snap: true,
    constrain: false,
    gridSnap: (p) => ({ x: snapHalf(p.x), y: snapHalf(p.y) }),
    hitRadius: 3,
};
const ctx: ShapeContext = { stepPx: STEP, snapPoint: (p) => p };
const FAR: XY = { x: 900, y: 900 };

/** A circle of `n` marchers (ids 1..n) placed at count 8: the owner's circle on page 2 */
function circle(n = 8): PlacedRecipe {
    let t = openTool(
        circleTool,
        Array.from({ length: n }, (_, i) => ({
            id: i + 1,
            at: { x: 300 + i * 7, y: 300 },
            drillRank: i,
        })),
    );
    t = press(t, { x: 100, y: 100 }, env);
    t = pointerMove(t, { x: 126, y: 100 }, env);
    t = release(t, ctx);
    const placement = placementOf(t, ctx)!;
    return {
        ...placement.recipe,
        id: 1,
        beat: 8,
        shapeKey: 1,
        members: placement.members,
        params: JSON.parse(JSON.stringify(placement.recipe.params)),
    };
}

const spotOf = (r: PlacedRecipe, id: number): XY => {
    const m = r.members.find((x) => x.marcherId === id)!;
    return { x: m.x, y: m.y };
};

/** Everyone on their own spot, then `moves` applied */
function standing(
    r: PlacedRecipe,
    moves: Record<number, XY | undefined> = {},
): Map<number, XY | undefined> {
    const at = new Map<number, XY | undefined>(
        r.members.map((m) => [m.marcherId, { x: m.x, y: m.y }]),
    );
    for (const [id, p] of Object.entries(moves)) at.set(Number(id), p);
    return at;
}

/** Members 1 and 2 swapped by hand */
const swapped = (r: PlacedRecipe) =>
    standing(r, { 1: spotOf(r, 2), 2: spotOf(r, 1) });

const read = (
    recipes: readonly PlacedRecipe[],
    beat: number,
    at: ReadonlyMap<number, XY | undefined>,
) => boxesAt({ recipes, beat, positionOf: (id) => at.get(id) });

/** Where `box` lists marcher `id` */
const listedAt = (box: PlacedBox, id: number): XY => {
    const m = box.recipe.members.find((x) => x.marcherId === id)!;
    return { x: m.x, y: m.y };
};

describe("a carried shape with members swapped by hand", () => {
    it("stays whole at a count it's carried onto, each member listed on the spot it stands on", () => {
        const r = circle();
        const at = swapped(r);
        const [box, ...rest] = read([r], 16, at);
        expect(rest).toEqual([]);
        expect(box!.open).toEqual([]);
        expect(membersHere(box!)).toHaveLength(8);
        for (const m of box!.recipe.members)
            expect({ x: m.x, y: m.y }).toEqual(at.get(m.marcherId));
        // The spots themselves are the shape's own, each listed once
        const slots = (members: readonly ShapeRecipeMember[]) =>
            [...members]
                .map((m) => `${m.slot}:${m.x}:${m.y}`)
                .sort()
                .join();
        expect(slots(box!.recipe.members)).toBe(slots(r.members));
        // Members in the order they were listed, only their spots changed
        expect(box!.recipe.members.map((m) => m.marcherId)).toEqual(
            r.members.map((m) => m.marcherId),
        );
        expect(box!.recipe.members[0]!.slot).toBe(r.members[1]!.slot);
        // The recipe read back is still the stored mark's
        expect(box!.recipe.id).toBe(r.id);
        expect(box!.endBeat).toBe(8);
    });

    it("is unchanged at the shape's own count: a member off its own spot is an open spot there", () => {
        const r = circle();
        const [box] = read([r], 8, swapped(r));
        expect(box!.recipe).toBe(r);
        expect(box!.open.map((o) => o.marcherId)).toEqual([1, 2]);
        expect(box!.open[0]).toEqual({ ...r.members[0]!, taken: false });
    });

    it("shows when every member has moved round one spot (here was 0 before)", () => {
        const r = circle(4);
        // Each member on the next one's spot
        const at = standing(
            r,
            Object.fromEntries(
                r.members.map((m, i) => [
                    m.marcherId,
                    spotOf(r, r.members[(i + 1) % 4]!.marcherId),
                ]),
            ),
        );
        const [box] = read([r], 16, at);
        expect(box).toBeDefined();
        expect(box!.open).toEqual([]);
        expect(read([r], 8, at)).toEqual([]);
    });

    it("names who is missing on the spot left open: its own member first, then the one away", () => {
        const r = circle(4);
        // 1 stands on 2's spot, 2 is away: 1's spot is open, and it's 2 who is missing
        const [box] = read([r], 16, standing(r, { 1: spotOf(r, 2), 2: FAR }));
        // Its status is worked out from 2's own spot (did 2 leave it? is it on its way?)
        expect(box!.open).toEqual([
            {
                ...r.members[0]!,
                marcherId: 2,
                taken: false,
                own: spotOf(r, 2),
            },
        ]);
        expect(listedAt(box!, 1)).toEqual(spotOf(r, 2));
        expect(listedAt(box!, 2)).toEqual(spotOf(r, 1));
        expect(membersHere(box!).map((m) => m.marcherId)).toEqual([1, 3, 4]);
        // 3 is away too, on its own spot's ring as before
        const [again] = read(
            [r],
            16,
            standing(r, { 1: spotOf(r, 2), 2: FAR, 3: FAR }),
        );
        expect(again!.open.map((o) => [o.marcherId, o.slot])).toEqual([
            [2, r.members[0]!.slot],
            [3, r.members[2]!.slot],
        ]);
    });

    it("fills a spot once: a second member on it is away", () => {
        const r = circle(4);
        // 1 and 2 both stand on 3's spot, 3 is away
        const [box] = read(
            [r],
            16,
            standing(r, { 1: spotOf(r, 3), 2: spotOf(r, 3), 3: FAR }),
        );
        expect(membersHere(box!).map((m) => m.marcherId)).toEqual([1, 4]);
        expect(box!.open).toHaveLength(2);
        expect(listedAt(box!, 1)).toEqual(spotOf(r, 3));
        expect(new Set(box!.open.map((o) => o.marcherId))).toEqual(
            new Set([2, 3]),
        );
    });

    it("doesn't fill a spot whose marcher a later shape took: that stays empty", () => {
        const r = circle(4);
        const late: PlacedRecipe = {
            ...r,
            id: 2,
            shapeKey: 2,
            beat: 12,
            members: [{ marcherId: 1, slot: 0, x: 500, y: 500 }],
            params: { ...(r.params as object), spots: 1 },
        };
        // 2 stands on 1's old spot, which the later shape emptied
        const at = standing(r, { 1: { x: 500, y: 500 }, 2: spotOf(r, 1) });
        const box = read([r, late], 16, at).find((b) => b.recipe.id === 1)!;
        expect(box.open.map((o) => [o.marcherId, o.taken])).toEqual([
            [1, true],
            [2, false],
        ]);
        expect(box.recipe.members.map((m) => m.marcherId)).toEqual([2, 3, 4]);
        expect(listedAt(box, 2)).toEqual(spotOf(r, 2));
    });
});

describe("the first edit at a carried count", () => {
    it("keeps everyone where they stand when the shape is moved", () => {
        const r = circle();
        const at = swapped(r);
        const [box] = read([r], 16, at);
        const frame = box!.kind.frameOf(box!.params, box!.spots);
        const moved = box!.kind.withFrame(box!.params, box!.spots, {
            ...frame,
            center: { x: frame.center.x + 20, y: frame.center.y },
        });
        const { members } = liveTargets(box!, moved, ctx);
        for (const m of members) {
            const was = at.get(m.marcherId)!;
            expect(m.x).toBeCloseTo(was.x + 20, 9);
            expect(m.y).toBeCloseTo(was.y, 9);
        }
    });

    it("keeps everyone's place round the circle when it grows", () => {
        const r = circle();
        const [box] = read([r], 16, swapped(r));
        const params = box!.params as { interval: number };
        const bigger = { ...params, interval: params.interval * 2 };
        const { members } = liveTargets(box!, bigger, ctx);
        // The circle did grow: nobody is where they were
        for (const m of members) {
            const was = listedAt(box!, m.marcherId);
            expect(Math.hypot(m.x - was.x, m.y - was.y)).toBeGreaterThan(1);
        }
        for (const m of members)
            expect(m.slot).toBe(
                box!.recipe.members.find((x) => x.marcherId === m.marcherId)!
                    .slot,
            );
        // 1 now has 2's old place, and the other way round
        const slot = (id: number) =>
            members.find((m) => m.marcherId === id)!.slot;
        expect(slot(1)).toBe(r.members[1]!.slot);
        expect(slot(2)).toBe(r.members[0]!.slot);
    });

    it("drags of members swapping spots on a carried page change nobody's membership", () => {
        const r = circle(4);
        const [box] = read([r], 16, standing(r));
        const swap = new Map([
            [1, spotOf(r, 2)],
            [2, spotOf(r, 1)],
        ]);
        expect(membershipAfter(box!, swap, true)).toEqual({ type: "none" });
        // At the shape's own count they leave, as before
        expect(membershipAfter(box!, swap)).toEqual({
            type: "leave",
            left: [1, 2],
        });
    });

    it("a member dragged onto another's open spot on a carried page fills it", () => {
        const r = circle(4);
        const [box] = read([r], 16, standing(r, { 2: FAR }));
        expect(
            membershipAfter(box!, new Map([[1, spotOf(r, 2)]]), true),
        ).toEqual({ type: "none" });
    });

    it("only the member dragged off every spot leaves, the others listed where they land", () => {
        const r = circle(4);
        const [box] = read([r], 16, standing(r));
        const change = membershipAfter(
            box!,
            new Map([
                [1, spotOf(r, 2)],
                [2, FAR],
            ]),
            true,
        );
        expect(change.type).toBe("leave");
        if (change.type !== "leave") return;
        expect(change.left).toEqual([2]);
        const kept = withoutMembers(
            { ...box!.recipe, members: change.relisted! },
            change.left,
        );
        expect(kept.members.map((m) => [m.marcherId, m.slot])).toEqual([
            [1, r.members[1]!.slot],
            [3, r.members[2]!.slot],
            [4, r.members[3]!.slot],
        ]);
        expect((kept.params as { spots: number }).spots).toBe(4);
    });

    it("moves a swapped shape whole when every member is dragged the same way", () => {
        const r = circle(4);
        const at = swapped(r);
        const [box] = read([r], 16, at);
        const drag = new Map(
            [...at].map(([id, p]) => [id, { x: p!.x + 10, y: p!.y }] as const),
        );
        expect(membershipAfter(box!, drag, true)).toEqual({
            type: "move",
            delta: { x: 10, y: 0 },
        });
    });
});

describe("open-ring statuses beside members swapped by hand", () => {
    // Marcher 3's spot is open; 1 and 2 swapped (at the carried count only: at the shape's own
    // count they'd be open too). Its status is worked out from its own moves, as before.
    const r = circle(4);
    const spot3 = spotOf(r, 3);
    const MARK = 8;
    const span = (
        start: number,
        end: number,
        assignmentEnd: number | null = end,
    ): StatusSpan => ({ start, end, kind: "founding", assignmentEnd });

    const cases: {
        name: string;
        beat: number;
        spans: StatusSpan[];
        positionAt: (beat: number) => XY;
        taken?: boolean;
        want: OpenSpotStatus;
    }[] = [
        {
            name: "on the way",
            beat: 16,
            spans: [span(12, 20)],
            positionAt: (b) => (b >= 20 ? spot3 : FAR),
            want: { kind: "onTheWay", at: 20 },
        },
        {
            name: "late",
            beat: MARK,
            spans: [span(4, 10)],
            positionAt: (b) => (b >= 10 ? spot3 : FAR),
            want: { kind: "late", at: 10 },
        },
        {
            name: "taken over",
            beat: 16,
            spans: [span(4, 6, MARK)],
            positionAt: () => FAR,
            want: { kind: "takenOver", at: 6 },
        },
        {
            name: "left",
            beat: 16,
            spans: [span(0, MARK), span(10, 14)],
            positionAt: (b) => (b <= 10 ? spot3 : FAR),
            want: { kind: "left", at: 10 },
        },
        {
            name: "away",
            beat: 16,
            spans: [],
            positionAt: () => FAR,
            want: { kind: "away" },
        },
    ];

    for (const c of cases)
        it(`still says ${c.name}, on the open member's own spot`, () => {
            const rings = (moves: Record<number, XY>) => {
                const [box] = read(
                    [r],
                    c.beat,
                    standing(r, { ...moves, 3: c.positionAt(c.beat) }),
                );
                return box!.open
                    .filter((o) => o.marcherId === 3)
                    .map((spot) => ({
                        spot,
                        status: openSpotStatus({
                            spot,
                            markBeat: MARK,
                            beat: c.beat,
                            spans: c.spans,
                            positionAt: c.positionAt,
                        }),
                    }));
            };
            const plain = rings({});
            const withSwap = rings({ 1: spotOf(r, 2), 2: spotOf(r, 1) });
            expect(plain).toHaveLength(1);
            expect(plain[0]!.status).toEqual(c.want);
            expect(withSwap).toEqual(plain);
            expect(withSwap[0]!.spot).toEqual({
                ...r.members[2]!,
                taken: false,
            });
        });

    it("still says empty for a spot a later shape took", () => {
        const late: PlacedRecipe = {
            ...r,
            id: 2,
            shapeKey: 2,
            beat: 12,
            members: [{ marcherId: 3, slot: 0, x: 500, y: 500 }],
            params: { ...(r.params as object), spots: 1 },
        };
        const at = standing(r, {
            1: spotOf(r, 2),
            2: spotOf(r, 1),
            3: { x: 500, y: 500 },
        });
        const box = read([r, late], 16, at).find((b) => b.recipe.id === 1)!;
        const [ring] = box.open;
        expect(ring).toEqual({ ...r.members[2]!, taken: true });
        expect(
            openSpotStatus({
                spot: ring!,
                markBeat: MARK,
                beat: 16,
                spans: [],
                positionAt: () => FAR,
            }),
        ).toEqual({ kind: "empty" });
    });
});

describe("the isolation lock with members swapped by hand", () => {
    const r = circle(4);
    const [carried] = read([r], 16, swapped(r));
    const ids = [1, 2, 3, 4];

    it("still locks a carried shape while a move ending on its page is isolated", () => {
        const move = { end: 16, marcherIds: new Set(ids) };
        expect(shapeInIsolatedMove(carried!, move)).toBe(false);
        expect(shapeLock(carried!, move)).toBe("isolated");
    });

    it("locks it when its own count's move leaves out a swapped member, and not when it holds all", () => {
        expect(
            shapeLock(carried!, { end: 8, marcherIds: new Set([1, 3, 4]) }),
        ).toBe("isolated");
        expect(
            shapeLock(carried!, { end: 8, marcherIds: new Set(ids) }),
        ).toBeNull();
    });
});

describe("only the mark in force fills by anyone", () => {
    it("keeps the own-spot rule for a mark a later mark of the same shape replaced", () => {
        const r = circle(4);
        // Page 3's own mark lists 3 and 4 only: 1 and 2 left it, and now stand on each other's
        // page 2 spots
        const page3: PlacedRecipe = {
            ...r,
            id: 2,
            beat: 16,
            members: r.members.slice(2),
        };
        const at = swapped(r);
        for (const beat of [16, 24]) {
            const shown = read([r, page3], beat, at);
            expect(shown.map((b) => b.recipe.id)).toEqual([2]);
            expect(shown[0]!.carried).toBe(beat === 24 ? true : undefined);
        }
        // Without page 3's mark, page 2's is in force and fills as before
        expect(read([r], 24, at)[0]!.carried).toBe(true);
    });

    it("isn't fooled by another shape's later mark", () => {
        const r = circle(4);
        const other: PlacedRecipe = {
            ...r,
            id: 2,
            shapeKey: 2,
            beat: 16,
            members: [{ marcherId: 9, slot: 0, x: 900, y: 0 }],
            params: { ...(r.params as object), spots: 1 },
        };
        const at = swapped(r);
        at.set(9, { x: 900, y: 0 });
        const box = read([r, other], 24, at).find((b) => b.recipe.id === 1)!;
        expect(box.open).toEqual([]);
    });
});

describe("statuses when someone else fills the spot", () => {
    // 2 walked off its spot at count 10; 1 stepped onto it. The ring left open is 1's old spot,
    // naming 2, whose status is worked out from 2's own spot
    const r = circle(4);
    const spot2 = spotOf(r, 2);
    const span = (start: number, end: number): StatusSpan => ({
        start,
        end,
        kind: "founding",
        assignmentEnd: end,
    });
    const ring = (positionOf2: XY) => {
        const [box] = read([r], 16, standing(r, { 1: spot2, 2: positionOf2 }));
        expect(box!.open).toHaveLength(1);
        expect(box!.open[0]!.marcherId).toBe(2);
        expect(box!.open[0]!.slot).toBe(r.members[0]!.slot);
        return box!.open[0]!;
    };

    it("says left, from its own spot", () => {
        expect(
            openSpotStatus({
                spot: ring(FAR),
                markBeat: 8,
                beat: 16,
                spans: [span(0, 8), span(10, 14)],
                positionAt: (b) => (b <= 10 ? spot2 : FAR),
            }),
        ).toEqual({ kind: "left", at: 10 });
    });

    it("says on the way, to its own spot", () => {
        expect(
            openSpotStatus({
                spot: ring(FAR),
                markBeat: 8,
                beat: 16,
                spans: [span(12, 20)],
                positionAt: (b) => (b >= 20 ? spot2 : FAR),
            }),
        ).toEqual({ kind: "onTheWay", at: 20 });
    });
});

describe("a save onto the mark itself keeps its own listing", () => {
    const own: ShapeRecipeMember[] = [
        { marcherId: 1, slot: 0, x: 0, y: 0 },
        { marcherId: 2, slot: 1, x: 10, y: 0 },
        { marcherId: 3, slot: 2, x: 20, y: 0 },
    ];
    // The edit's targets for members read where they stand (1 and 2 swapped), moved 5 down
    const targets = [
        { marcherId: 1, slot: 1, x: 10, y: 5 },
        { marcherId: 2, slot: 0, x: 0, y: 5 },
        { marcherId: 3, slot: 2, x: 20, y: 5 },
    ];

    it("puts each member on its own slot, where the edit puts that slot", () => {
        expect(ontoOwnListing(targets, own)).toEqual([
            { marcherId: 1, slot: 0, x: 0, y: 5 },
            { marcherId: 2, slot: 1, x: 10, y: 5 },
            { marcherId: 3, slot: 2, x: 20, y: 5 },
        ]);
    });

    it("leaves the targets as they are with no own listing, or one it can't keep", () => {
        expect(ontoOwnListing(targets, undefined)).toBe(targets);
        // Another set of members (one removed)
        const fewer = targets.slice(1);
        expect(ontoOwnListing(fewer, own)).toBe(fewer);
        const elsewhere = targets.map((t) => ({ ...t, slot: t.slot + 5 }));
        expect(ontoOwnListing(elsewhere, own)).toBe(elsewhere);
    });
});

describe("cost", () => {
    it("reads a big carried shape with everyone off their spots in about linear time", () => {
        const n = 20000;
        const ids = Array.from({ length: n }, (_, i) => i + 1);
        const members = ids.map((marcherId, i) => ({
            marcherId,
            slot: i,
            x: (i % 200) * 2,
            y: Math.floor(i / 200) * 2,
        }));
        const r: PlacedRecipe = {
            ...circle(4),
            members,
            params: { ...(circle(4).params as object), spots: n },
        };
        // Mid-move: everyone half a step off, except one on a spot so the shape shows
        const at = new Map(
            members.map((m, i) => [
                m.marcherId,
                i === 0 ? { x: m.x, y: m.y } : { x: m.x + 0.5, y: m.y },
            ]),
        );
        const start = performance.now();
        const [box] = read([r], 16, at);
        const took = performance.now() - start;
        expect(box!.open).toHaveLength(n - 1);
        expect(took).toBeLessThan(1500);
    });
});

// ---------------------------------------------------------------------------------------------
// Parity: when every member stands on its own spot (or on none), `boxesAt` is what it was.

/** `boxesAt` as it was before carried shapes kept permuted members, the oracle */
function boxesAtBefore({
    recipes,
    beat,
    positionOf,
}: {
    recipes: readonly PlacedRecipe[];
    beat: number;
    positionOf: (marcherId: number) => XY | undefined;
}): PlacedBox[] {
    const same = (a: XY, b: XY) =>
        Math.abs(a.x - b.x) <= 0.01 && Math.abs(a.y - b.y) <= 0.01;
    type C =
        | (Omit<PlacedBox, "open"> & { ungrouped?: undefined })
        | { recipe: PlacedRecipe; endBeat: number; ungrouped: true };
    const candidates: C[] = [];
    for (const recipe of recipes) {
        const endBeat = recipe.beat;
        if (endBeat > beat + 1e-9) continue;
        if (recipe.members.length === 0) continue;
        if (recipe.kind === UNGROUPED_KIND) {
            candidates.push({ recipe, endBeat, ungrouped: true });
            continue;
        }
        const box = placedOf(recipe);
        if (box) candidates.push({ recipe, ...box, endBeat });
    }
    candidates.sort((a, b) => b.endBeat - a.endBeat);
    const claimed = new Set<number>();
    const out: PlacedBox[] = [];
    for (const box of candidates) {
        if (box.ungrouped) {
            for (const m of box.recipe.members) claimed.add(m.marcherId);
            continue;
        }
        const members: ShapeRecipeMember[] = [];
        const open: OpenSpot[] = [];
        let here = 0;
        for (const m of box.recipe.members) {
            if (claimed.has(m.marcherId)) {
                open.push({ ...m, taken: true });
                continue;
            }
            members.push(m);
            const p = positionOf(m.marcherId);
            if (p !== undefined && same(p, m)) here++;
            else open.push({ ...m, taken: false });
        }
        for (const m of members) claimed.add(m.marcherId);
        if (here === 0) continue;
        out.push({
            ...box,
            recipe:
                members.length === box.recipe.members.length
                    ? box.recipe
                    : { ...box.recipe, members },
            open,
        });
    }
    return out;
}

/** A small seeded random number generator (mulberry32) */
function random(seed: number): () => number {
    let a = seed;
    return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** A box of the marchers `ids`, drawn at `origin`, placed at count `beat` */
function boxRecipe(
    id: number,
    ids: readonly number[],
    origin: XY,
    beat: number,
    shapeKey = id,
): PlacedRecipe {
    const n = ids.length;
    const params = drawBox(
        origin,
        { x: origin.x + 40, y: origin.y + 40 },
        n,
        env,
    )!;
    const slots = boxShape.generate(params, n, ctx);
    return {
        id,
        beat,
        shapeKey,
        kind: "block",
        kindVersion: 1,
        params: { ...params, spots: n },
        orderMode: "nearest",
        reverse: false,
        members: ids.map((marcherId, i) => ({
            marcherId,
            slot: i,
            x: slots[i]!.x,
            y: slots[i]!.y,
        })),
    };
}

/** A random show of shapes over marchers 1..12: marks of one shape, other shapes, ungrouped marks */
function randomShow(rand: () => number): PlacedRecipe[] {
    const pick = (ids: number[]) => ids.filter(() => rand() < 0.7).slice(0, 9);
    const all = Array.from({ length: 12 }, (_, i) => i + 1);
    const recipes: PlacedRecipe[] = [];
    const count = 1 + Math.floor(rand() * 4);
    for (let i = 0; i < count; i++) {
        const ids = pick(all);
        if (ids.length === 0) continue;
        const beat = Math.floor(rand() * 4) * 8;
        const origin = {
            x: Math.floor(rand() * 4) * 100,
            y: Math.floor(rand() * 2) * 100,
        };
        const later = rand() < 0.3 && recipes.length > 0;
        let r = boxRecipe(
            i + 1,
            ids,
            origin,
            beat,
            later ? recipes[0]!.shapeKey : i + 1,
        );
        // Some with holes
        if (rand() < 0.2 && ids.length > 1) r = withoutMembers(r, [ids[0]!]);
        if (rand() < 0.15) r = { ...r, kind: UNGROUPED_KIND, params: {} };
        recipes.push(r);
    }
    return recipes;
}

describe("parity: everyone on their own spot or on none", () => {
    it("reads back exactly what it did before, on random shows at every count", () => {
        const rand = random(2026_12_13);
        let compared = 0;
        for (let run = 0; run < 400; run++) {
            const recipes = randomShow(rand);
            // Each marcher's own spot in the latest shape listing it, or somewhere on no spot
            const spots = new Map<number, XY>();
            for (const r of [...recipes].sort((a, b) => a.beat - b.beat))
                for (const m of r.members)
                    spots.set(m.marcherId, { x: m.x, y: m.y });
            for (const beat of [0, 4, 8, 12, 16, 24, 40]) {
                const at = new Map<number, XY | undefined>();
                for (const [id, spot] of spots) {
                    const roll = rand();
                    at.set(
                        id,
                        roll < 0.6
                            ? spot
                            : roll < 0.75
                              ? { x: spot.x + 0.02, y: spot.y }
                              : roll < 0.9
                                ? { x: 2000 + id, y: 2000 }
                                : undefined,
                    );
                }
                // Not on another shape's spot either: an earlier mark's spot is someone's too
                const onSomeoneElses = recipes.some((r) =>
                    r.members.some((m) =>
                        [...at].some(
                            ([id, p]) =>
                                id !== m.marcherId &&
                                p !== undefined &&
                                Math.abs(p.x - m.x) <= 0.01 &&
                                Math.abs(p.y - m.y) <= 0.01,
                        ),
                    ),
                );
                if (onSomeoneElses) continue;
                const args = {
                    recipes,
                    beat,
                    positionOf: (id: number) => at.get(id),
                };
                // `carried` is new: whether the box is its shape's mark in force at a carried count
                const now = boxesAt(args).map(
                    ({ carried: _carried, ...box }) => box,
                );
                expect(now).toEqual(boxesAtBefore(args));
                compared++;
            }
        }
        expect(compared).toBeGreaterThan(1000);
    });

    it("reads back the very same recipe object when nobody is re-listed", () => {
        const r = circle();
        const at = standing(r, { 3: FAR });
        expect(read([r], 16, at)[0]!.recipe).toBe(r);
    });
});

describe("permuted members, at random", () => {
    it("lists every member once, on one of the shape's spots, and on the one it stands on if any", () => {
        const rand = random(42);
        for (let run = 0; run < 300; run++) {
            const r = circle(2 + Math.floor(rand() * 10));
            const spots = r.members.map((m) => ({ x: m.x, y: m.y }));
            const at = new Map<number, XY | undefined>(
                r.members.map((m) => {
                    const roll = rand();
                    return [
                        m.marcherId,
                        roll < 0.7
                            ? spots[Math.floor(rand() * spots.length)]
                            : roll < 0.9
                              ? FAR
                              : undefined,
                    ];
                }),
            );
            const [box] = read([r], 16, at);
            const filled = new Set(
                [...at.values()].flatMap((p) =>
                    p && spots.some((s) => s.x === p.x && s.y === p.y)
                        ? [`${p.x},${p.y}`]
                        : [],
                ),
            );
            if (filled.size === 0) {
                expect(box).toBeUndefined();
                continue;
            }
            const members = box!.recipe.members;
            expect(members.map((m) => m.marcherId)).toEqual(
                r.members.map((m) => m.marcherId),
            );
            expect(new Set(members.map((m) => m.slot)).size).toBe(
                members.length,
            );
            expect(box!.open).toHaveLength(r.members.length - filled.size);
            const away = new Set(box!.open.map((o) => o.marcherId));
            for (const m of members) {
                if (away.has(m.marcherId)) continue;
                expect({ x: m.x, y: m.y }).toEqual(at.get(m.marcherId));
            }
        }
    });
});
