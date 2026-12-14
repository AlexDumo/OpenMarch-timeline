import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import tolgee from "@/global/singletons/Tolgee";
import { db } from "@/global/database/db";
import { subscribeHistoryChanges } from "@/db-functions/history";
import { unlinkShapeWalks } from "@/db-functions/timelineShapeWalk";
import { historyKeys } from "@/hooks/queries/useHistory";
import { useIsPlaying } from "@/context/IsPlayingContext";
import { queueHistoryStep } from "@/shortcuts/handlers/historyQueue";
import { useActionHandler } from "@/shortcuts/useActionHandler";
import { toastTimelineError } from "@/timeline/timelineErrorMessages";
import type { PathTarget } from "./pathTarget";
import {
    usePathPenStore,
    type OwnLine,
    type PathSession,
} from "./pathPenStore";

/**
 * **Unlink from shape** (`unlinkFromShape`, bean council D6, #1208): the walks round a shape that
 * the selected marchers' shown paths are stop following it, as one undo step. Only the links go:
 * each path stays as it plays, its marcher's own from now on. From the path bar's label menu and
 * the command palette. Greyed out, with the reason, while playing, while a path is drawn, and with
 * no walk shown.
 */

/** Why Unlink from shape can't run, or null when it can */
export type UnlinkBlock = "playing" | "drawing" | "noWalk";

/** The routes of the walks shown: the shown path's, or each selected marcher's own path's */
export function walkRoutesOf(
    session: Pick<PathSession, "target"> | null,
    ownLines: readonly Pick<OwnLine, "target">[],
): number[] {
    const walking = (t: PathTarget) =>
        t.walk !== undefined && t.routeId !== null ? [t.routeId] : [];
    return session
        ? walking(session.target)
        : ownLines.flatMap((line) => walking(line.target));
}

/** Why `routes` can't be unlinked now, or null when they can */
export function unlinkBlock(
    state: { readonly isPlaying: boolean; readonly drawing: boolean },
    routes: readonly number[],
): UnlinkBlock | null {
    if (state.isPlaying) return "playing";
    if (state.drawing) return "drawing";
    if (routes.length === 0) return "noWalk";
    return null;
}

/** The reason shown for `block`, translated */
export function unlinkReason(block: UnlinkBlock): string {
    switch (block) {
        case "playing":
            return tolgee.t(
                "pathways.walk.unlinkPlaying",
                "Pause to unlink from the shape",
            );
        case "drawing":
            return tolgee.t(
                "pathways.walk.unlinkDrawing",
                "Finish or cancel the path first",
            );
        case "noWalk":
            return tolgee.t(
                "pathways.walk.unlinkNoWalk",
                "Select a marcher walking round a shape",
            );
    }
}

const routesNow = () => {
    const { session, ownLines } = usePathPenStore.getState();
    return walkRoutesOf(session, ownLines);
};

const blockNow = (isPlaying: boolean) =>
    unlinkBlock(
        {
            isPlaying,
            drawing: usePathPenStore.getState().session?.phase === "drawing",
        },
        routesNow(),
    );

/**
 * Whether `target` is an own path, or a trail its members end along (one rippled onto a shape may
 * be, P10), whose link to a shape an edit, undo or redo may add or take away
 */
const ownPath = (target: PathTarget) =>
    target.routeId !== null &&
    target.group === null &&
    (!target.trail || target.trail.along === true);

/**
 * Registers `unlinkFromShape`, and reads the shown own paths again after every edit, undo and
 * redo: a walk's link isn't in the timeline's change log, so Unlink and its undo don't move the
 * timeline on, and the label would stay (or not come back) without it
 */
export function useUnlinkFromShapeAction(): void {
    const queryClient = useQueryClient();
    const isPlaying = useIsPlaying()?.isPlaying ?? false;
    useEffect(
        () =>
            subscribeHistoryChanges(() => {
                const { session, ownLines } = usePathPenStore.getState();
                if (
                    (session && ownPath(session.target)) ||
                    ownLines.some((line) => ownPath(line.target))
                )
                    usePathPenStore.setState((s) => ({ saved: s.saved + 1 }));
            }),
        [],
    );
    useActionHandler(
        "unlinkFromShape",
        () => {
            if (blockNow(isPlaying) !== null) return;
            const routeIds = routesNow();
            void queueHistoryStep(async () => {
                try {
                    await unlinkShapeWalks({ db, routeIds });
                } catch (e) {
                    toastTimelineError(
                        e,
                        tolgee.t(
                            "pathways.walk.unlinkError",
                            "Couldn't unlink from the shape",
                        ),
                    );
                    return;
                }
                void queryClient.invalidateQueries({
                    queryKey: historyKeys.all(),
                });
            }, undefined);
        },
        {
            enabled: () => blockNow(isPlaying) === null,
            ignoreRepeat: true,
            disabledReason: () => {
                const block = blockNow(isPlaying);
                return block === null ? undefined : unlinkReason(block);
            },
        },
    );
}
