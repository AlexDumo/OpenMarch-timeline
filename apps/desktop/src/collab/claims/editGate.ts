import type { CollabEngineApi, RunOutcome } from "@/collab/engine/contract";
import type { PublisherTimers } from "@/collab/presence/presencePublisher";
import {
    claimKey,
    claimsTouching,
    pruneAcknowledged,
    type OtherClaim,
} from "./claims";
import { isTimingCommand, isTimingWrite, TIMING_CHANGED } from "./timing";

/**
 * Sits between the app's write paths and the session engine (council 3, `claims` track):
 *
 * 1. Claims: before an edit of performers someone else has claimed, asks "Sam is editing these
 *    performers." Cancel drops the edit; Edit anyway goes on and isn't asked again for that claim.
 * 2. The timing pause: while someone else changes counts, tempo, page lengths or music timing,
 *    new edits wait until they're done ({@link PAUSE_MAX_MS} at most). This person's own timing
 *    edit says "busy" in their presence from before it runs until it lands.
 * 3. Commands carry the counts they were made against (`context.timing`), so one that was on its
 *    way when the counts changed is turned back on every client (`timing.ts`).
 *
 * Pure apart from what it's given, so the harness runs it with headless engines.
 */

/** A timing edit says busy at least this long, so others' dim doesn't flash */
export const PAUSE_MIN_MS = 800;
/** Nobody waits longer than this for a timing edit, whatever its sender says */
export const PAUSE_MAX_MS = 5000;

/** The blocked reason of an edit the person cancelled at the claim prompt */
export const CLAIM_CANCELLED = "claim_cancelled";

type Submitted = RunOutcome | { kind: "blocked"; reason: string };

export interface EditGateOptions {
    readonly engine: Pick<
        CollabEngineApi,
        "submitCommand" | "submitReplace" | "status" | "subscribe"
    > &
        Partial<Pick<CollabEngineApi, "submitEdit">>;
    /** Who else is changing the timing now, or null */
    readonly othersBusy: () => { readonly name: string } | null;
    /** Calls `listener` whenever others' presence changes */
    readonly onOthersChange: (listener: () => void) => () => void;
    /** Says (or stops saying) in this person's presence that they're changing the timing */
    readonly setOwnBusy: (busy: boolean) => void;
    /** The counts fingerprint of this person's show now (`timingFingerprint`) */
    readonly fingerprint: () => Promise<string>;
    /** The performers an edit now is about: the selection */
    readonly editedIds: () => readonly number[];
    readonly othersClaims: () => readonly OtherClaim[];
    /** Shows the claim prompt; true for Edit anyway */
    readonly askClaim: (claims: readonly OtherClaim[]) => Promise<boolean>;
    /** An edit of these performers went in (it extends this person's own claim) */
    readonly noteEdit: (ids: readonly number[]) => void;
    /** The history step name of the write going through the session gate now, if any */
    readonly currentWrite: () => string | null;
    readonly timers: PublisherTimers;
}

export interface EditGate {
    readonly submitCommand: CollabEngineApi["submitCommand"];
    readonly submitReplace: CollabEngineApi["submitReplace"];
    /** Row changes (collab/changesets): present when the engine has them */
    readonly submitEdit?: CollabEngineApi["submitEdit"];
    /**
     * Asks about others' claims on `ids` (at a drag's start, say); true to go on. Edit anyway is
     * remembered, so the write at the drop isn't asked again.
     */
    readonly checkClaims: (ids: readonly number[]) => Promise<boolean>;
    /** Whether an edit of `ids` would ask first (synchronous, for a pointer handler) */
    readonly needsPrompt: (ids: readonly number[]) => boolean;
    /** Resolves once nobody else is changing the timing (or after {@link PAUSE_MAX_MS}) */
    readonly whenClear: () => Promise<void>;
}

