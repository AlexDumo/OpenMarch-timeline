// @vitest-environment node
import { describe, expect, it } from "vitest";
import { circleTool } from "../circle/circleTool";
import {
    judgeDrag,
    type DragJudgement,
    type Landing,
    type MarkRide,
} from "../placed/dragJudge";
import {
    boxesAt,
    movedBox,
    onSpot,
    withoutMembers,
    type PlacedBox,
    type PlacedRecipe,
    type StoredParams,
} from "../placed/placedBox";
import { recipeCount, sameCount } from "../placed/recipeCount";
import { placementOf } from "../tool/shapePlacement";
import type { ToolEnv } from "../tool/toolKind";
import { openTool, pointerMove, press, release } from "../tool/toolMachine";
import type { ShapeContext, XY } from "../types";

/**
 * **The membership rule's invariants over random shows** (ADR 0006 §9.3; `membership-rule.md`
 * section 2, "What can never happen"), the design model's fuzz run on the app's own judge
 * (`judgeDrag`) and read rule (`boxesAt`). A show here is what the rule needs and no more: starting
 * spots, rows (one marcher's move: start, end, end spot) and Held spans, dragged as the app's
 * write does it (ADR 0012 §8.4: a Held marcher with the start flag before its hold has the whole
 * hold moved; otherwise it walks over the window). The judgement is applied as
 * `boxMembershipEdit` writes it. `MEMBERSHIP_FUZZ_RUNS` sets the number of shows (500 by default).
 *
 * Besides the two circles, a show may have a group placed over some circle members where they
 * stand, with others walking in, and a drag may have marchers Basic doesn't move (locked on the
 * page: their moves are refused, and they leave a shape that more than half of those standing in
 * it move whole).
 */

const RUNS = Number(process.env.MEMBERSHIP_FUZZ_RUNS ?? 500);
const EPS = 1e-9;
const plus = (p: XY, d: XY): XY => ({ x: p.x + d.x, y: p.y + d.y });
const minus = (p: XY, q: XY): XY => ({ x: p.x - q.x, y: p.y - q.y });

interface Row {
    start: number;
    end: number;
    to: XY;
}
interface Span {
    start: number;
    end: number;
}

/** Starting spots, rows and Held spans: where each marcher stands at a count */
class Show {
    readonly homes: Map<number, XY>;
    readonly rows = new Map<number, Row[]>();
    readonly holds = new Map<number, Span[]>();
    constructor(homes: ReadonlyMap<number, XY>) {
        this.homes = new Map(homes);
        for (const id of this.homes.keys()) {
            this.rows.set(id, []);
            this.holds.set(id, []);
        }
    }
    clone(): Show {
        const s = new Show(this.homes);
        for (const [id, rows] of this.rows)
            s.rows.set(
                id,
                rows.map((r) => ({ ...r })),
            );
        for (const [id, hs] of this.holds)
            s.holds.set(
                id,
                hs.map((h) => ({ ...h })),
            );
        return s;
    }
    /** Where `id` stands at count `c`; mid-move it is on the way (a straight line) */
    pos(id: number, c: number): XY {
        const rows = [...this.rows.get(id)!].sort((a, b) => a.end - b.end);
        let at = this.homes.get(id)!;
        for (const r of rows) {
            if (r.end <= c + EPS) at = r.to;
            else if (r.start < c - EPS) {
                const t = (c - r.start) / (r.end - r.start);
                return {
                    x: at.x + (r.to.x - at.x) * t,
                    y: at.y + (r.to.y - at.y) * t,
                };
            } else break;
        }
        return at;
    }
    /** The count `id` next starts moving at, from `c` on: it stands still until then */
    standsUntil(id: number, c: number): number {
        const starts = this.rows
            .get(id)!
            .map((r) => r.start)
            .filter((s) => s >= c - EPS);
        return starts.length ? Math.min(...starts) : Infinity;
    }
    /**
     * A drag at count `B` with the window starting at `S`; each dragged marcher's landing. Held at
     * `B` with the window starting before the hold: the whole hold moves (its arrival, or the
     * starting spot). Otherwise it walks over `[S, B)`, the rest of a hold going on from there.
     * `B === 0` sets starting spots.
     */
    drag(
        B: number,
        S: number,
        moves: readonly { marcherId: number; x: number; y: number }[],
    ): Map<number, Landing> {
        const landings = new Map<number, Landing>();
        for (const { marcherId: id, x, y } of moves) {
            const to = { x, y };
            let at = B;
            if (B === 0) this.homes.set(id, to);
            else {
                const holds = this.holds.get(id)!;
                const hold = holds.find((h) => h.start < B && B <= h.end);
                if (hold && S < hold.start) {
                    const arrival = this.rows
                        .get(id)!
                        .find((r) => sameCount(r.end, hold.start));
                    if (arrival) {
                        arrival.to = to;
                        at = hold.start;
                    } else {
                        this.homes.set(id, to);
                        at = 0;
                    }
                } else {
                    if (hold) {
                        holds.splice(holds.indexOf(hold), 1);
                        if (S > hold.start)
                            holds.push({ start: hold.start, end: S });
                        if (hold.end > B)
                            holds.push({ start: B, end: hold.end });
                    }
                    // A move written over a hold trims it
                    for (const h of [...holds]) {
                        if (h.start === B || !(h.start < B && S < h.end))
                            continue;
                        if (h.start < S) h.end = S;
                        else holds.splice(holds.indexOf(h), 1);
                    }
                    // The window's move plays over what it covers
                    this.rows.set(
                        id,
                        this.rows
                            .get(id)!
                            .filter((r) => !(r.end > S && r.end <= B + EPS)),
                    );
                    this.rows.get(id)!.push({ start: S, end: B, to });
                }
            }
            landings.set(id, { at, until: this.standsUntil(id, at), to });
        }
        return landings;
    }
}

