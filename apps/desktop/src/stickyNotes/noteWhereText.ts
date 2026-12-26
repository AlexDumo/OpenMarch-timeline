import { beatWhere } from "@/timeline/timelineRangeWords";
import type { PageBox } from "@/stores/TimelineSelectionStore";
import { translateTimelineText } from "@/timeline/translateTimelineText";
import type { NoteOrder, NotePage, NoteWhen } from "./noteModel";

type Translate = (key: string, params?: Record<string, string>) => string;

/** When a note shows, in words: "Page 2 count 4", "Page 2", "Pages 1–4" or "Whole show" */
export function noteWhereText(
    when: NoteWhen,
    {
        t,
        pages,
        pageBoxes,
        order,
    }: {
        t: Translate;
        pages: readonly (NotePage & { readonly name: string })[];
        pageBoxes: readonly PageBox[];
        order: NoteOrder;
    },
): string {
    if (when.kind === "show") return t("stickyNotes.when.show");
    if (when.kind === "count") {
        const at = order.beatIndex.get(when.beatId);
        const where = at === undefined ? null : beatWhere(at, pageBoxes);
        return where
            ? translateTimelineText(where)
            : // The show's first moment, before any count
              t("timeline.where.page", { page: pages[0]?.name ?? "" });
    }
    const nameOf = (id: number) => pages.find((p) => p.id === id)?.name ?? "";
    const first = nameOf(when.firstPageId);
    if (when.firstPageId === when.lastPageId)
        return t("timeline.where.page", { page: first });
    return t("stickyNotes.when.pageRange", {
        first,
        last: nameOf(when.lastPageId),
    });
}
