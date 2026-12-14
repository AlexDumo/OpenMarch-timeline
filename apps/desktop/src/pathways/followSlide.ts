/**
 * **The slide** (bean council D7, P7; #1208): the Follow tool (Shift+L) on a placed loop shape (a
 * circle, a box in Outline, a closed line, arc or curve) on a page that carries it. Every member
 * can be grabbed, and the loop itself: dragged along the loop, the whole membership slides with
 * the pointer, snapped to spots, the real marchers shown where they'd land. Dragged on past a full
 * loop, it goes round again, up to 8 laps. Let go, and the walk is written (one undo step); let go
 * where it was, nothing is. The path bar's number is the slide in spots: it can be typed, or
 * dragged as any number in the floating editor is. Shift+L on a slid shape opens the slide at its
 * spots again; 0 puts everyone back on their own spots.
 *
 * The shape is taken as it stands where the window starts; the window is the edit window the
 * Follow tool works in (the page in Basic). On the page where the shape is placed or changes, it
 * isn't slid (K29): the line's own Follow opens if the marchers stand in a line there, and
 * otherwise its refusal says to go to the next page. A walker dragged off its end spot doesn't
 * change it: the walk can be slid again. Inside isolation it's refused.
 *
 * The walk itself is P5's writer (`db-functions/timelineShapeWalk.ts`); this is the gesture over it.
 */
import { useMemo } from "react";
import tolgee from "@/global/singletons/Tolgee";
import { db } from "@/global/database/db";
import { walkChangeAt } from "@/db-functions/shapeWalkUpkeep";
import {
    readShapeSlide,
    slideShapeRound,
    walkStartOf,
    type ShapeSlideBase,
} from "@/db-functions/timelineShapeWalk";
import type { TimelineEditTarget } from "@/db-functions/timelineMoves";
import { queueHistoryStep } from "@/shortcuts/handlers/historyQueue";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import {
    planCanvasEdit,
    timelinePositionsSettled,
} from "@/timeline/timelineCoordinateWrites";
import { toastTimelineError } from "@/timeline/timelineErrorMessages";
import { useTimelineResolverStore } from "@/timeline/timelineStore";
import {
    loopParamAt,
    loopParamNear,
    loopTrack,
    slideDragTo,
    slideGrab,
    slidSpots,
    type LoopTrack,
    type SlideDrag,
} from "@/shapes/geometry/loopSlide";
import { walkEndSlot } from "@/shapes/geometry/loopWalk";
import type { XY } from "@/shapes/types";
import { useBoxSelectionStore } from "@/shapes/placed/boxSelectionStore";
import {
    invalidatePlacedBoxes,
    placedBoxesAt,
    usePlacedBoxStore,
} from "@/shapes/placed/placedBoxStore";
import type { PlacedBox, PlacedRecipe } from "@/shapes/placed/placedBox";
import { lapOf, walkRoundReason } from "@/shapes/placed/walkRoundBlock";
import type { PathTarget } from "./pathTarget";
import { usePathPenStore, type PathSession } from "./pathPenStore";

/** The slide in progress (a session's `slide`) */
export interface FollowSlide {
    /** The shape slid: its marks' `shape_key` */
    readonly shapeKey: number;
    /** Its name, as the banner says it ("Circle") */
    readonly name: string;
    /** The edit window it's written through */
    readonly target: TimelineEditTarget;
    /** The shape where the window starts, its members' start spots and the walk there now */
    readonly base: ShapeSlideBase;
    /** Its loop as the drag measures it */
    readonly track: LoopTrack;
    /** The slide shown, in spots: the stored walk's until it's dragged or typed */
    readonly spots: number;
    /** The drag under way, or null */
    readonly grab: SlideDrag | null;
    /** The member under the pointer before a grab, whose chevrons show the way to drag */
    readonly hover?: number | null;
    /** The member the drag holds (the one pressed, or the nearest one to a press on the loop) */
    readonly grabbed?: number | null;
    /** The selection it was opened for (`usePathPen`): selected away, it closes */
    readonly openedFor: string;
}

/** The slid shape's members, in its listing, as ids */
export const slideIds = (slide: FollowSlide): number[] =>
    slide.base.members.map((m) => m.marcherId);

/** Where each member stands now in the slide shown, in its listing */
export const slidePositions = (slide: FollowSlide): XY[] =>
    slidSpots(
        slide.base.loop,
        slide.base.members.map((m) => m.slot),
        slide.spots,
    );

