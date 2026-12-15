/** Where a silk's frame is, from its bone: shared by today's silks (`silkSet.ts`) and the ones with momentum (`silkMomentum.ts`). */

/** A silk's frame in its bone's bind pose: the rows of a 3 × 4 affine. */
export interface SilkBind {
    aFrame0: ArrayLike<number>;
    aFrame1: ArrayLike<number>;
    aFrame2: ArrayLike<number>;
}

/**
 * The silk frame in its performer's space: `bone` (the bone's composed
 * matrix, column-major) times the silk's bind frame, into `out`.
 */
export function silkFrameAt(
    bone: Float32Array,
    { aFrame0, aFrame1, aFrame2 }: SilkBind,
    out: Float32Array,
): void {
    for (let c = 0; c < 4; c++)
        for (let r = 0; r < 4; r++)
            out[c * 4 + r] =
                bone[r] * aFrame0[c] +
                bone[4 + r] * aFrame1[c] +
                bone[8 + r] * aFrame2[c] +
                (c === 3 ? bone[12 + r] : 0);
}