const STEP = 10;
const env: ToolEnv = {
    stepPx: STEP,
    snap: false,
    constrain: false,
    gridSnap: (p) => p,
    hitRadius: 3,
};
const ctx: ShapeContext = { stepPx: STEP, snapPoint: (p) => p };

/** A circle of `ids` (radius 40) about `center`: its params and spots, as the circle tool places it */
function circle(ids: readonly number[], center: XY, from: (id: number) => XY) {
    let t = openTool(
        circleTool,
        ids.map((id, i) => ({ id, at: from(id), drillRank: i })),
    );
    t = press(t, center, env);
    t = pointerMove(t, { x: center.x + 40, y: center.y }, env);
    t = release(t, ctx);
    return placementOf(t, ctx)!;
}

/** `judgement` written as `boxMembershipEdit` writes it: refits in place, saves at the playhead */
function applied(
    marks: readonly PlacedRecipe[],
    judgement: DragJudgement,
    B: number,
    newId: () => number,
): PlacedRecipe[] {
    const refitted = new Map(
        judgement.refits.map((r) => [r.recipe.id, r.after]),
    );
    let out = marks
        .map((r) => refitted.get(r.id) ?? r)
        .filter((r) => r.members.length > 0);
    for (const { box, change, refused, own } of judgement.saves) {
        const saved =
            change.type === "move"
                ? movedBox(box, change.delta)
                : withoutMembers(
                      change.relisted
                          ? { ...box.recipe, members: change.relisted }
                          : box.recipe,
                      change.left,
                  );
        const params = saved.params as StoredParams;
        const members = saved.members
            .filter((m) => !refused.includes(m.marcherId))
            .sort((a, b) => a.slot - b.slot);
        if (own)
            out = out.map((r) =>
                r.id === box.recipe.id ? { ...r, params, members } : r,
            );
        else {
            const { ownMembers: _, ...recipe } = box.recipe;
            out.push({ ...recipe, id: newId(), beat: B, params, members });
        }
    }
    return out.filter((r) => r.members.length > 0);
}

const inForceAt = (B: number) => (b: PlacedBox) =>
    b.carried === true || sameCount(recipeCount(b.recipe), B);

/**
 * Every broken invariant in `runs` random shows (the model's `fuzz`, seeded the same), and how
 * much of the rule they exercised
 */
