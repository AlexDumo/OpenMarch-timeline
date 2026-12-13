/**
 * Tempo mode. Typing a tempo for some counts, as pure arithmetic: what the tempo band's editor
 * does (`TempoBand`'s `setTempo`) and what an agent's `set_tempo` does, so both make the same edit.
 */
import { rampLengths, retime, type TempoEditResult } from "./tempoMath";
import { changesFrom, laneTempos, typedChanges } from "./tempoShape";
import type { MeasureMeter } from "./meters";

/**
 * Eighths per count, from each measure's grouping (2 = a quarter), by spec beat: the tempo lane
 * reads in quarter notes, so 7/8 as 2+2+3 at ♩=176 reads 176, not a sawtooth. `meters` is
 * `readMeters(measures)`.
 */
export function unitsOf(
    measures: readonly { readonly start: number }[],
    meters: readonly Pick<MeasureMeter, "units">[],
): number[] {
    const out: number[] = [];
    measures.forEach((m, i) =>
        meters[i]!.units.forEach((u, j) => (out[m.start + j] = u)),
    );
    return out;
}

/**
 * Where tempo changes start: the lane's points. A show with none stored yet gets them read from
 * its counts; the first edit stores them, so they stay put from then on.
 */
export function laneChangesOf(
    data: {
        readonly durations: readonly number[];
        readonly holds: ReadonlySet<number>;
        readonly changes: ReadonlySet<number>;
    },
    units: readonly number[],
): ReadonlySet<number> {
    return data.changes.size
        ? data.changes
        : changesFrom(
              laneTempos(
                  data.durations,
                  units,
                  data.holds,
                  data.durations.length,
              ),
          );
}

/**
 * Counts `from`..`to - 1` at a steady tempo (`bpmFrom`), or changing gradually to `bpmTo`, in
 * quarter notes per minute. Holds keep their length; the counts typed for become a tempo stretch
 * of their own (the points inside go, one at each end).
 */
export function planSetTempo({
    durations,
    holds,
    units,
    changes,
    from,
    to,
    bpmFrom,
    bpmTo,
}: {
    durations: readonly number[];
    holds: ReadonlySet<number>;
    units: readonly number[];
    /** The lane's points (`laneChangesOf`) */
    changes: ReadonlySet<number>;
    from: number;
    to: number;
    bpmFrom: number;
    bpmTo: number;
}): TempoEditResult & { changes: Set<number> } {
    const result = retime(
        durations,
        from,
        to,
        // quarter-note tempos; a count of a grouping is as long as its eighths
        rampLengths(to - from, bpmFrom, bpmTo).map(
            (l, i) => (l * (units[from + i] ?? 2)) / 2,
        ),
        { fixed: holds },
    );
    return {
        ...result,
        changes: typedChanges(changes, from, to, durations.length),
    };
}
