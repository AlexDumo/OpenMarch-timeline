import { toast } from "sonner";
import { reportMilestone } from "@/analytics/usageEvents";
import { useTranslate } from "@tolgee/react";
import { useSelectedAudioFile } from "@/context/SelectedAudioFileContext";
import { useHelpDialogStore } from "@/stores/HelpDialogStore";
import { requestOpenNewShowDialog } from "@/utilities/openNewShowDialog";
import { isWebBuild } from "@/utilities/webBuild";
import { canSendReports, openReport } from "@/feedback/openReport";
import { useActionHandler } from "../useActionHandler";
import { MY_REPORTS_URL } from "@/feedback/reportsApi";
import { workingCopyIsActive } from "@/hooks/useWorkingCopyStatus";

// eslint-disable-next-line max-lines-per-function
export function useFileActionHandlers() {
    const { t } = useTranslate();
    const selectedAudioFileContext = useSelectedAudioFile();
    const setSelectedAudioFile =
        selectedAudioFileContext?.setSelectedAudioFile ?? (() => {});

    useActionHandler("openSettings", () => {
        void window.electron.openSettingsWindow();
    });

    useActionHandler("openHelp", () =>
        useHelpDialogStore.getState().setOpen(true),
    );

    // Web builds that can't sign in have no report form (fork #801)
    useActionHandler("reportFeedback", () => openReport(), {
        enabled: canSendReports,
    });
    useActionHandler("viewMyReports", () => {
        window.open(MY_REPORTS_URL, "_blank", "noopener,noreferrer");
    });

    // Only while the open show is edited through a working copy; otherwise every change is
    // already in the file.
    useActionHandler(
        "saveNow",
        () => void window.electron.workingCopy?.saveNow(),
        { enabled: () => workingCopyIsActive() },
    );

    useActionHandler("launchLoadFileDialogue", () => {
        void window.electron.databaseLoad();
    });

    useActionHandler("launchSaveFileDialogue", () => {
        if (isWebBuild) {
            // On the web, saving is downloading: there is no copy to explain.
            window.electron.databaseSave().catch((err: Error) =>
                toast.error(
                    t("fileTab.toasts.errorWithDetails", {
                        error: err.message,
                    }),
                ),
            );
            return;
        }
        // Set alert modal with help text to confirm the user wants to save a copy
        void import("./saveCopyDialog").then(({ openSaveCopyDialog }) =>
            openSaveCopyDialog(t),
        );
    });

    useActionHandler("launchNewFileDialogue", () => {
        void requestOpenNewShowDialog();
    });

    useActionHandler("importDrillIntoShow", () => {
        void window.electron.databaseIsReady().then((dbReady) => {
            if (!dbReady) {
                toast.error(t("fileTab.toasts.noFileOpen"));
                return;
            }
            return import("@/drillImport/AddDrillDialog").then((m) =>
                m.chooseDrillToAdd(),
            );
        });
    });

    useActionHandler("launchInsertAudioFileDialogue", () => {
        window.electron
            .databaseIsReady()
            .then(async (dbReady) => {
                if (!dbReady) {
                    toast.error(t("fileTab.toasts.noFileOpen"));
                    return;
                }

                const response =
                    await window.electron.launchInsertAudioFileDialogue();
                if (response?.cancelled) return;
                if (response?.success) {
                    reportMilestone("music imported", {
                        kind: "audio",
                        source: "editor",
                    });
                    const { default: AudioFile } =
                        await import("@/global/classes/AudioFile");
                    AudioFile.getSelectedAudioFile().then((audioFile) => {
                        const selectedAudioFileWithoutAudio = {
                            ...audioFile,
                            data: undefined,
                        };
                        setSelectedAudioFile(selectedAudioFileWithoutAudio);
                    });
                    window.dispatchEvent(new CustomEvent("audioFilesUpdated"));
                } else {
                    const errorMessage =
                        response?.error?.message ||
                        t("fileTab.toasts.audioUploadFailed");
                    toast.error(errorMessage);
                    console.error(
                        "Error uploading audio file:",
                        response?.error,
                    );
                }
            })
            .catch((error) => {
                console.error(
                    "Error checking database or uploading audio file:",
                    error,
                );
                toast.error(
                    error instanceof Error
                        ? error.message
                        : t("fileTab.toasts.audioUploadFailed"),
                );
            });
    });
}
