import { ArrowsCounterClockwiseIcon } from "@phosphor-icons/react";
import { useTranslate } from "@tolgee/react";
import clsx from "clsx";
import {
    ShortcutTooltip,
    TransportTooltipProvider,
} from "@/components/timeline/ShortcutTooltip";
import { useFieldViewFrom } from "@/field/fieldViewFromAction";
import { runAction } from "@/shortcuts/registry";

/**
 * View from performers: turns the field half a turn, to see it as the performers do facing the
 * front (`fieldViewFrom.ts`), and back. Sits in the zoom box, beside the other controls that move
 * the view. Lit while it's on. The View menu and the palette run the same action.
 */
export default function ViewFromButton({
    className,
    disabled = false,
}: {
    /** The zoom row's button look, without a text color: lit, it's the accent */
    className: string;
    disabled?: boolean;
}) {
    const { t } = useTranslate();
    const performers = useFieldViewFrom() === "performer";
    return (
        <TransportTooltipProvider>
            <ShortcutTooltip
                label={t(
                    performers
                        ? "fieldDisplay.viewFromPerformersTip"
                        : "fieldDisplay.viewFromAudienceTip",
                )}
                action="toggleFieldViewFrom"
                side="top"
            >
                <button
                    type="button"
                    role="switch"
                    aria-checked={performers}
                    aria-label={t("fieldDisplay.viewFrom")}
                    data-testid="field-display-view-from"
                    disabled={disabled}
                    onClick={() => runAction("toggleFieldViewFrom")}
                    className={clsx(
                        className,
                        performers ? "text-accent bg-fg-2" : "text-text",
                    )}
                >
                    <ArrowsCounterClockwiseIcon
                        size={18}
                        weight="bold"
                        className="touch:size-24"
                    />
                </button>
            </ShortcutTooltip>
        </TransportTooltipProvider>
    );
}
