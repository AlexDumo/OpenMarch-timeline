/**
 * The sabre's Position values: its positions, then its tosses and spins.
 * Its toss is thrown by its number, as the rifle's is (owner, 2026-12-12).
 */
import type { CueValue, PerformerCarry } from "../types";
import { TOSS_TURNS, position, toss } from "./define";

const SABRE: readonly PerformerCarry[] = ["sabre"];

export const values: readonly CueValue[] = [
    position("sabre.set", "Sabre set", "Set", SABRE),
    toss("sabre.toss", "Toss", "Toss", SABRE, 1, { settings: [TOSS_TURNS] }),
];
