import { create } from "zustand";
import tolgee from "@/global/singletons/Tolgee";
import type { AgentRefusal } from "@/commands/result";
import { refuse } from "@/commands/runCommand";
import { agentRefusal } from "./agentResults";
import type { AgentToolResult } from "./agentTool";

/**
 * In-memory store for person-confirm agent requests (ADR 0022, 2026-12-11 amendment, decision 11):
 * - A `requiresPerson` tool creates one pending request here and returns immediately with
 *   `status: "waiting_for_person"` and `request_id`, never holding the call queue.
 * - `AgentRequestCard` on `AgentIndicator` lets the person approve or decline with a trusted click
 *   after a 400 ms guard against a click already under way.
 * - After a trusted Approve, `recheck` verifies the request still applies before `execute` runs.
 * - Declining starts a short cooldown so an agent can't spam prompts.
 * - Requests are forgotten when the show closes (`clearAgentRequests` in `openShow.ts`).
 */

/** Guard window after the request card appears: clicks earlier than this are ignored. */
export const CLICK_GUARD_MS = 400;

/** Cooldown after the person declines a request before another request can be opened. */
export const DECLINE_COOLDOWN_MS = 30_000;

/** Maximum time `wait_for_request` waits in one call before returning `waiting_for_person`. */
export const MAX_REQUEST_WAIT_MS = 30_000;

const MAX_SETTLED_REQUESTS = 50;

export type AgentRequestStatus =
    | "waiting_for_person"
    | "running"
    | "done"
    | "declined"
    | "cancelled"
    | "failed";

export interface RequestRecheckFailure {
    /** Coded refusal sent back to the agent. */
    readonly refusal: AgentRefusal;
    /** Person-facing localized explanation shown when a click can't run. */
    readonly personMessage: string;
}

export interface AgentPersonRequestInput {
    readonly tool: string;
    /** Sanitized agent display name (e.g. "Claude Desktop" or "An agent"). */
    readonly agent: string;
    /** Tolgee key for the card's primary sentence describing what the agent asks for. */
    readonly titleKey: string;
    readonly titleParams?: Readonly<Record<string, string | number>>;
    /** Optional Tolgee key for secondary explanation/warning (e.g. "This cannot be undone."). */
    readonly detailKey?: string;
    readonly detailParams?: Readonly<Record<string, string | number>>;
    /** Optional structured plain-text items (never agent prose) rendered under the title. */
    readonly detailItems?: readonly string[];
    /** Tolgee key for the action-named Approve button (e.g. "Remove", "Open Export"). */
    readonly confirmLabelKey: string;
    readonly confirmLabelParams?: Readonly<Record<string, string | number>>;
    /** Red button styling for irreversible or high-impact confirmations. */
    readonly destructive?: boolean;
    /**
     * Runs after the person's trusted click to confirm the request still applies (same show open,
     * not playing, update still downloaded, etc.). Return null when safe to execute.
     */
    readonly recheck: () =>
        | Promise<RequestRecheckFailure | null>
        | RequestRecheckFailure
        | null;
    /** Runs once `recheck` passes. Never runs before a trusted click past the 400 ms guard. */
    readonly execute: () => Promise<AgentToolResult> | AgentToolResult;
}

export interface AgentPersonRequest {
    readonly id: string;
    readonly tool: string;
    readonly agent: string;
    readonly createdAt: number;
    /** First timestamp the request card rendered on screen (used with `createdAt` for 400 ms guard). */
    readonly shownAt: number | null;
    readonly status: AgentRequestStatus;
    readonly titleKey: string;
    readonly titleParams?: Readonly<Record<string, string | number>>;
    readonly detailKey?: string;
    readonly detailParams?: Readonly<Record<string, string | number>>;
    readonly detailItems?: readonly string[];
    readonly confirmLabelKey: string;
    readonly confirmLabelParams?: Readonly<Record<string, string | number>>;
    readonly destructive?: boolean;
    readonly outcome?: AgentToolResult;
}

export interface FailedRequestNotice {
    readonly agent: string;
    readonly message: string;
}

