/**
 * What one person in a collaboration session tells the others about where they are (ADR 0026
 * §10). The referee relays it as opaque JSON and never stores it; the shape belongs to the app and
 * is versioned with it (a session pins the app version, so every client speaks the same `v`).
 *
 * Everything received is untrusted: {@link parsePresence} validates and clamps it, and returns
 * `null` for anything that isn't a version 1 state, so the renderers only ever see sane numbers.
 */

/** Collaboration v1's presence state. At most {@link PRESENCE_MAX_BYTES} as JSON. */
export interface PresenceStateV1 {
    readonly v: 1;
    /**
     * Where they are in the show: the playhead, in the timeline store's own unit (spec beats, the
     * `beats` index, `TimelineSelectionStore`), and the page it is in
     */
    readonly time: { readonly at: number; readonly pageId: number | null };
    /**
     * Playing: receivers move the playhead themselves from `at`, from when they received it (no
     * clock sync); the sender re-sends every 500 ms while playing as a correction
     */
    readonly playing: boolean;
    /** The playback speed while playing (1 is normal); absent means 1 */
    readonly speed?: number;
    /** Their selected time range or loop on the timeline, if any (spec beats, `[start, end)`) */
    readonly range: { readonly start: number; readonly end: number } | null;
    /**
     * Their selected performers: up to {@link PRESENCE_MAX_SELECTION} ids; `count` is how many
     * they have selected in all (more than the ids when there are too many to send)
     */
    readonly selection: {
        readonly ids: readonly number[];
        readonly count: number;
    };
    /** Their pointer over the field, in field units; null when it isn't over the field */
    readonly cursor: { readonly x: number; readonly y: number } | null;
    /**
     * The part of the field they see, in field units (its middle and its size), so a follower
     * can show the same; absent when their field isn't on screen
     */
    readonly view?: {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
    };
    /** active; idle after 60 s with no input; away while their window is hidden */
    readonly activity: PresenceActivity;
    /** The clientId of the person they follow, if anyone */
    readonly following: string | null;
    /**
     * The performers they are working on (a soft claim, `collab/claims`): their selection, and for
     * ~10 s after an edit the performers it touched. Absent when they have none
     */
    readonly claim?: {
        readonly ids: readonly number[];
        readonly count: number;
    };
    /**
     * They are changing counts, tempo, page lengths or the music now: others pause their edits
     * until it clears (`collab/claims/timelinePause`). Absent when they aren't
     */
    readonly busy?: { readonly what: "timing" };
}

export type PresenceActivity = "active" | "idle" | "away";

/** The referee drops a state larger than this (ADR 0026 §10) */
export const PRESENCE_MAX_BYTES = 8 * 1024;
/** Selected ids sent at most; past that only the count goes */
export const PRESENCE_MAX_SELECTION = 300;
/** No show has more counts than this; a larger beat is clamped (counts never end, but a show stops) */
export const PRESENCE_MAX_BEAT = 1_000_000;
/** Field coordinates further out than this are nonsense */
const MAX_FIELD_COORD = 100_000;
const MAX_CLIENT_ID = 128;
const MAX_SPEED = 8;
const MIN_SPEED = 0.1;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const finite = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value);

const clamp = (value: number, min: number, max: number) =>
    Math.min(Math.max(value, min), max);

const beatOf = (value: unknown): number | null =>
    finite(value) ? clamp(value, 0, PRESENCE_MAX_BEAT) : null;

const coordOf = (value: unknown): number | null =>
    finite(value) ? clamp(value, -MAX_FIELD_COORD, MAX_FIELD_COORD) : null;

/** A database id: a safe positive integer */
const idOf = (value: unknown): number | null =>
    typeof value === "number" && Number.isSafeInteger(value) && value > 0
        ? value
        : null;

function parseTime(value: unknown): PresenceStateV1["time"] | null {
    if (!isRecord(value)) return null;
    const at = beatOf(value.at);
    if (at === null) return null;
    return { at, pageId: idOf(value.pageId) };
}

