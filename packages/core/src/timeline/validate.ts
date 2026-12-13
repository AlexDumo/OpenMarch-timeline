/**
 * Write-path validators for the invariants SQLite cannot check (spec 5.2, 6):
 * I-T2 (path parameters), I-D2 (individual destinations) and I-N2 (home
 * coordinates). Pure functions over `unknown`
 * input, so they can guard JSON straight from an import or an IPC call.
 *
 * SQLite's `json_valid` accepts `1e999`, which parses to Infinity in JS, so
 * finiteness and the point bound are checked here (QA-DB-31).
 */
import type { PathStyle } from "./types";

/** Every authored point lies in [-COORD_BOUND, COORD_BOUND]^2 (I-T2, I-D2, I-N2). */
export const COORD_BOUND = 1e6;
/** Largest legal arc |bulge| (minor arcs only, D-15). */
export const MAX_ABS_BULGE = 0.5;

/** `E-P1` path params, `E-D2` destination, `E-N2` home, `E-R1` route (v0.9). */
export type ValidationCode = "E-P1" | "E-D2" | "E-N2" | "E-R1";

/** Longest route point id (spec 5.2, I-R1). */
export const MAX_ROUTE_POINT_ID_LENGTH = 16;

/** Largest |dx| or |dy| of a lane's offset (spec J.1, v0.10): two points' difference. */
export const MAX_ROUTE_OFFSET = 2 * COORD_BOUND;

/** Roundest a smooth route point can be (spec 5.2, v0.9 step 2), as the Line's `MAX_TENSION`. */
export const MAX_ROUTE_TENSION = 2;
/** The largest bulge of an arc leg (R-14″, R-8's minor arc: a half circle) */
export const MAX_ROUTE_BULGE = 0.5;

/** The largest |turn| of a frame (R-21): two whole turns either way, 720°. */
export const MAX_FRAME_TURN = 4 * Math.PI;
/** The largest stretch of a frame (R-21); the smallest is its inverse. */
export const MAX_FRAME_SCALE = 64;
/** The largest |axis| of a frame (R-21): a whole turn either way. */
export const MAX_FRAME_AXIS = 2 * Math.PI;

/** Whether `k` is a stored leg bulge: a finite number with `0 < |k| <= 1/2` (R-14″). */
export const isRouteBulge = (k: unknown): k is number =>
    typeof k === "number" &&
    Number.isFinite(k) &&
    k !== 0 &&
    Math.abs(k) <= MAX_ROUTE_BULGE;

/**
 * R-14″: the first smooth point at either end of an arc leg, or -1. Leg `i` arrives at point `i`
 * (its `bulge`); the last leg arrives at `to` (`toBulge`). Such a point must be a corner.
 */
export function smoothBesideArc(
    points: readonly { tension?: number; bulge?: number }[],
    toBulge?: number,
): number {
    const arc = (leg: number) =>
        !!(leg < points.length ? points[leg]?.bulge : toBulge);
    return points.findIndex(
        (p, i) => (p.tension ?? 0) > 0 && (arc(i) || arc(i + 1)),
    );
}

export interface ValidationError {
    code: ValidationCode;
    /** Where in the input the problem is, such as `points[1][0]` or `radius` */
    path: string;
    message: string;
}

export type ValidationResult =
    | { ok: true }
    | { ok: false; errors: ValidationError[] };

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

type Push = (path: string, message: string) => void;

function collector(code: ValidationCode) {
    const errors: ValidationError[] = [];
    const push: Push = (path, message) => errors.push({ code, path, message });
    const result = (): ValidationResult =>
        errors.length === 0 ? { ok: true } : { ok: false, errors };
    return { push, result };
}

function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}

function inBound(n: number): boolean {
    return Math.abs(n) <= COORD_BOUND;
}

/** A finite JS number; reports and returns false otherwise. */
function finiteNumber(v: unknown, path: string, push: Push): v is number {
    if (typeof v !== "number") {
        push(path, `${path} must be a number`);
        return false;
    }
    if (!Number.isFinite(v)) {
        push(path, `${path} must be finite`);
        return false;
    }
    return true;
}

/** A finite number within the coordinate bound. */
function boundedNumber(v: unknown, path: string, push: Push): v is number {
    if (!finiteNumber(v, path, push)) return false;
    if (!inBound(v)) {
        push(path, `${path} must be within [-1e6, 1e6]`);
        return false;
    }
    return true;
}

