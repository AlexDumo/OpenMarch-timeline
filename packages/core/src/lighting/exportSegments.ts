import {
    buildMarcherArrivalTiming,
    buildMarcherTimelines,
    getMarcherCoordinateAtTime,
    type SampleMarcherCoordinatesBeat,
    type SampleMarcherCoordinatesMarcher,
    type SampleMarcherCoordinatesMarcherPage,
    type SampleMarcherCoordinatesPage,
    type SampleMarcherCoordinatesPathway,
} from "../coordinates";
import type { FadeEffectArgs } from "./effect.fade";
import type { FlickerEffectArgs } from "./effect.flicker";
import {
    buildLightingScenePlan,
    sampleMarcherLightingFill,
    type LightingPlaybackEffectInput,
    type LightingScenePlan,
    type ParsedLightingStep,
} from "./playback";
import type { LightingData } from "./schema";
import { resolveLightingEffectWindowMs } from "./timing";
import { hex6ToLightingRgba, type LightingRgba } from "./utils";

/**
 * What one performer's light does for a stretch of time, as the designer
 * sees it. A list of these, played back to back from the start of a scene,
 * is the whole light show for that performer in that scene.
 *
 * Colors are six-digit hex such as `#ff8800`. "Off" is a solid `#000000`.
 */
export type LightingSegment =
    | { type: "solid"; color: string; durationMs: number }
    | { type: "fade"; fromColor: string; toColor: string; durationMs: number }
    | {
          type: "flicker";
          color: string;
          onMinMs: number;
          onMaxMs: number;
          offMinMs: number;
          offMaxMs: number;
          durationMs: number;
      };

/** One performer's light for one scene. */
export type LightingSegmentPerformer = {
    /** The performer's id. */
    performerId: number;
    /** The lighting group the performer is in for this scene. */
    lightingGroupId: number;
    /** Drill number such as `"T1"`, or null when the roster has no entry. */
    drillNumber: string | null;
    segments: LightingSegment[];
};

export type LightingSegmentScene = {
    performers: LightingSegmentPerformer[];
};

export type LightingSegmentShow = {
    scenes: LightingSegmentScene[];
};

/** Sampling rate used to resolve position-dependent effects (wipes). */
const DEFAULT_LIGHTING_SEGMENT_FPS = 30;

/** Looks up a performer's position at a time in the show. */
export type ResolveLightingMarcherPosition = (
    marcherId: number,
    tShowMs: number,
) => { x: number; y: number } | undefined;

const OFF_FILL: LightingRgba = { r: 0, g: 0, b: 0, a: 1 };

const clampColorValue = (value: number): number =>
    Math.min(255, Math.max(0, Math.round(value)));

const toHex6 = (fill: LightingRgba): string =>
    `#${[fill.r, fill.g, fill.b]
        .map((channel) =>
            clampColorValue(channel).toString(16).padStart(2, "0"),
        )
        .join("")}`;

/** Normalizes any accepted color string to lowercase six-digit hex. */
const normalizeHex6 = (color: string): string =>
    toHex6(hex6ToLightingRgba(color));

const isFlickerStep = (
    step: ParsedLightingStep,
): step is ParsedLightingStep & { args: FlickerEffectArgs } =>
    step.type === "flicker";

const isFadeStep = (
    step: ParsedLightingStep,
): step is ParsedLightingStep & { args: FadeEffectArgs } =>
    step.type === "fade";

const findActiveStep = (
    scenePlan: LightingScenePlan,
    tSceneMs: number,
    marcherId: number,
): ParsedLightingStep | undefined =>
    scenePlan.steps.find(
        (step) =>
            tSceneMs >= step.startMs &&
            tSceneMs < step.endMs &&
            step.marcherIds.has(marcherId),
    );

function appendSolidSegment(
    segments: LightingSegment[],
    color: string,
    durationMs: number,
): void {
    if (durationMs <= 0) return;
    const last = segments.at(-1);
    if (last?.type === "solid" && last.color === color) {
        last.durationMs += durationMs;
        return;
    }
    segments.push({ type: "solid", color, durationMs });
}

/**
 * The times within a scene at which a performer's light is looked at: every
 * frame at `fps`, plus the start and end of every effect.
 */
