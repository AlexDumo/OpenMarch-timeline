import { useMemo, useState } from "react";
import { useTranslate } from "@tolgee/react";
import { CheckIcon, TrashIcon, XIcon } from "@phosphor-icons/react";
import { Button } from "@openmarch/ui";
import type { CommentAuthor, SessionComment } from "@openmarch/collab";
import { useTimingObjects } from "@/hooks/useTimingObjects";
import { pageFlags } from "@/timeline/timelinePlayhead";
import { presenceColor } from "../presence/presenceColors";
import { commentAge, commentPlace } from "./commentPlace";
import {
    commentActions,
    newCommentId,
    readAnchor,
    sendCommentOp,
    useCommentsStore,
} from "./commentsStore";

/**
 * One comment's thread (council-3 comments track): who said it where, its words, its replies, a
 * reply box, Resolve or Reopen, and Delete for its author. Anyone in the session may reply and
 * resolve; only the author deletes, and Delete says so to everyone else.
 */
export function CommentThread({ comment }: { comment: SessionComment }) {
    const { t } = useTranslate();
    const me = useCommentsStore((s) => s.myClientId);
    const { pages } = useTimingObjects();
    const flags = useMemo(() => pageFlags(pages), [pages]);
    const anchor = readAnchor(comment.anchor);
    const place = anchor ? commentPlace(anchor, flags) : null;
    const [reply, setReply] = useState("");
    const mine = comment.author.clientId === me;
    const sendReply = () => {
        if (reply.trim() === "") return;
        if (
            sendCommentOp({
                kind: "reply",
                commentId: comment.id,
                id: newCommentId(),
                text: reply.trim(),
            })
        )
            setReply("");
    };
    return (
        <div
            className="flex flex-col gap-8"
            data-testid="collab-comment-thread"
            data-comment-id={comment.id}
        >
            <div className="flex items-center gap-4">
                <span className="text-sub text-text-subtitle flex-1 truncate">
                    {place?.pageName
                        ? place.count !== null
                            ? t("collab.comments.placeCount", {
                                  page: place.pageName,
                                  count: place.count,
                              })
                            : t("collab.comments.place", {
                                  page: place.pageName,
                              })
                        : ""}
                    {anchor && anchor.marcherIds.length > 0
                        ? ` · ${t("collab.comments.performers", { count: anchor.marcherIds.length })}`
                        : ""}
                </span>
                <Button
                    variant={comment.resolved ? "secondary" : "primary"}
                    size="compact"
                    data-testid={
                        comment.resolved
                            ? "collab-comment-reopen"
                            : "collab-comment-resolve"
                    }
                    onClick={() =>
                        sendCommentOp({
                            kind: comment.resolved ? "reopen" : "resolve",
                            commentId: comment.id,
                        })
                    }
                >
                    {comment.resolved ? (
                        t("collab.comments.reopen")
                    ) : (
                        <>
                            <CheckIcon />
                            {t("collab.comments.resolve")}
                        </>
                    )}
                </Button>
                <Button
                    variant="ghost"
                    size="compact"
                    content="icon"
                    data-testid="collab-comment-delete"
                    aria-label={t("collab.comments.delete")}
                    title={
                        mine
                            ? t("collab.comments.delete")
                            : t("collab.comments.deleteOnlyAuthor", {
                                  name: comment.author.name,
                              })
                    }
                    disabled={!mine}
                    onClick={() => {
                        if (
                            sendCommentOp({
                                kind: "delete",
                                commentId: comment.id,
                            })
                        )
                            commentActions.open(null);
                    }}
                >
                    <TrashIcon />
                </Button>
                <Button
                    variant="ghost"
                    size="compact"
                    content="icon"
                    aria-label={t("collab.comments.close")}
                    title={t("collab.comments.close")}
                    onClick={() => commentActions.open(null)}
                >
                    <XIcon />
                </Button>
            </div>
            {comment.resolved && (
                <p
                    className="text-sub text-text-subtitle"
                    data-testid="collab-comment-resolved-by"
                >
                    {t("collab.comments.resolvedBy", {
                        name: comment.resolved.by.name,
                    })}
                </p>
            )}
            <div className="flex max-h-256 flex-col gap-8 overflow-y-auto">
                <Said
                    author={comment.author}
                    at={comment.at}
                    text={comment.text}
                />
                {comment.replies.map((r) => (
                    <Said
                        key={r.id}
                        author={r.author}
                        at={r.at}
                        text={r.text}
                    />
                ))}
            </div>
            <div className="flex items-end gap-4">
                <textarea
                    data-testid="collab-comment-reply"
                    aria-label={t("collab.comments.replyLabel")}
                    placeholder={t("collab.comments.replyPlaceholder")}
                    value={reply}
                    rows={1}
                    onChange={(e) => setReply(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            sendReply();
                        }
                    }}
                    className="border-stroke bg-fg-2 rounded-6 text-body placeholder:text-text-subtitle focus-visible:ring-accent w-full flex-1 resize-none border px-8 py-4 focus-visible:ring focus-visible:outline-none"
                />
                <Button
                    size="compact"
                    variant="secondary"
                    data-testid="collab-comment-send-reply"
                    disabled={reply.trim() === ""}
                    title={
                        reply.trim() === ""
                            ? t("collab.comments.replyNeedsWords")
                            : undefined
                    }
                    onClick={sendReply}
                >
                    {t("collab.comments.reply")}
                </Button>
            </div>
        </div>
    );
}

function Said({
    author,
    at,
    text,
}: {
    author: CommentAuthor;
    at: number;
    text: string;
}) {
    const { t } = useTranslate();
    const age = commentAge(at, Date.now());
    return (
        <div className="flex flex-col gap-2">
            <div className="text-sub flex items-center gap-6">
                <span
                    className="size-8 shrink-0 rounded-full"
                    style={{ background: presenceColor(author.color) }}
                />
                <span className="text-text font-medium">{author.name}</span>
                <span className="text-text-subtitle">
                    {t(age.key, age.params)}
                </span>
            </div>
            {text && (
                <p className="text-body break-words whitespace-pre-wrap">
                    {text}
                </p>
            )}
        </div>
    );
}