export type CreateRequestResult =
    | { readonly ok: true; readonly id: string }
    | { readonly ok: false; readonly refusal: AgentRefusal };

export type ClickActionResult =
    | {
          readonly acted: false;
          readonly ignored: "untrusted" | "too_early" | "not_pending";
      }
    | { readonly acted: true; readonly status: "done" | "declined" | "failed" };

export type CancelRequestResult =
    | { readonly found: false }
    | { readonly found: true; readonly running: true }
    | {
          readonly found: true;
          readonly running?: false;
          readonly cancelled: boolean;
          readonly status: AgentRequestStatus;
      };

export type WaitRequestResult =
    | { readonly found: false }
    | { readonly found: true; readonly aborted: true }
    | {
          readonly found: true;
          readonly aborted?: false;
          readonly status:
              | "waiting_for_person"
              | "done"
              | "declined"
              | "cancelled"
              | "failed";
          readonly outcome?: AgentToolResult;
      };

interface InternalRequestRecord {
    public: AgentPersonRequest;
    readonly recheck: AgentPersonRequestInput["recheck"];
    readonly execute: AgentPersonRequestInput["execute"];
}

type SettledStatus = "done" | "declined" | "cancelled" | "failed";

type Waiter = (settled: {
    readonly status: SettledStatus;
    readonly outcome?: AgentToolResult;
}) => void;

