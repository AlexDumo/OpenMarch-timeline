import { useMemo, useState } from "react";
import { useTranslate } from "@tolgee/react";
import * as Popover from "@radix-ui/react-popover";
import { ChatCircleDotsIcon, ChatsCircleIcon } from "@phosphor-icons/react";
import clsx from "clsx";
import type { SessionComment } from "@openmarch/collab";
import { Tip } from "@/components/ui/Tip";
import { POPOVER_CLASS, MENU_BUTTON_CLASS } from "@/components/ui/popupClasses";
import { useTimingObjects } from "@/hooks/useTimingObjects";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import {
    pageFlags,
    selectionOfPage,
    type PageFlag,
} from "@/timeline/timelinePlayhead";
import { presenceColor } from "../presence/presenceColors";
import { commentPlace } from "./commentPlace";
import {
    commentActions,
    readAnchor,
    useCommentsStore,
    type CommentAnchor,
} from "./commentsStore";

/**
 * The title bar's comment controls in a session (council-3 comments track): **Comment** (the
 * tool: the next press on the field drops a pin) and **Comments** (the list, open and resolved,
 * with page names; picking one jumps the playhead to its page and count and opens it). Nothing
 * outside a session.
 */
export function CommentsButtons() {
    const engine = useCommentsStore((s) => s.engine);
    if (!engine) return null;
    return <LiveCommentsButtons />;
}

const ICON_BUTTON =
    "titlebar-button hover:text-accent touch:size-44 touch:[&>svg]:size-24 relative flex cursor-pointer items-center justify-center rounded-full";

function LiveCommentsButtons() {
    const { t } = useTranslate();
    const tool = useCommentsStore((s) => s.tool);
    const comments = useCommentsStore((s) => s.comments);
    const listOpen = useCommentsStore((s) => s.listOpen);
    const open = comments.filter((c) => !c.resolved).length;
    return (
        <div
            className="flex items-center gap-8"
            data-testid="collab-comment-buttons"
        >
            <Tip label={t("collab.comments.tool")}>
                <button
                    type="button"
                    data-testid="collab-comment-tool"
                    aria-pressed={tool !== "off"}
                    aria-label={t("collab.comments.tool")}
                    onClick={() => commentActions.toggleTool()}
                    className={clsx(
                        ICON_BUTTON,
                        tool !== "off" && "text-accent",
                    )}
                >
                    <ChatCircleDotsIcon
                        size={20}
                        weight={tool !== "off" ? "fill" : "regular"}
                    />
                </button>
            </Tip>
            <Popover.Root
                open={listOpen}
                onOpenChange={(next) => commentActions.setListOpen(next)}
            >
                <Popover.Trigger asChild>
                    <button
                        type="button"
                        data-testid="collab-comments-list-button"
                        aria-label={t("collab.comments.list", { count: open })}
                        title={t("collab.comments.list", { count: open })}
                        className={ICON_BUTTON}
                    >
                        <ChatsCircleIcon size={20} />
                        {open > 0 && (
                            <span className="bg-accent text-text-invert text-sub absolute -top-6 -right-8 min-w-16 rounded-full px-4 py-1 text-center leading-none">
                                {open}
                            </span>
                        )}
                    </button>
                </Popover.Trigger>
                <Popover.Portal>
                    <Popover.Content
                        align="end"
                        sideOffset={6}
                        collisionPadding={8}
                        className={clsx(
                            POPOVER_CLASS,
                            "z-50 flex w-320 flex-col gap-8",
                        )}
                    >
                        <CommentsList comments={comments} />
                    </Popover.Content>
                </Popover.Portal>
            </Popover.Root>
        </div>
    );
}

type Filter = "open" | "resolved";

/**
 * Puts the playhead on a comment's page, as a click on its page box does, then on its count when
 * it was made inside the page. An isolated move holds the playhead inside its range, so isolation
 * ends first (as it does when a session starts).
 */
function jumpTo(anchor: CommentAnchor, flags: readonly PageFlag[]) {
    const flag = flags.find((f) => f.page.id === anchor.pageId);
    if (!flag) return;
    const timeline = useTimelineSelectionStore.getState();
    if (timeline.isolation) timeline.exitIsolation();
    const selection = selectionOfPage(flag);
    if (selection.kind === "home") timeline.selectHome();
    else timeline.selectRange(selection.start, selection.end);
    if (anchor.beat !== flag.flag)
        useTimelineSelectionStore.getState().seek(anchor.beat);
}

