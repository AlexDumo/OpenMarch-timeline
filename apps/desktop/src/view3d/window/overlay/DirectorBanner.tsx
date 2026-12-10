import { useEffect, useState } from "react";
import { FilmSlateIcon, HandIcon } from "@phosphor-icons/react";
import { useTranslate } from "@tolgee/react";
import { Tip } from "@/components/ui/Tip";
import { useView3dSyncStore } from "@/view3d/sync/view3dSyncStore";
import {
    backToCameras,
    laneCameraAt,
    useDirectorStore,
} from "../cinema/directorStore";
import { Panel } from "./Panel";
import { useCameraList } from "./useCameraList";

/** Each transition's name, as the Cameras lane's menu has it. */
const TRANSITION_NAME = {
    cut: "cameraLane.transition.cut",
    smooth: "cameraLane.transition.smooth",
    crossfade: "cameraLane.transition.crossfade",
    dip: "cameraLane.transition.dip",
} as const;

/** How often the banner reads which camera is on air, in milliseconds. */
const READ_MS = 200;

/** The lane's camera on air now, read a few times a second while Director Mode is on. */
function useCameraOnAir(on: boolean): string | null {
    const [cameraId, setCameraId] = useState<string | null>(null);
    useEffect(() => {
        if (!on) return;
        const read = () =>
            setCameraId(laneCameraAt(useView3dSyncStore.getState().showMs()));
        read();
        const timer = window.setInterval(read, READ_MS);
        return () => window.clearInterval(timer);
    }, [on]);
    return cameraId;
}

/**
 * Director Mode in the 3D View (fork #1519), at the top: which camera the view follows, or the
 * camera Preview looks through. Once the viewer moves the view by hand it reads Free view, with
 * **Back to cameras** (D) and **Update [camera] to this view**, which saves the view as the camera
 * on air so its cuts show it.
 */
export default function DirectorBanner() {
    const { t } = useTranslate();
    const mode = useDirectorStore((s) => s.mode);
    const free = useDirectorStore((s) => s.free);
    const look = useDirectorStore((s) => s.look);
    const hasCuts = useDirectorStore((s) => s.cuts.length > 0);
    const directing = useDirectorStore((s) => s.directing);
    const preview = useDirectorStore((s) => s.preview);
    const previewCamera = useDirectorStore(
        (s) => s.cuts.find((cut) => cut.cutId === s.preview?.cutId)?.cameraId,
    );
    const onAir = useCameraOnAir(mode);
    const list = useCameraList();
    if (!mode) return null;

    const nameOf = (id: string | null) => {
        const camera = id ? list.cameras.find((c) => c.id === id) : undefined;
        return camera ? list.label(camera) : t("cameraLane.missingCamera");
    };
    // Free view updates the camera it left: the one looked through, else the lane's on air
    const onAirCamera = list.cameras.find((c) => c.id === (look ?? onAir));

    return (
        <Panel
            testId="view3d-director-banner"
            className="text-body min-w-0 gap-8 px-8"
        >
            {directing && preview && previewCamera !== undefined ? (
                <>
                    <FilmSlateIcon size={16} className="shrink-0" />
                    <span
                        data-testid="view3d-director-state"
                        data-state="previewing"
                        className="truncate"
                    >
                        {t("view3d.director.previewing", {
                            transition: t(TRANSITION_NAME[preview.transition]),
                            camera: nameOf(previewCamera),
                        })}
                    </span>
                </>
            ) : free ? (
                <>
                    <HandIcon size={16} className="shrink-0" />
                    <span data-testid="view3d-director-state" data-state="free">
                        {t("view3d.director.free")}
                    </span>
                    <Tip
                        label={t("view3d.director.backTooltip")}
                        shortcut="D"
                        side="bottom"
                    >
                        <button
                            type="button"
                            data-testid="view3d-director-back"
                            onClick={backToCameras}
                            className="bg-accent text-text-invert flex items-center gap-6 rounded-full px-10 py-2"
                        >
                            {t("view3d.director.back")}
                        </button>
                    </Tip>
                    {onAirCamera && (
                        <button
                            type="button"
                            data-testid="view3d-director-update"
                            onClick={() => {
                                list.setToCurrentView(onAirCamera.id);
                                backToCameras();
                            }}
                            className="hover:bg-text/10 rounded-full px-10 py-2"
                        >
                            {t("view3d.director.update", {
                                camera: list.label(onAirCamera),
                            })}
                        </button>
                    )}
                </>
            ) : (
                <>
                    <span
                        aria-hidden
                        className={
                            look === null && hasCuts
                                ? "bg-red size-8 shrink-0 rounded-full"
                                : "bg-accent size-8 shrink-0 rounded-full"
                        }
                    />
                    <FilmSlateIcon size={16} className="shrink-0" />
                    <span
                        data-testid="view3d-director-state"
                        data-state={
                            look !== null
                                ? "looking"
                                : hasCuts
                                  ? "following"
                                  : "empty"
                        }
                        className="truncate"
                    >
                        {look !== null
                            ? t("view3d.director.looking", {
                                  camera: nameOf(look),
                              })
                            : hasCuts
                              ? t("view3d.director.following", {
                                    camera: nameOf(onAir),
                                })
                              : t("view3d.director.noCuts")}
                    </span>
                </>
            )}
        </Panel>
    );
}