/**
 * The placed loop shape Follow slides for the selection `ids` at `beat` (the playhead), or null
 * for a line's Follow: a shape whose outline is a loop, with every one of its members selected, or
 * one of them alone (taste call 9: a slide takes the whole shape). Some of its members selected
 * keep the line's Follow, so a trail can still be dragged out of part of a circle.
 */
export function slideShapeFor(
    ids: readonly number[],
    beat: number,
): PlacedBox | null {
    if (ids.length === 0) return null;
    const fits = (box: PlacedBox) => {
        if (lapOf(box) === null) return false;
        const members = new Set(box.recipe.members.map((m) => m.marcherId));
        return ids.length === 1
            ? members.has(ids[0]!)
            : ids.length === members.size && ids.every((id) => members.has(id));
    };
    const selected = useBoxSelectionStore.getState().selected;
    if (selected && fits(selected)) return selected;
    return placedBoxesAt(beat).find(fits) ?? null;
}

/**
 * Whether Follow opens the slide for the selection `ids` at the playhead (`slideShapeFor`), so the
 * toolbar's Follow takes one member of a loop shape alone, as Shift+L does. Not worked out while
 * `playing`: Follow refuses then, and the playhead moves every frame.
 */
export function useSlidesFor(
    ids: readonly number[],
    playing: boolean,
): boolean {
    const beat = useTimelineSelectionStore((s) =>
        playing ? null : s.playheadBeat,
    );
    const recipes = usePlacedBoxStore((s) => s.recipes);
    const resolver = useTimelineResolverStore((s) => s.resolver);
    const box = useBoxSelectionStore((s) => s.selected);
    const key = ids.join(",");
    return useMemo(
        () =>
            beat !== null &&
            slideShapeFor(key ? key.split(",").map(Number) : [], beat) !== null,
        // The stores read inside `slideShapeFor`
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [key, beat, recipes, resolver, box],
    );
}

/** Why the slide doesn't open, or that it did */
export type SlideOpened =
    | { readonly kind: "opened" }
    /** Refused, with the reason (translated); the line's Follow isn't tried */
    | { readonly kind: "refused"; readonly reason: string }
    /**
     * The shape is placed or changes in the window (K29), or there is no move (page 1): the line's
     * Follow is tried, and if the marchers stand in no line there, this is why (translated)
     */
    | { readonly kind: "early"; readonly reason: string }
    /** No window to slide in: the line's Follow says why */
    | { readonly kind: "line" };

/** Why Reverse leader is greyed out on a walk round a shape: nobody leads it */
export const walkReverseReason = (): string =>
    tolgee.t(
        "pathways.refusals.walkReverse",
        "A walk round a shape has no leader. Follow again and slide the other way.",
    );

/**
 * Why Reverse leader is greyed out on a line rippled onto a shape (P10): it ends along the shape's
 * own line from where it entered
 */
export const reverseOntoReason = (): string =>
    tolgee.t(
        "timeline.refusals.trail.reverseOnto",
        "Reverse leader is off for a line rippled onto a shape. Remove the trail and ripple in from the other end instead.",
    );

/** K29's refusal: the shape is placed at the end of this move, so they aren't in it yet */
export const slideTooEarlyReason = (): string =>
    tolgee.t(
        "pathways.refusals.followShapeTooEarly",
        "They aren't in a shape until the end of this move. Go to the next page to follow from there",
    );

/**
 * K29: why the slide doesn't open on the shape whose marks are `marks` over the window `(start,
 * end]`, or null when it does. Placed (or changed) inside the window, the shape doesn't stand there
 * as it does where the window starts; the walk's own mark at the window's end doesn't count (a
 * walker dragged off its end spot), so the walk can be slid again (`walkChangeAt`). Changed only
 * where the window ends (a bean, P8), the reason says how to take that away.
 */
export function slideEarlyReason(
    marks: readonly PlacedRecipe[],
    start: number,
    end: number,
): string | null {
    const change = walkChangeAt(marks, start, end);
    if (change === null) return null;
    if (!marks.some((r) => r.beat <= start + 1e-9))
        return slideTooEarlyReason();
    // The designer's mark where a walk ends (a bean, P8): taken away, the walk can be slid again
    return walkRoundReason(change === "end" ? "changesAtEnd" : "changesHere");
}

