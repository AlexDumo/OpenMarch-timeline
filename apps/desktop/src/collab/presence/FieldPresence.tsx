import {
    useEffect,
    useMemo,
    useRef,
    useSyncExternalStore,
    type RefObject,
} from "react";
import { useTranslate } from "@tolgee/react";
import { Button } from "@openmarch/ui";
import type { FieldMarchers } from "@/field/three/fieldMarchers";
import {
    elementToField,
    fieldToElement,
    shownPoint,
    useFieldViewStore,
} from "@/field/three/fieldView";
import { setView } from "@/field/three/fieldNavigation";
import { ringReach } from "@/field/three/selectionRing";
import { clampZoom } from "@/field/editor/view";
import { useTimingObjects } from "@/hooks/useTimingObjects";
import { useIsPlayingStore } from "@/stores/IsPlayingStore";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import type { CountClock } from "@/timeline/countGrid";
import {
    pageAtBeatOfFlags,
    pageFlags,
    type PageFlag,
} from "@/timeline/timelinePlayhead";
import { useCollabRoster } from "./collabPresenceStore";
import { useQuery } from "@tanstack/react-query";
import { allMarchersQueryOptions } from "@/hooks/queries/useMarchers";
import {
    claimLabel,
    sectionIndex,
    summarizeClaim,
} from "@/collab/claims/claims";
import { useClaimsStore } from "@/collab/claims/claimsStore";
import {
    followedView,
    PRESENCE_UI_ATTRIBUTE,
    setFollowing,
    useFollowStore,
} from "./follow";
import { localFieldPointer, localPlayhead } from "./localPresence";
import { PRESENCE_INK } from "./presenceColors";
import { WatchBar } from "./WatchBar";
import { iWatch } from "./watchFollow";
import {
    othersOf,
    type PresencePerson,
    type PresenceRoster,
} from "./presenceRoster";

/**
 * Other people on the field (PRESENCE-SPEC item 4; ux-precedents rec. 4–6), over the WebGL field
 * in the field overlay:
 *
 * - their pointer: an arrow and their name in their color, eased toward where they point
 *   (~100 ms). At full strength only when they're on your page; otherwise ghosted with a "p.12"
 *   badge, because the dots they see are elsewhere. The name fades after 3 s without movement.
 * - the performers they selected: a thin ring (halo) in their color, never a fill.
 * - while you follow someone: a 2 px frame in their color and a "Following Sam · Stop" bar; your
 *   field view follows theirs.
 *
 * Pointer moves and playback never render React here: one animation-frame loop moves the cursors
 * and redraws the halos (one SVG path per person), and stops when nothing moves.
 *
 * It also reports where your own pointer is over the field (`localFieldPointer`). Renders nothing
 * without a session.
 */
export function FieldPresence({ marchers }: { marchers: FieldMarchers }) {
    const roster = useCollabRoster();
    if (!roster) return null;
    return <LiveFieldPresence roster={roster} marchers={marchers} />;
}

/** Strength of a pointer at another moment than yours */
const GHOST_OPACITY = 0.4;
/** How fast a pointer eases to where it's going: most of the way in ~100 ms */
const EASE_MS = 35;
/** The name fades after this long without the pointer moving (tldraw's idle timer) */
const LABEL_FADE_MS = 3000;
/** Rings a little outside your own selection ring, one step further out per extra person */
const HALO_GAP_PX = 2.5;
const HALO_STEP_PX = 2.5;
const HALO_WIDTH_PX = 1.5;

/** What the layer renders of a person (not where their pointer is: the loop moves that) */
const fieldKey = (people: readonly PresencePerson[]) =>
    othersOf(people)
        .map((p) =>
            [
                p.clientId,
                p.name,
                p.colorIndex,
                p.connected,
                p.presence?.time.pageId,
                p.presence?.claim
                    ? `${p.presence.claim.count}:${p.presence.claim.ids.join(",")}`
                    : "",
            ].join("|"),
        )
        .join("\n");

const drawnOf = (people: readonly PresencePerson[]) =>
    othersOf(people).filter((p) => p.connected && p.presence);