function parseRange(value: unknown): PresenceStateV1["range"] {
    if (!isRecord(value)) return null;
    const a = beatOf(value.start);
    const b = beatOf(value.end);
    if (a === null || b === null) return null;
    const start = Math.min(a, b);
    const end = Math.max(a, b);
    return end > start ? { start, end } : null;
}

function parseSelection(value: unknown): PresenceStateV1["selection"] {
    if (!isRecord(value)) return { ids: [], count: 0 };
    const ids: number[] = [];
    const seen = new Set<number>();
    if (Array.isArray(value.ids)) {
        for (const raw of value.ids) {
            if (ids.length >= PRESENCE_MAX_SELECTION) break;
            const id = idOf(raw);
            if (id === null || seen.has(id)) continue;
            seen.add(id);
            ids.push(id);
        }
    }
    const count =
        typeof value.count === "number" && Number.isSafeInteger(value.count)
            ? Math.max(value.count, ids.length)
            : ids.length;
    return { ids, count: Math.min(count, PRESENCE_MAX_BEAT) };
}

function parseCursor(value: unknown): PresenceStateV1["cursor"] {
    if (!isRecord(value)) return null;
    const x = coordOf(value.x);
    const y = coordOf(value.y);
    return x === null || y === null ? null : { x, y };
}

function parseView(value: unknown): PresenceStateV1["view"] {
    if (!isRecord(value)) return undefined;
    const x = coordOf(value.x);
    const y = coordOf(value.y);
    const width = coordOf(value.width);
    const height = coordOf(value.height);
    if (x === null || y === null || width === null || height === null)
        return undefined;
    if (width <= 0 || height <= 0) return undefined;
    return { x, y, width, height };
}

const ACTIVITIES: readonly PresenceActivity[] = ["active", "idle", "away"];

/**
 * A received presence state as a {@link PresenceStateV1}, validated and clamped: unknown fields
 * are dropped, numbers are kept finite and in range, ids are positive integers without repeats.
 * `null` when it isn't a version 1 state or has no time (a state that says nothing usable).
 */
export function parsePresence(raw: unknown): PresenceStateV1 | null {
    if (!isRecord(raw) || raw.v !== 1) return null;
    const time = parseTime(raw.time);
    if (!time) return null;
    const playing = raw.playing === true;
    const speed =
        playing && finite(raw.speed)
            ? clamp(raw.speed, MIN_SPEED, MAX_SPEED)
            : undefined;
    const view = parseView(raw.view);
    const claim = parseSelection(raw.claim);
    const busy =
        isRecord(raw.busy) && raw.busy.what === "timing"
            ? ({ what: "timing" } as const)
            : undefined;
    return {
        v: 1,
        time,
        playing,
        ...(speed !== undefined && speed !== 1 ? { speed } : {}),
        range: parseRange(raw.range),
        selection: parseSelection(raw.selection),
        cursor: parseCursor(raw.cursor),
        ...(view ? { view } : {}),
        activity: ACTIVITIES.includes(raw.activity as PresenceActivity)
            ? (raw.activity as PresenceActivity)
            : "active",
        following:
            typeof raw.following === "string" &&
            raw.following.length > 0 &&
            raw.following.length <= MAX_CLIENT_ID
                ? raw.following
                : null,
        ...(isRecord(raw.claim) && claim.count > 0 ? { claim } : {}),
        ...(busy ? { busy } : {}),
    };
}

/**
 * The selection as a state carries it: the first {@link PRESENCE_MAX_SELECTION} ids and the
 * whole count.
 */
export function selectionForPresence(
    ids: readonly number[],
): PresenceStateV1["selection"] {
    return {
        ids: ids.slice(0, PRESENCE_MAX_SELECTION),
        count: ids.length,
    };
}

/** The size of a state as the referee counts it: its JSON in UTF-8 bytes */
export const presenceBytes = (state: PresenceStateV1): number =>
    new TextEncoder().encode(JSON.stringify(state)).length;
