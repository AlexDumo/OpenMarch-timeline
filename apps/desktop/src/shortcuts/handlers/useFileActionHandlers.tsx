import { useTolgee } from "@tolgee/react";
import { useSelectedAudioFile } from "@/context/SelectedAudioFileContext";
import { useAlertModalStore } from "@/stores/AlertModalStore";
import { requestOpenNewShowDialog } from "@/utilities/openNewShowDialog";
import { isWebBuild } from "@/utilities/webBuild";
import { useActionHandler } from "../useActionHandler";

const showToast = (type: "success" | "error", message: string) => {
    void import("sonner").then(({ toast }) => toast[type](message));
};

// eslint-disable-next-line max-lines-per-function
export function useFileActionHandlers() {
    const { t } = useTolgee();
    const {
        setTitle: setAlertModalTitle,
        setContent: setAlertModalContent,
        setActions: setAlertModalActions,
        setOpen: setAlertModalOpen,
    } = useAlertModalStore();
    const selectedAudioFileContext = useSelectedAudioFile();
    const setSelectedAudioFile =
        selectedAudioFileContext?.setSelectedAudioFile ?? (() => {});

    useActionHandler("openSettings", () => {
        void window.electron.openSettingsWindow();
    });

    useActionHandler("launchLoadFileDialogue", () => {
        void window.electron.databaseLoad();
    });

    useActionHandler("launchSaveFileDialogue", () => {
        if (isWebBuild) {
            // On the web, saving is downloading: there is no copy to explain.
            window.electron
                .databaseSave()
                .catch((err: Error) =>
                    showToast(
                        "error",
                        `${t("fileTab.toasts.error")}. Error ${err.message}`,
                    ),
                );
            return;
        }
        void import("./saveCopyDialog").then(({ openSaveCopyDialog }) => {
            openSaveCopyDialog({
                t,
                setAlertModalTitle,
                setAlertModalContent,
                setAlertModalActions,
                setAlertModalOpen,
            });
        });
    });

    useActionHandler("launchNewFileDialogue", () => {
        void requestOpenNewShowDialog();
    });

    useActionHandler("launchInsertAudioFileDialogue", () => {
        window.electron
            .databaseIsReady()
            .then(async (dbReady) => {
                if (!dbReady) {
                    showToast(
                        "error",
                        "No file is open. Create or open a show first.",
                    );
                    return;
                }

                const response =
                    await window.electron.launchInsertAudioFileDialogue();
                if (response?.success) {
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
                    showToast("success", "Audio file uploaded successfully");
                } else {
                    const errorMessage =
                        response?.error?.message ||
                        "Failed to upload audio file";
                    showToast("error", errorMessage);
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
                showToast(
                    "error",
                    error instanceof Error
                        ? error.message
                        : "Failed to upload audio file",
                );
            });
    });
}
