import { afterEach, describe, expect, it } from "vitest";
import { VIEW3D_SELECTION_CHANNEL } from "@/view3d/sync/protocol";
import { host, pageAtMs, type HostPage } from "../../host";

const PAGES: HostPage[] = [
    { id: 1, order: 1, endMs: 0 },
    { id: 2, order: 2, endMs: 4000 },
    { id: 3, order: 3, endMs: 10000 },
];

describe("pageAtMs", () => {
    it("is the page whose move covers the time, a set at its end", () => {
        expect(pageAtMs(PAGES, 0).id).toBe(1);
        expect(pageAtMs(PAGES, 1).id).toBe(2);
        expect(pageAtMs(PAGES, 4000).id).toBe(2);
        expect(pageAtMs(PAGES, 4001).id).toBe(3);
        expect(pageAtMs(PAGES, 99999).id).toBe(3);
    });
});

describe("the embed's playback", () => {
    afterEach(() => host.pause());

    const selected = () => {
        let id: number | null = null;
        const stop = host.api.on(VIEW3D_SELECTION_CHANNEL, (payload) => {
            id = (payload as { selectedPageId: number | null }).selectedPageId;
        });
        host.api.hello();
        stop();
        return id;
    };

    it("holds the show at a scrubbed time, on the page moving there", () => {
        host.setPages(PAGES);
        expect(host.endMs).toBe(10000);
        host.seek(6000);
        expect(host.playing).toBe(false);
        expect(host.showMs()).toBe(6000);
        expect(selected()).toBe(3);
        host.seek(-5);
        expect(host.showMs()).toBe(0);
        host.seek(20000);
        expect(host.showMs()).toBe(10000);
    });

    it("plays on from the held time and pauses where it is", () => {
        host.setPages(PAGES);
        host.seek(2000);
        host.togglePlaying();
        expect(host.playing).toBe(true);
        host.togglePlaying();
        expect(host.playing).toBe(false);
        // Paused about where it was, not snapped to a page's end
        expect(host.showMs()).toBeGreaterThanOrEqual(1900);
        expect(host.showMs()).toBeLessThan(2500);
    });

    it("plays from the start once the show has ended", () => {
        host.setPages(PAGES);
        host.seek(10000);
        host.togglePlaying();
        expect(host.playing).toBe(true);
        expect(host.showMs()).toBeLessThan(500);
    });

    it("never loads music when it is off", () => {
        host.musicEnabled = false;
        expect(host.hasAudio).toBe(false);
    });
});
