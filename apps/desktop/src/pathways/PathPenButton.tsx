import clsx from "clsx";
import { PathIcon, PenNibIcon } from "@phosphor-icons/react";
import tolgee from "@/global/singletons/Tolgee";
import ActionButton from "@/shortcuts/ActionButton";
import { Tip } from "@/components/ui/Tip";
import ToolbarSection from "@/components/toolbar/ToolbarSection";
import { usePathPenStore } from "./pathPenStore";
import { penRefusal } from "./usePathPen";
import { useOrderHoverProps } from "./marcherOrderStore";

/** The Paths tab's text-and-icon tool button look, shared with Record */
export const TOOL_BUTTON =
    "enabled:hover:text-accent flex items-center gap-6 outline-hidden duration-150 ease-out focus-visible:-translate-y-4 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50";

/**
 * The toolbar's Path pen (pathways step 1): runs `pathPen` (P), lit while it draws. With no marcher
 * selected it's greyed and its tooltip says why; with several it draws a group path (step 15).
 * Follow sits beside it; with a placed loop shape selected, or one of its marchers (`slides`), it
 * slides the shape round (bean council D7).
 */
export function PathPenButton({
    performers,
    slides = false,
}: {
    performers: number;
    slides?: boolean;
}) {
    // Lit for the kind being drawn: a path, or a trail (Follow, pathways step 4) or a slide
    const drawing = usePathPenStore(
        (s) =>
            s.session?.phase === "drawing" &&
            !s.session.target.trail &&
            !s.session.slide,
    );
    const following = usePathPenStore(
        (s) =>
            s.session?.phase === "drawing" &&
            (!!s.session.target.trail || !!s.session.slide),
    );
    const followRefused = performers < 2 && !slides;
    const followLabel = tolgee.t("actions.path.follow", "Follow");
    const refusal = penRefusal(performers);
    const label = tolgee.t("actions.path.pen", "Path pen");
    // Pointing at Follow shows who will lead
    const orderHover = useOrderHoverProps("follow");
    return (
        <ToolbarSection aria-label={label}>
            <Tip
                label={refusal ? `${label}: ${refusal}` : label}
                action={refusal ? undefined : "pathPen"}
            >
                <span>
                    <ActionButton
                        action="pathPen"
                        tooltip=""
                        disabled={refusal !== null}
                        aria-pressed={drawing}
                        aria-label={label}
                        data-testid="toolbar-path-pen"
                        className={clsx(
                            TOOL_BUTTON,
                            drawing ? "text-accent" : "text-text",
                        )}
                    >
                        <PenNibIcon size={22} />
                        {tolgee.t("pathways.toolbar.path", "Path")}
                    </ActionButton>
                </span>
            </Tip>
            <Tip
                label={
                    followRefused
                        ? `${followLabel}: ${tolgee.t(
                              "pathways.refusals.followTwo",
                              "Select the marchers of a line (two or more) to follow a trail",
                          )}`
                        : slides
                          ? tolgee.t(
                                "pathways.toolbar.followSlideTip",
                                "Follow: drag any marcher round the selected shape, and everyone slides round it with them",
                            )
                          : tolgee.t(
                                "pathways.toolbar.followTip",
                                "Follow: drag a trail out of an end of the selected line, and where the line stops becomes its next spots",
                            )
                }
                action={followRefused ? undefined : "followTrail"}
            >
                <span {...orderHover}>
                    <ActionButton
                        action="followTrail"
                        tooltip=""
                        disabled={followRefused}
                        aria-pressed={following}
                        aria-label={followLabel}
                        data-testid="toolbar-follow-trail"
                        className={clsx(
                            TOOL_BUTTON,
                            following ? "text-accent" : "text-text",
                        )}
                    >
                        <PathIcon size={22} />
                        {followLabel}
                    </ActionButton>
                </span>
            </Tip>
        </ToolbarSection>
    );
}
