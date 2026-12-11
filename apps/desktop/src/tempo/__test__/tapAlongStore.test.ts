import { beforeEach, describe, expect, it } from "vitest";
import { useTapAlong } from "../tapAlongStore";

const take = () => useTapAlong.getState();

describe("tap along's take", () => {
    beforeEach(() => take().disarm());

    it("arms, and pressing Play as a count is the first tap", () => {
        take().arm();
        expect(take().phase).toBe("armed");
        take().begin(4, false);
        expect(take().phase).toBe("tapping");
        expect(take().taps).toEqual([4]);
        expect(take().holdTaps.size).toBe(0);
    });

    it("holds the count Play starts on until the first tap", () => {
        take().arm();
        take().begin(4, false, true);
        take().tap(7);
        expect([...take().holdTaps]).toEqual([0]);
        expect(take().taps).toEqual([4, 7]);
    });

    it("says why a press didn't count", () => {
        take().begin(4, false);
        take().tap(4.03);
        expect(take().taps).toEqual([4]);
        expect(take().ignored).toBe(1);
        expect(take().ignoredWhy).toBe("tooClose");
    });

    it("starts over when the playhead goes back, not on a small wobble", () => {
        take().begin(4, false);
        take().tap(4.5);
        take().tap(4.48);
        expect(take().taps).toEqual([4, 4.5]);
        take().tap(2);
        expect(take().taps).toEqual([2]);
    });

    it("takes Play's hold as a count: Play and two taps make a take, at the show start too", () => {
        take().arm();
        take().begin(0, true, true, true);
        take().tap(3);
        take().tap(3.5);
        take().stop();
        expect(take().phase).toBe("review");
    });

    it("takes Play's hold mid-show as a count: Play and two taps make a take", () => {
        take().arm();
        take().begin(8, false, true, true);
        take().tap(10);
        take().tap(10.5);
        take().stop();
        expect(take().phase).toBe("review");
    });

    it("stays armed after a take too short to review, and after Discard", () => {
        take().arm();
        take().begin(4, false);
        take().stop();
        expect(take().phase).toBe("armed");
        take().begin(4, false);
        take().tap(4.5);
        take().tap(5);
        take().stop();
        expect(take().phase).toBe("review");
        take().discard();
        expect(take().phase).toBe("armed");
        expect(take().taps).toEqual([]);
    });
});