/** The list itself, from plain data (for tests) */
export function CommentsList({
    comments,
}: {
    comments: readonly SessionComment[];
}) {
    const { t } = useTranslate();
    const { pages } = useTimingObjects();
    const flags = useMemo(() => pageFlags(pages), [pages]);
    const [filter, setFilter] = useState<Filter>("open");
    const showResolved = useCommentsStore((s) => s.showResolved);
    const shown = comments.filter((c) =>
        filter === "open" ? !c.resolved : c.resolved,
    );
    const counts = {
        open: comments.filter((c) => !c.resolved).length,
        resolved: comments.filter((c) => c.resolved).length,
    };
    return (
        <div className="flex flex-col gap-8" data-testid="collab-comments-list">
            <div className="flex items-center gap-4" role="tablist">
                {(["open", "resolved"] as const).map((f) => (
                    <button
                        key={f}
                        type="button"
                        role="tab"
                        aria-selected={filter === f}
                        data-testid={`collab-comments-filter-${f}`}
                        onClick={() => setFilter(f)}
                        className={clsx(
                            "text-sub touch:min-h-44 rounded-full px-10 py-2",
                            filter === f
                                ? "bg-text/10 text-text"
                                : "text-text-subtitle hover:text-text",
                        )}
                    >
                        {t(`collab.comments.filter.${f}`, { count: counts[f] })}
                    </button>
                ))}
                <span className="flex-1" />
                <label className="text-sub text-text-subtitle touch:min-h-44 flex cursor-pointer items-center gap-4">
                    <input
                        type="checkbox"
                        data-testid="collab-comments-show-resolved"
                        checked={showResolved}
                        onChange={(e) =>
                            commentActions.setShowResolved(e.target.checked)
                        }
                    />
                    {t("collab.comments.showResolved")}
                </label>
            </div>
            {shown.length === 0 ? (
                <p className="text-sub text-text-subtitle px-8 py-4">
                    {filter === "open"
                        ? t("collab.comments.noneOpen")
                        : t("collab.comments.noneResolved")}
                </p>
            ) : (
                <ul className="flex max-h-360 flex-col gap-2 overflow-y-auto">
                    {shown.map((comment) => (
                        <li key={comment.id}>
                            <ListRow comment={comment} flags={flags} />
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

function ListRow({
    comment,
    flags,
}: {
    comment: SessionComment;
    flags: readonly PageFlag<{
        id: number;
        name: string;
        beats: readonly { index: number }[];
    }>[];
}) {
    const { t } = useTranslate();
    const anchor = readAnchor(comment.anchor);
    const place = anchor ? commentPlace(anchor, flags) : null;
    const where = place?.pageName
        ? place.count !== null
            ? t("collab.comments.placeCount", {
                  page: place.pageName,
                  count: place.count,
              })
            : t("collab.comments.place", { page: place.pageName })
        : t("collab.comments.pageGone");
    return (
        <button
            type="button"
            data-testid="collab-comments-row"
            data-comment-id={comment.id}
            disabled={!place?.pageName}
            title={place?.pageName ? undefined : t("collab.comments.pageGone")}
            onClick={() => {
                if (anchor) jumpTo(anchor, flags);
                commentActions.setListOpen(false);
                commentActions.open(comment.id);
            }}
            className={clsx(
                MENU_BUTTON_CLASS,
                "touch:min-h-44 w-full items-start",
            )}
        >
            <span
                className="mt-6 size-8 shrink-0 rounded-full"
                style={{ background: presenceColor(comment.author.color) }}
            />
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-sub text-text-subtitle flex gap-6">
                    <span className="text-text font-medium">
                        {comment.author.name}
                    </span>
                    <span className="truncate">{where}</span>
                </span>
                <span className="truncate">
                    {comment.text || t("collab.comments.drawingOnly")}
                </span>
                {comment.replies.length > 0 && (
                    <span className="text-sub text-text-subtitle">
                        {t("collab.comments.replies", {
                            count: comment.replies.length,
                        })}
                    </span>
                )}
            </span>
        </button>
    );
}
