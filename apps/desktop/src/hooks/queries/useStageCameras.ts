import {
    mutationOptions,
    queryOptions,
    useQuery,
    type QueryClient,
} from "@tanstack/react-query";
import { db } from "@/global/database/db";
import {
    applyStageCameraEdit,
    getStageCameraUses,
    getStageCameras,
    StageCameraInUseError,
} from "@/db-functions/cinemaCameras";
import type { StageCamera } from "@/view3d/core/stageCameraEdits";
import { conToastError } from "@/utilities/utils";
import tolgee from "@/global/singletons/Tolgee";
import { DEFAULT_STALE_TIME } from "./constants";

/**
 * The keys match the table names, so undo and redo (which invalidate by table
 * name) and the 3D View relay refresh these queries after a write.
 */
export const stageCamerasKeys = {
    all: () => ["cinema_cameras"] as const,
    /** Which camera sequences use each camera: read with the shots. */
    uses: () => ["cinema_shots", "cameraUses"] as const,
};

/** Every stage camera in the show, by venue, then list order (ADR 0021). */
export const stageCamerasQueryOptions = () =>
    queryOptions<StageCamera[]>({
        queryKey: stageCamerasKeys.all(),
        queryFn: () => getStageCameras({ db }),
        staleTime: DEFAULT_STALE_TIME,
    });

export const useStageCameras = () => useQuery(stageCamerasQueryOptions());

/** The camera sequences whose shots use each stage camera, by camera id. */
export const stageCameraUsesQueryOptions = () =>
    queryOptions<Map<number, string[]>>({
        queryKey: stageCamerasKeys.uses(),
        queryFn: () => getStageCameraUses({ db }),
        staleTime: DEFAULT_STALE_TIME,
    });

export const useStageCameraUses = () => useQuery(stageCameraUsesQueryOptions());

/**
 * One edit to the show's stage cameras, as one undo step (the edit comes
 * from the 3D View window unchecked; `applyStageCameraEdit` checks it). Then
 * invalidates `["cinema_cameras"]`, which the relay forwards to the window.
 */
export const stageCameraEditMutationOptions = (qc: QueryClient) =>
    mutationOptions({
        mutationFn: (edit: unknown) => applyStageCameraEdit({ db, edit }),
        onSuccess: async () => {
            await qc.invalidateQueries({ queryKey: stageCamerasKeys.all() });
        },
        onError: (error, edit) => {
            conToastError(
                error instanceof StageCameraInUseError
                    ? tolgee.t("view3d.stageCameras.inUse", {
                          sequences: error.sequences.join(", "),
                      })
                    : tolgee.t("view3d.stageCameras.saveFailed"),
                error,
                edit,
            );
        },
    });
