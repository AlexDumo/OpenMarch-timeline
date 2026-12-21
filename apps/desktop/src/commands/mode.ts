import { isBasicMode } from "@/stores/EditorModeStore";
import type { CommandContext } from "./types";

/**
 * Basic mode for this run: the sender's, on the `session` surface (ADR 0026 §5.1), so every
 * client writes the same thing; this window's own mode otherwise
 */
export function isBasicFor(
    ctx: Pick<CommandContext, "surface" | "basic">,
): boolean {
    if (ctx.surface === "session") return ctx.basic === true;
    return isBasicMode();
}