/** An [x, y] pair of finite numbers within the bound. */
function pointOf(
    v: unknown,
    path: string,
    push: Push,
): [number, number] | null {
    if (!Array.isArray(v) || v.length !== 2) {
        push(path, `${path} must be an [x, y] pair`);
        return null;
    }
    const okX = boundedNumber(v[0], `${path}[0]`, push);
    const okY = boundedNumber(v[1], `${path}[1]`, push);
    return okX && okY ? [v[0] as number, v[1] as number] : null;
}

function noExtraKeys(
    obj: Record<string, unknown>,
    allowed: readonly string[],
    push: Push,
): void {
    for (const key of Object.keys(obj))
        if (!allowed.includes(key)) push(key, `unexpected field "${key}"`);
}

function pointList(
    v: unknown,
    path: string,
    push: Push,
): [number, number][] | null {
    if (!Array.isArray(v)) {
        push(path, `${path} must be an array of [x, y] points`);
        return null;
    }
    const out: [number, number][] = [];
    let ok = true;
    v.forEach((p, i) => {
        const pt = pointOf(p, `${path}[${i}]`, push);
        if (pt) out.push(pt);
        else ok = false;
    });
    return ok ? out : null;
}

// ---------------------------------------------------------------------------
// Path parameters (I-T2)
// ---------------------------------------------------------------------------

/** Validate a transition's `path_params` for its style (I-T2). Errors are `E-P1`. */
export function validatePathParams(
    style: PathStyle,
    params: unknown,
): ValidationResult {
    const { push, result } = collector("E-P1");
    switch (style) {
        case "direct":
            if (params !== null) push("", "direct path_params must be null");
            break;
        case "arc": {
            if (!isRecord(params)) {
                push("", "arc path_params must be an object {bulge}");
                break;
            }
            noExtraKeys(params, ["bulge"], push);
            if (finiteNumber(params.bulge, "bulge", push)) {
                if (Math.abs(params.bulge) > MAX_ABS_BULGE)
                    push("bulge", "|bulge| must be <= 1/2");
            }
            break;
        }
        case "follow_the_leader": {
            if (!isRecord(params)) {
                push("", "follow_the_leader path_params must be {waypoints}");
                break;
            }
            // `reverse` (R-12′, pathways step 4): true, or absent
            // `ends` (R-13″, pathways step 4b): "along", or absent
            noExtraKeys(params, ["waypoints", "reverse", "ends"], push);
            pointList(params.waypoints, "waypoints", push);
            if (params.reverse !== undefined && params.reverse !== true)
                push("reverse", "reverse must be true or absent");
            if (params.ends !== undefined && params.ends !== "along")
                push("ends", 'ends must be "along" or absent');
            break;
        }
        default:
            push("", `unknown path style "${String(style)}"`);
    }
    return result();
}

// ---------------------------------------------------------------------------
// Destinations (I-D2) and homes (I-N2)
// ---------------------------------------------------------------------------

/**
 * Validate the individual destinations of a transition: exactly one
 * finite in-bounds point per slot (I-D2, D-16). Errors are `E-D2`.
 */
export function validateDestinations(
    points: unknown,
    slotCount: number,
): ValidationResult {
    const { push, result } = collector("E-D2");
    if (!Number.isInteger(slotCount) || slotCount < 1)
        push("slotCount", "slotCount must be an integer >= 1");
    if (!Array.isArray(points)) {
        push("", "destinations must be an array of [x, y] points");
        return result();
    }
    if (Number.isInteger(slotCount) && points.length !== slotCount)
        push("", `expected ${slotCount} destinations, got ${points.length}`);
    points.forEach((p, i) => pointOf(p, `[${i}]`, push));
    return result();
}

/** Validate one individual destination point (I-D2). Errors are `E-D2`. */
export function validateDestination(point: unknown): ValidationResult {
    const { push, result } = collector("E-D2");
    pointOf(point, "point", push);
    return result();
}

/** Validate a marcher home coordinate: finite, |x|, |y| <= 1e6 (I-N2). Errors are `E-N2`. */
export function validateHome(home: unknown): ValidationResult {
    const { push, result } = collector("E-N2");
    pointOf(home, "home", push);
    return result();
}

/**
 * Validate a lane's start offset (spec v0.10 J.1): null for an own lane, or `[dx, dy]`, each
 * finite and within `[-2e6, 2e6]`. Errors are `E-P1`.
 */
