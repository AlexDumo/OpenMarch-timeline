import { useTranslate } from "@tolgee/react";
import { useIsPlaying } from "@/context/IsPlayingContext";
import { usePathPenStore } from "@/pathways/pathPenStore";
import { useShapeToolStore } from "@/shapes/tool/shapeToolStore";
import { useItemDrawingStore } from "@/stores/ItemDrawingStore";

/** Another tool draws on the field: presses go through the notes to it */
export function useOtherToolOn(): boolean {
    const drawing = useItemDrawingStore((s) => s.drawingMode !== null);
    const shape = useShapeToolStore((s) => s.tool !== null);
    const path = usePathPenStore((s) => s.session !== null);
    return drawing || shape || path;
}

/** Why a sticky note can't be added now, or null when it can */
export function useNoteToolRefusal(): string | null {
    const { t } = useTranslate();
    const isPlaying = useIsPlaying()?.isPlaying ?? false;
    const otherTool = useOtherToolOn();
    if (isPlaying) return t("stickyNotes.reason.playing");
    return otherTool ? t("stickyNotes.reason.tool") : null;
}
