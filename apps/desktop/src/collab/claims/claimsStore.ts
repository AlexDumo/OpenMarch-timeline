import { create } from "zustand";
import type { PresenceRoster } from "@/collab/presence/presenceRoster";
import { createClaimTracker, othersClaims, type OtherClaim } from "./claims";
import { createBusyWatch, type EditGate } from "./editGate";

/**
 * The app's side of claims and the timing pause: this window's own claim and busy flag (which
 * its presence carries), who else is busy (for the dim and the gate), the claim prompt that is
 * open, and the session's edit gate (for a drag's start).
 */
interface ClaimsState {
    /** This window is changing the timing now */
    readonly ownBusy: boolean;
    /** Someone else is changing the timing now */
    readonly busyBy: { readonly name: string; readonly color: string } | null;
    /** The open "Sam is editing these performers." prompt */
    readonly prompt: {
        readonly claims: readonly OtherClaim[];
        readonly answer: (go: boolean) => void;
    } | null;
    /** Bumped when this window's own claim changes without a selection change (edit, lapse) */
    readonly claimVersion: number;
}

export const useClaimsStore = create<ClaimsState>(() => ({
    ownBusy: false,
    busyBy: null,
    prompt: null,
    claimVersion: 0,
}));

export const localClaim = createClaimTracker(() => performance.now());

let lapseTimer = 0;
/** An edit of `ids` went in: they're claimed for a while, and the claim lapses on its own */
export function noteLocalEdit(ids: readonly number[]): void {
    localClaim.noteEdit(ids);
    bumpClaim();
    window.clearTimeout(lapseTimer);
    const at = localClaim.lapsesAt();
    if (at !== null)
        lapseTimer = window.setTimeout(
            bumpClaim,
            Math.max(at - performance.now(), 0) + 20,
        );
}

const bumpClaim = () =>
    useClaimsStore.setState((s) => ({ claimVersion: s.claimVersion + 1 }));

export const setOwnBusy = (busy: boolean) =>
    useClaimsStore.setState({ ownBusy: busy });

/** Shows the claim prompt; resolves true for Edit anyway, false for Cancel */
export function askClaim(claims: readonly OtherClaim[]): Promise<boolean> {
    return new Promise((resolve) => {
        // A prompt already open is answered Cancel: one at a time
        useClaimsStore.getState().prompt?.answer(false);
        useClaimsStore.setState({
            prompt: {
                claims,
                answer: (go) => {
                    useClaimsStore.setState({ prompt: null });
                    resolve(go);
                },
            },
        });
    });
}

/** Others' claims now */
export const currentOthersClaims = (
    roster: PresenceRoster | null,
): OtherClaim[] => (roster ? othersClaims(roster.people()) : []);

/** When someone else last said busy (performance.now()), for a turned-back toast */
let lastBusyAt = -Infinity;
/** Someone else changed the timing now or in the last few seconds */
export const busyRecently = () =>
    useClaimsStore.getState().busyBy !== null ||
    performance.now() - lastBusyAt < 3000;

/** Keeps `busyBy` from the roster, and clears it when a stuck sender's pause runs out */
export function watchBusy(roster: PresenceRoster): () => void {
    const watch = createBusyWatch(() => performance.now());
    let timer = 0;
    const update = () => {
        window.clearTimeout(timer);
        const busy = watch(roster.people());
        if (busy || useClaimsStore.getState().busyBy)
            lastBusyAt = performance.now();
        const current = useClaimsStore.getState().busyBy;
        if (
            (busy?.name ?? null) !== (current?.name ?? null) ||
            (busy?.color ?? null) !== (current?.color ?? null)
        )
            useClaimsStore.setState({
                busyBy: busy ? { name: busy.name, color: busy.color } : null,
            });
        if (busy)
            timer = window.setTimeout(
                update,
                Math.max(busy.until - performance.now(), 0) + 20,
            );
    };
    const off = roster.subscribe(update);
    update();
    return () => {
        off();
        window.clearTimeout(timer);
        useClaimsStore.setState({ busyBy: null });
    };
}

/** The history write the session gate is asking about now (set by the policy, read by the gate) */
let gateWrite: string | null = null;
export const noteGateWrite = (funcName: string) => {
    gateWrite = funcName;
};
export const currentGateWrite = () => gateWrite;

let activeGate: EditGate | null = null;
export const setActiveEditGate = (gate: EditGate | null) => {
    activeGate = gate;
};
/**
 * Before a drag or nudge of `ids` starts: asks about others' claims (true to go on). Outside a
 * session it answers true at once.
 */
export const checkClaimsBeforeEdit = (ids: readonly number[]) =>
    activeGate ? activeGate.checkClaims(ids) : Promise.resolve(true);
/** Whether starting a drag of `ids` needs the prompt first (synchronous, for pointer handlers) */
export const hasUnacknowledgedClaim = (ids: readonly number[]) =>
    activeGate?.needsPrompt(ids) ?? false;
