import tolgee from "@/global/singletons/Tolgee";
import { transactionWithHistory } from "@/db-functions/history";
import type { DbConnection, DbTransaction } from "@/db-functions/types";
import { showRevision } from "@/agents/showRevision";
import { timelineResolverSettled } from "@/timeline/timelineStore";
import { refuse, withDetail } from "./runCommand";
import { timelineRefusal } from "./timelineRefusals";
import type { CommandRefusal } from "./result";
import type { CommandContext } from "./types";

/**
 * A command's one undo step for the structure commands (pages, moves, tempo), with the checks
 * every agent write makes (ADR 0022 §4.5, amendment 2026-12-10): the show hasn't changed since the
 * call arrived, a refusal found inside the write rolls it back, and a write that changes nothing
 * adds no step.
 */

/** A refusal found inside the write: it rolls the write back and comes back as the result */
export class RefusedInWrite extends Error {
    constructor(readonly refusal: CommandRefusal) {
        super("Refused inside the write");
        this.name = "RefusedInWrite";
    }
}

/** Nothing to change: the write rolls back, adding no step, and `result` still comes back */
export class NothingChanged<R> extends Error {
    constructor(readonly result: R) {
        super("Nothing to change");
        this.name = "NothingChanged";
    }
}

class ChangedSinceCall extends Error {
    constructor() {
        super("The show changed since the call arrived");
        this.name = "ChangedSinceCall";
    }
}

/**
 * Runs `write` as the command's one undo step. Throw `RefusedInWrite` inside it to refuse, and
 * `NothingChanged` to roll back without a step. A timeline refusal that names marchers gets
 * `marcherParam` as its parameter, so the agent sees which parameter they came in by.
 */
export async function writeStep<R>(
    ctx: CommandContext,
    name: string,
    write: (tx: DbTransaction) => Promise<R>,
    { marcherParam }: { marcherParam?: string } = {},
): Promise<
    | { result: R; committed: true }
    | { result: R; committed: false }
    | { refusal: CommandRefusal }
> {
    // From when the call arrived (`runCommand`), before the command read anything
    const revision = ctx.revisionAtStart ?? showRevision();
    try {
        const result = await transactionWithHistory(
            ctx.db,
            name,
            async (tx) => {
                if (ctx.surface === "agent" && showRevision() !== revision)
                    throw new ChangedSinceCall();
                return await write(tx);
            },
        );
        // The next read sees the edit (ADR 0022 §4.6)
        await timelineResolverSettled();
        return { result, committed: true };
    } catch (error) {
        if (error instanceof NothingChanged)
            return { result: error.result as R, committed: false };
        // Past the commit, the write stands: the runner says so
        if (ctx.committed()) throw error;
        if (error instanceof RefusedInWrite) return { refusal: error.refusal };
        if (error instanceof ChangedSinceCall)
            return {
                refusal: refuse(
                    "stale_revision",
                    tolgee.t("commands.refusals.changedWhilePlanning"),
                ),
            };
        return { refusal: writeRefusal(error, marcherParam) };
    }
}

/** A timeline write's error as the refusal `writeStep` returns for it */
function writeRefusal(error: unknown, marcherParam?: string): CommandRefusal {
    const refusal = timelineRefusal(error);
    if (!refusal.ids || refusal.param !== undefined) return refusal;
    // Ids with no parameter can't be encoded for the agent: drop them unless we know which
    // parameter they came in by
    if (marcherParam)
        return withDetail({ ...refusal, param: marcherParam }, error);
    const { ids: _ids, ...rest } = refusal;
    return withDetail(rest, error);
}

type Refused = { refusal: CommandRefusal };

/**
 * A command's plan, then its write as one undo step: `plan` runs outside any write first (alone,
 * for a dry run) and again inside the write, so a dry run refuses what the write would and the
 * write refuses what changed while it waited for the lock. A db check `plan` calls throws as it
 * would in the write, and becomes the same refusal. Returns the plan and, unless it was a dry
 * run, what `write` returned.
 */
export async function planAndWrite<P extends object, R>(
    ctx: CommandContext,
    name: string,
    plan: (db: DbConnection | DbTransaction) => Promise<P | Refused>,
    write: (tx: DbTransaction, planned: P) => Promise<R>,
    { marcherParam }: { marcherParam?: string } = {},
): Promise<Refused | { planned: P; written?: R; committed?: boolean }> {
    let planned: P | Refused;
    try {
        planned = await plan(ctx.db);
    } catch (error) {
        return { refusal: writeRefusal(error, marcherParam) };
    }
    if ("refusal" in planned) return planned as Refused;
    if (ctx.dryRun) return { planned };
    const step = await writeStep(
        ctx,
        name,
        async (tx) => {
            const now = await plan(tx);
            if ("refusal" in now)
                throw new RefusedInWrite((now as Refused).refusal);
            return await write(tx, now);
        },
        { marcherParam },
    );
    if ("refusal" in step) return step;
    return { planned, written: step.result, committed: step.committed };
}
