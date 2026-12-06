/**
 * TEMPORARY (see ../host.ts). The embed's first view, framing the field in
 * whatever shape the frame has, above the controls (`openingPose`):
 *
 * - From the venue's default seat (the press box), aimed lower than the 3D
 *   View aims it, so the field fills the picture rather than the sky, and
 *   widened as far as `MAX_SEAT_FOV_DEG` when the frame is narrow.
 * - Where that can't hold the field (a phone held upright), from high over
 *   the same side, looking down at the middle of the field
 *   (`framedPose`).
 */
import { PerspectiveCamera, Vector3, type Vector3Tuple } from "three";
import type { ViewPose } from "@/view3d/core/cameraList";

export interface FieldBox {
    /** The field's center on the ground (the kit's focus). */
    center: Vector3Tuple;
    /** Side to side (x) and front to back (z), in meters. */
    width: number;
    depth: number;
}

export interface FrameOptions {
    /** Width over height of the picture. */
    aspect: number;
    /** Share of the picture's height the controls cover at the bottom (0 to 1). */
    bottomInset: number;
    /** The horizontal direction from the field to the viewer, e.g. toward the press box. */
    toward: Vector3Tuple;
    fovDeg?: number;
}

const FOV_DEG = 45;
/** The widest the seat view goes before the high view takes over. */
export const MAX_SEAT_FOV_DEG = 62;
/** Performers' height, so heads near the edges stay in frame. */
const HEAD_HEIGHT = 2;
/** Free space kept at the picture's edges, in NDC (1 = half the picture). */
const MARGIN = 0.04;

/**
 * Upright frames can't fit a field's width at a useful size, so they fit
 * this share of it (the middle, about the 20s) and look down more steeply,
 * so the tall picture fills with field rather than sky.
 */
function framing(aspect: number) {
    if (aspect >= 0.8) return { widthShare: 1, elevationDeg: 40 };
    return { widthShare: 0.62, elevationDeg: 58 };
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

/** The NDC band the field may use: above the controls. */
function band(bottomInset: number) {
    return {
        bottom: -1 + 2 * Math.min(Math.max(bottomInset, 0), 0.6),
        top: 1,
    };
}

/**
 * The view from `seat`, aimed so the whole field sits in the middle of the
 * space above the controls, at the narrowest field of view (45° or more)
 * that holds it. Null when even `MAX_SEAT_FOV_DEG` doesn't.
 */
export function seatPose(
    box: FieldBox,
    seat: Vector3Tuple,
    options: Omit<FrameOptions, "toward" | "fovDeg">,
): ViewPose | null {
    const points = corners(box, 1);
    const { bottom, top } = band(options.bottomInset);
    const camera = new PerspectiveCamera(FOV_DEG, options.aspect, 0.1, 5000);
    camera.position.set(...seat);
    const aimAt = (lift: number) => {
        camera.lookAt(box.center[0], box.center[1] + lift, box.center[2]);
        camera.updateMatrixWorld();
        return project(points, camera);
    };
    for (let fov = FOV_DEG; fov <= MAX_SEAT_FOV_DEG; fov += 1) {
        camera.fov = fov;
        camera.updateProjectionMatrix();
        // Raising the aim lowers the field in the picture: find the aim that
        // centers it in the band.
        let low = -200;
        let high = 200;
        for (let i = 0; i < 40; i++) {
            const lift = (low + high) / 2;
            const e = aimAt(lift);
            if ((e.minY + e.maxY) / 2 > (top + bottom) / 2) low = lift;
            else high = lift;
        }
        const lift = (low + high) / 2;
        const e = aimAt(lift);
        if (
            e.maxX - e.minX <= 2 - 2 * MARGIN &&
            e.maxY - e.minY <= top - bottom - 2 * MARGIN
        )
            return {
                position: [...seat],
                target: [box.center[0], box.center[1] + lift, box.center[2]],
                fovDeg: fov,
            };
    }
    return null;
}

/** The seat's view when it holds the field, else the high view. */
export function openingPose(
    box: FieldBox,
    seat: Vector3Tuple | null,
    options: Omit<FrameOptions, "toward">,
): ViewPose {
    const fromSeat = seat ? seatPose(box, seat, options) : null;
    if (fromSeat) return fromSeat;
    const toward: Vector3Tuple = seat
        ? [seat[0] - box.center[0], 0, seat[2] - box.center[2]]
        : [0, 0, 1];
    return framedPose(box, { ...options, toward });
}

function corners(box: FieldBox, widthShare: number): Vector3[] {
    const [cx, cy, cz] = box.center;
    const hx = (box.width * widthShare) / 2;
    const hz = box.depth / 2;
    const points: Vector3[] = [];
    for (const x of [-hx, hx])
        for (const z of [-hz, hz])
            for (const y of [0, HEAD_HEIGHT])
                points.push(new Vector3(cx + x, cy + y, cz + z));
    return points;
}

/** The high view over `options.toward` that frames `box` (or its middle, upright). */
export function framedPose(box: FieldBox, options: FrameOptions): ViewPose {
    const fovDeg = options.fovDeg ?? FOV_DEG;
    const { widthShare, elevationDeg } = framing(options.aspect);
    const points = corners(box, widthShare);
    const flat = new Vector3(options.toward[0], 0, options.toward[2]);
    if (flat.lengthSq() < 1e-9) flat.set(0, 0, 1);
    flat.normalize();
    const elevation = (elevationDeg * Math.PI) / 180;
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
    // slides the picture without turning it: the field sits above the controls.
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
