/**
 * What happens in a collaborative session to an edit that isn't a registry command (ADR 0026 §9).
 * Every such edit runs in `transactionWithHistory(db, funcName, …)`; the session's write gate
 * (`db-functions/history.ts`, the engine's) asks `collabWritePolicy(funcName)`:
 *
 * - `"replace"`: the edit runs here as today and the whole show is sent as a replacement. Exact by
 *   construction, but heavy, and refused if anyone else edited at the same moment.
 * - `"block"`: refused with "Not available in a collaborative session yet".
 *
 * Unknown names are blocked. A command's own write never comes here: commands travel as commands.
 * The reasoning per row is in docs/collaboration/write-policy.md; a test keeps the two in step.
 *
 * Writes outside `transactionWithHistory` (show settings, 3D View cameras, music files, show
 * assets) aren't here: `sessionGuard.ts` blocks them where they start.
 */

export type CollabWritePolicy = "replace" | "block";

export interface WritePolicyRow {
    readonly policy: CollabWritePolicy;
    /** The registry command that makes the same edit, if one does (a candidate to move onto) */
    readonly command?: string;
    /** Why, in a few words (the doc has the rest) */
    readonly why: string;
}

const PERSON_EDIT = "person edit with no command yet";

/** By the step name `transactionWithHistory` is given */
export const WRITE_POLICY: Readonly<Record<string, WritePolicyRow>> = {
    // Field: drags, nudges, drops and the inspector's coordinates
    moveMarchers: {
        policy: "replace",
        command: "movePerformers / placePerformers",
        why: "the canvas drag and nudge; routed to placePerformers in a session where it can be",
    },
    moveMarchersFromFlagInstead: { policy: "replace", why: PERSON_EDIT },
    shiftSlotDestinations: { policy: "replace", why: PERSON_EDIT },
    removePositionAtBeat: {
        policy: "replace",
        command: "clearPositions",
        why: PERSON_EDIT,
    },
    unsetMarchersAt: {
        policy: "replace",
        command: "unsetKeyframes",
        why: PERSON_EDIT,
    },
    unsetMarchersAndFollowersAt: {
        policy: "replace",
        command: "unsetKeyframes",
        why: PERSON_EDIT,
    },
    setAsShownOnPage: {
        policy: "replace",
        command: "defineAsShown",
        why: PERSON_EDIT,
    },

    // Pages and page flags
    addPageFlag: {
        policy: "replace",
        command: "addPages / splitPage",
        why: PERSON_EDIT,
    },
    movePageFlag: { policy: "replace", why: PERSON_EDIT },
    deletePageFlags: {
        policy: "replace",
        command: "deletePages",
        why: PERSON_EDIT,
    },
    deletePages: {
        policy: "replace",
        command: "deletePages",
        why: "Delete page in the timeline (the command's own write never comes here)",
    },
    deletePageYank: { policy: "replace", why: PERSON_EDIT },
    splitPage: { policy: "replace", command: "splitPage", why: PERSON_EDIT },
    createPages: { policy: "replace", command: "addPages", why: PERSON_EDIT },
    updatePages: {
        policy: "replace",
        why: "page notes and the Subset switch",
    },
    "Update Page and Last Page Counts": { policy: "replace", why: PERSON_EDIT },
    appendPageOfCounts: {
        policy: "replace",
        command: "addPages",
        why: PERSON_EDIT,
    },
    appendPagesToEnd: {
        policy: "replace",
        command: "addPages",
        why: PERSON_EDIT,
    },

    // Moves on the timeline
    shiftTimeline: { policy: "replace", why: "drag a move clip" },
    resizeTimeline: { policy: "replace", why: "resize a move clip" },
    deleteTimeline: { policy: "replace", why: PERSON_EDIT },
    renameTimeline: { policy: "replace", why: PERSON_EDIT },
    setMovePath: { policy: "replace", why: PERSON_EDIT },
    splitTimelineAtBeat: {
        policy: "replace",
        command: "splitMove",
        why: PERSON_EDIT,
    },
    splitMove: { policy: "replace", command: "splitMove", why: PERSON_EDIT },
    mergeMoves: {
        policy: "replace",
        command: "mergeMoveIntoPage",
        why: PERSON_EDIT,
    },

    // Holds
    setHoldEdge: { policy: "replace", why: "drag a hold edge" },
    splitHold: { policy: "replace", why: PERSON_EDIT },
    holdFromPreviousPage: {
        policy: "replace",
        command: "setHold",
        why: PERSON_EDIT,
    },
    holdOverWindow: { policy: "replace", command: "setHold", why: PERSON_EDIT },
    setHoldStyle: {
        policy: "replace",
        command: "setHoldStyle",
        why: PERSON_EDIT,
    },

    // Paths, follow, order
    drawRoute: { policy: "replace", command: "setPath", why: PERSON_EDIT },
    drawGroupRoute: { policy: "replace", command: "setPath", why: PERSON_EDIT },
    removeRoute: { policy: "replace", command: "removePath", why: PERSON_EDIT },
    editPathPoints: { policy: "replace", why: PERSON_EDIT },
    redrawPath: { policy: "replace", why: PERSON_EDIT },
    refitPath: { policy: "replace", why: PERSON_EDIT },
    detachPath: { policy: "replace", why: PERSON_EDIT },
    rejoinPath: { policy: "replace", why: PERSON_EDIT },
    adjustLane: { policy: "replace", why: PERSON_EDIT },
    setAdjustKey: { policy: "replace", why: PERSON_EDIT },
    removeAdjustKey: { policy: "replace", why: PERSON_EDIT },
    resetLaneAdjust: { policy: "replace", why: PERSON_EDIT },
    acknowledgeRehomed: { policy: "replace", why: PERSON_EDIT },
    followTrail: { policy: "replace", command: "setFollow", why: PERSON_EDIT },
    dragTrail: { policy: "replace", command: "setFollow", why: PERSON_EDIT },
    editTrailPoints: { policy: "replace", why: PERSON_EDIT },
    reverseTrail: { policy: "replace", why: PERSON_EDIT },
    rippleTrail: { policy: "replace", why: PERSON_EDIT },
    removeTrail: { policy: "replace", command: "removePath", why: PERSON_EDIT },
    setMarcherOrder: {
        policy: "replace",
        command: "setLineOrder",
        why: PERSON_EDIT,
    },
    reverseMarcherOrder: {
        policy: "replace",
        command: "setLineOrder",
        why: PERSON_EDIT,
    },
    clearMarcherOrder: {
        policy: "replace",
        command: "setLineOrder",
        why: PERSON_EDIT,
    },

    // Shapes
    editShapeRecipe: {
        policy: "replace",
        command: "placeShape / editShape",
        why: "the shape tool",
    },
    ungroupShape: {
        policy: "replace",
        command: "ungroupShape",
        why: PERSON_EDIT,
    },

    // Performers, props, tags, cues, sections
    createMarchers: {
        policy: "replace",
        command: "addMarchers",
        why: PERSON_EDIT,
    },
    updateMarchers: {
        policy: "replace",
        command: "editMarchers",
        why: PERSON_EDIT,
    },
    deleteMarchers: {
        policy: "replace",
        command: "removeMarchers",
        why: PERSON_EDIT,
    },
    createItems: { policy: "replace", command: "addProps", why: PERSON_EDIT },
    setItemGeometry: {
        policy: "replace",
        command: "editProps",
        why: "prop drag and resize",
    },
    updateItems: { policy: "replace", command: "editProps", why: PERSON_EDIT },
    applyPitPreset: {
        policy: "replace",
        command: "applyPitPreset",
        why: PERSON_EDIT,
    },
    createTags: { policy: "replace", command: "editTags", why: PERSON_EDIT },
    updateTags: { policy: "replace", command: "editTags", why: PERSON_EDIT },
    deleteTags: { policy: "replace", command: "editTags", why: PERSON_EDIT },
    createMarcherTags: {
        policy: "replace",
        command: "tagMarchers",
        why: PERSON_EDIT,
    },
    updateMarcherTags: {
        policy: "replace",
        command: "tagMarchers",
        why: PERSON_EDIT,
    },
    deleteMarcherTags: {
        policy: "replace",
        command: "tagMarchers",
        why: PERSON_EDIT,
    },
    createTagAppearances: { policy: "replace", why: PERSON_EDIT },
    updateTagAppearances: { policy: "replace", why: PERSON_EDIT },
    deleteTagAppearances: { policy: "replace", why: PERSON_EDIT },
    createSectionAppearances: { policy: "replace", why: PERSON_EDIT },
    updateSectionAppearances: { policy: "replace", why: PERSON_EDIT },
    deleteSectionAppearances: { policy: "replace", why: PERSON_EDIT },
    createCues: {
        policy: "replace",
        command: "setEquipment / setFacing / setVisible",
        why: PERSON_EDIT,
    },
    updateCues: { policy: "replace", command: "editCue", why: PERSON_EDIT },
    deleteCues: { policy: "replace", command: "deleteCues", why: PERSON_EDIT },
    editCues: {
        policy: "replace",
        command: "setEquipment / setFacing / editCue",
        why: "the cue lanes and prop turns",
    },

    // Music: counts, tempo, meter, measures, rehearsal marks
    tempoEdit: { policy: "replace", command: "setTempo", why: "tempo drags" },
    tempoMeter: {
        policy: "replace",
        command: "setTimeSignature",
        why: PERSON_EDIT,
    },
    tempoMarks: { policy: "replace", why: PERSON_EDIT },
    tempoMeasureNumber: { policy: "replace", why: PERSON_EDIT },
    tempoHoldDrill: { policy: "replace", why: PERSON_EDIT },
    tempoInsertCounts: { policy: "replace", why: PERSON_EDIT },
    tempoDeleteCounts: { policy: "replace", why: PERSON_EDIT },
    tempoMoveRehearsalMark: { policy: "replace", why: PERSON_EDIT },
    tempoRehearsalMark: { policy: "replace", why: PERSON_EDIT },
    audioOffset: { policy: "replace", why: "the music's offset" },
    shiftBeats: { policy: "replace", why: PERSON_EDIT },
    flattenOrder: { policy: "replace", why: PERSON_EDIT },
    createBeats: { policy: "replace", why: PERSON_EDIT },
    updateBeats: { policy: "replace", why: PERSON_EDIT },
    deleteBeats: { policy: "replace", why: PERSON_EDIT },
    replaceAllBeatObjects: { policy: "replace", why: "the beat editor" },
    createMeasures: { policy: "replace", why: PERSON_EDIT },
    updateMeasures: { policy: "replace", why: PERSON_EDIT },
    deleteMeasures: { policy: "replace", why: PERSON_EDIT },
    cascadeDeleteMeasures: { policy: "replace", why: PERSON_EDIT },
    createFromTempoGroup: { policy: "replace", why: "the older tempo editor" },
    updateTempoGroup: { policy: "replace", why: "the older tempo editor" },
    updateManualTempos: { policy: "replace", why: "the older tempo editor" },

    // Field, camera lane, show-wide values
    "fieldImage:import": {
        policy: "replace",
        why: "a big picture makes a heavy replacement, but it is exact",
    },
    "fieldImage:remove": { policy: "replace", why: PERSON_EDIT },
    updateUtility: { policy: "replace", why: PERSON_EDIT },
    addCameraCut: { policy: "replace", why: "the camera lane" },
    moveCameraCut: { policy: "replace", why: "the camera lane" },
    setCameraCutCamera: { policy: "replace", why: "the camera lane" },
    setCameraCutTransition: { policy: "replace", why: "the camera lane" },
    deleteCameraCut: { policy: "replace", why: "the camera lane" },

    // Blocked: ADR 0026 §9's always-blocked list, and anything risky
    importDrill: {
        policy: "block",
        why: "Add drill to show: an import, and it saves prop pictures outside its step",
    },
    tempoImportMusicXml: { policy: "block", why: "an import (Import score)" },
    importMusicXmlFile: {
        policy: "block",
        why: "an import; New show only",
    },
    updateFieldsPropertiesJSON: {
        policy: "block",
        why: "an import (field file)",
    },
    updateFieldPropertiesImage: { policy: "block", why: "New show only" },
    setUniformPack: {
        policy: "block",
        why: "writes show assets outside its step and amends the step after it (amendLatestUndoEntry)",
    },
    setUniformItems: {
        policy: "block",
        why: "writes show assets outside its step",
    },
    setSilkArtwork: {
        policy: "block",
        why: "written by the 3D View window's publisher, which a session doesn't follow yet",
    },
    updateVenueSettings: {
        policy: "block",
        why: "written by the 3D View window's publisher, which a session doesn't follow yet",
    },
    loadTimelineFixture: { policy: "block", why: "development only" },
    createBeatsAndPages: { policy: "block", why: "New show only" },
    createTempoOnlyBeatsMeasuresAndPages: {
        policy: "block",
        why: "New show only",
    },
    applyPreviousDotsCoordinates: { policy: "block", why: "New show only" },
};

/** Step names that start with one of these follow the row's policy */
const PREFIX_POLICY: readonly (readonly [string, WritePolicyRow])[] = [
    [
        "fieldEdit:",
        {
            policy: "replace",
            command: "configureField",
            why: "Edit field panels and Discard (fieldEdit:<edit>)",
        },
    ],
];

/** What a session does with the history write named `funcName` (unknown: block) */
export function collabWritePolicy(funcName: string): CollabWritePolicy {
    return writePolicyRow(funcName)?.policy ?? "block";
}

/** The row for `funcName`, or undefined when it isn't listed (blocked) */
export function writePolicyRow(funcName: string): WritePolicyRow | undefined {
    if (Object.prototype.hasOwnProperty.call(WRITE_POLICY, funcName))
        return WRITE_POLICY[funcName];
    return PREFIX_POLICY.find(([prefix]) => funcName.startsWith(prefix))?.[1];
}

/** The prefixes, for the doc test */
export const WRITE_POLICY_PREFIXES = PREFIX_POLICY.map(([prefix]) => prefix);
