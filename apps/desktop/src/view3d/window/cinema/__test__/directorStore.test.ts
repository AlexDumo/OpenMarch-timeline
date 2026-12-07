import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PerspectiveCamera } from "three";
import type { CinemaContext } from "@openmarch/core";
import type { TimedCut } from "@/cameraLane/cameraLaneModel";
import { CAMERA_LANE_STORAGE_KEY } from "@/cameraLane/available";
import { useCameraStore } from "../../camera/cameraStore";
import { RigController } from "../../camera/rigController";
import {
    directorAvailable,
    isLaneCutting,
    laneCutAt,
    toggleDirector,
    useDirectorStore,
    whileLaneCuts,
    wideShotPose,
} from "../directorStore";

const ctx: CinemaContext = {
    footprint: { minX: -54.86, maxX: 54.86, minZ: -48.77, maxZ: 0 },
    stepMeters: 0.5715,
    aspect: 16 / 9,
    subjectPoints: () => [
        { x: -10, z: -15 },
        { x: 10, z: -25 },
    ],
};
const cuts = (): TimedCut[] => [
    { cutId: 1, startMs: 2000, cameraId: "pressBox" },
    { cutId: 2, startMs: 8000, cameraId: "endZone" },
    { cutId: 3, startMs: 16000, cameraId: "gone" },
];

beforeEach(() => {
    useDirectorStore.setState({ directing: false, cuts: [] });
    useCameraStore.setState({
        activeCameraId: null,
        pickMode: false,
        _request: null,
    });
});

afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    localStorage.clear();
});

describe("directorAvailable", () => {
    it("is on in a dev build", () => {
        vi.stubEnv("DEV", true);
        expect(directorAvailable()).toBe(true);
    });

    it("is off in a release build without the flag", () => {
        vi.stubEnv("DEV", false);
        expect(directorAvailable()).toBe(false);
    });

    it("is on in a release build with the flag set", () => {
        vi.stubEnv("DEV", false);
        localStorage.setItem(CAMERA_LANE_STORAGE_KEY, "1");
        expect(CAMERA_LANE_STORAGE_KEY).toBe("view3d.director");
        expect(directorAvailable()).toBe(true);
        localStorage.setItem(CAMERA_LANE_STORAGE_KEY, "0");
        expect(directorAvailable()).toBe(false);
    });

    it("is off when storage can't be read", () => {
        vi.stubEnv("DEV", false);
        vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
            throw new Error("blocked");
        });
        expect(directorAvailable()).toBe(false);
    });
});

describe("the director store", () => {
    it("doesn't turn on while the lane has no cuts", () => {
        useDirectorStore.getState().setDirecting(true);
        expect(useDirectorStore.getState().directing).toBe(false);
    });

    it("turns on and off, and keeps its cuts", () => {
        const lane = cuts();
        useDirectorStore.getState().setCuts(lane);
        useDirectorStore.getState().setDirecting(true);
        expect(useDirectorStore.getState().directing).toBe(true);
        useDirectorStore.getState().setDirecting(false);
        expect(useDirectorStore.getState().directing).toBe(false);
        expect(useDirectorStore.getState().cuts).toBe(lane);
    });

    it("turns off when the last cut goes", () => {
        useDirectorStore.getState().setCuts(cuts());
        useDirectorStore.getState().setDirecting(true);
        useDirectorStore.getState().setCuts([]);
        expect(useDirectorStore.getState().directing).toBe(false);
    });

    it("leaves no camera selected, and ends pick-a-seat, when it turns on", () => {
        useDirectorStore.getState().setCuts(cuts());
        useCameraStore.setState({ activeCameraId: "pressBox", pickMode: true });
        useDirectorStore.getState().setDirecting(true);
        expect(useCameraStore.getState().activeCameraId).toBeNull();
        expect(useCameraStore.getState().pickMode).toBe(false);
        expect(useDirectorStore.getState().directing).toBe(true);
    });

    it("turns off when the viewer chooses a camera", () => {
        useDirectorStore.getState().setCuts(cuts());
        useDirectorStore.getState().setDirecting(true);
        useCameraStore.getState().selectCamera("pressBox");
        expect(useDirectorStore.getState().directing).toBe(false);
        expect(useCameraStore.getState().activeCameraId).toBe("pressBox");
    });

    it("turns off when the view is saved as a camera", () => {
        useDirectorStore.getState().setCuts(cuts());
        useDirectorStore.getState().setDirecting(true);
        useCameraStore.getState().markActive("saved");
        expect(useDirectorStore.getState().directing).toBe(false);
    });

    it("stays on when the lane itself puts the view on a camera", () => {
        useDirectorStore.getState().setCuts(cuts());
        useDirectorStore.getState().setDirecting(true);
        whileLaneCuts(() => {
            expect(isLaneCutting()).toBe(true);
            useCameraStore.getState()._setActive("follow-cam");
        });
        expect(isLaneCutting()).toBe(false);
        expect(useDirectorStore.getState().directing).toBe(true);
    });

    it("toggles only where it is available", () => {
        useDirectorStore.getState().setCuts(cuts());
        vi.stubEnv("DEV", false);
        toggleDirector();
        expect(useDirectorStore.getState().directing).toBe(false);
        vi.stubEnv("DEV", true);
        toggleDirector();
        expect(useDirectorStore.getState().directing).toBe(true);
        toggleDirector();
        expect(useDirectorStore.getState().directing).toBe(false);
    });
});

describe("laneCutAt", () => {
    it("is null while the lane is off", () => {
        useDirectorStore.getState().setCuts(cuts());
        expect(laneCutAt(9000)).toBeNull();
    });

    it("is the last cut at or before the show time, whatever was asked before", () => {
        useDirectorStore.getState().setCuts(cuts());
        useDirectorStore.getState().setDirecting(true);
        const times = [0, 2000, 7999, 8000, 20000];
        const forward = times.map((ms) => laneCutAt(ms)?.cameraId);
        const backward = [...times]
            .reverse()
            .map((ms) => laneCutAt(ms)?.cameraId)
            .reverse();
        expect(forward).toEqual([
            "pressBox",
            "pressBox",
            "pressBox",
            "endZone",
            "gone",
        ]);
        expect(backward).toEqual(forward);
    });
});

describe("the viewer takes the camera back from the lane", () => {
    it("leaves the camera where the lane had it", () => {
        const camera = new PerspectiveCamera(45, 16 / 9, 0.1, 5000);
        const rig = new RigController(camera);
        useDirectorStore.getState().setCuts(cuts());
        useDirectorStore.getState().setDirecting(true);
        // A missing camera's wide shot, as the rig shows it
        const pose = wideShotPose(17000, ctx);
        rig.jumpTo(pose.position, pose.target, pose.fovDeg);
        const at = camera.position.toArray();

        // what any drag, scroll or key does first
        useDirectorStore.getState().setDirecting(false);
        expect(laneCutAt(17000)).toBeNull();
        rig.update(16);
        rig.update(32);
        camera.position.toArray().forEach((v, i) => {
            expect(v).toBeCloseTo(at[i], 6);
        });
        expect(camera.fov).toBeCloseTo(pose.fovDeg, 6);

        // and the viewer's own move starts from there
        expect(rig.orbit(4, 0)).toBe(true);
        rig.update(48);
        const moved = camera.position.distanceTo(
            new PerspectiveCamera().position.fromArray(at),
        );
        expect(moved).toBeGreaterThan(0);
        expect(moved).toBeLessThan(
            0.05 *
                Math.hypot(...pose.position.map((v, i) => v - pose.target[i])),
        );
    });
});
