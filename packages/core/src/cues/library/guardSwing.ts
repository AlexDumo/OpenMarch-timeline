/**
 * The swing flags' Position values: a swing flag's positions, then its
 * circles and its toss. One set for a swing flag and for double swing
 * flags: a pair plays each circle with both hands, mirrored, and throws
 * the right flag (the 3D View's `swing.ts`). Modern color guard names
 * (WGI and DCI), first takes (2026-12-19). The 6 ft flag's values don't
 * fit a swing flag: its poses are two hands on a long pole.
 */
import type { CueSettingField, CueValue, PerformerCarry } from "../types";
import { TOSS_TURNS, position, toss } from "./define";

const SWING: readonly PerformerCarry[] = ["swing"];

/** A swing toss's number, its whole turns in the air: 1 or 2 (a first take, 2026-12-19). */
export const SWING_TOSS_TURNS: Extract<CueSettingField, { kind: "number" }> = {
    ...TOSS_TURNS,
    max: 2,
};

export const values: readonly CueValue[] = [
    position("swing.down45", "Down 45", "Down 45", SWING),
    position("swing.up45", "Up 45", "Up 45", SWING),
    position("swing.side", "Side", "Side", SWING),
    position("swing.front", "Front", "Front", SWING),
    // once round a count: four circles
    toss("swing.frontCircle", "Front circle", "Front circ", SWING, 4),
    // once round in two counts: two windmills
    toss("swing.sideCircle", "Side circle", "Side circ", SWING, 4),
    toss("swing.overheadCircle", "Overhead circle", "Overhead", SWING, 4),
    // both loops in two counts: two eights
    toss("swing.figureEight", "Figure eight", "Eight", SWING, 4),
    // thrown by its number, as the flag's toss is; caught in down 45
    toss("swing.toss", "Swing toss", "Toss", SWING, 1, {
        settings: [SWING_TOSS_TURNS],
    }),
];
