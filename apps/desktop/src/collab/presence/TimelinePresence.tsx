import {
    useLayoutEffect,
    useMemo,
    useRef,
    useSyncExternalStore,
    type RefObject,
} from "react";
import {
    beatToX,
    TIMELINE_HEADROOM_HEIGHT,
    TIMELINE_PAGE_ROW_BOTTOM,
    TIMELINE_PAGE_ROW_HEIGHT,
    TIMELINE_PAGE_ROW_TOP,
} from "@/components/timeline/TimelineGeometry";
import type { TimelinePageMarker } from "@/components/timeline/TimelineViewModel";
import { useTimingObjects } from "@/hooks/useTimingObjects";
import {
    createTimelineBeatAxis,
    type TimelineBeatAxis,
} from "@/timeline/timelineViewModel";
import type { CountClock } from "@/timeline/countGrid";
import { useCollabRoster } from "./collabPresenceStore";
import { PRESENCE_INK } from "./presenceColors";
import {
    othersOf,
    type PresencePerson,
    type PresenceRoster,
} from "./presenceRoster";
import { remotePlayheadBeat } from "./remotePlayhead";

/**
 * Other people on the timeline (PRESENCE-SPEC item 3; ux-precedents rec. 8–11), drawn in the
 * timeline's pinned layer under your own playhead:
 *
 * - their playhead: a 1 px line in their color through the ruler with their initials as a flag in
 *   the headroom strip, and faint through the lanes; while they play it runs on by itself
 *   (`remotePlayheadBeat`), moved every frame without rendering;
 * - their selected range or loop: a translucent band in their color on the ruler only;
 * - a dot in their color on the page box they're on.
 *
 * Nothing takes the pointer. Renders nothing without a session.
 */
export interface TimelinePresenceProps {
    /** The timeline's pages, on its view axis */
    readonly pages: readonly TimelinePageMarker[];
    readonly pixelsPerBeat: number;
    /** The pinned layer's height: the ruler and the lanes */
    readonly height: number;
}

export function TimelinePresence(props: TimelinePresenceProps) {
    const roster = useCollabRoster();
    if (!roster) return null;
    return <LiveTimelinePresence roster={roster} {...props} />;
}

/** Lanes see the line at this strength, so it never competes with your own playhead */
const LANE_LINE_OPACITY = 0.35;
/** Idle or away: everything of theirs is quieter */
const QUIET_OPACITY = 0.55;
const DOT_SIZE = 6;
const DOT_STEP = 8;

/** What the timeline draws of a person; a pointer move changes none of it */
const timelineKey = (people: readonly PresencePerson[]) =>
    othersOf(people)
        .map((p) => {
            const s = p.presence;
            return [
                p.clientId,
                p.colorIndex,
                p.initials,
                p.connected,
                s?.activity,
                // A playing playhead is moved by the frame loop, from each newest state
                s?.playing ? "playing" : s?.time.at,
                s?.time.pageId,
                s?.range?.start,
                s?.range?.end,
            ].join("|");
        })
        .join("\n");

/** Who is drawn: connected people who have said where they are */
const drawnOf = (people: readonly PresencePerson[]) =>
    othersOf(people).filter((p) => p.connected && p.presence);

