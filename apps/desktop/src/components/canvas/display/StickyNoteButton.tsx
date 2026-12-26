import { NoteIcon } from "@phosphor-icons/react";
import { useTranslate } from "@tolgee/react";
import clsx from "clsx";
import { ShortcutTooltip } from "@/components/timeline/ShortcutTooltip";
import { runAction } from "@/shortcuts/registry";
import { useIsPreviewMode } from "@/stores/PreviewModeStore";
import { useStickyNotesStore } from "@/stickyNotes/stickyNotesStore";
import { useNoteToolRefusal } from "@/stickyNotes/useNoteTool";
import { DISPLAY_BUTTON_CLASS } from "./displayButton";

/**
 * The Sticky note tool (ADR 0029), in a bar of its own under Box and Lasso: the next press on the
 * field starts a note there. Pressed again it's put away. Preview locks the drill, so it isn't
 * there.
 */
export default function StickyNoteButton({ className }: { className: string }) {
    const { t } = useTranslate();
    const on = useStickyNotesStore((s) => s.placing);
    const refusal = useNoteToolRefusal();
    if (useIsPreviewMode()) return null;
    const label = t("stickyNotes.tool");
    return (
        <div className={className}>
            <ShortcutTooltip
                label={label}
                action="addStickyNote"
                hint={refusal ?? undefined}
                side="left"
            >
                <button
                    type="button"
                    aria-label={label}
                    aria-pressed={on}
                    // Not disabled: a disabled button gets no hover to say why
                    aria-disabled={refusal !== null || undefined}
                    data-testid="field-sticky-note"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => runAction("addStickyNote")}
                    className={clsx(
                        DISPLAY_BUTTON_CLASS,
                        on ? "bg-accent/10 text-accent" : "text-text",
                        refusal !== null && "opacity-50",
                    )}
                >
                    <NoteIcon size={16} weight={on ? "bold" : "regular"} />
                </button>
            </ShortcutTooltip>
        </div>
    );
}
