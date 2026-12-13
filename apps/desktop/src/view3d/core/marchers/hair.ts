/**
 * Short hair for performers who wear no hat (owner, 2026-12-13): the om-pose heads are bare under
 * the shako, so the front ensemble and the guard would otherwise show a smooth scalp. One simple,
 * gender-neutral crop for everyone: a close shell over the crown, the hairline above the brow at
 * the front, over the ears at the sides and at the nape behind. Every body type shares one head,
 * so one shell fits all. Built in the body's frame at bind (class 1.00) to ride the head bone.
 * The color is drawn per performer (`hairColor`), not stored. Pure: no three.js.
 */
import { PART_BLACK, type Piece, type Vec3 } from "../instruments/mesh";
import { SKIN_TONES, hash32, type UniformLook } from "./looks";

/**
 * The shell: an ellipsoid about 1 cm clear of the head (om-pose head, class 1.00: crown 1.80 m,
 * sides ±0.094, front 0.085 at the brow, back −0.084), centred over the skull.
 */
const CENTER: Vec3 = [0, 1.7, -0.004];
const RADII: Vec3 = [0.106, 0.112, 0.1];
/** Where the hair stops (m): above the brow, over the ears, at the nape. */
const HAIRLINE = { front: 1.735, side: 1.668, back: 1.648 };

/** The hairline's height at azimuth `a` (radians, 0 the face, π the back of the head). */
export function hairlineAt(a: number): number {
    const f = Math.cos(a);
    return f > 0
        ? HAIRLINE.side + (HAIRLINE.front - HAIRLINE.side) * f * f
        : HAIRLINE.side + (HAIRLINE.back - HAIRLINE.side) * f * f;
}

/**
 * The hair as one flat-shaded piece on the head bone. `segments` around, `rings` from the crown
 * down to the hairline.
 */
export function hairPiece(segments = 20, rings = 6): Piece {
    const p: Piece = {
        part: PART_BLACK,
        positions: [],
        normals: [],
        indices: [],
        bone: "head",
    };
    const [cx, cy, cz] = CENTER;
    const [rx, ry, rz] = RADII;
    // the point at azimuth a (0 toward +Z, the face; π/2 toward +X), polar angle t from the crown
    const point = (a: number, t: number): Vec3 => [
        cx + rx * Math.sin(t) * Math.sin(a),
        cy + ry * Math.cos(t),
        cz + rz * Math.sin(t) * Math.cos(a),
    ];
    const grid: Vec3[][] = [];
    for (let k = 0; k < segments; k++) {
        const a = (k / segments) * Math.PI * 2;
        const edge = Math.acos(
            Math.max(-1, Math.min(1, (hairlineAt(a) - cy) / ry)),
        );
        const column: Vec3[] = [];
        for (let i = 0; i <= rings; i++)
            column.push(point(a, (i / rings) * edge));
        grid.push(column);
    }
    const tri = (a: Vec3, b: Vec3, c: Vec3) => {
        const u: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const v: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        let n: Vec3 = [
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0],
        ];
        const l = Math.hypot(...n);
        if (l < 1e-12) return;
        n = [n[0] / l, n[1] / l, n[2] / l];
        // outward, away from the skull's centre
        const m: Vec3 = [
            (a[0] + b[0] + c[0]) / 3 - cx,
            (a[1] + b[1] + c[1]) / 3 - cy,
            (a[2] + b[2] + c[2]) / 3 - cz,
        ];
        const out = n[0] * m[0] + n[1] * m[1] + n[2] * m[2] >= 0;
        const first = p.positions.length / 3;
        for (const q of out ? [a, b, c] : [a, c, b]) {
            p.positions.push(...q);
            p.normals.push(...(out ? n : ([-n[0], -n[1], -n[2]] as Vec3)));
        }
        p.indices.push(first, first + 1, first + 2);
    };
    for (let k = 0; k < segments; k++) {
        const c0 = grid[k];
        const c1 = grid[(k + 1) % segments];
        for (let i = 0; i < rings; i++) {
            if (i > 0) tri(c0[i], c1[i], c0[i + 1]);
            tri(c1[i], c1[i + 1], c0[i + 1]);
        }
    }
    return p;
}

/** Whether a look shows bare hair: no shako, and no sousaphone beret over it. */
export function wearsHair(look: UniformLook): boolean {
    return !look.options.hat && look.options.carry?.model !== "sousaphone";
}

/** Hair colors (sRGB), dark to light: black, browns, a dark blond and an auburn. */
export const HAIR_COLORS = [
    0x16110e, 0x241a14, 0x3a281d, 0x5a3d27, 0x86663d, 0x6a3320,
] as const;

/**
 * A performer's hair color, from their skin tone and `seed` (anything stable per performer):
 * darker skin tones draw from black and the dark browns; lighter ones from every color, the
 * dark ones most often.
 */
export function hairColor(skinTone: number, seed: number): number {
    const tone = SKIN_TONES.indexOf(skinTone as (typeof SKIN_TONES)[number]);
    const h = hash32(seed ^ Math.imul(skinTone, 0x9e3779b1));
    if (tone >= 3) return HAIR_COLORS[h % 3];
    // lighter: half the dark ones, then the rest
    return (h & 1) === 0
        ? HAIR_COLORS[(h >>> 1) % 3]
        : HAIR_COLORS[(h >>> 1) % HAIR_COLORS.length];
}