function LiveTimelinePresence({
    roster,
    pages,
    pixelsPerBeat,
    height,
}: TimelinePresenceProps & { roster: PresenceRoster }) {
    const key = useSyncExternalStore(roster.subscribe, () =>
        timelineKey(roster.people()),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` says when they changed
    const people = useMemo(() => drawnOf(roster.people()), [roster, key]);
    const { beats, countGrid } = useTimingObjects();
    const axis = useMemo(() => createTimelineBeatAxis(beats), [beats]);
    const clock = beats.length > 0 ? countGrid : null;
    const lines = useRef(new Map<string, HTMLDivElement>());
    const anyPlaying = people.some((p) => p.presence!.playing);
    usePlayingLines(anyPlaying, roster, lines, axis, clock, pixelsPerBeat);

    if (people.length === 0) return null;
    const xOf = (specBeat: number) =>
        Math.round(beatToX(axis.toView(specBeat), pixelsPerBeat));

    // The dots on each page, in the order people joined
    const onPage = new Map<number, PresencePerson[]>();
    for (const person of people) {
        const pageId = person.presence!.time.pageId;
        if (pageId === null) continue;
        onPage.set(pageId, [...(onPage.get(pageId) ?? []), person]);
    }

    return (
        <div
            className="pointer-events-none absolute top-0 left-0"
            data-testid="collab-timeline-presence"
        >
            {people.map((person) => {
                const range = person.presence!.range;
                if (!range) return null;
                const left = xOf(range.start);
                const width = Math.max(xOf(range.end) - left, 1);
                return (
                    <div
                        key={`range-${person.clientId}`}
                        data-testid="collab-timeline-range"
                        data-client-id={person.clientId}
                        className="absolute"
                        style={{
                            left,
                            width,
                            top: TIMELINE_PAGE_ROW_TOP,
                            height: TIMELINE_PAGE_ROW_HEIGHT,
                            background: `${person.color}2e`,
                            borderBottom: `2px solid ${person.color}`,
                            opacity: quiet(person) ? QUIET_OPACITY : 1,
                        }}
                    />
                );
            })}
            {pages.map((page) => {
                const here = onPage.get(Number(page.id));
                if (!here) return null;
                const end = Math.round(
                    beatToX(page.endBeat ?? page.atBeat, pixelsPerBeat),
                );
                const start = Math.round(beatToX(page.atBeat, pixelsPerBeat));
                // Home has no width: its dots go after its flag
                const right = end - start >= DOT_STEP * 2 ? end - 4 : null;
                return here.map((person, i) => (
                    <span
                        key={`dot-${person.clientId}`}
                        data-testid="collab-timeline-page-dot"
                        data-client-id={person.clientId}
                        data-page-id={page.id}
                        className="absolute rounded-full"
                        style={{
                            left:
                                right !== null
                                    ? right - DOT_SIZE - i * DOT_STEP
                                    : start + 4 + i * DOT_STEP,
                            top: TIMELINE_PAGE_ROW_BOTTOM - DOT_SIZE - 4,
                            width: DOT_SIZE,
                            height: DOT_SIZE,
                            background: person.color,
                            opacity: quiet(person) ? QUIET_OPACITY : 1,
                        }}
                    />
                ));
            })}
            {people.map((person) => (
                <div
                    // A new element when they start or stop playing: the frame loop moved the old
                    key={`line-${person.clientId}-${person.presence!.playing}`}
                    ref={(element) => {
                        if (element)
                            lines.current.set(person.clientId, element);
                        else lines.current.delete(person.clientId);
                    }}
                    data-testid="collab-timeline-playhead"
                    data-client-id={person.clientId}
                    data-beat={person.presence!.time.at}
                    className="absolute top-0"
                    style={{
                        left: xOf(person.presence!.time.at),
                        height,
                        opacity: quiet(person) ? QUIET_OPACITY : 1,
                    }}
                >
                    <span
                        className="absolute top-0 left-0 w-px"
                        style={{
                            height: TIMELINE_PAGE_ROW_BOTTOM,
                            background: person.color,
                        }}
                    />
                    <span
                        className="absolute left-0 w-px"
                        style={{
                            top: TIMELINE_PAGE_ROW_BOTTOM,
                            height: Math.max(
                                height - TIMELINE_PAGE_ROW_BOTTOM,
                                0,
                            ),
                            background: person.color,
                            opacity: LANE_LINE_OPACITY,
                        }}
                    />
                    <span
                        data-testid="collab-timeline-flag"
                        className="text-micro rounded-r-4 absolute top-0 left-0 flex items-center px-3 leading-none font-medium whitespace-nowrap"
                        style={{
                            height: TIMELINE_HEADROOM_HEIGHT - 1,
                            background: person.color,
                            color: PRESENCE_INK,
                        }}
                    >
                        {person.initials}
                    </span>
                </div>
            ))}
        </div>
    );
}

const quiet = (person: PresencePerson) =>
    person.presence?.activity === "idle" ||
    person.presence?.activity === "away";

/**
 * While anyone plays, moves their lines every animation frame from their newest state (read from
 * the roster each frame), without rendering, as the timeline's own playhead follows playback
 */
function usePlayingLines(
    anyPlaying: boolean,
    roster: PresenceRoster,
    lines: RefObject<Map<string, HTMLDivElement>>,
    axis: TimelineBeatAxis,
    clock: CountClock | null,
    pixelsPerBeat: number,
) {
    useLayoutEffect(() => {
        if (!anyPlaying || !clock) return;
        const ratio = window.devicePixelRatio || 1;
        let frame = 0;
        const place = () => {
            const now = performance.now();
            for (const person of drawnOf(roster.people())) {
                if (!person.presence!.playing) continue;
                const element = lines.current.get(person.clientId);
                if (!element) continue;
                const beat = remotePlayheadBeat(
                    person.presence!,
                    person.receivedAt,
                    now,
                    clock,
                );
                const x = beatToX(axis.toView(beat), pixelsPerBeat);
                element.style.left = `${Math.round(x * ratio) / ratio}px`;
            }
            frame = requestAnimationFrame(place);
        };
        place();
        return () => cancelAnimationFrame(frame);
    }, [anyPlaying, roster, lines, axis, clock, pixelsPerBeat]);
}