export function validateLaneOffset(offset: unknown): ValidationResult {
    const { push, result } = collector("E-P1");
    if (offset === null) return result();
    if (!Array.isArray(offset) || offset.length !== 2) {
        push("offset", "offset must be an [dx, dy] pair");
        return result();
    }
    offset.forEach((n, i) => {
        if (
            finiteNumber(n, `offset[${i}]`, push) &&
            Math.abs(n) > MAX_ROUTE_OFFSET
        )
            push(`offset[${i}]`, `offset[${i}] must be within [-2e6, 2e6]`);
    });
    return result();
}

// ---------------------------------------------------------------------------
// Adjust profiles (spec J.2, pathways step 3b)
// ---------------------------------------------------------------------------

/**
 * Validate an Adjust profile's shape (spec J.2, part of I-J3): version 1, one key or more, each
 * with point-id or end anchors, `f` in `[0, 1]` and a bounded finite `d`. Spacing and place (I-J4)
 * need the route: `adjustRefusal` in `adjust.ts` checks them.
 */
export function validateAdjustProfile(profile: unknown): ValidationResult {
    const { push, result } = collector("E-P1");
    if (typeof profile !== "object" || profile === null) {
        push("", "an Adjust profile must be an object {v, keys}");
        return result();
    }
    const { v, keys } = profile as { v?: unknown; keys?: unknown };
    if (v !== 1) push("v", "an Adjust profile's version must be 1");
    if (!Array.isArray(keys) || keys.length === 0) {
        push("keys", "an Adjust profile needs at least one key");
        return result();
    }
    keys.forEach((entry: unknown, i: number) => {
        const path = `keys[${i}]`;
        if (typeof entry !== "object" || entry === null) {
            push(path, "an Adjust key must be an object {a, b, f, d}");
            return;
        }
        const key = entry as Record<string, unknown>;
        for (const end of ["a", "b"] as const) {
            const id = key[end];
            if (
                typeof id !== "string" ||
                id.length === 0 ||
                id.length > MAX_ROUTE_POINT_ID_LENGTH
            )
                push(`${path}.${end}`, "an anchor names a point id or an end");
        }
        const f = key.f;
        if (typeof f !== "number" || !Number.isFinite(f) || f < 0 || f > 1)
            push(`${path}.f`, "an anchor's f must be between 0 and 1");
        const d = key.d;
        if (
            !Array.isArray(d) ||
            d.length !== 2 ||
            d.some(
                (n) =>
                    typeof n !== "number" ||
                    !Number.isFinite(n) ||
                    Math.abs(n) > MAX_ROUTE_OFFSET,
            )
        )
            push(`${path}.d`, "a key's d must be two bounded finite numbers");
    });
    return result();
}

// ---------------------------------------------------------------------------
// Frames (R-21)
// ---------------------------------------------------------------------------

/**
 * Report the problems of a route's frame (R-21) under `path`: `at` and `to` points within the
 * bound, `turn` finite with |turn| <= 4π, `scale` (optional) two factors each in [1/64, 64], and
 * `axis` (optional) finite with |axis| <= 2π.
 */
function checkFrame(frame: unknown, path: string, push: Push): void {
    if (!isRecord(frame)) {
        push(path, `${path} must be an object {at, to, turn}`);
        return;
    }
    for (const key of Object.keys(frame))
        if (!["at", "to", "turn", "scale", "axis"].includes(key))
            push(`${path}.${key}`, `unexpected field "${key}"`);
    pointOf(frame.at, `${path}.at`, push);
    pointOf(frame.to, `${path}.to`, push);
    if (
        finiteNumber(frame.turn, `${path}.turn`, push) &&
        Math.abs(frame.turn) > MAX_FRAME_TURN
    )
        push(`${path}.turn`, `${path}.turn must be at most 4π either way`);
    if ("scale" in frame) {
        const k = frame.scale;
        if (!Array.isArray(k) || k.length !== 2)
            push(`${path}.scale`, `${path}.scale must be a [kx, ky] pair`);
        else
            k.forEach((n: unknown, i) => {
                const at = `${path}.scale[${i}]`;
                if (
                    finiteNumber(n, at, push) &&
                    !(n >= 1 / MAX_FRAME_SCALE && n <= MAX_FRAME_SCALE)
                )
                    push(at, `${at} must be between 1/64 and 64`);
            });
    }
    if (
        "axis" in frame &&
        finiteNumber(frame.axis, `${path}.axis`, push) &&
        Math.abs(frame.axis) > MAX_FRAME_AXIS
    )
        push(`${path}.axis`, `${path}.axis must be at most 2π either way`);
}

