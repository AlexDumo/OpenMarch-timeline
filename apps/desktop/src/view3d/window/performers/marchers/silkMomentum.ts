// cspell:words glsl
/**
 * The silks with momentum (trial; props-spec.md section 7, "Silk with
 * momentum"), for a `SilkSet` drawn that way: each silk's springs
 * (`silkSprings.ts`) replayed from where its pole was over the last 2 to 4
 * seconds, and laid out for the shader (`silkNet.ts`) in one small float
 * texture. Today's silks (`silkDrive.ts`) are drawn unless the development
 * switch (`silkSwitch.ts`) says otherwise.
 *
 * What a silk does at a count depends on the count alone: the past it reads
 * ({@link SilkHistory}) is the show's, at the moment asked for, not what was
 * last drawn.
 */
import * as THREE from "three";
import type { ChannelPlay, FeetPlay } from "@/view3d/render/channelState";
import type { Composer } from "@/view3d/render/composer";
import {
    SILK_NET,
    SILK_NET_LOW,
    SILK_SPRINGS,
    SilkSprings,
    type SilkCloth,
    type SilkReplay,
} from "@/view3d/core/instruments/silkSprings";
import {
    silkNetTexels,
    writeSilkNet,
    type SilkNetMore,
} from "@/view3d/core/instruments/silkNet";
import { silkFrameAt, type SilkBind } from "./silkPole";
import type { MarcherQuality } from "./marcherBodies";

/** Silks to a row of the texture: at 23 texels each, within the 2048 that WebGL2 guarantees. */
export const SILK_NETS_PER_ROW = 80;

/** The net a quality's silks are worked out on. */
export const silkNetFor = (quality: MarcherQuality) =>
    quality === "low" ? SILK_NET_LOW : SILK_NET;

/** The show's past, for the silks with momentum: everything at any moment, whatever is drawn now. */
export interface SilkHistory {
    /** The count clock at show time `seconds`; the first or last count outside the show. */
    countAt(seconds: number): number;
    /** Slot `slot`'s heading (radians) and ground velocity in the world (x, z, m/s) at count clock `count`, into `out`. */
    motionAt(slot: number, count: number, out: Float64Array): void;
    /** What its Feet play then; undefined for what they play now. */
    feetAt?(slot: number, count: number): FeetPlay | undefined;
    /** What its Horn/Equipment channel plays then, its piece now held all along: null for nothing of its own, undefined for what it plays now. */
    hornAt?(slot: number, count: number): ChannelPlay | null | undefined;
    /** Changes when the slot's past is another one: a piece picked up, a podium stepped onto. */
    key?(slot: number): number;
}

/** What a silk is, as `SilkSet` has it. */
export interface SilkOf {
    slot: number;
    /** The bare pole below it, m. */
    bare: number;
    /** `aSilk`: (fly, header, mirror, bone index); and its frame. */
    values: SilkBind & { aSilk: ArrayLike<number> };
}

interface Kept {
    replay: SilkReplay;
    cloth: SilkCloth;
    key: number;
}

export class SilkMomentum {
    readonly springs: SilkSprings;
    /** The silks as the shader reads them (`writeSilkNet`). */
    readonly data: Float32Array;
    readonly texture: THREE.DataTexture;
    readonly floats: number;
    private readonly kept: Kept[];
    private readonly ends: Float64Array;
    private history: SilkHistory | null = null;
    private readonly bone = new Float32Array(16);
    private readonly frame = new Float32Array(16);
    /** The silk's frame at the moment solved for. */
    private readonly now = new Float32Array(16);
    private readonly motion = new Float64Array(3);
    private readonly more: SilkNetMore & {
        body: number[];
        side: number[];
        down: number[];
    } = {
        body: [0, 0, 0, 0],
        side: [1, 0, 0],
        down: [0, -1, 0],
        air: 0,
        wavePhase: 0,
    };

    constructor(
        silks: readonly SilkOf[],
        quality: MarcherQuality,
        /** How tall a performer stands in their own space, m: what the silks go around. */
        body: number,
    ) {
        const net = silkNetFor(quality);
        this.springs = new SilkSprings(net);
        const texels = silkNetTexels(net);
        this.floats = texels * 4;
        const rows = Math.max(1, Math.ceil(silks.length / SILK_NETS_PER_ROW));
        this.data = new Float32Array(SILK_NETS_PER_ROW * rows * this.floats);
        this.texture = new THREE.DataTexture(
            this.data,
            SILK_NETS_PER_ROW * texels,
            rows,
            THREE.RGBAFormat,
            THREE.FloatType,
        );
        this.ends = new Float64Array(this.springs.nodes * 3);
        this.kept = silks.map(({ bare, values: { aSilk } }) => ({
            replay: this.springs.replay(),
            cloth: {
                fly: aSilk[0],
                header: aSilk[1],
                bare,
                body,
            },
            key: NaN,
        }));
    }

