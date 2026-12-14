import { useEffect, useState } from "react";
import clsx from "clsx";
import { create } from "zustand";
import { LockSimpleIcon } from "@phosphor-icons/react";
import { actionDisabledReason, onRefusedPress } from "@/shortcuts/registry";
import { REFUSED_PRESS_MS } from "@/shortcuts/ActionButton";
import { EDITOR_BAR } from "./EditorBarParts";

/** Asks the locked note to light up: a press on the locked shape's handles or inside it */
const useLockFlashStore = create<{ readonly at: number }>(() => ({ at: 0 }));

/**
 * A press the locked shape refused, on the field (`LiveBoxMode`): its note lights up for a moment,
 * as a refused key's does, so the press isn't a dead click
 */
export const flashShapeLock = (): void =>
    useLockFlashStore.setState({ at: Date.now() });

/**
 * Under a locked placed shape's greyed-out floating editor (`ShapeEditTarget.locked`): why it
 * can't be edited now. A key for one of its edits (a nudge, a flip, Ungroup…) or a press on the
 * shape lights it up for a moment instead of doing nothing (owner's rule of 2026-11-16).
 */
export function ShapeLockedNote({ reason }: { reason: string }) {
    const [flash, setFlash] = useState(false);
    const asked = useLockFlashStore((s) => s.at);
    useEffect(() => {
        if (asked === 0) return;
        setFlash(true);
        const timer = setTimeout(() => setFlash(false), REFUSED_PRESS_MS);
        return () => clearTimeout(timer);
    }, [asked]);
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | null = null;
        const off = onRefusedPress((id) => {
            // Only the keys refused for this reason: the shape's own edits
            if (actionDisabledReason(id) !== reason) return false;
            if (timer !== null) clearTimeout(timer);
            setFlash(true);
            timer = setTimeout(() => setFlash(false), REFUSED_PRESS_MS);
            return true;
        });
        return () => {
            off();
            if (timer !== null) clearTimeout(timer);
        };
    }, [reason]);
    return (
        <div
            className={clsx(
                EDITOR_BAR,
                "text-sub text-text gap-6 px-8",
                flash && "ring-accent/50 ring-2",
            )}
            role="status"
            data-testid="shape-locked-note"
            data-flash={flash || undefined}
        >
            <LockSimpleIcon size={14} className="shrink-0" aria-hidden />
            <span>{reason}</span>
        </div>
    );
}
