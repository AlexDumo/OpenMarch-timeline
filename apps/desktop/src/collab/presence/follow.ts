import { create } from "zustand";
import type { PresencePerson } from "./presenceRoster";

/**
 * Following someone (PRESENCE-SPEC item 5; ux-precedents rec. 12): you get their page, playhead
 * and playback, and their field view when they send it. It ends when you pan, zoom, scrub, select,
 * edit or press Esc (any input of your own outside the presence controls), or when they leave or
 * lose their connection. These are the rules; `useFollowController` carries them out.
 */
interface FollowState {
    /** The clientId of the person followed, or null */
    readonly following: string | null;
}

export const useFollowStore = create<FollowState>(() => ({ following: null }));

export const getFollowing = (): string | null =>
    useFollowStore.getState().following;

/** Starts following `clientId`, or stops with null */
export function setFollowing(clientId: string | null): void {
    if (useFollowStore.getState().following !== clientId)
        useFollowStore.setState({ following: clientId });
}

/** Clicking someone's avatar: follows them, or stops when they're the one followed */
export function toggleFollowing(person: Pick<PresencePerson, "clientId">) {
    setFollowing(getFollowing() === person.clientId ? null : person.clientId);
}

/** Whether `person` can be followed: someone else, connected */
export const canFollow = (
    person: Pick<PresencePerson, "isMe" | "connected">,
): boolean => !person.isMe && person.connected;

/** Whether following must end because of who is (or isn't) in the session */
export function followLost(
    following: string | null,
    people: readonly Pick<PresencePerson, "clientId" | "isMe" | "connected">[],
): boolean {
    if (following === null) return false;
    const person = people.find((p) => p.clientId === following);
    return !person || !canFollow(person);
}

/** Marks the presence controls: input there never ends following */
export const PRESENCE_UI_ATTRIBUTE = "data-collab-presence";

/** Keys that don't do anything on their own */
const MODIFIER_KEYS = new Set([
    "Shift",
    "Control",
    "Alt",
    "Meta",
    "CapsLock",
    "Fn",
    "OS",
]);

/** Where the person's own pan, zoom and scroll happen: the field and the timeline */
const NAVIGATION_AREAS =
    '[data-testid="threeField"], [data-testid^="timeline"]';

const inPresenceUi = (target: EventTarget | null) =>
    target instanceof Element &&
    target.closest(`[${PRESENCE_UI_ATTRIBUTE}]`) !== null;

/**
 * Whether an input event of this person's own ends following:
 *
 * - a press anywhere (a click, a scrub, a selection, an edit), except on the presence controls;
 * - a wheel over the field or the timeline (a pan, a zoom, a scroll through time);
 * - a key, except a modifier on its own (Esc, Space to play, an arrow, a shortcut that edits);
 *   on the presence controls only Esc (Enter and Space there press the avatar).
 *
 * Synthetic events (`isTrusted` false: following's own moves, tests' scripted input) never do.
 */
export function endsFollowing(
    event: Pick<Event, "type" | "target" | "isTrusted"> & { key?: string },
): boolean {
    if (!event.isTrusted) return false;
    // Esc always: after a click on an avatar the keys go to the avatar, in the presence controls
    if (event.type === "keydown" && event.key === "Escape") return true;
    if (inPresenceUi(event.target)) return false;
    switch (event.type) {
        case "pointerdown":
            return true;
        case "wheel":
            return (
                event.target instanceof Element &&
                event.target.closest(NAVIGATION_AREAS) !== null
            );
        case "keydown":
            return !MODIFIER_KEYS.has(event.key ?? "");
        default:
            return false;
    }
}

/** What following does to your timeline to match theirs */
export type FollowStep =
    | { readonly kind: "none" }
    /** Paused both: go to their beat */
    | { readonly kind: "seek"; readonly beat: number }
    /** They play, you don't: play from their beat */
    | { readonly kind: "play"; readonly beat: number }
    /** Both play but you've drifted: jump playback to their beat */
    | { readonly kind: "jump"; readonly beat: number }
    /** They stopped, you play: stop (the seek to their beat follows once you're paused) */
    | { readonly kind: "stop" };

/** How far apart two playing playheads may drift before following jumps (beats) */
export const FOLLOW_PLAYING_TOLERANCE = 0.5;
/** Paused playheads closer than this are the same beat */
const SAME_BEAT = 1e-6;

/**
 * The step that brings your timeline to theirs. `theirs.beat` is their playhead now
 * (`remotePlayheadBeat`); `mine.beat` is yours (the live position while you play).
 */
export function followStep(
    theirs: { readonly playing: boolean; readonly beat: number },
    mine: { readonly playing: boolean; readonly beat: number },
): FollowStep {
    if (theirs.playing) {
        if (!mine.playing) return { kind: "play", beat: theirs.beat };
        return Math.abs(mine.beat - theirs.beat) > FOLLOW_PLAYING_TOLERANCE
            ? { kind: "jump", beat: theirs.beat }
            : { kind: "none" };
    }
    if (mine.playing) return { kind: "stop" };
    return Math.abs(mine.beat - theirs.beat) > SAME_BEAT
        ? { kind: "seek", beat: theirs.beat }
        : { kind: "none" };
}

/**
 * The zoom and middle that show `theirs` (the field area they see, in field units: its middle
 * and its size along the field's x and y) in an element of `width` × `height` CSS pixels: all of
 * it, centred, at the zoom that fits. `turned` is whether your field is turned a quarter, so the
 * field's x runs down your screen. `null` when it can't.
 */
export function followedView(
    theirs: {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
    },
    width: number,
    height: number,
    turned = false,
): { zoom: number; middle: { x: number; y: number } } | null {
    if (width <= 0 || height <= 0) return null;
    const across = turned ? theirs.height : theirs.width;
    const down = turned ? theirs.width : theirs.height;
    const zoom = Math.min(width / across, height / down);
    if (!Number.isFinite(zoom) || zoom <= 0) return null;
    return { zoom, middle: { x: theirs.x, y: theirs.y } };
}