function fuzz(runs: number, ride: MarkRide) {
    let seed = 12345;
    const rnd = () =>
        (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
    const some = <T>(xs: readonly T[], p: number) => xs.filter(() => rnd() < p);
    const pages = [1, 9, 17, 25, 33, 41];
    const D = { x: 30, y: 10 };
    const FAR = { x: 600, y: 600 };
    const broken: string[] = [];
    const seen = {
        drags: 0,
        moved: 0,
        left: 0,
        relisted: 0,
        saved: 0,
        /** Drags where a shape moved whole without a member Basic didn't move */
        refused: 0,
        /** Drags where a shape with members Basic didn't move was judged on the moves written */
        kept: 0,
        /** Drags that reached a mark of the group over standing members */
        grouped: 0,
    };
    for (let run = 0; run < runs; run++) {
        const show = new Show(
            new Map(
                Array.from({ length: 16 }, (_, i) => [
                    i,
                    { x: 10 * i, y: 500 },
                ]),
            ),
        );
        let marks: PlacedRecipe[] = [];
        const counter = { next: 1 };
        const place = (
            ids: readonly number[],
            c: number,
            center: XY,
            start: number,
        ) => {
            const p = circle(ids, center, (id) => show.pos(id, c));
            for (const m of p.members) {
                const to = { x: m.x, y: m.y };
                if (c === 0) show.homes.set(m.marcherId, to);
                else show.rows.get(m.marcherId)!.push({ start, end: c, to });
            }
            const id = counter.next++;
            marks.push({
                ...p.recipe,
                params: JSON.parse(JSON.stringify(p.recipe.params)),
                id,
                beat: c,
                shapeKey: id,
                members: [...p.members].sort((x, y) => x.slot - y.slot),
            });
        };
        /**
         * A group of its own at count `c` (a block's mark): `stay` listed where they stand there,
         * `walk` walking in over `[start, c)` to spots of their own
         */
        const group = (
            stay: readonly number[],
            walk: readonly number[],
            c: number,
            start: number,
        ) => {
            const spots = [
                ...stay.map((id) => ({ id, at: show.pos(id, c) })),
                ...walk.map((id, n) => ({
                    id,
                    at: { x: 400 + 10 * n, y: 200 },
                })),
            ];
            for (const id of walk)
                show.rows.get(id)!.push({
                    start,
                    end: c,
                    to: spots.find((x) => x.id === id)!.at,
                });
            const key = counter.next++;
            const { ownMembers: _, ...like } = marks[0]!;
            marks.push({
                ...like,
                kind: "block",
                kindVersion: 1,
                params: {
                    center: { x: 100, y: 100 },
                    rotation: 0,
                    files: spots.length,
                    across: 10,
                    deep: 10,
                    pattern: "grid",
                    shortRank: "center",
                    shortRankAt: "back",
                    spots: spots.length,
                },
                id: key,
                beat: c,
                shapeKey: key,
                members: spots.map(({ id: marcherId, at }, slot) => ({
                    marcherId,
                    slot,
                    ...at,
                })),
            });
            return spots.map((x) => x.id);
        };
        const a = [0, 1, 2, 3, 4, 5, 6, 7];
        const b = [5, 6, 7, 8, 9, 10];
        const first = pick([0, 9, 17]);
        place(a, first, { x: 100, y: 100 }, Math.max(first - 8, 0));
        if (rnd() < 0.5) place(b, first + 16, { x: 300, y: 300 }, first + 8);
        // A group over circle members standing still, with two others walking in
        const groupAt = rnd() < 0.4 ? first + 24 : null;
        const g = groupAt
            ? group(some([0, 1, 2, 3, 4], 0.6), [11, 12], groupAt, groupAt - 8)
            : [];
        const steps = 2 + Math.floor(rnd() * 5);
        for (let step = 0; step <= steps; step++) {
            const last = step === steps;
            if (!last && rnd() < 0.45) {
                // Hold from last keyframe, for marchers standing over the page
                const s0 = pick(pages.slice(0, 5));
                for (const id of some([...a, ...b], 0.7)) {
                    const rows = show.rows.get(id)!;
                    if (rows.some((r) => r.start < s0 + 8 && r.end > s0))
                        continue;
                    const from = Math.max(
                        1,
                        ...rows.filter((r) => r.end <= s0).map((r) => r.end),
                    );
                    const hs = show.holds.get(id)!;
                    const over = hs.filter(
                        (h) => h.start <= s0 + 8 && from <= h.end,
                    );
                    const end = Math.max(s0 + 8, ...over.map((h) => h.end));
                    for (const h of over) hs.splice(hs.indexOf(h), 1);
                    hs.push({ start: from, end });
                }
                continue;
            }
            if (!last && rnd() < 0.15) {
                // A walk off its spot written with no upkeep: a member away from its shape
                const id = pick([...a, ...b]);
                const s0 = pick(pages.slice(0, 5));
                if (
                    !show.rows
                        .get(id)!
                        .some((r) => r.start < s0 + 8 && r.end > s0)
                )
                    show.drag(s0 + 8, s0, [
                        { marcherId: id, x: 250 + 7 * step, y: 50 },
                    ]);
                continue;
            }
            const B = pick(pages.slice(1));
            const S = pick([0, ...pages].filter((p) => p < B));
            const kind = pick([
                "whole",
                "whole",
                "one",
                "some",
                "swap",
                "rotate",
                "onto",
            ] as const);
            const who0 = pick([
                a,
                b,
                [...new Set([...a, ...b])],
                ...(g.length > 0 ? [g] : []),
            ]);
            const to = (id: number, p: XY) => ({
                marcherId: id,
                x: p.x,
                y: p.y,
            });
            // Not a marcher on its way through the playhead
            const free = (id: number) =>
                !show.rows.get(id)!.some((r) => r.start < B && B < r.end);
            let moves: { marcherId: number; x: number; y: number }[];
            if (kind === "swap") {
                const [p, q] = [pick(who0), pick(who0)];
                if (p === q) continue;
                moves = [to(p, show.pos(q, B)), to(q, show.pos(p, B))];
            } else if (kind === "rotate") {
                // Each onto the next one's spot, in one edit
                const ids = who0.filter(free);
                moves = ids.map((id, i) =>
                    to(id, show.pos(ids[(i + 1) % ids.length]!, B)),
                );
            } else if (kind === "onto") {
                // A member standing in a shape, dragged onto the spot of a member who is away
                const box = pick(
                    boxesAt({
                        recipes: marks,
                        beat: B,
                        positionOf: (id) => show.pos(id, B),
                    })
                        .filter(inForceAt(B))
                        .filter((x) => x.open.length > 0),
                );
                if (!box) continue;
                const q = pick(box.open);
                const away = new Set(box.open.map((o) => o.marcherId));
                const here = box.recipe.members.filter(
                    (m) => !away.has(m.marcherId),
                );
                if (here.length === 0) continue;
                moves = [to(pick(here).marcherId, q)];
            } else {
                const who =
                    kind === "whole"
                        ? who0
                        : kind === "one"
                          ? [pick(who0)]
                          : some(who0, 0.5);
                const d = pick([D, { x: -20, y: 15 }, FAR]);
                moves = who.map((id) => to(id, plus(show.pos(id, B), d)));
            }
            moves = moves.filter((m) => free(m.marcherId));
            // Marchers Basic doesn't move (locked on the page): their moves are refused. Usually
            // one, sometimes most of them; one move is always written
            const refused = new Map<number, XY>();
            if (moves.length > 1 && rnd() < 0.25) {
                const locked =
                    rnd() < 0.5
                        ? [pick(moves)]
                        : some(moves, 0.75).slice(0, moves.length - 1);
                for (const m of locked)
                    refused.set(m.marcherId, { x: m.x, y: m.y });
                moves = moves.filter((m) => !locked.includes(m));
            }
            // A bystander, in no shape
            if (rnd() < 0.3) moves.push(to(15, { x: 700 + step, y: 700 }));
            if (moves.length === 0) continue;
            const before = marks;
            const was = show.clone();
            const landings = show.drag(B, S, moves);
            const args = {
                recipes: before,
                beat: B,
                landings,
                refused,
                before: (id: number, c: number) => was.pos(id, c),
                ride,
            };
            const res = judgeDrag(args);
            seen.drags++;
            for (const r of res.refits) {
                if (r.delta) seen.moved++;
                if (r.left.length) seen.left++;
                if (r.relisted.length) seen.relisted++;
            }
            seen.saved += res.saves.length;
            if (res.verdicts.some((v) => v.refused.length > 0)) seen.refused++;
            if (
                res.verdicts.some(
                    (v) =>
                        v.refused.length === 0 &&
                        v.box.recipe.members.some((m) =>
                            refused.has(m.marcherId),
                        ),
                )
            )
                seen.kept++;
            if (
                g.length > 0 &&
                res.refits.some((r) => r.recipe.kind === "block")
            )
                seen.grouped++;
            const ids0 = counter.next;
            marks = applied(before, res, B, () => counter.next++);
            const say = (what: string) =>
                broken.push(
                    `run ${run} step ${step} (${kind} at ${B}, flag ${S}, ${ride}): ${what}`,
                );
            const isNew = (r: PlacedRecipe) => r.id >= ids0;
            const reached = (id: number, c: number) => {
                const l = landings.get(id);
                return !!l && l.at <= c + EPS && c <= l.until + EPS;
            };

            // 1. Two marks of one shape at one count
            const keys = marks.map((m) => `${m.shapeKey}@${m.beat}`);
            if (new Set(keys).size !== keys.length)
                say("two marks of one shape at one count");
            const firstMoved = Math.min(
                ...[...landings.values()].map((l) => l.at),
            );
            const verdictOf = new Map(
                res.verdicts.map((v) => [v.box.recipe.shapeKey, v]),
            );
            /** `id` was refused by Basic, and the rest moved `key`'s shape whole without it */
            const leftByLock = (key: number, id: number) =>
                !!verdictOf.get(key)?.refused.includes(id);
            const inSomeShape = new Set(
                res.verdicts.flatMap((v) =>
                    v.box.recipe.members.map((m) => m.marcherId),
                ),
            );
            const pulledFromSome = new Set(
                res.verdicts.flatMap((v) =>
                    v.change.type === "leave" ? v.change.left : [],
                ),
            );
            /**
             * Whether the playhead's verdict pulled `id` out of shape `key`: the verdict on that
             * shape, when it lists `id` there; else any verdict pulling it out of a shape, or `id`
             * being in no shape at the playhead
             */
            const pulledOut = (key: number, id: number) => {
                const v = verdictOf.get(key);
                if (v?.box.recipe.members.some((m) => m.marcherId === id))
                    return (
                        v.change.type === "leave" && v.change.left.includes(id)
                    );
                return pulledFromSome.has(id) || !inSomeShape.has(id);
            };
            for (const old of before) {
                const now = marks.find((m) => m.id === old.id);
                const listed = new Set(
                    (now?.members ?? []).map((m) => m.marcherId),
                );
                const gone = old.members
                    .filter((m) => !listed.has(m.marcherId))
                    .map((m) => m.marcherId);
                const changed =
                    JSON.stringify(now?.members ?? []) !==
                    JSON.stringify(old.members);
                // 2. Nothing before the first count the drag changed (#1460) …
                if (changed && old.beat < firstMoved - EPS)
                    say(
                        `mark @${old.beat} changed before the edit's start ${firstMoved}`,
                    );
                // … and only a mark some dragged member stood still through
                if (
                    changed &&
                    !old.members.some((m) => reached(m.marcherId, old.beat))
                )
                    say(
                        `mark @${old.beat} changed though the drag moved nobody there`,
                    );
                for (const id of gone) {
                    // 3. A marcher the drag didn't move leaving a mark (one Basic didn't move
                    // leaves the shape the rest moved whole)
                    if (!landings.has(id) && !leftByLock(old.shapeKey, id))
                        say(
                            `marcher ${id} left @${old.beat} without being dragged`,
                        );
                    // 11. A dragged marcher leaving a mark its shape's verdict didn't pull it
                    // out of (#1762 review: a trade pulls nobody out)
                    if (landings.has(id) && !pulledOut(old.shapeKey, id))
                        say(
                            `marcher ${id} left @${old.beat} though no verdict pulled it out`,
                        );
                    // 4. A marcher that traveled with its shape leaving a mark
                    if (res.traveled.has(id))
                        say(
                            `marcher ${id} left @${old.beat} though its shape was moved whole`,
                        );
                }
                // 5. Anyone added to a mark
                if (
                    now &&
                    now.members.some(
                        (m) =>
                            !old.members.some(
                                (x) => x.marcherId === m.marcherId,
                            ),
                    )
                )
                    say(`someone joined @${old.beat}`);
            }
            const pulled = new Set(
                res.verdicts.flatMap(({ change }) =>
                    change.type === "leave" ? change.left : [],
                ),
            );
            for (const old of before) {
                const now = marks.find((m) => m.id === old.id);
                // 3. … or losing a spot it stands on: a marcher standing on its spot at the
                // mark's count, where the drag didn't move it, still stands on the spot listed for
                // it. The exceptions: rule 2(b)'s price (a mark of a shape moved whole, moving with
                // more than half of those standing in it), and a marcher Basic didn't move leaving
                // the shape the rest moved
                const v = verdictOf.get(old.shapeKey);
                for (const m of old.members) {
                    const id = m.marcherId;
                    const p = was.pos(id, old.beat);
                    if (!onSpot(p, m) || !onSpot(show.pos(id, old.beat), p))
                        continue;
                    const n = now?.members.find((x) => x.marcherId === id);
                    if (!n) {
                        if (!leftByLock(old.shapeKey, id))
                            say(
                                `marcher ${id} stood on its spot @${old.beat}, unmoved, but its mark lost it`,
                            );
                        continue;
                    }
                    if (onSpot(p, n)) continue;
                    const price =
                        ride === "more than half" &&
                        v?.change.type === "move" &&
                        onSpot(minus(n, m), v.change.delta);
                    if (!price)
                        say(
                            `marcher ${id} stood on its spot @${old.beat}, unmoved, but is off its spot now`,
                        );
                }
                if (!now) continue;
                // 6. A pulled marcher left listed off its spot where the drag moved it
                for (const m of now.members)
                    if (
                        pulled.has(m.marcherId) &&
                        reached(m.marcherId, now.beat) &&
                        !onSpot(show.pos(m.marcherId, now.beat), m)
                    )
                        say(
                            `pulled marcher ${m.marcherId} is still listed off its spot @${now.beat}`,
                        );
                // 3. A marcher the drag didn't move here keeps its place in the mark. The one
                // exception: it is away, a marcher the drag moved here took its spot, and it is
                // listed for the spot that marcher left
                {
                    const o0 = old.members.find((x) =>
                        now.members.some(
                            (y) =>
                                y.marcherId === x.marcherId &&
                                y.slot === x.slot,
                        ),
                    );
                    const n0 =
                        o0 &&
                        now.members.find((y) => y.marcherId === o0.marcherId);
                    const d0 = o0 && n0 ? minus(n0, o0) : { x: 0, y: 0 };
                    for (const m of old.members) {
                        if (reached(m.marcherId, old.beat)) continue;
                        const n = now.members.find(
                            (x) => x.marcherId === m.marcherId,
                        );
                        if (!n) continue;
                        if (n.slot === m.slot) {
                            if (!onSpot(minus(n, m), d0))
                                say(
                                    `marcher ${m.marcherId} wasn't moved @${old.beat} but its spot was`,
                                );
                            continue;
                        }
                        const stood = onSpot(was.pos(m.marcherId, old.beat), m);
                        const leftBy = old.members.find(
                            (x) => x.slot === n.slot,
                        );
                        const takenBy = now.members.find(
                            (x) => x.slot === m.slot,
                        );
                        if (
                            stood ||
                            !(leftBy && reached(leftBy.marcherId, old.beat)) ||
                            !(takenBy && reached(takenBy.marcherId, old.beat))
                        )
                            say(
                                `marcher ${m.marcherId} wasn't moved @${old.beat} but was given another spot`,
                            );
                    }
                }
                // 9. A mark moving with half or fewer of the marchers standing in it ("all": with
                // anyone standing in it staying)
                const m0 = now.members[0];
                const o0 =
                    m0 &&
                    old.members.find(
                        (x) =>
                            x.marcherId === m0.marcherId && x.slot === m0.slot,
                    );
                const shift = m0 && o0 ? minus(m0, o0) : { x: 0, y: 0 };
                const movedWhole =
                    !onSpot(shift, { x: 0, y: 0 }) &&
                    now.members.every((m) => {
                        const o = old.members.find(
                            (x) => x.marcherId === m.marcherId,
                        );
                        return (
                            !!o &&
                            o.slot === m.slot &&
                            onSpot(minus(m, o), shift)
                        );
                    });
                if (movedWhole) {
                    // Only a mark of a shape the playhead's verdict moved whole, by as much
                    const v = verdictOf.get(old.shapeKey);
                    if (
                        v?.change.type !== "move" ||
                        !onSpot(v.change.delta, shift)
                    )
                        say(
                            `mark @${old.beat} of a shape the drag didn't move whole moved`,
                        );
                    const standing = old.members.filter(
                        (m) =>
                            onSpot(was.pos(m.marcherId, old.beat), m) &&
                            now.members.some(
                                (x) => x.marcherId === m.marcherId,
                            ),
                    );
                    const went = standing.filter((m) =>
                        onSpot(show.pos(m.marcherId, old.beat), plus(m, shift)),
                    );
                    const stayed = standing.length - went.length;
                    if (ride === "all" ? stayed > 0 : !(went.length > stayed))
                        say(
                            `mark @${old.beat} moved with only ${went.length} of ${standing.length}`,
                        );
                }
            }
            // 10. A mark added anywhere but the playhead, or there when the shape read right
            // without it
            const after = (id: number) => show.pos(id, B);
            for (const added of marks.filter(isNew)) {
                if (!sameCount(added.beat, B))
                    say(`a mark was added @${added.beat}, not at the playhead`);
                const without = boxesAt({
                    recipes: marks.filter((m) => m !== added),
                    beat: B,
                    positionOf: after,
                })
                    .filter(inForceAt(B))
                    .find((x) => x.recipe.shapeKey === added.shapeKey);
                const ids = new Set(added.members.map((m) => m.marcherId));
                const away = new Set(without?.open.map((o) => o.marcherId));
                if (
                    without &&
                    without.recipe.members.length === added.members.length &&
                    without.recipe.members.every(
                        (m) =>
                            ids.has(m.marcherId) &&
                            (!landings.has(m.marcherId) ||
                                !away.has(m.marcherId)),
                    )
                )
                    say(
                        `the mark added @${B} says what the mark before it already carried there`,
                    );
            }
            // 12. Rule 1: a shape moves whole exactly when every member standing in it at the
            // playhead was dragged the same way. Marchers Basic didn't move count where they were
            // asked to go when more than half of those standing in it were dragged; otherwise
            // they count as staying. At its own count, a member dragged onto the spot of a member
            // the drag didn't move is pulled out
            const written = new Map<number, XY>(
                [...landings].map(([id, l]) => [id, l.to] as const),
            );
            const asked = new Map<number, XY>([...written, ...refused]);
            for (const { box, change } of res.verdicts) {
                const away = new Set(box.open.map((o) => o.marcherId));
                const here = box.recipe.members.filter(
                    (m) => !away.has(m.marcherId),
                );
                const movers = here.filter((m) =>
                    landings.has(m.marcherId),
                ).length;
                const to = movers * 2 > here.length ? asked : written;
                const deltas = here.map((m) => {
                    const p = to.get(m.marcherId);
                    return p && minus(p, m);
                });
                const together =
                    here.length > 0 &&
                    deltas.every(
                        (d) =>
                            !!d &&
                            !onSpot(d, { x: 0, y: 0 }) &&
                            onSpot(d, deltas[0]!),
                    );
                if (together !== (change.type === "move"))
                    say(
                        `shape ${box.recipe.shapeKey}: ${together ? "everyone standing in it moved the same way" : "not everyone standing in it moved the same way"}, but the verdict is ${change.type}`,
                    );
                if (box.carried === true || change.type === "move") continue;
                for (const m of box.recipe.members) {
                    const l = landings.get(m.marcherId);
                    if (!l || !sameCount(l.at, B)) continue;
                    const onto = box.recipe.members.find(
                        (q) =>
                            q !== m &&
                            !landings.has(q.marcherId) &&
                            onSpot(l.to, q),
                    );
                    if (
                        onto &&
                        !(
                            change.type === "leave" &&
                            change.left.includes(m.marcherId)
                        )
                    )
                        say(
                            `at its own count, marcher ${m.marcherId} was dragged onto ${onto.marcherId}'s spot but not pulled out`,
                        );
                }
            }
            // 7. The playhead reads as the verdict
            const shown = boxesAt({
                recipes: marks,
                beat: B,
                positionOf: after,
            }).filter(inForceAt(B));
            for (const { box, change, refused: locked } of res.verdicts) {
                const now = shown.find(
                    (x) => x.recipe.shapeKey === box.recipe.shapeKey,
                );
                const awayBefore = new Set(box.open.map((o) => o.marcherId));
                const hereBefore = box.recipe.members
                    .map((m) => m.marcherId)
                    .filter(
                        (id) => !awayBefore.has(id) && !locked.includes(id),
                    );
                const listedNow = new Set(
                    now?.recipe.members.map((m) => m.marcherId),
                );
                const awayNow = new Set(now?.open.map((o) => o.marcherId));
                if (change.type === "move") {
                    if (
                        !now ||
                        !hereBefore.every(
                            (id) => listedNow.has(id) && !awayNow.has(id),
                        )
                    )
                        say(
                            `shape ${box.recipe.shapeKey} moved whole but doesn't stand whole at the playhead`,
                        );
                    if (locked.some((id) => listedNow.has(id)))
                        say(
                            `shape ${box.recipe.shapeKey} moved whole but still lists a marcher Basic didn't move`,
                        );
                } else if (change.type === "leave") {
                    // Not checked when the pull empties the shape's own mark there: a recipe left
                    // with no member is deleted (ADR 0006), and its earlier mark carries on over
                    // the playhead, as before this rule
                    const emptied =
                        box.carried !== true &&
                        box.recipe.members.every((m) =>
                            change.left.includes(m.marcherId),
                        );
                    if (
                        now &&
                        !emptied &&
                        change.left.some((id) => listedNow.has(id))
                    )
                        say("a pulled marcher is still listed at the playhead");
                    const stay = hereBefore.filter(
                        (id) => !change.left.includes(id),
                    );
                    if (
                        stay.length &&
                        (!now ||
                            !stay.every(
                                (id) => !awayNow.has(id) && listedNow.has(id),
                            ))
                    )
                        say(
                            `shape ${box.recipe.shapeKey}: someone not pulled out is off its spot at the playhead`,
                        );
                }
            }
            // 8. A bystander changes nothing
            const others = new Map([...landings].filter(([id]) => id !== 15));
            if (others.size && others.size !== landings.size) {
                let id = 1e6;
                const alone = applied(
                    before,
                    judgeDrag({ ...args, landings: others }),
                    B,
                    () => id++,
                );
                let id2 = 1e6;
                const strip = (ms: readonly PlacedRecipe[]) =>
                    JSON.stringify(
                        ms.map((m) => [m.shapeKey, m.beat, m.members]),
                    );
                const withIt = applied(before, res, B, () => id2++);
                if (strip(alone) !== strip(withIt))
                    say("a bystander in the drag changed the result");
            }
        }
    }
    return { broken, seen };
}

describe("the membership rule's invariants over random shows", () => {
    for (const ride of ["more than half", "all"] as const)
        it(`hold for ${RUNS} shows (rule 2(b): ${ride})`, () => {
            const { broken, seen } = fuzz(RUNS, ride);
            expect(broken.slice(0, 20)).toEqual([]);
            // The shows reach every part of the rule
            expect(seen.drags).toBeGreaterThan(RUNS);
            for (const n of Object.values(seen)) expect(n).toBeGreaterThan(0);
            if (process.env.MEMBERSHIP_FUZZ_RUNS)
                process.stdout.write(`${ride}: ${JSON.stringify(seen)}\n`);
        });
});