// eslint-disable-next-line max-lines-per-function
export function createEditGate(options: EditGateOptions): EditGate {
    const { engine, timers } = options;
    const acknowledged = new Set<string>();
    let ownTiming = 0;

    const whenClear = () =>
        new Promise<void>((resolve) => {
            if (!options.othersBusy()) {
                resolve();
                return;
            }
            let off: (() => void) | null = null;
            const done = () => {
                off?.();
                timers.clearTimeout(timer);
                resolve();
            };
            const timer = timers.setTimeout(done, PAUSE_MAX_MS);
            off = options.onOthersChange(() => {
                if (!options.othersBusy()) done();
            });
        });

    const unacknowledged = (ids: readonly number[]) => {
        const claims = options.othersClaims();
        pruneAcknowledged(acknowledged, claims);
        return claimsTouching(claims, ids).filter(
            (c) => !acknowledged.has(claimKey(c)),
        );
    };

    const checkClaims = async (ids: readonly number[]) => {
        const touching = unacknowledged(ids);
        if (touching.length === 0) return true;
        const go = await options.askClaim(touching);
        if (go) for (const c of touching) acknowledged.add(claimKey(c));
        return go;
    };

    /** Until this client's entries are all ordered, at least PAUSE_MIN_MS, at most PAUSE_MAX_MS */
    const landed = (startedAt: number) =>
        new Promise<void>((resolve) => {
            let off: () => void = () => {};
            let timer: unknown = null;
            const check = () => {
                const elapsed = timers.now() - startedAt;
                const idle = engine.status().pending === 0;
                if (
                    elapsed >= PAUSE_MAX_MS ||
                    (idle && elapsed >= PAUSE_MIN_MS)
                ) {
                    off();
                    if (timer !== null) timers.clearTimeout(timer);
                    resolve();
                    return;
                }
                if (timer !== null) timers.clearTimeout(timer);
                timer = timers.setTimeout(
                    check,
                    idle ? PAUSE_MIN_MS - elapsed : PAUSE_MAX_MS - elapsed,
                );
            };
            off = engine.subscribe(check);
            check();
        });

    /** Runs a timing edit with "busy" said around it */
    const asTiming = async <T>(edit: () => Promise<T>): Promise<T> => {
        ownTiming++;
        options.setOwnBusy(true);
        const startedAt = timers.now();
        try {
            return await edit();
        } finally {
            await landed(startedAt);
            if (--ownTiming === 0) options.setOwnBusy(false);
        }
    };

    /**
     * Waits out someone else's count change. An edit composed before the counts moved is turned
     * back rather than run on the new counts: the same rule whichever way it travels. The
     * fingerprint is read only when there is a pause to wait out
     */
    const waitOutPause = async (): Promise<string | null> => {
        if (!options.othersBusy()) {
            await whenClear();
            return null;
        }
        const before = await options.fingerprint();
        await whenClear();
        return (await options.fingerprint()) === before ? null : TIMING_CHANGED;
    };

    return {
        whenClear,
        checkClaims,
        needsPrompt: (ids) => unacknowledged(ids).length > 0,
        async submitCommand(command): Promise<Submitted> {
            const timing = isTimingCommand(command.id);
            const ids = options.editedIds();
            if (!timing && !(await checkClaims(ids)))
                return { kind: "blocked", reason: CLAIM_CANCELLED };
            const stale = timing
                ? (await whenClear(), null)
                : await waitOutPause();
            if (stale) return { kind: "blocked", reason: stale };
            if (timing) return asTiming(() => engine.submitCommand(command));
            const context =
                typeof command.context === "object" && command.context !== null
                    ? command.context
                    : {};
            const ran = await engine.submitCommand({
                ...command,
                context: { ...context, timing: await options.fingerprint() },
            });
            if (ran.kind === "applied") options.noteEdit(ids);
            return ran;
        },
        async submitReplace(write) {
            // The session gate asked the policy about this write just before (history.ts)
            const timing = isTimingWrite(options.currentWrite());
            const ids = options.editedIds();
            if (!timing && !(await checkClaims(ids)))
                return { kind: "blocked", reason: CLAIM_CANCELLED };
            const stale = timing
                ? (await whenClear(), null)
                : await waitOutPause();
            if (stale) return { kind: "blocked", reason: stale };
            if (timing) return asTiming(() => engine.submitReplace(write));
            const sent = await engine.submitReplace(write);
            if (sent.kind === "sent") options.noteEdit(ids);
            return sent;
        },
        // The same checks for an edit that travels as its row changes; `label` is its step name
        ...(engine.submitEdit
            ? {
                  async submitEdit(write: () => Promise<void>, label?: string) {
                      // Called on the engine: submitEdit is a method that reads `this`
                      const submit = (w: () => Promise<void>, l?: string) =>
                          engine.submitEdit!(w, l);
                      const timing = isTimingWrite(label ?? null);
                      const ids = options.editedIds();
                      if (!timing && !(await checkClaims(ids)))
                          return {
                              kind: "blocked" as const,
                              reason: CLAIM_CANCELLED,
                          };
                      const stale = timing
                          ? (await whenClear(), null)
                          : await waitOutPause();
                      if (stale)
                          return { kind: "blocked" as const, reason: stale };
                      if (timing) return asTiming(() => submit(write, label));
                      const sent = await submit(write, label);
                      if (sent.kind === "sent") options.noteEdit(ids);
                      return sent;
                  },
              }
            : {}),
    };
}

/**
 * Others' timing pause as receivers see it: who is busy, ignoring anyone who has said busy for
 * longer than {@link PAUSE_MAX_MS} (a sender that died mid-edit can't hold everyone).
 */
export function createBusyWatch(now: () => number) {
    const since = new Map<string, number>();
    return (
        people: readonly {
            clientId: string;
            name: string;
            color: string;
            isMe: boolean;
            connected: boolean;
            presence: { busy?: unknown } | null;
        }[],
    ): {
        clientId: string;
        name: string;
        color: string;
        until: number;
    } | null => {
        const t = now();
        let found: {
            clientId: string;
            name: string;
            color: string;
            until: number;
        } | null = null;
        const busyNow = new Set<string>();
        for (const p of people) {
            if (p.isMe || !p.connected || !p.presence?.busy) continue;
            busyNow.add(p.clientId);
            const start = since.get(p.clientId) ?? t;
            since.set(p.clientId, start);
            if (t - start < PAUSE_MAX_MS && !found)
                found = {
                    clientId: p.clientId,
                    name: p.name,
                    color: p.color,
                    until: start + PAUSE_MAX_MS,
                };
        }
        for (const id of [...since.keys()])
            if (!busyNow.has(id)) since.delete(id);
        return found;
    };
}