/**
 * Opens the slide on shape `box` for the selection `openedFor` (`slideShapeFor`), or says why
 * not. The window is the canvas edit's (the page in Basic); the shape as it stands where it starts.
 */
export async function openFollowSlide(
    box: PlacedBox,
    openedFor: string,
): Promise<SlideOpened> {
    if (useTimelineSelectionStore.getState().isolation)
        return { kind: "refused", reason: walkRoundReason("isolated") };
    const plan = planCanvasEdit();
    if (!plan.ok) return { kind: "line" };
    const start = walkStartOf(plan.target);
    // Page 1, the starting spots: no move to slide in
    if (start === null)
        return { kind: "early", reason: walkRoundReason("pageOne") };
    const shapeKey = box.recipe.shapeKey;
    const early = slideEarlyReason(
        usePlacedBoxStore
            .getState()
            .recipes.filter((r) => r.shapeKey === shapeKey),
        start,
        plan.beat,
    );
    if (early !== null) return { kind: "early", reason: early };
    const resolver = useTimelineResolverStore.getState().resolver;
    let base: ShapeSlideBase;
    try {
        base = await readShapeSlide({
            db,
            target: plan.target,
            shapeKey,
            ...(resolver
                ? {
                      positionAt: (m: number, beat: number) =>
                          resolver.positionAt(m, beat) as [number, number],
                  }
                : {}),
        });
    } catch (e) {
        toastTimelineError(e, slideFailure());
        return { kind: "refused", reason: "" };
    }
    const track = loopTrack(base.loop);
    if (!track || base.members.length === 0)
        return { kind: "refused", reason: walkRoundReason("noLoop") };
    const slide: FollowSlide = {
        shapeKey,
        name: box.kind.shape.label,
        target: plan.target,
        base,
        track,
        spots: base.stored,
        grab: null,
        openedFor,
    };
    usePathPenStore.setState({
        session: {
            phase: "drawing",
            target: slideTarget(slide),
            drill: `${base.members.length}`,
            points: [],
            pointer: null,
            selected: null,
            dragging: null,
            object: false,
            slide,
        },
    });
    return { kind: "opened" };
}

/** The pen's target for a slide: no route, nothing drawn, from the first member's start spot */
function slideTarget(slide: FollowSlide): PathTarget {
    const first = slide.base.members[0]!;
    return {
        timelineId: -1,
        transitionId: -1,
        marcherId: first.marcherId,
        start: slide.base.start,
        end: slide.base.end,
        from: first.at,
        to: first.at,
        routeId: null,
        points: [],
        ends: null,
        group: null,
    };
}

const slideFailure = () =>
    tolgee.t("pathways.errors.slide", "Couldn't slide the shape round");

const updateSlide = (
    fn: (s: PathSession, slide: FollowSlide) => PathSession,
): void => {
    const { session } = usePathPenStore.getState();
    if (session?.slide)
        usePathPenStore.setState({ session: fn(session, session.slide) });
};

/**
 * Where a press at `at` grabs the slide: on a member where it stands now (within `radius`), at its
 * spot; else on the loop itself, where it's nearest. How far round the loop that is, in spots, and
 * the member pressed (null on the loop), or null when the press is on neither.
 */
export function slideHit(
    slide: FollowSlide,
    at: XY,
    radius: number,
): { readonly t: number; readonly marcherId: number | null } | null {
    const { n } = slide.track;
    const now = slidePositions(slide);
    let best: { d: number; t: number; marcherId: number } | null = null;
    slide.base.members.forEach((m, i) => {
        const p = now[i]!;
        const d = Math.hypot(p.x - at.x, p.y - at.y);
        if (d <= radius && (!best || d < best.d))
            best = {
                d,
                t: walkEndSlot(n, m.slot, slide.spots),
                marcherId: m.marcherId,
            };
    });
    if (best) {
        const { t, marcherId } = best as { t: number; marcherId: number };
        return { t, marcherId };
    }
    const onLoop = loopParamAt(slide.track, at);
    return onLoop.off <= radius ? { t: onLoop.t, marcherId: null } : null;
}

/** The member under the pointer before a grab (`FollowSlide.hover`), or null */
export function setSlideHover(marcherId: number | null): void {
    updateSlide((s, slide) =>
        (slide.hover ?? null) === marcherId ||
        (slide.grab !== null && marcherId !== null)
            ? s
            : { ...s, slide: { ...slide, hover: marcherId } },
    );
}