export function getLightingSegmentSampleTimes(
    sceneDurationMs: number,
    fps: number,
    scenePlan: LightingScenePlan,
): number[] {
    const safeDurationMs = Math.max(0, Math.round(sceneDurationMs));
    const sampleTimes = new Set<number>([0, safeDurationMs]);
    const clampToScene = (timeMs: number): number =>
        Math.min(safeDurationMs, Math.max(0, Math.round(timeMs)));

    if (fps > 0 && safeDurationMs > 0) {
        const frameDurationMs = 1000 / fps;
        for (
            let tSceneMs = 0;
            tSceneMs < safeDurationMs;
            tSceneMs += frameDurationMs
        ) {
            sampleTimes.add(Math.min(safeDurationMs, Math.round(tSceneMs)));
        }
    }

    for (const step of scenePlan.steps) {
        sampleTimes.add(clampToScene(step.startMs));
        sampleTimes.add(clampToScene(step.endMs));
    }

    return [...sampleTimes].sort((a, b) => a - b);
}

/**
 * Works out one performer's segments for one scene.
 *
 * Fade and flicker effects become one segment each, however long they run.
 * Everything else (solid, wipe, and time with no effect) is looked at every
 * sample time and joined into solid segments, so a wipe becomes a few solid
 * stretches rather than a frame-by-frame list.
 */
export function buildMarcherLightingSegments({
    marcherId,
    scenePlan,
    sceneStartMs,
    sampleTimes,
    resolveMarcherPosition,
}: {
    marcherId: number;
    scenePlan: LightingScenePlan;
    /** When the scene starts in the show; positions are looked up in show time. */
    sceneStartMs: number;
    sampleTimes: readonly number[];
    resolveMarcherPosition: ResolveLightingMarcherPosition;
}): LightingSegment[] {
    const segments: LightingSegment[] = [];
    let handledFlickerStep: ParsedLightingStep | undefined;
    let handledFadeStep: ParsedLightingStep | undefined;

    for (let i = 0; i < sampleTimes.length - 1; i++) {
        const tSceneMs = sampleTimes[i]!;
        const nextSceneMs = sampleTimes[i + 1]!;
        const durationMs = Math.round(nextSceneMs - tSceneMs);
        if (durationMs <= 0) continue;

        const activeStep = findActiveStep(scenePlan, tSceneMs, marcherId);

        if (activeStep && isFlickerStep(activeStep)) {
            if (activeStep === handledFlickerStep) continue;
            handledFlickerStep = activeStep;
            const stepDurationMs = Math.round(
                activeStep.endMs - activeStep.startMs,
            );
            if (stepDurationMs <= 0) continue;
            segments.push({
                type: "flicker",
                color: normalizeHex6(activeStep.args.color),
                onMinMs: Math.round(activeStep.args.onMinMs),
                onMaxMs: Math.round(activeStep.args.onMaxMs),
                offMinMs: Math.round(activeStep.args.offMinMs),
                offMaxMs: Math.round(activeStep.args.offMaxMs),
                durationMs: stepDurationMs,
            });
            continue;
        }

        if (activeStep && isFadeStep(activeStep)) {
            if (activeStep === handledFadeStep) continue;
            handledFadeStep = activeStep;
            const stepDurationMs = Math.round(
                activeStep.endMs - activeStep.startMs,
            );
            if (stepDurationMs <= 0) continue;
            segments.push({
                type: "fade",
                fromColor: normalizeHex6(activeStep.args.startColor),
                toColor: normalizeHex6(activeStep.args.endColor),
                durationMs: stepDurationMs,
            });
            continue;
        }

        const fill =
            sampleMarcherLightingFill(
                scenePlan,
                tSceneMs,
                marcherId,
                OFF_FILL,
                {
                    marcherPosition: resolveMarcherPosition(
                        marcherId,
                        sceneStartMs + tSceneMs,
                    ),
                },
            ) ?? OFF_FILL;

        // No active effect means off.
        appendSolidSegment(segments, toHex6(fill), durationMs);
    }

    return segments;
}

type SegmentShowPage = Omit<SampleMarcherCoordinatesPage, "start_beat"> & {
    start_beat?: number | null;
};

/** The page-era show data {@link buildLightingSegmentShow} reads. */
export type LightingSegmentShowSource = {
    showData: {
        beats: readonly SampleMarcherCoordinatesBeat[];
        pages: readonly SegmentShowPage[];
        marchers?: readonly SampleMarcherCoordinatesMarcher[];
        marcherPages: readonly SampleMarcherCoordinatesMarcherPage[];
        pathways?: readonly SampleMarcherCoordinatesPathway[];
        fps?: number;
        /** How many beats the last page lasts; to the end of the show if omitted. */
        lastPageCounts?: number;
    };
    lightingData: LightingData;
};

