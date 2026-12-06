/**
 * TEMPORARY (see ../host.ts). The embed's first view (`openingPose`): from
 * the press box side, looking down at about a raised press box's angle,
 * near enough that the performers fill the picture above the controls.
 *
 * - `openingBox` picks what to frame: the field between the sidelines, from
 *   side to side only as wide as the performers go over the whole show plus
 *   a margin, and never narrower than `MIN_WIDTH` (40 yards).
 * - `openingPose` looks at that box from the venue's default seat's side
 *   (the press box), steeper the narrower the frame (`framing`), from as
 *   near as holds it (`framedPose`). The seat itself sits too low and too
 *   far back: zoomed in from there, the stands in front fill the bottom of
 *   the picture. An upright frame (a phone held upright) fits a narrower
 *   middle of the box.
 */
import { PerspectiveCamera, Vector3, type Vector3Tuple } from "three";
import type { ViewPose } from "@/view3d/core/cameraList";

export interface FieldBox {
    /** The box's center on the ground. */
    center: Vector3Tuple;
    /** Side to side (x) and front to back (z), in meters. */
    width: number;
    depth: number;
}

/** A rectangle on the ground, in world meters. */
export interface GroundRect {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
}

export interface FrameOptions {
    /** Width over height of the picture. */
    aspect: number;
    /** Share of the picture's height the controls cover at the bottom (0 to 1). */
    bottomInset: number;
    /** The horizontal direction from the box to the viewer, e.g. toward the press box. */
    toward: Vector3Tuple;
    /** How far above level the camera looks down at the box. */
    elevationDeg: number;
    /** Vertical field of view. */
    fovDeg: number;
}

const YARD = 0.9144;
/** The narrowest stretch of field the opening view frames (40 yards). */
export const MIN_WIDTH = 40 * YARD;
/** Room kept around the performers, each side (4 yards). */
export const PERFORMER_MARGIN = 4 * YARD;
/** Upright frames fit at most this share of the box's width (but `MIN_WIDTH`). */
const UPRIGHT_WIDTH_SHARE = 0.8;

/**
 * How the opening view looks down at the box (degrees above level) and how
 * wide it sees, by the frame's shape: a wide frame at about a raised press
 * box's angle, with a longish lens so the field doesn't bend; narrower
 * frames steeper, so the sideline-to-sideline depth fills their height.
 */
export function framing(aspect: number): {
    elevationDeg: number;
    fovDeg: number;
} {
    if (aspect >= 1.5) return { elevationDeg: 30, fovDeg: 30 };
    if (aspect >= 0.8) return { elevationDeg: 38, fovDeg: 34 };
    return { elevationDeg: 58, fovDeg: 45 };
}
/** Performers' height, so heads near the edges stay in frame. */
const HEAD_HEIGHT = 2;
/** Free space kept at the picture's edges, in NDC (1 = half the picture). */
const MARGIN = 0.04;

const rectBox = (r: GroundRect): FieldBox => ({
    center: [(r.minX + r.maxX) / 2, 0, (r.minZ + r.maxZ) / 2],
    width: r.maxX - r.minX,
    depth: r.maxZ - r.minZ,
});

/**
 * What the opening view frames: the field from sideline to sideline (and
 * any performer beyond them), and from side to side the performers plus
 * `PERFORMER_MARGIN`, widened about their middle to `MIN_WIDTH` and slid
 * back onto the field when that pushes it past an end. The whole field
 * when there are no performers.
 */
export function openingBox(
    field: GroundRect,
    performers: GroundRect | null,
): FieldBox {
    if (!performers) return rectBox(field);
    let minX = performers.minX - PERFORMER_MARGIN;
    let maxX = performers.maxX + PERFORMER_MARGIN;
    if (maxX - minX < MIN_WIDTH) {
        const mid = (minX + maxX) / 2;
        minX = mid - MIN_WIDTH / 2;
        maxX = mid + MIN_WIDTH / 2;
    }
    const fieldWidth = field.maxX - field.minX;
    if (maxX - minX <= fieldWidth) {
        const shift =
            Math.max(0, field.minX - minX) - Math.max(0, maxX - field.maxX);
        minX += shift;
        maxX += shift;
    }
    return rectBox({
        minX,
        maxX,
        minZ: Math.min(field.minZ, performers.minZ - PERFORMER_MARGIN),
        maxZ: Math.max(field.maxZ, performers.maxZ + PERFORMER_MARGIN),
    });
}

/** Share of positions left out at each side, so a rare stray doesn't widen the view. */
export const PERFORMER_TRIM = 0.02;

/**
 * Where performers stand over the whole show: the rectangle around the
 * positions `sample` gives at each time, less the outermost
 * `PERFORMER_TRIM` of them on each side. Null when it gives none.
 */
export function performerRect(
    times: readonly number[],
    sample: (ms: number, visit: (x: number, z: number) => void) => void,
): GroundRect | null {
    const xs: number[] = [];
    const zs: number[] = [];
    for (const ms of times)
        sample(ms, (x, z) => {
            if (!Number.isFinite(x) || !Number.isFinite(z)) return;
            xs.push(x);
            zs.push(z);
        });
    if (xs.length === 0) return null;
    const sorted = (values: number[]) => values.sort((a, b) => a - b);
    const at = (values: number[], share: number) =>
        values[Math.round(share * (values.length - 1))];
    sorted(xs);
    sorted(zs);
    return {
        minX: at(xs, PERFORMER_TRIM),
        maxX: at(xs, 1 - PERFORMER_TRIM),
        minZ: at(zs, PERFORMER_TRIM),
        maxZ: at(zs, 1 - PERFORMER_TRIM),
    };
}

