import type { FieldProperties } from "@openmarch/core";
import { queryClient } from "@/global/queryClient";
import { readBasicRows } from "@/db-functions/basicRows";
import { getFieldPropertiesInTransaction } from "@/db-functions/fieldEdits";
import { readHeldMarks } from "@/db-functions/timelineHeldMarks";
import { fieldPropertiesQueryOptions } from "@/hooks/queries/useFieldProperties";
import { basicLocksOf, type BasicLocks } from "@/timeline/basicLocks";
import { readShowTiming } from "@/timeline/showTiming";
import { pageFlags } from "@/timeline/timelinePlayhead";
import { isBasicFor } from "./mode";
import type { CommandContext } from "./types";

/**
 * What a command reads besides its parameters and the show, by surface (ADR 0026 §5.1, §13). On
 * the person's and the agent's surfaces these are the window's own caches and stores, as they
 * always were, so nothing extra is read per edit. A session entry runs on every client and must
 * write the same thing on each: it reads the show in its own database instead, and never this
 * window's timeline.
 */

type Ctx = Pick<CommandContext, "surface" | "db" | "basic">;

/**
 * The field: the React Query cache on the person's and agent's surfaces; the database on the
 * session surface, where the cache can still hold the field from before another person's Configure
 * field reached this client
 */
export async function fieldPropertiesFor(ctx: Ctx): Promise<FieldProperties> {
    if (ctx.surface === "session")
        return getFieldPropertiesInTransaction({ tx: ctx.db });
    return queryClient.fetchQuery(fieldPropertiesQueryOptions());
}

/**
 * The isolated move's plan a position read goes through (`editingPositionAt`): none on the
 * session surface, where the receiving person's isolated move is their own view and the sender's
 * edit never went through it; this window's own (the default) otherwise
 */
export function isolationFor(ctx: Pick<Ctx, "surface">): null | undefined {
    return ctx.surface === "session" ? null : undefined;
}

/**
 * Basic's locks for a position edit (`withoutLockedMarchers`): on the session surface, read from
 * the database as `unset_keyframes` reads them, and only in the sender's Basic (none in Expert); on
 * the others `undefined`, so the window's Basic locks store is used as before. The store is
 * filled by React effects and can lag a write that just arrived, so a session entry never reads
 * it.
 */
export async function basicLocksFor(ctx: Ctx): Promise<BasicLocks | undefined> {
    if (ctx.surface !== "session") return undefined;
    if (!isBasicFor(ctx)) return basicLocksOf(null, []);
    const { pages } = await readShowTiming(ctx.db);
    const boxes = pageFlags(pages).flatMap((flag) =>
        flag.range ? [{ start: flag.range.start, end: flag.range.end }] : [],
    );
    return basicLocksOf(
        await readBasicRows(ctx.db),
        boxes,
        await readHeldMarks(ctx.db),
    );
}
