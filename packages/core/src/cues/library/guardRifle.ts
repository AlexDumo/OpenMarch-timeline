/**
 * The rifle's Position values: its positions, then its tosses and spins.
 * Modern color guard names (owner, 2026-12-12): port arms and present were
 * military terms, and the ids a show stored for them resolve through
 * `CUE_VALUE_ALIASES` in `library.ts`.
 */
import type { CueValue, PerformerCarry } from "../types";
import { position, toss } from "./define";

const RIFLE: readonly PerformerCarry[] = ["rifle"];

export const values: readonly CueValue[] = [
    position("rifle.rightFlat", "Right flat", "R flat", RIFLE),
    position("rifle.leftFlat", "Left flat", "L flat", RIFLE),
    position("rifle.vertical", "Vertical", "Vert", RIFLE),
    toss("rifle.dropSpin", "Rifle drop spin", "Drop", RIFLE, 2),
    toss("rifle.toss1", "Rifle single toss", "1x", RIFLE, 2),
    toss("rifle.toss2", "Rifle double toss", "2x", RIFLE, 2),
];