function project(points: Vector3[], camera: PerspectiveCamera) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of points) {
        const v = p.clone().project(camera);
        minX = Math.min(minX, v.x);
        maxX = Math.max(maxX, v.x);
        minY = Math.min(minY, v.y);
        maxY = Math.max(maxY, v.y);
    }
    return { minX, maxX, minY, maxY };
}

/** The NDC band the box may use: above the controls. */
function band(bottomInset: number) {
    return {
        bottom: -1 + 2 * Math.min(Math.max(bottomInset, 0), 0.6),
        top: 1,
    };
}

/** The widest the opening view goes to stay in front of the seat. */
const MAX_FOV_DEG = 60;

/**
 * The view from the seat's side (the front without a seat) that frames
 * `box` above the controls, at `framing`'s angle; in an upright frame, the
 * middle of a wide box. Where that would put the camera behind the seat
 * (a box as wide as the field), it widens the view until the camera is in
 * front of it again, so the press box's roof stays out of the picture.
 */
export function openingPose(
    box: FieldBox,
    seat: Vector3Tuple | null,
    options: { aspect: number; bottomInset: number },
): ViewPose {
    const toward: Vector3Tuple = seat
        ? [seat[0] - box.center[0], 0, seat[2] - box.center[2]]
        : [0, 0, 1];
    const width =
        options.aspect < 0.8
            ? Math.min(
                  box.width,
                  Math.max(MIN_WIDTH, box.width * UPRIGHT_WIDTH_SHARE),
              )
            : box.width;
    const framed = { ...box, width };
    const look = framing(options.aspect);
    const seatRun = seat ? Math.hypot(toward[0], toward[2]) : Infinity;
    const run = (pose: ViewPose) =>
        Math.hypot(
            pose.position[0] - box.center[0],
            pose.position[2] - box.center[2],
        );
    let pose = framedPose(framed, { ...options, toward, ...look });
    for (
        let fovDeg = look.fovDeg + 2;
        run(pose) > seatRun && fovDeg <= MAX_FOV_DEG;
        fovDeg += 2
    )
        pose = framedPose(framed, { ...options, toward, ...look, fovDeg });
    return pose;
}

function corners(box: FieldBox): Vector3[] {
    const [cx, cy, cz] = box.center;
    const hx = box.width / 2;
    const hz = box.depth / 2;
    const points: Vector3[] = [];
    for (const x of [-hx, hx])
        for (const z of [-hz, hz])
            for (const y of [0, HEAD_HEIGHT])
                points.push(new Vector3(cx + x, cy + y, cz + z));
    return points;
}

/** The view over `options.toward` that frames `box` above the controls. */
export function framedPose(box: FieldBox, options: FrameOptions): ViewPose {
    const { fovDeg } = options;
    const points = corners(box);
    const flat = new Vector3(options.toward[0], 0, options.toward[2]);
    if (flat.lengthSq() < 1e-9) flat.set(0, 0, 1);
    flat.normalize();
    const elevation = (options.elevationDeg * Math.PI) / 180;
    const direction = flat
        .clone()
        .multiplyScalar(Math.cos(elevation))
        .setY(Math.sin(elevation));

    const camera = new PerspectiveCamera(fovDeg, options.aspect, 0.1, 5000);
    const { bottom, top } = band(options.bottomInset);
    const target = new Vector3(...box.center);
    const place = (distance: number, lift: Vector3) => {
        camera.position
            .copy(target)
            .addScaledVector(direction, distance)
            .add(lift);
        camera.lookAt(target.clone().add(lift));
        camera.updateMatrixWorld();
    };
    const extent = (distance: number, lift: Vector3) => {
        place(distance, lift);
        return project(points, camera);
    };
    const fits = (e: ReturnType<typeof extent>) =>
        e.maxX - e.minX <= 2 - 2 * MARGIN &&
        e.maxY - e.minY <= top - bottom - 2 * MARGIN;

    // Lift moves camera and target together along the camera's up, which
    // slides the picture without turning it: the box sits above the controls.
    const lift = new Vector3();
    let distance = 0;
    for (let pass = 0; pass < 3; pass++) {
        let near = 5;
        let far = 4000;
        for (let i = 0; i < 40; i++) {
            const mid = (near + far) / 2;
            if (fits(extent(mid, lift))) far = mid;
            else near = mid;
        }
        distance = far;
        const e = extent(distance, lift);
        const shift = (e.minY + e.maxY) / 2 - (top + bottom) / 2;
        const halfHeight = distance * Math.tan((fovDeg * Math.PI) / 360);
        const up = new Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
        lift.addScaledVector(up, shift * halfHeight);
    }
    place(distance, lift);
    const aim = target.clone().add(lift);
    return {
        position: camera.position.toArray() as Vector3Tuple,
        target: aim.toArray() as Vector3Tuple,
        fovDeg,
    };
}