type LightingScene = LightingData["scenes"][number];
type LightingEffect = LightingData["effects"][number];
type ShowBeat = SampleMarcherCoordinatesBeat;

type SceneTimingIndex = {
    pageById: Map<number, SegmentShowPage>;
    beatById: Map<number, ShowBeat>;
    beatStartMsById: Map<number, number>;
    showEndMs: number;
};

const FIRST_PAGE_ID = 0;

function createSceneTimingIndex(
    showData: LightingSegmentShowSource["showData"],
): SceneTimingIndex {
    const beatsSortedAscending = [...showData.beats].sort(
        (a, b) => a.position - b.position,
    );
    let timestampMs = 0;
    const beatStartMsById = new Map<number, number>();
    for (const beat of beatsSortedAscending) {
        beatStartMsById.set(beat.id, timestampMs);
        timestampMs += Math.max(0, beat.duration) * 1000;
    }

    return {
        pageById: new Map(showData.pages.map((page) => [page.id, page])),
        beatById: new Map(showData.beats.map((beat) => [beat.id, beat])),
        beatStartMsById,
        showEndMs: Math.round(timestampMs),
    };
}

function getSceneStartPage(
    scene: LightingScene,
    timingIndex: SceneTimingIndex,
): SegmentShowPage {
    const page = timingIndex.pageById.get(scene.start_page_id);
    if (!page) {
        throw new Error(
            `Lighting scene ${scene.id} references missing page ${scene.start_page_id}`,
        );
    }
    return page;
}

function getPageStartBeat(
    scene: LightingScene,
    page: SegmentShowPage,
    timingIndex: SceneTimingIndex,
): ShowBeat {
    const beat =
        page.start_beat == null
            ? undefined
            : timingIndex.beatById.get(page.start_beat);
    if (!beat) {
        throw new Error(
            `Lighting scene ${scene.id} references page ${page.id}, which references missing beat ${page.start_beat}`,
        );
    }
    return beat;
}

function getSceneStartBeatPosition(
    scene: LightingScene,
    timingIndex: SceneTimingIndex,
): number {
    const page = getSceneStartPage(scene, timingIndex);
    if (page.id === FIRST_PAGE_ID) return 0;
    return getPageStartBeat(scene, page, timingIndex).position;
}

function getSceneStartMs(
    scene: LightingScene,
    timingIndex: SceneTimingIndex,
): number {
    const page = getSceneStartPage(scene, timingIndex);
    if (page.id === FIRST_PAGE_ID) return 0;
    const beat = getPageStartBeat(scene, page, timingIndex);
    return timingIndex.beatStartMsById.get(beat.id) ?? 0;
}

function getEffectMarcherIds(
    effect: LightingEffect,
    lightingData: LightingData,
): number[] {
    const groupIds = new Set(
        lightingData.effect_groups
            .filter(
                (effectGroup) => effectGroup.lighting_effect_id === effect.id,
            )
            .map((effectGroup) => effectGroup.lighting_group_id),
    );

    return lightingData.group_marchers
        .filter(
            (groupMarcher) =>
                groupMarcher.scene_id === effect.scene_id &&
                groupIds.has(groupMarcher.group_id),
        )
        .map((groupMarcher) => groupMarcher.marcher_id)
        .sort((a, b) => a - b);
}

function getScenePlanInputs(
    scene: LightingScene,
    source: LightingSegmentShowSource,
    timingIndex: SceneTimingIndex,
): LightingPlaybackEffectInput[] {
    const { lightingData, showData } = source;
    const sceneStartBeatPosition = getSceneStartBeatPosition(
        scene,
        timingIndex,
    );

    return lightingData.effects
        .filter((effect) => effect.scene_id === scene.id)
        .sort((a, b) => {
            const startDifference = a.start_offset_beats - b.start_offset_beats;
            return startDifference === 0 ? a.id - b.id : startDifference;
        })
        .map((effect) => {
            const { startMs, durationMs } = resolveLightingEffectWindowMs(
                showData.beats,
                sceneStartBeatPosition,
                {
                    startOffsetBeats: effect.start_offset_beats,
                    durationBeats: effect.duration_beats,
                },
            );

            return {
                type: effect.type,
                argsJson: effect.args,
                startMs,
                durationMs,
                marcherIds: getEffectMarcherIds(effect, lightingData),
                effectLayers: lightingData.effect_layers
                    .filter((layer) => layer.lighting_effect_id === effect.id)
                    .sort((a, b) => a.id - b.id)
                    .map((layer) => ({
                        left: layer.left,
                        top: layer.top,
                        width: layer.width,
                        height: layer.height,
                    })),
            };
        });
}

