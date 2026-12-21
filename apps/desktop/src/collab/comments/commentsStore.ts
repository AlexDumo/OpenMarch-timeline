import { create } from "zustand";
import type { CommentOp, SessionComment } from "@openmarch/collab";
import type { CollabCommentsApi } from "../engine/contract";

/**
 * Comments on a collaborative session (council-3 comments track), as the UI shows them: the
 * engine's comments, the comment tool's state (placing a pin, drawing on the draft), which thread
 * is open and whether the Comments list is. Comments live in the referee as session data, never in
 * the show file. Empty, and read by nothing, without a session.
 */

/** Where a comment is pinned. The referee never reads it; this client writes and reads it. */
export interface CommentAnchor {
    readonly pageId: number;
    /** The spec beat the playhead was on (page and count) */
    readonly beat: number;
    /** The pin, in field units */
    readonly x: number;
    readonly y: number;
    /** Performers selected when it was made */
    readonly marcherIds: readonly number[];
}

/** A comment's anchor as this client reads it, or null for one it can't place */
export function readAnchor(value: unknown): CommentAnchor | null {
    if (typeof value !== "object" || value === null) return null;
    const a = value as Record<string, unknown>;
    const finite = (n: unknown): n is number =>
        typeof n === "number" && Number.isFinite(n);
    if (!finite(a.pageId) || !finite(a.beat) || !finite(a.x) || !finite(a.y))
        return null;
    const ids = Array.isArray(a.marcherIds)
        ? a.marcherIds.filter((id): id is number => finite(id))
        : [];
    return { pageId: a.pageId, beat: a.beat, x: a.x, y: a.y, marcherIds: ids };
}

/** A comment not sent yet: its pin, and the strokes drawn on it (field units) */
export interface CommentDraft {
    readonly anchor: CommentAnchor;
    readonly strokes: readonly (readonly number[])[];
}

/**
 * The comment tool: `off`; `place` (the next click on the field drops a pin); `compose` (a draft
 * pin is down and its card is open; with the pen on, drags on the field draw on it).
 */
export type CommentTool = "off" | "place" | "compose";

interface CommentsState {
    readonly engine: CollabCommentsApi | null;
    readonly comments: readonly SessionComment[];
    /** This client's id, to tell its own comments (Delete) */
    readonly myClientId: string | null;
    readonly tool: CommentTool;
    readonly pen: boolean;
    readonly draft: CommentDraft | null;
    /** The open thread */
    readonly openId: string | null;
    readonly listOpen: boolean;
    /** Resolved pins on the field (off: only the open one shows) */
    readonly showResolved: boolean;
}

const INITIAL: CommentsState = {
    engine: null,
    comments: [],
    myClientId: null,
    tool: "off",
    pen: false,
    draft: null,
    openId: null,
    listOpen: false,
    showResolved: false,
};

export const useCommentsStore = create<CommentsState>(() => INITIAL);

let unsubscribe: (() => void) | null = null;

/**
 * Connects the comments UI to a session's engine, or disconnects it with `null` (left, ended, the
 * show closed): the session code calls it beside `connectCollabPresence`.
 */
export function connectCollabComments(
    engine:
        | (CollabCommentsApi & { subscribe(l: () => void): () => void })
        | null,
    myClientId: string | null = null,
): void {
    unsubscribe?.();
    unsubscribe = null;
    if (!engine) {
        useCommentsStore.setState(INITIAL);
        return;
    }
    useCommentsStore.setState({
        ...INITIAL,
        engine,
        myClientId,
        comments: engine.comments(),
    });
    unsubscribe = engine.subscribe(() => {
        const next = engine.comments();
        if (next !== useCommentsStore.getState().comments)
            useCommentsStore.setState({ comments: next });
    });
}

/** A fresh id for a comment or a reply */
export const newCommentId = (): string =>
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/** Sends an op; false when it couldn't go (offline, ended, no session) */
export function sendCommentOp(op: CommentOp): boolean {
    const engine = useCommentsStore.getState().engine;
    return engine?.sendComment(op) === "sent";
}

export const commentActions = {
    /** The toolbar's Comment button: starts placing a pin, or puts the tool away */
    toggleTool() {
        const { tool } = useCommentsStore.getState();
        useCommentsStore.setState(
            tool === "off"
                ? { tool: "place", openId: null, draft: null, pen: false }
                : { tool: "off", draft: null, pen: false },
        );
    },
    cancel() {
        useCommentsStore.setState({ tool: "off", draft: null, pen: false });
    },
    place(anchor: CommentAnchor) {
        const { draft } = useCommentsStore.getState();
        useCommentsStore.setState({
            tool: "compose",
            draft: { anchor, strokes: draft?.strokes ?? [] },
        });
    },
    setPen(pen: boolean) {
        useCommentsStore.setState({ pen });
    },
    addStroke(points: readonly number[]) {
        const { draft } = useCommentsStore.getState();
        if (!draft || points.length < 2) return;
        useCommentsStore.setState({
            draft: { ...draft, strokes: [...draft.strokes, points] },
        });
    },
    undoStroke() {
        const { draft } = useCommentsStore.getState();
        if (!draft || draft.strokes.length === 0) return;
        useCommentsStore.setState({
            draft: { ...draft, strokes: draft.strokes.slice(0, -1) },
        });
    },
    clearStrokes() {
        const { draft } = useCommentsStore.getState();
        if (draft)
            useCommentsStore.setState({ draft: { ...draft, strokes: [] } });
    },
    /** Sends the draft with `text`; false (and the draft kept) when it couldn't go */
    submit(text: string): boolean {
        const { draft } = useCommentsStore.getState();
        if (!draft) return false;
        const id = newCommentId();
        const sent = sendCommentOp({
            kind: "add",
            id,
            anchor: draft.anchor,
            text: text.trim(),
            strokes: draft.strokes.map((points) => ({ points: [...points] })),
        });
        if (sent)
            useCommentsStore.setState({
                tool: "off",
                draft: null,
                pen: false,
                openId: id,
            });
        return sent;
    },
    open(id: string | null) {
        useCommentsStore.setState({ openId: id });
    },
    setListOpen(listOpen: boolean) {
        useCommentsStore.setState({ listOpen });
    },
    setShowResolved(showResolved: boolean) {
        useCommentsStore.setState({ showResolved });
    },
};
