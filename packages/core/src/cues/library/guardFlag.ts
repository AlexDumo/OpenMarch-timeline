/**
 * The flag's Position values: its positions, then its spins and tosses.
 * Modern color guard names (owner, 2026-12-11). Carry is the default: it
 * was "set", and "port" is right shoulder; the ids a show stored for them
 * resolve through `CUE_VALUE_ALIASES` in `library.ts`.
 */
import type { CueValue, PerformerCarry } from "../types";
import { position, toss } from "./define";

const FLAG: readonly PerformerCarry[] = ["flag"];

export const values: readonly CueValue[] = [
    position("flag.carry", "Carry", "Carry", FLAG),
    position("flag.rightShoulder", "Right shoulder", "R shoulder", FLAG),
    position("flag.leftShoulder", "Left shoulder", "L shoulder", FLAG),
    position("flag.frontAngle", "Front angle", "Front", FLAG),
    position("flag.backAngle", "Back angle", "Back", FLAG),
    position("flag.rightAngle", "Right angle", "R angle", FLAG),
    position("flag.leftAngle", "Left angle", "L angle", FLAG),
    position("flag.flatRight", "Flat right", "Flat R", FLAG),
    position("flag.flatLeft", "Flat left", "Flat L", FLAG),
    position("flag.slam", "Slam", "Slam", FLAG),
    toss("flag.dropSpin", "Flag drop spin", "Drop", FLAG, 2),
    toss("flag.toss1", "Flag single toss", "1x", FLAG, 2),
];
