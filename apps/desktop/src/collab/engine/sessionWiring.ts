import {
    blockEverySessionWrite,
    setSessionWriteGate,
    type SessionWritePolicy,
} from "@/db-functions/history";
import {
    setCommandSessionRouter,
    type CommandOutcome,
} from "@/commands/runCommand";
import type { CommandResult } from "@/commands/result";
import type { CollabEngineApi } from "./contract";

/**
 * Hooks the app's write paths to a running engine (ADR 0026 §5.1, §9): writing commands go to
 * `engine.submitCommand`, and writes that bypass commands go through the session gate (replaced
 * or blocked by `policy`). Returns the function that unhooks them; call it when the session ends.
 * With nothing hooked, the app runs as it always has.
 */
export function startSessionHooks(
    engine: Pick<CollabEngineApi, "submitCommand" | "submitReplace"> &
        Partial<Pick<CollabEngineApi, "submitEdit">>,
    {
        policy: givenPolicy,
        refusal,
        rowChanges = false,
    }: {
        policy?: SessionWritePolicy;
        /** The engine's host sends row changes: edits go through `engine.submitEdit` */
        rowChanges?: boolean;
        /**
         * The result a caller gets when the session couldn't take or run its command: `reason`
         * is the engine's blocked reason ("reloading", "not_shareable", …) or "failed". The UI
         * words it (a refusal with the app's own text).
         */
        refusal: (reason: string) => CommandResult;
    },
): () => void {
    // With no policy given, every write is blocked, unless edits travel as row changes (then the
    // gate's "block" rows are the only refusals, and there are none)
    const policy: SessionWritePolicy =
        givenPolicy ??
        (rowChanges && engine.submitEdit
            ? () => "replace"
            : blockEverySessionWrite);
    setSessionWriteGate({
        policy,
        submitReplace: (write) => engine.submitReplace(write),
        // Row changes: every edit travels, whatever the policy says (the engine falls back to
        // a replace on a host that can't capture, so the policy still decides there)
        ...(rowChanges && engine.submitEdit
            ? {
                  submitEdit: (write: () => Promise<void>, funcName: string) =>
                      engine.submitEdit!(write, funcName),
              }
            : {}),
    });
    setCommandSessionRouter(async (command): Promise<CommandOutcome> => {
        const ran = await engine.submitCommand(command);
        if ("commandOutcome" in ran && ran.commandOutcome)
            return ran.commandOutcome as CommandOutcome;
        if (ran.kind === "blocked")
            return { result: refusal(ran.reason), committed: false };
        if (ran.kind === "applied")
            return { result: { ok: true, summary: "" }, committed: true };
        return {
            result: refusal(ran.kind === "noop" ? ran.reason : "failed"),
            committed: false,
        };
    });
    return () => {
        setSessionWriteGate(null);
        setCommandSessionRouter(null);
    };
}