    /** Takes the show's past from `history`: another one forgets every silk's. Without one the poles have always been where they are. */
    begin(history: SilkHistory | null): void {
        if (history === this.history && history) return;
        this.history = history;
        for (const k of this.kept) SilkSprings.forget(k.replay);
    }

    /**
     * Writes silk `i`, `silk`, as it is at show time `seconds` and count
     * clock `count`. `seed` (`silkSeed`) is its own, so a band's silks don't all start
     * their replays in one frame; `heading` and `scale` are its slot's now.
     */
    write(
        i: number,
        silk: SilkOf,
        seconds: number,
        count: number,
        seed: number,
        wavePhase: number,
        bones: Pick<Composer, "boneInto">,
        heading: number,
        scale: number,
    ): void {
        const { slot, values } = silk;
        const { history, motion, frame, now, more } = this;
        const k = this.kept[i];
        const key = history?.key?.(slot) ?? 0;
        if (key !== k.key) {
            SilkSprings.forget(k.replay);
            k.key = key;
        }
        const read = (t: number, out: Float64Array, o: number) => {
            const here = t === seconds;
            const c = here ? count : (history?.countAt(t) ?? count);
            bones.boneInto(
                slot,
                c,
                values.aSilk[3],
                this.bone,
                history?.hornAt?.(slot, c),
                history?.feetAt?.(slot, c),
            );
            silkFrameAt(this.bone, values, frame);
            if (here) now.set(frame);
            motion[0] = heading;
            motion[1] = motion[2] = 0;
            history?.motionAt(slot, c, motion);
            for (let a = 0; a < 3; a++) {
                out[o + a] = frame[12 + a];
                out[o + 3 + a] = frame[4 + a];
                out[o + 6 + a] = frame[a];
            }
            out[o + 9] = Math.cos(motion[0]);
            out[o + 10] = Math.sin(motion[0]);
            out[o + 11] = motion[1] / scale;
            out[o + 12] = motion[2] / scale;
        };
        this.springs.solve(
            k.cloth,
            seconds,
            (seed / (2 * Math.PI)) * SILK_SPRINGS.stay,
            read,
            k.replay,
            this.ends,
        );
        this.toSilk(k.cloth.body);
        more.air = this.springs.air;
        more.wavePhase = wavePhase;
        writeSilkNet(
            this.data,
            i * this.floats,
            this.springs.net,
            this.ends,
            more,
        );
    }

    /** Takes the springs' ends, and the performer's body, from the performer's space into the silk's frame as it is now. */
    private toSilk(body: number): void {
        const { now: m, ends, more } = this;
        // the inverse of the frame's linear part
        const a = m[0],
            b = m[4],
            c = m[8];
        const d = m[1],
            e = m[5],
            f = m[9];
        const g = m[2],
            h = m[6],
            i = m[10];
        const A = e * i - f * h;
        const B = f * g - d * i;
        const C = d * h - e * g;
        const det = a * A + b * B + c * C || 1;
        const inv = [
            A / det,
            (c * h - b * i) / det,
            (b * f - c * e) / det,
            B / det,
            (a * i - c * g) / det,
            (c * d - a * f) / det,
            C / det,
            (b * g - a * h) / det,
            (a * e - b * d) / det,
        ];
        for (let o = 0; o < ends.length; o += 3) {
            const x = ends[o] - m[12];
            const y = ends[o + 1] - m[13];
            const z = ends[o + 2] - m[14];
            for (let r = 0; r < 3; r++)
                ends[o + r] =
                    inv[r * 3] * x + inv[r * 3 + 1] * y + inv[r * 3 + 2] * z;
        }
        for (let r = 0; r < 3; r++) {
            more.body[r] =
                -inv[r * 3] * m[12] -
                inv[r * 3 + 1] * m[13] -
                inv[r * 3 + 2] * m[14];
            more.side[r] = inv[r * 3];
            more.down[r] = -inv[r * 3 + 1];
        }
        more.body[3] = body;
        for (const v of [more.side, more.down]) {
            const l = Math.hypot(v[0], v[1], v[2]) || 1;
            for (let r = 0; r < 3; r++) v[r] /= l;
        }
    }

    /** Call once a frame's silks are written. */
    end(): void {
        this.texture.needsUpdate = true;
    }

    dispose(): void {
        this.texture.dispose();
    }
}
