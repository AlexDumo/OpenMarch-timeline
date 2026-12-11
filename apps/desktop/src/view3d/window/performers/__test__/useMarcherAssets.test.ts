import { describe, expect, it, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import * as THREE from "three";
import type { Manifest } from "@/view3d/render/step-blend.js";
import type { BodyType } from "@/view3d/core/marchers/looks";
import type { LoadedBody } from "../marchers/marcherAssets";

import { useMarcherAssets } from "../marchers/useMarcherBodies";

const mockManifest: Manifest = {
    clips: [
        {
            name: "8to5",
            base: "8to5",
            height: 1,
            step_m: 0.5715,
            loop: true,
            root_x: [0, 0],
            root_z: [0, 0.5715],
        },
    ],
};

const mockTurnsManifest: Manifest = {
    clips: [
        {
            name: "place2_6to5__slideL6to5",
            base: "place2_6to5__slideL6to5",
            height: 1,
            step_m: 0,
            loop: false,
            root_x: [0, 0],
            root_z: [0, 0.5],
        },
    ],
};

const loadBodies = vi.fn<() => Promise<Map<BodyType, LoadedBody>>>();
const loadManifest = vi.fn<() => Promise<Manifest>>();
const loadClassClips = vi.fn<() => Promise<THREE.AnimationClip[]>>();
const loadCrabManifest = vi.fn<() => Promise<Manifest>>();
const loadCrabClips = vi.fn<() => Promise<THREE.AnimationClip[]>>();
const loadTurnsManifest = vi.fn<() => Promise<Manifest>>();
const loadTurnClips = vi.fn<() => Promise<THREE.AnimationClip[]>>();

vi.mock("../marchers/marcherAssets", async (importOriginal) => {
    const actual =
        await importOriginal<typeof import("../marchers/marcherAssets")>();
    return {
        ...actual,
        loadBodies: (...args: Parameters<typeof actual.loadBodies>) =>
            loadBodies(...args),
        loadManifest: (...args: Parameters<typeof actual.loadManifest>) =>
            loadManifest(...args),
        loadClassClips: (...args: Parameters<typeof actual.loadClassClips>) =>
            loadClassClips(...args),
        loadCrabManifest: (
            ...args: Parameters<typeof actual.loadCrabManifest>
        ) => loadCrabManifest(...args),
        loadCrabClips: (...args: Parameters<typeof actual.loadCrabClips>) =>
            loadCrabClips(...args),
        loadTurnsManifest: (
            ...args: Parameters<typeof actual.loadTurnsManifest>
        ) => loadTurnsManifest(...args),
        loadTurnClips: (...args: Parameters<typeof actual.loadTurnClips>) =>
            loadTurnClips(...args),
    };
});

describe("useMarcherAssets lazy turns pack loading", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        const scene = new THREE.Group();
        const mesh = new THREE.SkinnedMesh();
        loadBodies.mockResolvedValue(
            new Map<BodyType, LoadedBody>([
                ["neutral-average", { scene, mesh }],
            ]),
        );
        loadManifest.mockResolvedValue(mockManifest);
        loadClassClips.mockResolvedValue([
            new THREE.AnimationClip("8to5", 1, []),
        ]);
        loadCrabManifest.mockResolvedValue({ clips: [] });
        loadCrabClips.mockResolvedValue([]);
        loadTurnsManifest.mockResolvedValue(mockTurnsManifest);
        loadTurnClips.mockResolvedValue([
            new THREE.AnimationClip("place2_6to5__slideL6to5", 0.5, []),
        ]);
    });

    it("does not fetch the turns pack when turns is false", async () => {
        const { result } = renderHook(() =>
            useMarcherAssets([1], false, false),
        );
        await waitFor(() => expect(result.current).not.toBeNull());
        expect(result.current?.hasTurns).toBe(false);
        expect(loadTurnsManifest).not.toHaveBeenCalled();
        expect(loadTurnClips).not.toHaveBeenCalled();
    });

    it("fetches the turns pack lazily when turns flips true without flashing null", async () => {
        let resolveTurns!: (m: Manifest) => void;
        loadTurnsManifest.mockReturnValue(
            new Promise<Manifest>((resolve) => {
                resolveTurns = resolve;
            }),
        );

        const { result, rerender } = renderHook(
            ({ turns }: { turns: boolean }) =>
                useMarcherAssets([1], false, turns),
            { initialProps: { turns: false } },
        );
        await waitFor(() => expect(result.current).not.toBeNull());
        const initial = result.current!;
        expect(initial.hasTurns).toBe(false);
        expect(loadTurnsManifest).not.toHaveBeenCalled();

        // Request the turns pack: existing assets stay mounted while loading
        rerender({ turns: true });
        expect(result.current).toBe(initial);
        expect(loadTurnsManifest).toHaveBeenCalledTimes(1);
        expect(loadTurnClips).toHaveBeenCalledTimes(1);

        resolveTurns(mockTurnsManifest);
        await waitFor(() => expect(result.current?.hasTurns).toBe(true));
        expect(
            result.current?.clips.get("place2_6to5__slideL6to5"),
        ).toBeDefined();
    });
});