/**
 * Turns a show's lighting into per-performer segments, scene by scene in
 * show order. Each scene runs from its start page to the next scene (or the
 * end of the show).
 *
 * Throws a plain `Error` when a scene points at a page or beat that doesn't
 * exist.
 */
export function buildLightingSegmentShow(
    source: LightingSegmentShowSource,
): LightingSegmentShow {
    const { showData, lightingData } = source;
    const fps = showData.fps ?? DEFAULT_LIGHTING_SEGMENT_FPS;
    const timingIndex = createSceneTimingIndex(showData);

    const scenesInShowOrder = lightingData.scenes
        .map((scene) => ({
            scene,
            startBeatPosition: getSceneStartBeatPosition(scene, timingIndex),
        }))
        .sort((a, b) => {
            const startDifference = a.startBeatPosition - b.startBeatPosition;
            return startDifference === 0
                ? a.scene.id - b.scene.id
                : startDifference;
        })
        .map(({ scene }) => scene);

    const sceneStarts = scenesInShowOrder.map((scene) =>
        getSceneStartMs(scene, timingIndex),
    );

    // A page's coordinates are where performers are at the end of the page,
    // so positions are looked up on arrival timing, as the field does.
    // Built once: O(performers × pages), not O(performers × frames).
    const arrivalTiming = buildMarcherArrivalTiming({
        beats: showData.beats,
        pages: showData.pages.filter(
            (page): page is SampleMarcherCoordinatesPage =>
                page.start_beat != null,
        ),
        lastPageCounts: showData.lastPageCounts,
    });
    const marcherTimelines = buildMarcherTimelines({
        beats: arrivalTiming.beats,
        pages: arrivalTiming.pages,
        marchers: showData.marchers ?? [],
        marcherPages: showData.marcherPages,
        pathways: showData.pathways,
    });
    const resolveMarcherPosition: ResolveLightingMarcherPosition = (
        marcherId,
        tShowMs,
    ) => getMarcherCoordinateAtTime(marcherId, marcherTimelines, tShowMs);

    const drillNumberByMarcherId = new Map(
        (showData.marchers ?? []).map((marcher) => [
            marcher.id,
            `${marcher.drill_prefix}${marcher.drill_order}`,
        ]),
    );

    const scenes = scenesInShowOrder.map((scene, sceneIndex) => {
        const sceneStartMs = sceneStarts[sceneIndex]!;
        const nextStartMs =
            sceneStarts[sceneIndex + 1] ?? timingIndex.showEndMs;
        const sceneDurationMs = Math.max(
            0,
            Math.round(nextStartMs - sceneStartMs),
        );
        const scenePlan = buildLightingScenePlan(
            getScenePlanInputs(scene, source, timingIndex),
        );
        const sampleTimes = getLightingSegmentSampleTimes(
            sceneDurationMs,
            fps,
            scenePlan,
        );

        const performers = lightingData.groups
            .filter((group) => group.scene_id === scene.id)
            .sort((a, b) => a.id - b.id)
            .flatMap((group) =>
                lightingData.group_marchers
                    .filter(
                        (groupMarcher) =>
                            groupMarcher.scene_id === scene.id &&
                            groupMarcher.group_id === group.id,
                    )
                    .sort((a, b) => a.marcher_id - b.marcher_id)
                    .map(
                        (groupMarcher): LightingSegmentPerformer => ({
                            performerId: groupMarcher.marcher_id,
                            lightingGroupId: group.id,
                            drillNumber:
                                drillNumberByMarcherId.get(
                                    groupMarcher.marcher_id,
                                ) ?? null,
                            segments: buildMarcherLightingSegments({
                                marcherId: groupMarcher.marcher_id,
                                scenePlan,
                                sceneStartMs,
                                sampleTimes,
                                resolveMarcherPosition,
                            }),
                        }),
                    ),
            );

        return { performers };
    });

    return { scenes };
}
