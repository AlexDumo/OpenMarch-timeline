import type { ReactNode, SyntheticEvent } from "react";
import { refuseWhileWatching, useIsWatchingOnly } from "../session/watchMode";

/** The controls in a panel that change something (scrolling and reading stay free) */
const CONTROLS =
    'input, textarea, select, button, [contenteditable="true"], [role="slider"], [role="switch"], [role="checkbox"], [role="radio"], [role="combobox"], [role="spinbutton"]';

/** Keys that only move focus or leave: everything else typed in a panel is an edit */
const FREE_KEYS = new Set(["Tab", "Escape", "Shift", "Control", "Alt", "Meta"]);

const onControl = (target: EventTarget | null) =>
    target instanceof Element && target.closest(CONTROLS) !== null;

/**
 * Wraps a panel full of editing controls (the sidebar, the Inspector) for a watch-only seat: its
 * controls look disabled, and a press or a typed key on one is stopped and says why ("You're
 * watching. Ask Alex to let you edit."), never a dead click. Reading and scrolling the panel stay
 * free. Outside watch mode it adds nothing (`display: contents`, no handlers).
 */
export function WatchGuard({ children }: { children: ReactNode }) {
    const watching = useIsWatchingOnly();
    if (!watching) return <div className="contents">{children}</div>;
    const stop = (event: SyntheticEvent) => {
        event.preventDefault();
        event.stopPropagation();
    };
    return (
        <div
            className="contents [&_:is(input,textarea,select,button,[role=slider],[role=switch],[role=checkbox],[role=radio],[role=combobox],[role=spinbutton])]:cursor-not-allowed [&_:is(input,textarea,select,button,[role=slider],[role=switch],[role=checkbox],[role=radio],[role=combobox],[role=spinbutton])]:opacity-50"
            data-collab-watching=""
            onPointerDownCapture={(event) => {
                if (!onControl(event.target)) return;
                stop(event);
                refuseWhileWatching("panel");
            }}
            onClickCapture={(event) => {
                if (onControl(event.target)) stop(event);
            }}
            onKeyDownCapture={(event) => {
                if (FREE_KEYS.has(event.key) || !onControl(event.target))
                    return;
                stop(event);
                refuseWhileWatching("panel key");
            }}
        >
            {children}
        </div>
    );
}
