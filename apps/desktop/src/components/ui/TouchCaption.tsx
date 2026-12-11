import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import type { ReactNode } from "react";
import { useIsTouchMode } from "@/stores/InputModeStore";

/**
 * Text that appears only in touch mode, e.g. a caption under an icon button that
 * a mouse user would learn from its tooltip. Not rendered at all with a mouse.
 * Hidden from assistive tech, so give the button its own aria-label.
 */
export function TouchCaption({
    children,
    className,
}: {
    children: ReactNode;
    className?: string;
}) {
    const isTouch = useIsTouchMode();
    if (!isTouch) return null;
    return (
        <span
            aria-hidden
            data-touch-caption
            className={twMerge(
                clsx("text-sub leading-none whitespace-nowrap", className),
            )}
        >
            {children}
        </span>
    );
}
