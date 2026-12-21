/* eslint-disable max-lines-per-function */
import type { HeadlessHost } from "../headless/headlessHost";
import type { Params, PageInfo, ShowInfo } from "./harness";

/**
 * Random registry commands with parameters drawn from a client's show as it is now (the
 * convergence fuzz, ADR 0026 Verification). Parameters are valid by the schemas; whether the
 * command applies depends on the show (a refusal is fine: every client refuses it alike).
 */

/** A seeded generator (mulberry32) */
export class Rng {
    private state: number;
    constructor(readonly seed: number) {
        this.state = seed >>> 0;
    }
    next(): number {
        let t = (this.state += 0x6d2b79f5);
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    int(min: number, max: number): number {
        return min + Math.floor(this.next() * (max - min + 1));
    }
    pick<T>(items: readonly T[]): T {
        if (items.length === 0) throw new Error("pick from nothing");
        return items[Math.floor(this.next() * items.length)]!;
    }
    chance(p: number): boolean {
        return this.next() < p;
    }
    /** `count` distinct items, in a random order */
    some<T>(items: readonly T[], count: number): T[] {
        const pool = [...items];
        const out: T[] = [];
        while (out.length < count && pool.length > 0)
            out.push(pool.splice(Math.floor(this.next() * pool.length), 1)[0]!);
        return out;
    }
}

export interface FuzzShow extends ShowInfo {
    /** Each placed shape and the page its move ends on (the page it stands on) */
    readonly shapePages: { readonly shape: number; readonly page: number }[];
    /** Performers with a path (a route) somewhere */
    readonly withRoutes: number[];
}

export function fuzzShow(info: ShowInfo, host: HeadlessHost): FuzzShow {
    const raw = host.file.raw;
    const shapePages = (
        raw
            .prepare(
                "SELECT r.id AS shape, t.end_beat AS end FROM timeline_shape_recipes r JOIN timelines t ON t.id = r.timeline_id ORDER BY r.id",
            )
            .all() as { shape: number; end: number }[]
    ).flatMap(({ shape, end }) => {
        const page = info.pages.find((p) => p.flag === Number(end));
        return page ? [{ shape: Number(shape), page: page.id }] : [];
    });
    const withRoutes = (
        raw
            .prepare(
                "SELECT DISTINCT a.marcher_id AS id FROM timeline_assignments a JOIN timeline_transitions t ON t.id = a.transition_id WHERE t.route_id IS NOT NULL ORDER BY a.marcher_id",
            )
            .all() as { id: number }[]
    ).map((r) => Number(r.id));
    return { ...info, shapePages, withRoutes };
}

const SECTIONS = [
    "Trumpet",
    "Flute",
    "Snare",
    "Mellophone",
    "Color Guard",
    "Tuba",
];
const EQUIPMENT = [
    "usual",
    "none",
    "flag",
    "rifle",
    "trumpet",
    "snare",
    "tuba",
];
const FACINGS = ["front", "back", "side1", "side2", "turn_left", "turn_right"];
const OPS = [
    "line_side_to_side",
    "line_front_to_back",
    "space_side_to_side",
    "space_front_to_back",
    "mirror_side_to_side",
    "mirror_front_to_back",
    "round_to_grid",
];
const PIT_MODELS = [
    "pit/marimba-4.3",
    "pit/vibraphone-3.0",
    "pit/timpani-26",
    "pit/synth-61",
    "pit/drum-set",
];

/** Every registry command the fuzz can draw */
export const FUZZ_COMMANDS = [
    "swapMarchers",
    "configureField",
    "addPages",
    "splitPage",
    "deletePages",
    "splitMove",
    "mergeMoveIntoPage",
    "setTempo",
    "setTimeSignature",
    "arrangePerformers",
    "movePerformers",
    "placePerformers",
    "clearPositions",
    "copyPositions",
    "setEquipment",
    "setFacing",
    "setVisible",
    "editCue",
    "deleteCues",
    "setHold",
    "setHoldStyle",
    "defineAsShown",
    "unsetKeyframes",
    "editProps",
    "addProps",
    "addPitEquipment",
    "applyPitPreset",
    "removeProps",
    "addMarchers",
    "removeMarchers",
    "editMarchers",
    "tagMarchers",
    "editTags",
    "placeShape",
    "editShape",
    "ungroupShape",
    "setPath",
    "removePath",
    "setFollow",
    "setLineOrder",
] as const;

/** How often each is drawn (the position and shape edits most) */
const WEIGHTS: Partial<Record<(typeof FUZZ_COMMANDS)[number], number>> = {
    movePerformers: 4,
    placePerformers: 3,
    arrangePerformers: 3,
    placeShape: 4,
    editShape: 4,
    ungroupShape: 2,
    setHold: 3,
    setTimeSignature: 2,
    setTempo: 2,
    splitPage: 2,
    addPages: 2,
    setPath: 2,
    setFollow: 2,
    swapMarchers: 2,
    applyPitPreset: 0.3,
    deletePages: 0.7,
    removeMarchers: 0.7,
    configureField: 0.7,
};

const pageForms = (pages: readonly PageInfo[]) => pages.filter((p) => p.range);

/** A random command with parameters for `show`; null when the show can't take one now */
export function randomCommand(
    rng: Rng,
    show: FuzzShow,
    serial: number,
    only?: string,
): { id: string; params: Params } | null {
    const weighted = FUZZ_COMMANDS.flatMap((id) => {
        const w = WEIGHTS[id] ?? 1;
        return [{ id, w }];
    });
    let id: string;
    if (only) id = only;
    else {
        const total = weighted.reduce((n, x) => n + x.w, 0);
        let r = rng.next() * total;
        id = weighted.find((x) => (r -= x.w) < 0)?.id ?? "movePerformers";
    }
    const params = paramsFor(rng, show, serial, id);
    return params ? { id, params } : null;
}

function paramsFor(
    rng: Rng,
    show: FuzzShow,
    serial: number,
    id: string,
): Params | null {
    const later = pageForms(show.pages);
    const home = show.pages[0];
    if (later.length === 0 || show.marchers.length < 4 || !home) return null;
    const page = () => rng.pick(later);
    const anyPage = () => (rng.chance(0.1) ? home : page());
    const performers = (min = 1, max = 6) =>
        rng.some(
            show.marchers,
            rng.int(min, Math.min(max, show.marchers.length)),
        );
    const step = () => rng.pick([0.5, 1, 2, 3, 4, 8, 1 / 3, 2.25]);
    const point = () => ({
        x_steps: rng.int(-40, 40),
        y_steps: rng.int(4, 80),
    });
    const fine = () => ({
        x_steps: rng.int(-80, 80) / 2,
        y_steps: rng.int(8, 160) / 2,
    });
    /** Where a position edit acts: a page, or a written-out selection (the sender's timeline) */
    const when = () => {
        const p = anyPage();
        if (!p.range)
            return rng.chance(0.5) ? { page: p.id } : { selection: "home" };
        return rng.chance(0.75)
            ? { page: p.id }
            : { selection: { start: p.range.start, end: p.range.end } };
    };
    const at = () => {
        const p = anyPage();
        return { page: p.id, count: rng.int(0, Math.max(0, p.counts)) };
    };
    const countIn = (p: PageInfo) => rng.int(1, Math.max(1, p.counts));
    switch (id) {
        case "swapMarchers":
            return { marchers: rng.some(show.marchers, 2), when: when() };
        case "configureField":
            return rng.pick<Params>([
                { settings: { name: `Field ${serial}` } },
                { settings: { half_line_x_interval: rng.pick([0, 2, 4]) } },
                {
                    lines: [
                        {
                            op: "add",
                            axis: rng.pick(["x", "y"]),
                            steps: rng.int(-30, 30) + 0.5,
                            name: `L${serial}`,
                        },
                    ],
                },
            ]);
        case "addPages":
            if (show.pages.length > 16) return null;
            return { counts: [rng.int(2, 8)] };
        case "splitPage": {
            const p = rng.pick(
                later.filter((x) => x.counts >= 2).concat(later),
            );
            if (p.counts < 2) return null;
            return { page: p.id, at_count: rng.int(1, p.counts - 1) };
        }
        case "deletePages":
            if (show.pages.length < 6) return null;
            return { pages: [page().id], moves: rng.pick(["keep", "delete"]) };
        case "splitMove":
        case "mergeMoveIntoPage": {
            const p = page();
            return {
                performer: rng.pick(show.marchers),
                at: { page: p.id, count: countIn(p) },
            };
        }
        case "setTempo": {
            const i = rng.int(0, later.length - 1);
            const j = rng.int(i, Math.min(later.length - 1, i + 2));
            return {
                range: { first_page: later[i]!.id, last_page: later[j]!.id },
                bpm: rng.int(60, 180),
                ...(rng.chance(0.3) ? { to_bpm: rng.int(60, 180) } : {}),
            };
        }
        case "setTimeSignature":
            if (show.measures < 1) return null;
            return {
                measure: rng.int(1, show.measures),
                time_signature: rng.pick([
                    "2/4",
                    "3/4",
                    "4/4",
                    "5/4",
                    "6/8",
                    "7/8",
                ]),
                ...(rng.chance(0.5)
                    ? { only_this_measure: rng.chance(0.5) }
                    : {}),
            };
        case "arrangePerformers": {
            const op = rng.pick(OPS);
            return {
                performers: performers(2, 8),
                op,
                when: when(),
                ...(op === "round_to_grid"
                    ? {
                          rounding: {
                              x_steps: rng.pick([1, 2, 4]),
                              y_steps: rng.pick([0, 1, 2]),
                              x_to_lines: rng.chance(0.3),
                              y_to_lines: false,
                              lock_x: false,
                              lock_y: rng.chance(0.3),
                          },
                      }
                    : {}),
                ...(op.startsWith("mirror") && rng.chance(0.5)
                    ? {
                          pivot: {
                              x_steps: rng.int(-10, 10),
                              y_steps: rng.int(10, 50),
                          },
                      }
                    : {}),
            };
        }
        case "movePerformers":
            return {
                performers: performers(),
                toward: rng.pick(["front", "back", "side_1", "side_2"]),
                steps: step(),
                when: when(),
            };
        case "placePerformers":
            return {
                positions: performers().map((performer) => ({
                    performer,
                    ...fine(),
                })),
                when: when(),
            };
        case "clearPositions":
            return {
                performers: rng.chance(0.15) ? "all" : performers(),
                page: page().id,
                later_pages: rng.pick(["keep", "follow_back"]),
            };
        case "copyPositions":
            return {
                performers: rng.chance(0.15) ? "all" : performers(),
                page: rng.pick(show.pages.slice(0, -1)).id,
                from: "next_page",
            };
        case "setEquipment":
            return {
                performers: performers(),
                equipment: rng.pick(EQUIPMENT),
                at: at(),
                ...(rng.chance(0.4) ? { length: rng.int(1, 16) } : {}),
            };
        case "setFacing":
            return {
                performers: performers(),
                facing: rng.chance(0.2)
                    ? rng.int(-180, 180)
                    : rng.pick(FACINGS),
                at: at(),
                ...(rng.chance(0.4) ? { turn_counts: rng.int(0, 8) } : {}),
            };
        case "setVisible":
            return {
                performers: performers(),
                visible: rng.chance(0.5),
                at: at(),
            };
        case "editCue": {
            if (show.cues.length === 0) return null;
            const cue = rng.pick(show.cues);
            return rng.pick<Params>([
                { cue, at: at() },
                { cue, length: rng.chance(0.3) ? null : rng.int(1, 12) },
                { cue, add_performers: performers(1, 3) },
                { cue, remove_performers: performers(1, 3) },
                { cue, visible: rng.chance(0.5) },
                { cue, facing: rng.pick(FACINGS) },
                { cue, equipment: rng.pick(EQUIPMENT) },
            ]);
        }
        case "deleteCues":
            if (show.cues.length === 0) return null;
            return { cues: rng.some(show.cues, rng.int(1, 2)) };
        case "setHold": {
            const p = page();
            const form = rng.int(0, 3);
            const whenHold =
                form === 0
                    ? { page: p.id }
                    : form === 1
                      ? {
                            pages: rng
                                .some(later, rng.int(1, 3))
                                .map((x) => x.id),
                        }
                      : form === 2 && p.counts >= 2
                        ? {
                              page: p.id,
                              counts: (() => {
                                  const from = rng.int(1, p.counts - 1);
                                  return { from, to: rng.int(from, p.counts) };
                              })(),
                          }
                        : {
                              selection: {
                                  start: p.range!.start,
                                  end: p.range!.end,
                              },
                          };
            return {
                performers: rng.chance(0.1) ? "all" : performers(),
                when: whenHold,
                ...(rng.chance(0.4)
                    ? {
                          style: rng.pick([
                              "stand",
                              "mark_time",
                              "high_mark_time",
                          ]),
                      }
                    : {}),
            };
        }
        case "setHoldStyle": {
            const p = page();
            return {
                performers: performers(),
                when: rng.chance(0.5)
                    ? { page: p.id }
                    : { page: p.id, count: countIn(p) },
                style: rng.pick([
                    "stand",
                    "mark_time",
                    "high_mark_time",
                    "show_setting",
                ]),
            };
        }
        case "defineAsShown":
            return {
                performers: performers(),
                when: rng.chance(0.7)
                    ? { page: page().id }
                    : { pages: rng.some(later, 2).map((x) => x.id) },
            };
        case "unsetKeyframes": {
            const p = page();
            return {
                performers: performers(),
                when: rng.chance(0.6)
                    ? { page: p.id }
                    : { page: p.id, count: countIn(p) },
                later_pages: rng.pick(["keep", "follow_back"]),
            };
        }
        case "editProps":
            if (show.props.length === 0) return null;
            return {
                props: rng.some(show.props, rng.int(1, 2)),
                ...rng.pick<Params>([
                    { name: `Prop ${serial}` },
                    { color: rng.pick(["#ff0000", "#00aa44", null]) },
                    { surface: rng.pick(["floor", "platform", "obstacle"]) },
                    {
                        outline: {
                            at: at(),
                            width_m: rng.int(1, 8),
                            depth_m: rng.int(1, 6),
                        },
                    },
                ]),
            };
        case "addProps":
            return {
                props: [
                    {
                        outline: rng.pick(["rectangle", "circle"]),
                        position: point(),
                        width_m: rng.int(1, 6),
                        depth_m: rng.int(1, 4),
                        name: `New prop ${serial}`,
                    },
                ],
                ...(rng.chance(0.5) ? { at: at() } : {}),
            };
        case "addPitEquipment":
            return {
                equipment: [
                    {
                        model: rng.pick(PIT_MODELS),
                        position: {
                            x_steps: rng.int(-30, 30),
                            y_steps: -rng.int(2, 8),
                        },
                        ...(rng.chance(0.3)
                            ? { rotation_degrees: rng.int(-90, 90) }
                            : {}),
                    },
                ],
            };
        case "applyPitPreset":
            return {
                size: rng.pick(["small", "medium", "large"]),
                add_performers: rng.chance(0.5),
            };
        case "removeProps":
            if (show.props.length === 0) return null;
            return { props: [rng.pick(show.props)] };
        case "addMarchers":
            if (show.marchers.length > 110) return null;
            return {
                marchers: [
                    {
                        section: rng.pick(SECTIONS),
                        count: rng.int(1, 3),
                        ...(rng.chance(0.3) ? { position: point() } : {}),
                    },
                ],
            };
        case "removeMarchers":
            if (show.marchers.length < 40) return null;
            return { marchers: [rng.pick(show.marchers)] };
        case "editMarchers":
            return {
                marchers: performers(1, 3).map((id) => ({
                    id,
                    ...rng.pick<Params>([
                        { name: `M${serial}` },
                        { section: rng.pick(SECTIONS) },
                        { year: "Senior", notes: `n${serial}` },
                        { drill_number: rng.int(1, 300) },
                    ]),
                })),
            };
        case "tagMarchers":
            return show.tags.length > 0 && rng.chance(0.6)
                ? {
                      tag: rng.pick(show.tags),
                      ...(rng.chance(0.5)
                          ? { add: performers() }
                          : { remove: performers() }),
                  }
                : { new_tag: `Tag ${serial}`, add: performers() };
        case "editTags":
            if (show.tags.length === 0) return null;
            return rng.chance(0.7)
                ? {
                      rename: [
                          {
                              tag: rng.pick(show.tags),
                              name: `Renamed ${serial}`,
                          },
                      ],
                  }
                : { delete: [rng.pick(show.tags)] };
        case "placeShape": {
            const p = rng.chance(0.85) ? page() : home;
            const center = point();
            const shape = rng.pick<Params>([
                {
                    kind: "circle",
                    center,
                    radius_steps: rng.int(4, 12),
                    ...(rng.chance(0.3)
                        ? { rotation_degrees: rng.int(-90, 90) }
                        : {}),
                },
                {
                    kind: "box",
                    center,
                    columns: rng.int(2, 4),
                    ...(rng.chance(0.3)
                        ? { spacing_steps: rng.pick([1, 2, 3]) }
                        : {}),
                },
                {
                    kind: "line",
                    start: center,
                    end: {
                        x_steps: center.x_steps + rng.int(6, 20),
                        y_steps: center.y_steps,
                    },
                },
                {
                    kind: "arc",
                    center,
                    radius_steps: rng.int(6, 14),
                    start_angle_degrees: rng.int(0, 60),
                    end_angle_degrees: rng.int(100, 170),
                },
            ]);
            return {
                performers: rng.chance(0.1)
                    ? { section: rng.pick(SECTIONS) }
                    : performers(3, 10),
                when: p.range ? { page: p.id } : { page: p.id },
                shape,
            };
        }
        case "editShape": {
            if (show.shapePages.length === 0) return null;
            const { shape, page: onPage } = rng.pick(show.shapePages);
            // Mostly where it stands; sometimes a later page (a carried copy)
            const where = rng.chance(0.75) ? onPage : page().id;
            return {
                shape,
                when: { page: where },
                ...rng.pick<Params>([
                    { rotation_degrees: rng.int(-90, 90) },
                    { center: point() },
                    { radius_steps: rng.int(3, 14) },
                    { spacing_steps: rng.pick([1, 1.5, 2, 3]) },
                    { flip: rng.pick(["horizontal", "vertical"]) },
                    { spacing_mode: rng.pick(["fit", "keep"]) },
                    { columns: rng.int(1, 5) },
                ]),
            };
        }
        case "ungroupShape": {
            if (show.shapePages.length === 0) return null;
            const { shape, page: onPage } = rng.pick(show.shapePages);
            return {
                shape,
                when: { page: rng.chance(0.75) ? onPage : page().id },
            };
        }
        case "setPath":
            return {
                performers: performers(1, 4),
                when: { page: page().id },
                points: Array.from({ length: rng.int(1, 3) }, () => ({
                    ...point(),
                    ...(rng.chance(0.3) ? { smooth: true } : {}),
                })),
            };
        case "removePath": {
            const pool =
                show.withRoutes.length > 0 && rng.chance(0.8)
                    ? show.withRoutes
                    : show.marchers;
            return {
                performers: rng.some(
                    pool,
                    rng.int(1, Math.min(3, pool.length)),
                ),
                when: { page: page().id },
            };
        }
        case "setFollow":
            return {
                performers: performers(2, 6),
                when: { page: page().id },
                trail: Array.from({ length: rng.int(1, 3) }, point),
                ...(rng.chance(0.4)
                    ? { spacing_steps: rng.pick([1, 2, 2.5]) }
                    : {}),
                ...(rng.chance(0.3)
                    ? { ends: rng.pick(["trail", "keep"]) }
                    : {}),
            };
        case "setLineOrder":
            return {
                action: rng.pick(["set", "reverse", "clear"]),
                performers: performers(2, 6),
                when: { page: page().id },
            };
        default:
            return null;
    }
}
