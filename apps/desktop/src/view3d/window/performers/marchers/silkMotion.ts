/**
 * Each silk carrier's ground velocity, turn rate and distance covered at a
 * count, and the tempo there, for the silks (`silkSet.ts`). Read from the drill the plans
 * were made from and from the plans' headings, at the plan clock the bodies
 * run on (`STEP_AHEAD`), so a silk lifts as its performer steps off. A
 * function of the count alone: no state carries between frames.
 */
import {
    groundDistanceAt,
    groundTrack,
    groundVelocityAt,
    turnRateAt,
    type GroundTrack,
} from "@/view3d/core/marchers/groundMotion";
import {
    countBefore,
    msAtCount,
    type CountClock,
    secondsPerCount,
} from "@/view3d/core/marchers/countClock";
import { SILK_PHYSICS } from "@/view3d/core/instruments/silkWave";
import { headingAt, type MarcherPlan } from "@/view3d/core/marchers/planner";
import type { SilkMotionFrame } from "./silkSet";
import { STEP_AHEAD, type ShowPlans } from "./marcherMotion";

export class SilkMotion {
    readonly frame: SilkMotionFrame;
    private readonly past: [number, number] = [0, 0];
    private readonly tracks: (GroundTrack | null)[];
    private readonly secondsPerCount: (k: number) => number;

    constructor(
        private readonly plans: ShowPlans,
        private readonly clock: CountClock,
        /** The slots that carry a silk. */
        private readonly slots: readonly number[],
        /** What a slot's Horn/Equipment channel played at a count (`SilkMotionFrame.hornAt`). */
        hornAt?: SilkMotionFrame["hornAt"],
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
        this.frame = {
            seconds: 0,
            past: this.past,
            velocity: new Float32Array(n * 2),
            hornAt,
            turn: new Float32Array(n),
            distance: new Float64Array(n),
        };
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
        this.past[0] = countBefore(this.clock, count, SILK_PHYSICS.hoistWindow);
        this.past[1] = countBefore(this.clock, count, SILK_PHYSICS.flyWindow);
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
            f.turn[slot] =
                plan && !still
                    ? turnRateAt(
                          (t) => headingAt(plan, t),
                          c,
                          this.secondsPerCount,
                      )
                    : 0;
        }
        return f;
    }
}