/** A new random request id: 128 bits, URL-safe, `rq_` prefix. */
export function newRequestId(): string {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return `rq_${btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

const records = new Map<string, InternalRequestRecord>();
const waiters = new Map<string, Set<Waiter>>();
let settledOrder: string[] = [];
let cooldownUntil = 0;

function notifyWaiters(
    id: string,
    status: SettledStatus,
    outcome?: AgentToolResult,
): void {
    const list = waiters.get(id);
    if (!list) return;
    waiters.delete(id);
    for (const fn of [...list]) fn({ status, outcome });
}

function trackSettled(id: string): void {
    settledOrder = settledOrder.filter((item) => item !== id);
    settledOrder.push(id);
    while (settledOrder.length > MAX_SETTLED_REQUESTS) {
        const oldest = settledOrder.shift();
        if (oldest && oldest !== useAgentRequestStore.getState().active?.id) {
            records.delete(oldest);
            waiters.delete(oldest);
        }
    }
}

interface AgentRequestStoreState {
    /** The currently pending or running request shown on the request card, or null. */
    readonly active: AgentPersonRequest | null;
    /** Brief notice when a person's click could not run because the re-check failed. */
    readonly lastNotice: FailedRequestNotice | null;
    dismissNotice: () => void;
    markShown: (id: string, now?: number) => void;
    approve: (
        id: string,
        options: { readonly trusted: boolean; readonly now?: number },
    ) => Promise<ClickActionResult>;
    decline: (
        id: string,
        options: { readonly trusted: boolean; readonly now?: number },
    ) => ClickActionResult;
}

async function executeApprovedRequest(
    id: string,
    record: InternalRequestRecord,
    set: (
        updater: (
            state: AgentRequestStoreState,
        ) => Partial<AgentRequestStoreState>,
    ) => void,
): Promise<ClickActionResult> {
    let blocked: RequestRecheckFailure | null = null;
    try {
        blocked = await record.recheck();
    } catch (error) {
        console.error(
            `Agent request ${record.public.tool} re-check failed`,
            error,
        );
        blocked = {
            refusal: agentRefusal(
                refuse(
                    "internal_error",
                    tolgee.t("commands.refusals.internalError"),
                ),
            ),
            personMessage: tolgee.t("agents.request.failedGeneric"),
        };
    }

    if (blocked) {
        const stillTracked = records.get(id) === record;
        record.public = {
            ...record.public,
            status: "failed",
            outcome: blocked.refusal,
        };
        if (stillTracked) trackSettled(id);
        set((state) => ({
            active: state.active?.id === id ? null : state.active,
            lastNotice: {
                agent: record.public.agent,
                message: blocked.personMessage,
            },
        }));
        notifyWaiters(id, "failed", blocked.refusal);
        return { acted: true, status: "failed" };
    }

    let outcome: AgentToolResult;
    try {
        outcome = await record.execute();
    } catch (error) {
        console.error(
            `Agent request ${record.public.tool} execution failed`,
            error,
        );
        outcome = refuse(
            "internal_error",
            tolgee.t("commands.refusals.internalError"),
        );
    }

    const status: "done" | "failed" = outcome.ok ? "done" : "failed";
    const stillTracked = records.get(id) === record;
    record.public = { ...record.public, status, outcome };
    if (stillTracked) trackSettled(id);
    set((state) => ({
        active: state.active?.id === id ? null : state.active,
        lastNotice:
            status === "failed"
                ? {
                      agent: record.public.agent,
                      message: tolgee.t("agents.request.failedGeneric"),
                  }
                : null,
    }));
    notifyWaiters(id, status, outcome);
    return { acted: true, status };
}

function checkTrustedClickGuard(
    id: string,
    trusted: boolean,
    now: number,
):
    | { readonly ok: true; readonly record: InternalRequestRecord }
    | { readonly ok: false; readonly result: ClickActionResult } {
    if (!trusted)
        return { ok: false, result: { acted: false, ignored: "untrusted" } };
    const record = records.get(id);
    if (!record || record.public.status !== "waiting_for_person") {
        return { ok: false, result: { acted: false, ignored: "not_pending" } };
    }
    const guardStart = Math.max(
        record.public.createdAt,
        record.public.shownAt ?? record.public.createdAt,
    );
    if (now - guardStart < CLICK_GUARD_MS) {
        return { ok: false, result: { acted: false, ignored: "too_early" } };
    }
    return { ok: true, record };
}

export const useAgentRequestStore = create<AgentRequestStoreState>(
    (set, get) => ({
        active: null,
        lastNotice: null,

        dismissNotice: () => set({ lastNotice: null }),

        markShown: (id, now = Date.now()) => {
            const record = records.get(id);
            if (!record || record.public.shownAt !== null) return;
            record.public = { ...record.public, shownAt: now };
            if (get().active?.id === id) {
                set({ active: record.public });
            }
        },

        approve: async (id, { trusted, now = Date.now() }) => {
            const guard = checkTrustedClickGuard(id, trusted, now);
            if (!guard.ok) return guard.result;
            guard.record.public = { ...guard.record.public, status: "running" };
            set({ active: guard.record.public, lastNotice: null });
            return await executeApprovedRequest(id, guard.record, set);
        },

        decline: (id, { trusted, now = Date.now() }) => {
            const guard = checkTrustedClickGuard(id, trusted, now);
            if (!guard.ok) return guard.result;
            guard.record.public = {
                ...guard.record.public,
                status: "declined",
            };
            cooldownUntil = now + DECLINE_COOLDOWN_MS;
            trackSettled(id);
            set((state) => ({
                active: state.active?.id === id ? null : state.active,
                lastNotice: null,
            }));
            notifyWaiters(id, "declined");
            return { acted: true, status: "declined" };
        },
    }),
);

/**
 * Checks whether a new person request can be created right now (cooldown and single-pending limit).
 */
export function checkCanCreateAgentRequest(
    now = Date.now(),
): AgentRefusal | null {
    if (now < cooldownUntil) {
        return agentRefusal(
            refuse("declined", tolgee.t("agents.refusals.requestCooldown")),
        );
    }
    if (useAgentRequestStore.getState().active !== null) {
        return agentRefusal(
            refuse("busy", tolgee.t("agents.refusals.requestBusy")),
        );
    }
    return null;
}

/** Creates a pending person request and displays it on the request card. */
export function createAgentRequest(
    input: AgentPersonRequestInput,
    now = Date.now(),
): CreateRequestResult {
    const refusal = checkCanCreateAgentRequest(now);
    if (refusal) return { ok: false, refusal };

    const id = newRequestId();
    const request: AgentPersonRequest = {
        id,
        tool: input.tool,
        agent: input.agent,
        createdAt: now,
        shownAt: null,
        status: "waiting_for_person",
        titleKey: input.titleKey,
        titleParams: input.titleParams,
        detailKey: input.detailKey,
        detailParams: input.detailParams,
        detailItems: input.detailItems,
        confirmLabelKey: input.confirmLabelKey,
        confirmLabelParams: input.confirmLabelParams,
        destructive: input.destructive,
    };
    records.set(id, {
        public: request,
        recheck: input.recheck,
        execute: input.execute,
    });
    useAgentRequestStore.setState({ active: request, lastNotice: null });
    return { ok: true, id };
}

/** Withdraws a pending request and wakes any waiting `wait_for_request` calls. */
export function cancelAgentRequest(id: string): CancelRequestResult {
    const record = records.get(id);
    if (!record) return { found: false };
    const status = record.public.status;
    if (status === "running") return { found: true, running: true };
    if (status !== "waiting_for_person") {
        return { found: true, cancelled: false, status };
    }
    record.public = { ...record.public, status: "cancelled" };
    trackSettled(id);
    useAgentRequestStore.setState((state) => ({
        active: state.active?.id === id ? null : state.active,
    }));
    notifyWaiters(id, "cancelled");
    return { found: true, cancelled: true, status: "cancelled" };
}

/**
 * Waits up to `timeoutMs` (capped at `MAX_REQUEST_WAIT_MS`) for request `id` to settle.
 * Returns immediately if already settled, `waiting_for_person` on timeout, or `aborted: true`
 * if `signal` aborts (leaving the pending request intact).
 */
export function waitForAgentRequest(
    id: string,
    {
        timeoutMs = MAX_REQUEST_WAIT_MS,
        signal,
    }: { readonly timeoutMs?: number; readonly signal?: AbortSignal } = {},
): Promise<WaitRequestResult> {
    const record = records.get(id);
    if (!record) return Promise.resolve({ found: false });

    const { status, outcome } = record.public;
    if (status !== "waiting_for_person" && status !== "running") {
        return Promise.resolve({ found: true, status, outcome });
    }
    if (signal?.aborted) {
        return Promise.resolve({ found: true, aborted: true });
    }

    const boundedMs = Math.min(MAX_REQUEST_WAIT_MS, Math.max(0, timeoutMs));
    return new Promise<WaitRequestResult>((resolve) => {
        let settled = false;
        const finish = (result: WaitRequestResult) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            const setForId = waiters.get(id);
            if (setForId) {
                setForId.delete(onSettle);
                if (setForId.size === 0) waiters.delete(id);
            }
            resolve(result);
        };
        const onSettle: Waiter = ({ status: next, outcome: nextOutcome }) =>
            finish({ found: true, status: next, outcome: nextOutcome });
        const onAbort = () => finish({ found: true, aborted: true });
        const timer = setTimeout(
            () => finish({ found: true, status: "waiting_for_person" }),
            boundedMs,
        );

        let setForId = waiters.get(id);
        if (!setForId) {
            setForId = new Set();
            waiters.set(id, setForId);
        }
        setForId.add(onSettle);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

/**
 * Forgets all pending and recent requests when the show closes or switches (ADR 0022 decision 11).
 * Any `wait_for_request` currently waiting resolves immediately as `cancelled`.
 */
export function clearAgentRequests(): void {
    const ids = [...waiters.keys()];
    for (const id of ids) {
        notifyWaiters(id, "cancelled");
    }
    records.clear();
    waiters.clear();
    settledOrder = [];
    useAgentRequestStore.setState({ active: null, lastNotice: null });
}

/** Full reset for tests, including decline cooldown. */
export function resetAgentRequests(): void {
    clearAgentRequests();
    cooldownUntil = 0;
}

/** Reads remaining cooldown in ms (for diagnostics/tests). */
export function agentRequestCooldownRemainingMs(now = Date.now()): number {
    return Math.max(0, cooldownUntil - now);
}