/** Where a pointer is drawn (CSS px) while it eases to where it points */
interface CursorMotion {
    x: number;
    y: number;
    /** Where it points, in field units */
    field: { readonly x: number; readonly y: number };
    /** When it last moved, for the name's fade */
    movedAt: number;
}

function LiveFieldPresence({
    roster,
    marchers,
}: {
    roster: PresenceRoster;
    marchers: FieldMarchers;
}) {
    const { t } = useTranslate();
    const root = useRef<HTMLDivElement>(null);
    useLocalPointer(root);
    const key = useSyncExternalStore(roster.subscribe, () =>
        fieldKey(roster.people()),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` says when they changed
    const people = useMemo(() => drawnOf(roster.people()), [roster, key]);
    const { pages, beats, countGrid } = useTimingObjects();
    const flags = useMemo(() => pageFlags(pages), [pages]);
    const pageNames = useMemo(
        () => new Map(pages.map((p) => [p.id, p.name])),
        [pages],
    );
    const clock = beats.length > 0 ? countGrid : null;
    const halos = useRef(new Map<string, SVGPathElement>());
    const cursors = useRef(new Map<string, HTMLDivElement>());
    const claimTags = useRef(new Map<string, HTMLDivElement>());
    useDrawLoop({ roster, marchers, halos, cursors, claimTags, flags, clock });
    // "Sam has Color Guard" or "Sam · 4 performers" (collab/claims)
    const { data: performers } = useQuery(allMarchersQueryOptions());
    const sections = useMemo(
        () => sectionIndex(performers ?? []),
        [performers],
    );
    const busyBy = useClaimsStore((s) => s.busyBy);
    useFollowCamera(roster);

    const following = useFollowStore((s) => s.following);
    const followed = following
        ? roster.people().find((p) => p.clientId === following)
        : undefined;

    return (
        <div
            ref={root}
            className="pointer-events-none absolute inset-0 overflow-hidden"
            data-testid="collab-field-presence"
        >
            <svg className="absolute inset-0 h-full w-full">
                {people.map((person) => (
                    <path
                        key={person.clientId}
                        ref={(element) => {
                            if (element)
                                halos.current.set(person.clientId, element);
                            else halos.current.delete(person.clientId);
                        }}
                        data-testid="collab-field-halo"
                        data-client-id={person.clientId}
                        fill="none"
                        stroke={person.color}
                        strokeWidth={HALO_WIDTH_PX}
                    />
                ))}
            </svg>
            {people.map((person) => {
                const pageId = person.presence!.time.pageId;
                const page = pageId !== null ? pageNames.get(pageId) : null;
                return (
                    <div
                        key={person.clientId}
                        ref={(element) => {
                            if (element)
                                cursors.current.set(person.clientId, element);
                            else cursors.current.delete(person.clientId);
                        }}
                        data-testid="collab-field-cursor"
                        data-client-id={person.clientId}
                        className="absolute top-0 left-0"
                        // Placed by the loop; hidden until it has somewhere to be
                        style={{
                            visibility: "hidden",
                            willChange: "transform",
                        }}
                    >
                        <svg
                            width="14"
                            height="18"
                            viewBox="0 0 14 18"
                            aria-hidden="true"
                            className="absolute top-0 left-0 overflow-visible"
                        >
                            <path
                                d="M1 1 L1 15 L4.8 11.4 L7.6 17 L10 15.9 L7.3 10.4 L12.6 10.4 Z"
                                fill={person.color}
                                stroke={PRESENCE_INK}
                                strokeWidth={1}
                                strokeLinejoin="round"
                            />
                        </svg>
                        <span
                            data-label=""
                            className="text-sub absolute top-16 left-10 flex items-center gap-4 rounded-full px-6 py-1 leading-none font-medium whitespace-nowrap duration-150"
                            style={{
                                background: person.color,
                                color: PRESENCE_INK,
                                transitionProperty: "opacity",
                            }}
                        >
                            {person.name}
                            {page && (
                                <span
                                    data-badge=""
                                    data-testid="collab-field-cursor-page"
                                    className="rounded-full px-4 font-normal"
                                    style={{ background: `${PRESENCE_INK}26` }}
                                >
                                    {t("collab.presence.pageBadge", { page })}
                                </span>
                            )}
                        </span>
                    </div>
                );
            })}
            {/* A watcher's bar says so, and brings following back */}
            <WatchBar roster={roster} />
            {people.map((person) => {
                const claim = person.presence!.claim;
                if (!claim) return null;
                return (
                    <div
                        key={person.clientId}
                        ref={(element) => {
                            if (element)
                                claimTags.current.set(person.clientId, element);
                            else claimTags.current.delete(person.clientId);
                        }}
                        data-testid="collab-claim-label"
                        data-client-id={person.clientId}
                        className="text-sub absolute top-0 left-0 rounded-full px-6 py-1 leading-none font-medium whitespace-nowrap"
                        style={{
                            visibility: "hidden",
                            background: person.color,
                            color: PRESENCE_INK,
                        }}
                    >
                        {claimLabel(
                            person.name,
                            summarizeClaim(claim, sections),
                            t,
                        )}
                    </div>
                );
            })}
            {busyBy && (
                <div
                    data-testid="collab-timing-busy"
                    className="absolute inset-0 flex items-start justify-center pt-48"
                    style={{ background: "rgb(0 0 0 / 0.35)" }}
                >
                    <div className="bg-modal border-stroke shadow-modal text-body text-text backdrop-blur-32 flex items-center gap-8 rounded-full border px-12 py-6">
                        <span
                            className="size-8 shrink-0 animate-pulse rounded-full"
                            style={{ background: busyBy.color }}
                        />
                        {t("collab.claims.changingCounts", {
                            name: busyBy.name,
                        })}
                    </div>
                </div>
            )}
            {followed && (
                <>
                    <div
                        data-testid="collab-follow-frame"
                        className="rounded-6 absolute inset-0"
                        style={{
                            boxShadow: `inset 0 0 0 2px ${followed.color}`,
                        }}
                    />
                    {!iWatch(roster.people()) && (
                        <div
                            data-testid="collab-follow-bar"
                            {...{ [PRESENCE_UI_ATTRIBUTE]: "" }}
                            className="bg-modal border-stroke shadow-modal text-body text-text backdrop-blur-32 pointer-events-auto absolute top-8 left-1/2 flex -translate-x-1/2 items-center gap-8 rounded-full border py-2 pr-2 pl-12"
                        >
                            <span
                                className="size-8 shrink-0 rounded-full"
                                style={{ background: followed.color }}
                            />
                            <span className="whitespace-nowrap">
                                {t("collab.presence.following", {
                                    name: followed.name,
                                })}
                            </span>
                            <Button
                                variant="secondary"
                                size="compact"
                                data-testid="collab-follow-stop"
                                onClick={() => setFollowing(null)}
                            >
                                {t("collab.presence.stop")}
                            </Button>
                        </div>
                    )}
                </>
            )}
        </div>
    );
}

/** Tells the publisher where your pointer is over the field, in field units (null off it) */
function useLocalPointer(root: RefObject<HTMLDivElement | null>) {
    useEffect(() => {
        // The field's own box (the canvas fills it); this layer takes no pointer events
        const area = root.current?.parentElement;
        if (!area) return;
        const onMove = (event: PointerEvent) => {
            const rect = area.getBoundingClientRect();
            const view = useFieldViewStore.getState();
            localFieldPointer.set(
                elementToField(
                    view,
                    event.clientX - rect.left,
                    event.clientY - rect.top,
                ),
            );
        };
        const onLeave = () => localFieldPointer.set(null);
        area.addEventListener("pointermove", onMove, { passive: true });
        area.addEventListener("pointerleave", onLeave);
        return () => {
            area.removeEventListener("pointermove", onMove);
            area.removeEventListener("pointerleave", onLeave);
            localFieldPointer.set(null);
        };
    }, [root]);
}

/** A circle as path data, for one SVG path of many rings */
const ring = (cx: number, cy: number, r: number) =>
    `M${(cx + r).toFixed(1)} ${cy.toFixed(1)}a${r.toFixed(1)} ${r.toFixed(1)} 0 1 0 ${(-2 * r).toFixed(1)} 0a${r.toFixed(1)} ${r.toFixed(1)} 0 1 0 ${(2 * r).toFixed(1)} 0`;

/**
 * The one loop that draws pointers and halos: runs while something moves (a pointer easing, your
 * playback, the marchers, the view), then stops until the next change.
 */
function useDrawLoop({
    roster,
    marchers,
    halos,
    cursors,
    claimTags,
    flags,
    clock,
}: {
    roster: PresenceRoster;
    marchers: FieldMarchers;
    halos: RefObject<Map<string, SVGPathElement>>;
    cursors: RefObject<Map<string, HTMLDivElement>>;
    claimTags: RefObject<Map<string, HTMLDivElement>>;
    flags: readonly PageFlag[];
    clock: CountClock | null;
}) {
    useEffect(() => {
        let frame = 0;
        let haloDirty = true;
        let last = performance.now();
        const motion = new Map<string, CursorMotion>();
        let indexOf = new Map<number, number>();
        let indexedFor = -1;

        const drawHalos = () => {
            if (marchers.idsVersion !== indexedFor) {
                indexOf = new Map(marchers.ids.map((id, i) => [id, i]));
                indexedFor = marchers.idsVersion;
            }
            const view = useFieldViewStore.getState();
            const base = ringReach(view.zoom) * view.zoom + HALO_GAP_PX;
            const ringsOn = new Map<number, number>();
            for (const person of drawnOf(roster.people())) {
                const path = halos.current.get(person.clientId);
                if (!path) continue;
                const parts: string[] = [];
                // Their claim (selection and recent edits), else their selection
                const presence = person.presence!;
                const ids = (presence.claim ?? presence.selection).ids;
                // The claimed group's extent on screen, for its label
                let top: { x: number; y: number } | null = null;
                let left = Infinity;
                let right = -Infinity;
                for (const id of ids) {
                    const i = indexOf.get(id);
                    if (i === undefined || marchers.hidden[i]) continue;
                    const k = ringsOn.get(id) ?? 0;
                    ringsOn.set(id, k + 1);
                    const at = fieldToElement(
                        view,
                        marchers.positions[i * 2]!,
                        marchers.positions[i * 2 + 1]!,
                    );
                    if (
                        at.x < -40 ||
                        at.y < -40 ||
                        at.x > view.width + 40 ||
                        at.y > view.height + 40
                    )
                        continue;
                    parts.push(ring(at.x, at.y, base + k * HALO_STEP_PX));
                    if (!top || at.y < top.y) top = { x: at.x, y: at.y };
                    left = Math.min(left, at.x);
                    right = Math.max(right, at.x);
                }
                path.setAttribute("d", parts.join(""));
                // The claim's label sits above its topmost performer
                const tag = claimTags.current.get(person.clientId);
                if (tag) {
                    if (top && presence.claim) {
                        // Over the group's middle, above its topmost performer, inside the field
                        const half = tag.offsetWidth / 2;
                        const x = Math.min(
                            Math.max((left + right) / 2, half + 4),
                            view.width - half - 4,
                        );
                        const y = Math.max(top.y - base - 22, 4);
                        tag.style.visibility = "visible";
                        tag.style.transform = `translate(${(x - half).toFixed(1)}px, ${y.toFixed(1)}px)`;
                    } else tag.style.visibility = "hidden";
                }
            }
        };

        /** Moves the pointers a frame on; true while any is still easing */
        const drawCursors = (now: number, dt: number): boolean => {
            const view = useFieldViewStore.getState();
            const mine = pageAtBeatOfFlags(
                flags,
                localPlayhead(clock).beat,
            )?.id;
            const step = 1 - Math.exp(-dt / EASE_MS);
            let moving = false;
            const seen = new Set<string>();
            for (const person of drawnOf(roster.people())) {
                const element = cursors.current.get(person.clientId);
                if (!element) continue;
                seen.add(person.clientId);
                const cursor = person.presence!.cursor;
                let m = motion.get(person.clientId);
                if (!cursor) {
                    element.style.visibility = "hidden";
                    motion.delete(person.clientId);
                    continue;
                }
                const target = fieldToElement(view, cursor.x, cursor.y);
                if (!m) {
                    // Appears where it is, then eases from there
                    m = { ...target, field: cursor, movedAt: now };
                    motion.set(person.clientId, m);
                } else if (m.field.x !== cursor.x || m.field.y !== cursor.y) {
                    m.field = cursor;
                    m.movedAt = now;
                }
                m.x += (target.x - m.x) * step;
                m.y += (target.y - m.y) * step;
                if (Math.abs(target.x - m.x) < 0.3) m.x = target.x;
                if (Math.abs(target.y - m.y) < 0.3) m.y = target.y;
                if (m.x !== target.x || m.y !== target.y) moving = true;
                element.style.visibility = "visible";
                element.style.transform = `translate(${m.x.toFixed(1)}px, ${m.y.toFixed(1)}px)`;
                // Your page or another: there, the dots they see aren't yours
                const here = person.presence!.time.pageId === (mine ?? null);
                element.style.opacity = here ? "1" : String(GHOST_OPACITY);
                const badge =
                    element.querySelector<HTMLElement>("[data-badge]");
                if (badge) badge.style.display = here ? "none" : "";
                const label =
                    element.querySelector<HTMLElement>("[data-label]");
                const fresh = now - m.movedAt < LABEL_FADE_MS;
                if (label) label.style.opacity = fresh || !here ? "1" : "0";
                if (fresh) moving = true;
            }
            for (const id of motion.keys())
                if (!seen.has(id)) motion.delete(id);
            return moving;
        };

        const tick = () => {
            frame = 0;
            const now = performance.now();
            const dt = Math.min(now - last, 100);
            last = now;
            if (haloDirty) {
                haloDirty = false;
                drawHalos();
            }
            const moving = drawCursors(now, dt);
            const playing = useIsPlayingStore.getState().isPlaying;
            // While you play, your page changes under them: keep checking
            if (moving || playing) frame = requestAnimationFrame(tick);
        };
        const wake = () => {
            if (frame === 0) {
                last = performance.now();
                frame = requestAnimationFrame(tick);
            }
        };
        const dirty = () => {
            haloDirty = true;
            wake();
        };
        const off = [
            roster.subscribe(dirty),
            marchers.subscribe(dirty),
            useFieldViewStore.subscribe(dirty),
            useTimelineSelectionStore.subscribe(wake),
            useIsPlayingStore.subscribe(wake),
        ];
        wake();
        return () => {
            off.forEach((unsubscribe) => unsubscribe());
            if (frame) cancelAnimationFrame(frame);
        };
        // The refs' maps are filled by the render; a new person re-renders, and the roster
        // notifies then, so the loop sees them
    }, [roster, marchers, halos, cursors, claimTags, flags, clock]);
}

/** While you follow someone who sends their view, your field shows what theirs does */
function useFollowCamera(roster: PresenceRoster) {
    useEffect(() => {
        let lastKey = "";
        const apply = () => {
            const following = useFollowStore.getState().following;
            if (!following) {
                lastKey = "";
                return;
            }
            const theirs = roster.people().find((p) => p.clientId === following)
                ?.presence?.view;
            const view = useFieldViewStore.getState();
            if (!theirs || view.width <= 0 || view.height <= 0) return;
            const key = `${following}:${theirs.x}:${theirs.y}:${theirs.width}:${theirs.height}:${view.width}:${view.height}:${view.turn}`;
            if (key === lastKey) return;
            lastKey = key;
            const fit = followedView(
                theirs,
                view.width,
                view.height,
                view.turn % 2 === 1,
            );
            if (!fit) return;
            const zoom = clampZoom(fit.zoom);
            const shown = shownPoint(view, fit.middle.x, fit.middle.y);
            setView({
                width: view.width,
                height: view.height,
                zoom,
                panX: view.width / 2 - shown.x * zoom,
                panY: view.height / 2 - shown.y * zoom,
            });
        };
        const off = [roster.subscribe(apply), useFollowStore.subscribe(apply)];
        apply();
        return () => off.forEach((unsubscribe) => unsubscribe());
    }, [roster]);
}
