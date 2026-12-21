import { sql } from "drizzle-orm";
import type { DbConnection } from "@/db-functions/types";
import { readerFromDrizzle } from "../checksum";

/**
 * Which edits change the show's timing (counts, tempo, page lengths, music timing), and a
 * fingerprint of the counts every beat-based edit is made against (council 3, `claims` track).
 *
 * A timing edit pauses everyone else for a moment (`editGate.ts`). An edit already on its way
 * when the counts change is turned back on every client the same way: its command carries the
 * fingerprint it was made against, and `sessionShowOps.runCommand` makes it a no-op (reason
 * {@link TIMING_CHANGED}) when the show's counts no longer match. A replace on its way is turned
 * back by the referee already (`stale_base`).
 */

/** The no-op reason of a command made against counts that have changed since */
export const TIMING_CHANGED = "timing_changed";

/** `transactionWithHistory` step names that change counts, tempo, page lengths or music timing */
const TIMING_WRITES: ReadonlySet<string> = new Set([
    // Counts, tempo, meter (the tempo lane and the beat editor)
    "tempoEdit",
    "tempoMeter",
    "tempoHoldDrill",
    "tempoInsertCounts",
    "tempoDeleteCounts",
    "shiftBeats",
    "createBeats",
    "updateBeats",
    "deleteBeats",
    "replaceAllBeatObjects",
    "createMeasures",
    "updateMeasures",
    "deleteMeasures",
    "cascadeDeleteMeasures",
    "createFromTempoGroup",
    "updateTempoGroup",
    "updateManualTempos",
    // Music timing
    "audioOffset",
    // Page lengths
    "Update Page and Last Page Counts",
    "addPageFlag",
    "movePageFlag",
    "deletePageFlags",
    "deletePages",
    "deletePageYank",
    "splitPage",
    "createPages",
    "appendPageOfCounts",
    "appendPagesToEnd",
]);

/** Registry commands that change counts, tempo or page lengths */
const TIMING_COMMANDS: ReadonlySet<string> = new Set([
    "setTempo",
    "setTimeSignature",
    "addPages",
    "deletePages",
    "splitPage",
]);

export const isTimingWrite = (funcName: string | null): boolean =>
    funcName !== null && TIMING_WRITES.has(funcName);

export const isTimingCommand = (id: string): boolean => TIMING_COMMANDS.has(id);

/** FNV-1a, 32 bits, as hex: small and the same everywhere */
function fnv1a(text: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * The counts an edit is made against: every beat (id and position), where each page starts and
 * the last page's counts. Tempo alone (beat durations) isn't in it: a move at count 9 is still at
 * count 9 after a tempo change. Rows are read in a fixed order, so every client gets the same.
 */
export async function timingFingerprint(db: DbConnection): Promise<string> {
    const reader = readerFromDrizzle(
        db as unknown as { all(query: unknown): Promise<unknown[]> },
        (text) => sql.raw(text),
    );
    const all = (text: string) => reader.all(text);
    const beats = await all(
        "SELECT id, position FROM beats ORDER BY position, id",
    );
    const pages = await all("SELECT start_beat FROM pages ORDER BY start_beat");
    const last = await all("SELECT last_page_counts FROM utility WHERE id = 0");
    const text = [
        beats.map((r) => `${String(r[0])}:${String(r[1])}`).join(","),
        pages.map((r) => String(r[0])).join(","),
        last.map((r) => String(r[0])).join(","),
    ].join("|");
    return fnv1a(text);
}

/** The fingerprint a command's context carries, if it carries one */
export function timingOfContext(context: unknown): string | undefined {
    if (typeof context !== "object" || context === null) return undefined;
    const timing = (context as { timing?: unknown }).timing;
    return typeof timing === "string" ? timing : undefined;
}
