import React from "react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { TooltipClassName } from "./TooltipClassName";
import { LongPressBubble, useLongPress } from "./LongPress";

export interface TooltipButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    buttonClassName: string;
    tooltipText: string;
    tooltipSide: "top" | "bottom" | "left" | "right";
    tooltipDelay: number;
}

export const TooltipButton = React.forwardRef<
    HTMLButtonElement,
    TooltipButtonProps
>(
    (
        {
            children,
            buttonClassName,
            tooltipText,
            tooltipSide,
            tooltipDelay,
            ...props
        },
        ref,
    ) => {
        // A finger can't hover, so a long press shows the tooltip text instead of clicking
        const [hintOpen, setHintOpen] = React.useState(false);
        const [anchor, setAnchor] = React.useState<HTMLButtonElement | null>(
            null,
        );
        const setRefs = React.useCallback(
            (el: HTMLButtonElement | null) => {
                setAnchor(el);
                if (typeof ref === "function") ref(el);
                else if (ref) ref.current = el;
            },
            [ref],
        );
        const closeHint = React.useCallback(() => setHintOpen(false), []);
        const longPress = useLongPress(() => setHintOpen(true), {
            onPointerDown: props.onPointerDown,
            onPointerMove: props.onPointerMove,
            onPointerUp: props.onPointerUp,
            onPointerCancel: props.onPointerCancel,
            onClickCapture: props.onClickCapture,
            onContextMenu: props.onContextMenu,
        });

        return (
            <>
                <Tooltip.Provider>
                    <Tooltip.Root delayDuration={tooltipDelay}>
                        <Tooltip.Trigger
                            ref={setRefs}
                            className={buttonClassName}
                            {...props}
                            {...longPress}
                            data-own-long-press
                        >
                            {children}
                        </Tooltip.Trigger>
                        <Tooltip.Portal>
                            <Tooltip.Content
                                className={TooltipClassName}
                                side={tooltipSide}
                            >
                                {tooltipText}
                            </Tooltip.Content>
                        </Tooltip.Portal>
                    </Tooltip.Root>
                </Tooltip.Provider>
                <LongPressBubble
                    anchor={anchor}
                    open={hintOpen}
                    onClose={closeHint}
                >
                    {tooltipText}
                </LongPressBubble>
            </>
        );
    },
);

export default TooltipButton;
