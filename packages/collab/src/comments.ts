import {
    MAX_COMMENT_ANCHOR_BYTES,
    MAX_COMMENT_POINTS,
    MAX_COMMENT_REPLIES,
    MAX_COMMENT_STROKES,
    MAX_COMMENT_TEXT,
    MAX_COMMENTS,
    type CommentAuthor,
    type CommentOp,
    type CommentRefusalCode,
    type CommentStroke,
    type SessionComment,
} from "./protocol";
import type { SessionStore } from "./store";

/**
 * Comments on a collaborative session (council-3 comments track): what the referee does with a
 * `comment` message. Comments are session data kept beside the ordered log. They are never
 * ordered, never in a snapshot or a checksum, and never in the show file; the referee reads none
 * of the show. Every member may comment, whatever a role lets them edit: a role that gates
 * `submit` must not gate this.
 */

const TEXT_ENCODER = new TextEncoder();
const MAX_ID_LENGTH = 64;

export type CommentOutcome =
    | { kind: "changed"; comment: SessionComment }
    | { kind: "deleted"; commentId: string }
    | {
          kind: "refused";
          commentId: string;
          code: CommentRefusalCode;
          message: string;
      };

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const isId = (value: unknown): value is string =>
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_ID_LENGTH;

const refused = (
    commentId: unknown,
    code: CommentRefusalCode,
    message: string,
): CommentOutcome => ({
    kind: "refused",
    commentId: typeof commentId === "string" ? commentId : "",
    code,
    message,
});

/** Checks a drawing's strokes; returns them as plain data, or a reason they're refused */
function readStrokes(
    value: unknown,
): CommentStroke[] | { code: CommentRefusalCode; message: string } {
    if (value === undefined) return [];
    if (!Array.isArray(value))
        return { code: "malformed", message: "strokes must be an array" };
    if (value.length > MAX_COMMENT_STROKES)
        return { code: "too_large", message: "Too many strokes" };
    let total = 0;
    const strokes: CommentStroke[] = [];
    for (const stroke of value) {
        if (!isRecord(stroke) || !Array.isArray(stroke.points))
            return { code: "malformed", message: "A stroke needs points" };
        const points = stroke.points;
        if (
            points.length < 2 ||
            points.length % 2 !== 0 ||
            !points.every((n) => typeof n === "number" && Number.isFinite(n))
        )
            return {
                code: "malformed",
                message: "A stroke's points are x, y number pairs",
            };
        total += points.length;
        if (total > MAX_COMMENT_POINTS)
            return { code: "too_large", message: "The drawing is too large" };
        strokes.push({ points: points as number[] });
    }
    return strokes;
}

function readText(value: unknown): string | null {
    if (typeof value !== "string" || value.length > MAX_COMMENT_TEXT)
        return null;
    return value;
}

/**
 * Applies one comment op from `author` to the store (inside the caller's transaction) and says
 * what to broadcast. A resent add (same id, same author) is not an error: it answers with the
 * comment as stored.
 */
export function applyCommentOp(
    store: SessionStore,
    author: CommentAuthor,
    rawOp: unknown,
    now: number,
): CommentOutcome {
    if (!isRecord(rawOp) || typeof rawOp.kind !== "string")
        return refused("", "malformed", "A comment op needs a kind");
    const op = rawOp as Partial<CommentOp> & Record<string, unknown>;

    if (op.kind === "add") {
        if (!isId(op.id))
            return refused(op.id, "malformed", "A comment needs an id");
        const existing = store.getComment(op.id);
        if (existing) {
            return existing.author.clientId === author.clientId
                ? { kind: "changed", comment: existing }
                : refused(op.id, "malformed", "That comment id is taken");
        }
        const text = readText(op.text);
        if (text === null)
            return refused(op.id, "too_large", "The text is too long");
        const strokes = readStrokes(op.strokes);
        if (!Array.isArray(strokes))
            return refused(op.id, strokes.code, strokes.message);
        if (text.trim() === "" && strokes.length === 0)
            return refused(
                op.id,
                "malformed",
                "A comment needs words or a drawing",
            );
        let anchorJson: string;
        try {
            anchorJson = JSON.stringify(op.anchor ?? null);
        } catch {
            return refused(op.id, "malformed", "The anchor must be JSON");
        }
        if (
            TEXT_ENCODER.encode(anchorJson).byteLength >
            MAX_COMMENT_ANCHOR_BYTES
        )
            return refused(op.id, "too_large", "The anchor is too large");
        if (store.listComments().length >= MAX_COMMENTS)
            return refused(
                op.id,
                "too_many",
                "This session has too many comments",
            );
        const comment: SessionComment = {
            id: op.id,
            author,
            at: now,
            anchor: JSON.parse(anchorJson) as unknown,
            text,
            strokes,
            replies: [],
            resolved: null,
        };
        store.putComment(comment);
        return { kind: "changed", comment };
    }

    if (!isId(op.commentId))
        return refused(op.commentId, "malformed", "The op needs a commentId");
    const comment = store.getComment(op.commentId);
    if (!comment)
        return refused(op.commentId, "not_found", "That comment is gone");

    switch (op.kind) {
        case "reply": {
            if (!isId(op.id))
                return refused(
                    op.commentId,
                    "malformed",
                    "A reply needs an id",
                );
            // A resent reply changes nothing
            if (comment.replies.some((r) => r.id === op.id))
                return { kind: "changed", comment };
            const text = readText(op.text);
            if (text === null || text.trim() === "")
                return refused(
                    op.commentId,
                    "malformed",
                    "A reply needs words",
                );
            if (comment.replies.length >= MAX_COMMENT_REPLIES)
                return refused(op.commentId, "too_many", "Too many replies");
            comment.replies.push({ id: op.id, author, at: now, text });
            store.putComment(comment);
            return { kind: "changed", comment };
        }
        case "resolve":
            if (!comment.resolved) {
                comment.resolved = { by: author, at: now };
                store.putComment(comment);
            }
            return { kind: "changed", comment };
        case "reopen":
            if (comment.resolved) {
                comment.resolved = null;
                store.putComment(comment);
            }
            return { kind: "changed", comment };
        case "delete":
            if (comment.author.clientId !== author.clientId)
                return refused(
                    op.commentId,
                    "not_author",
                    "Only its author can delete a comment",
                );
            store.deleteComment(comment.id);
            return { kind: "deleted", commentId: comment.id };
        default:
            return refused(op.commentId, "malformed", "Unknown comment op");
    }
}