/** Validate a route's frame (R-21) on its own. Errors are `E-R1`. */
export function validateRouteFrame(frame: unknown): ValidationResult {
    const { push, result } = collector("E-R1");
    checkFrame(frame, "frame", push);
    return result();
}

// ---------------------------------------------------------------------------
// Routes (I-R1, v0.9 step 1)
// ---------------------------------------------------------------------------

const GEOMETRY_KEYS = ["v", "from", "to", "points", "toBulge", "frame"];

/** A route geometry's keys, and its frame when it has one (R-21). */
function checkGeometryKeys(geometry: Record<string, unknown>, push: Push) {
    noExtraKeys(geometry, GEOMETRY_KEYS, push);
    if ("frame" in geometry) checkFrame(geometry.frame, "frame", push);
}

/**
 * Validate a route's `geometry` (spec 5.2, I-R1): version 1, `from`, `to` and every point
 * finite and within the bound, point ids non-empty strings of at most 16 characters and unique,
 * and every point `{id, at}` with an optional `tension` in (0, 2] (a smooth point, step 2) and
 * an optional `bulge` with `0 < |bulge| <= 1/2` (its arriving leg is an arc, step 10a), and an
 * optional `toBulge` likewise for the last leg; a point beside an arc leg is a corner (R-14″);
 * and an optional `frame` (R-21, {@link validateRouteFrame}). Errors are `E-R1`.
 */
export function validateRouteGeometry(geometry: unknown): ValidationResult {
    const { push, result } = collector("E-R1");
    if (!isRecord(geometry)) {
        push("", "route geometry must be an object {v, from, to, points}");
        return result();
    }
    checkGeometryKeys(geometry, push);
    const bulgeMessage = (where: string) =>
        `${where} must be a number other than 0, at most ${MAX_ROUTE_BULGE} either way`;
    if ("toBulge" in geometry && !isRouteBulge(geometry.toBulge))
        push("toBulge", bulgeMessage("toBulge"));
    if (geometry.v !== 1) push("v", "route geometry version must be 1");
    pointOf(geometry.from, "from", push);
    pointOf(geometry.to, "to", push);
    if (!Array.isArray(geometry.points)) {
        push("points", "points must be an array");
        return result();
    }
    const ids = new Set<string>();
    geometry.points.forEach((pt: unknown, i: number) => {
        const path = `points[${i}]`;
        if (!isRecord(pt)) {
            push(path, `${path} must be an object {id, at}`);
            return;
        }
        for (const key of Object.keys(pt))
            if (
                key !== "id" &&
                key !== "at" &&
                key !== "tension" &&
                key !== "bulge"
            )
                push(`${path}.${key}`, `unexpected field "${key}"`);
        if (
            "tension" in pt &&
            !(
                typeof pt.tension === "number" &&
                Number.isFinite(pt.tension) &&
                pt.tension > 0 &&
                pt.tension <= MAX_ROUTE_TENSION
            )
        )
            push(
                `${path}.tension`,
                `${path}.tension must be a number above 0 and at most ${MAX_ROUTE_TENSION}`,
            );
        if ("bulge" in pt && !isRouteBulge(pt.bulge))
            push(`${path}.bulge`, bulgeMessage(`${path}.bulge`));
        const id = pt.id;
        if (
            typeof id !== "string" ||
            id.length === 0 ||
            id.length > MAX_ROUTE_POINT_ID_LENGTH
        )
            push(
                `${path}.id`,
                `${path}.id must be a string of 1 to 16 characters`,
            );
        else if (ids.has(id))
            push(`${path}.id`, `point id "${id}" is repeated`);
        else ids.add(id);
        pointOf(pt.at, `${path}.at`, push);
    });
    // R-14″: a point at either end of an arc leg is a corner
    const points = geometry.points.filter(isRecord) as {
        tension?: number;
        bulge?: number;
    }[];
    if (points.length === geometry.points.length) {
        const i = smoothBesideArc(
            points,
            typeof geometry.toBulge === "number" ? geometry.toBulge : undefined,
        );
        if (i >= 0)
            push(
                `points[${i}].tension`,
                `points[${i}] is beside an arc leg, so it must be a corner`,
            );
    }
    return result();
}
