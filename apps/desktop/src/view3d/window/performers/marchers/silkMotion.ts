/**
 * Each silk carrier's ground velocity, turn rate and distance covered at a
 * count, and the tempo there, for the silks (`silkSet.ts`). Read from the drill the plans
 * were made from and from the plans' headings, at the plan clock the bodies
 * run on (`STEP_AHEAD`), so a silk lifts as its performer steps off. A
 * function of the count alone: no state carries between frames.
 */
import {
    groundDistanceAt,
    groundSpeedAt,
    groundTrack,
    groundVelocityAt,
    turnRateAt,
    type GroundTrack,
} from "@/view3d/core/marchers/groundMotion";
import {
    countAt,
    countBefore,
    msAtCount,
    type CountClock,
    secondsPerCount,
} from "@/view3d/core/marchers/countClock";
import {
    SILK_READ_SECONDS,
    silkTravel,
    silkTravelAt,
    silkTravelCounts,
} from "@/view3d/core/instruments/silkDrive";
import { headingAt, type MarcherPlan } from "@/view3d/core/marchers/planner";
import type { SilkMotionFrame } from "./silkSet";
import type { SilkHistory } from "./silkMomentum";
import {
    STEP_AHEAD,
    type MarcherMotion,
    type ShowPlans,
} from "./marcherMotion";

export class SilkMotion {
    readonly frame: SilkMotionFrame;
    private readonly past: number[] = SILK_READ_SECONDS.map(() => 0);
    private readonly tracks: (GroundTrack | null)[];
    private readonly secondsPerCount: (k: number) => number;
    /** Per slot: how far it travels, count by count (`silkTravelCounts`). */
    private readonly travels: (Float64Array | null)[];

    constructor(
        private readonly plans: ShowPlans,
        private readonly clock: CountClock,
        /** The slots that carry a silk. */
        private readonly slots: readonly number[],
        /** What a slot's Horn/Equipment channel played at a count (`SilkMotionFrame.hornAt`). */
        hornAt?: SilkMotionFrame["hornAt"],
        /** What a slot's Horn/Equipment channel plays over the show: a silk keeps one way to come around through each of its moves. */
        movesOf: (
            slot: number,
        ) => readonly { from: number; to: number }[] = () => [],
        /** What the slots' channels play at any count, for silks with momentum. */
        motion?: Pick<
            MarcherMotion,
            "feetPlayAt" | "heldPlayAt" | "pastKey"
        > | null,
    ) {
        const n = plans.plans.length;
        this.secondsPerCount = (k) => secondsPerCount(clock, k);
        this.tracks = new Array<GroundTrack | null>(n).fill(null);
        for (const slot of slots) {
            const positions = plans.inputs.positions[slot];
            if (positions)
                this.tracks[slot] = groundTrack(
                    positions,
                    this.secondsPerCount,
                );
        }
        this.travels = new Array<Float64Array | null>(n).fill(null);
        for (const slot of slots) {
            const track = this.tracks[slot];
            if (!track) continue;
            const plan: MarcherPlan | null = plans.plans[slot];
            const speeds = (c: number) =>
                silkTravel(
                    groundSpeedAt(track, c + STEP_AHEAD),
                    plan ? this.turnAt(plan, c + STEP_AHEAD) : 0,
                );
            this.travels[slot] = silkTravelCounts(
                Array.from(track.speed, (_, k) =>
                    Math.max(
                        ...[0, 0.25, 0.5, 0.75, 1].map((e) => speeds(k + e)),
                    ),
                ),
                movesOf(slot),
            );
        }
        this.frame = {
            seconds: 0,
            past: this.past,
            velocity: new Float32Array(n * 2),
            hornAt,
            history: this.historyOf(motion ?? null),
            travel: new Float32Array(n),
            turn: new Float32Array(n),
            distance: new Float64Array(n),
        };
    }

    /** The show's past for silks with momentum: how each performer stood, faced and traveled at any count, as it plays. */
    private historyOf(
        motion: Pick<
            MarcherMotion,
            "feetPlayAt" | "heldPlayAt" | "pastKey"
        > | null,
    ): SilkHistory {
        const { clock, tracks } = this;
        const v: [number, number] = [0, 0];
        return {
            countAt: (seconds) => countAt(clock, seconds * 1000),
            motionAt: (slot, count, out) => {
                const c = count + STEP_AHEAD;
                const plan: MarcherPlan | null = this.plans.plans[slot];
                const track = tracks[slot];
                if (plan) out[0] = headingAt(plan, c);
                if (track) groundVelocityAt(track, c, v);
                else v[0] = v[1] = 0;
                out[1] = v[0];
                out[2] = v[1];
            },
            ...(motion && {
                hornAt: (slot, count) => motion.heldPlayAt(slot, count),
                feetAt: (slot, count) => motion.feetPlayAt(slot, count),
                key: (slot) => motion.pastKey(slot),
            }),
        };
    }

    /** The turn rate of `plan` at plan count `c`, rad/s. */
    private turnAt(plan: MarcherPlan, c: number): number {
        return turnRateAt((t) => headingAt(plan, t), c, this.secondsPerCount);
    }

    /**
     * The silks' motion at show count clock `count`. `still` is for a
     * performer standing in the closed position: no travel or turn, so the
     * silk hangs as it does at a halt.
     */
    update(count: number, still = false): SilkMotionFrame {
        const f = this.frame;
        f.seconds = msAtCount(this.clock, count) / 1000;
        // through the tempo map: the same time back on either side of a tempo change
        for (let j = 0; j < this.past.length; j++)
            this.past[j] = countBefore(this.clock, count, SILK_READ_SECONDS[j]);
        const c = count + STEP_AHEAD;
        const v: [number, number] = [0, 0];
        for (const slot of this.slots) {
            const track = this.tracks[slot];
            const plan: MarcherPlan | null = this.plans.plans[slot];
            if (track && !still) groundVelocityAt(track, c, v);
            else v[0] = v[1] = 0;
            f.velocity[slot * 2] = v[0];
            f.velocity[slot * 2 + 1] = v[1];
            f.distance[slot] = track ? groundDistanceAt(track, c) : 0;
            f.turn[slot] = plan && !still ? this.turnAt(plan, c) : 0;
            const travel = this.travels[slot];
            f.travel![slot] =
                travel && !still ? silkTravelAt(travel, count) : 0;
        }
        return f;
    }
}