/**
 * A press grabbed the slide at `t` spots round the loop (`slideHit`): on member `marcherId`, or on
 * the loop (null), where the member standing nearest round it is the one held
 */
export function grabSlide(
    t: number,
    at: XY,
    marcherId: number | null = null,
): void {
    updateSlide((s, slide) => ({
        ...s,
        pointer: at,
        slide: {
            ...slide,
            grab: slideGrab(t, slide.spots),
            hover: null,
            grabbed: marcherId ?? nearestMember(slide, t),
        },
    }));
}

/** The member standing nearest `t` spots round the loop in the slide shown */
export function nearestMember(slide: FollowSlide, t: number): number | null {
    const { n } = slide.track;
    let best: { d: number; id: number } | null = null;
    for (const m of slide.base.members) {
        const gap = Math.abs(walkEndSlot(n, m.slot, slide.spots) - t) % n;
        const d = Math.min(gap, n - gap);
        if (!best || d < best.d) best = { d, id: m.marcherId };
    }
    return best?.id ?? null;
}

/** The grabbed slide followed to the pointer at `at`: the shape slides, snapped to spots */
export function dragSlide(at: XY): void {
    updateSlide((s, slide) => {
        if (!slide.grab) return s;
        // Followed along the loop from where the pointer was, through any crossing
        const { t } = loopParamNear(slide.track, at, slide.grab.at);
        const next = slideDragTo(slide.grab, t, slide.track.n);
        return {
            ...s,
            pointer: at,
            slide: { ...slide, grab: next.drag, spots: next.spots },
        };
    });
}

/** The drag lost (the pointer cancelled): the slide goes back to where it was grabbed */
export function cancelSlideDrag(): void {
    updateSlide((s, slide) =>
        slide.grab
            ? {
                  ...s,
                  pointer: null,
                  slide: { ...slide, spots: slide.grab.from, grab: null },
              }
            : s,
    );
}

/** The drag let go: written when it slid, else nothing (`saveSlide`) */
export function releaseSlide(): void {
    const slide = usePathPenStore.getState().session?.slide;
    if (!slide?.grab) return;
    const { spots } = slide;
    updateSlide((s, now) => ({
        ...s,
        pointer: null,
        slide: { ...now, grab: null },
    }));
    if (spots !== slide.grab.from) void saveSlide(spots);
}

/** The slide shown set to `spots` (the bar's number dragged), not yet written */
export function showSlide(spots: number): void {
    updateSlide((s, slide) =>
        slide.spots === spots ? s : { ...s, slide: { ...slide, spots } },
    );
}

/**
 * Writes the slide `spots` (typed, let go, or Finish): every member goes that many spots round,
 * one undo step, and the tool closes; the walk is then shown as the selection's. The stored walk
 * again writes nothing, and closes. Failing, the slide goes back to the stored walk and stays open.
 */
export async function saveSlide(spots: number): Promise<void> {
    const { session, saving } = usePathPenStore.getState();
    const slide = session?.slide;
    if (!session || !slide || saving) return;
    if (spots === slide.base.stored) {
        usePathPenStore.setState({ session: null });
        return;
    }
    usePathPenStore.setState({
        saving: true,
        session: { ...session, slide: { ...slide, spots, grab: null } },
    });
    const ok = await queueHistoryStep(async () => {
        await timelinePositionsSettled();
        try {
            await slideShapeRound({
                db,
                target: slide.target,
                shapeKey: slide.shapeKey,
                spots,
            });
            return true;
        } catch (e) {
            toastTimelineError(e, slideFailure());
            return false;
        } finally {
            invalidatePlacedBoxes();
        }
    }, false);
    usePathPenStore.setState((state) => {
        const now = state.session?.slide === undefined ? null : state.session;
        if (ok)
            return {
                saving: false,
                session: now?.slide ? null : state.session,
                saved: state.saved + 1,
            };
        return {
            saving: false,
            session: now?.slide
                ? {
                      ...now,
                      slide: {
                          ...now.slide,
                          spots: now.slide.base.stored,
                          grab: null,
                      },
                  }
                : state.session,
        };
    });
}

/** What the path bar keeps clear of while sliding: the members where they start and stand now */
export function slideFootprint(s: PathSession): XY[] {
    const slide = s.slide;
    if (!slide) return [];
    return [
        ...slide.base.members.map((m) => m.at),
        ...slidePositions(slide),
        ...(s.pointer ? [s.pointer] : []),
    ];
}
