import { ArrowsCounterClockwiseIcon } from "@phosphor-icons/react";
import { useTranslate } from "@tolgee/react";
import clsx from "clsx";
import { ShortcutTooltip } from "@/components/timeline/ShortcutTooltip";
import { useFieldViewFrom } from "@/field/fieldViewFromAction";
import { runAction } from "@/shortcuts/registry";
import { DISPLAY_BUTTON_CLASS } from "./displayButton";

/**
 * View from performers: turns the field half a turn, to see it as the performers do facing the
 * front (`fieldViewFrom.ts`), and back. Lit while it's on. The View menu and the palette run the
 * same action.
 */
export default function ViewFromButton() {
    const { t } = useTranslate();
    const performers = useFieldViewFrom() === "performer";
    return (
        <ShortcutTooltip
            label={t(
                performers
                    ? "fieldDisplay.viewFromPerformersTip"
                    : "fieldDisplay.viewFromAudienceTip",
            )}
            action="toggleFieldViewFrom"
            side="left"
        >
            <button
                type="button"
                role="switch"
                aria-checked={performers}
                aria-label={t("fieldDisplay.viewFrom")}
                data-testid="field-display-view-from"
                onClick={() => runAction("toggleFieldViewFrom")}
                className={clsx(
                    DISPLAY_BUTTON_CLASS,
                    performers ? "text-accent bg-fg-2" : "text-text",
                )}
            >
                <ArrowsCounterClockwiseIcon size={16} />
            </button>
        </ShortcutTooltip>
    );
}
