import { lazy, Suspense, useEffect, useState } from "react";
import { useTolgee } from "@tolgee/react";
import WelcomeContent from "./WelcomeContent";
import { ensureFullEnTranslations } from "@/global/singletons/Tolgee";
import type { RecentFile } from "@om-electron/main/services/recent-files-service";

const RecentFilesGrid = lazy(() =>
    ensureFullEnTranslations().then(() => import("./RecentFilesGrid")),
);

const toastError = (message: string) => {
    void import("sonner").then(({ toast }) => toast.error(message));
};

export default function FilesTabContent() {
    const { t } = useTolgee();

    const [recentFiles, setRecentFiles] = useState<RecentFile[]>([]);
    const [isLoading, setIsLoading] = useState(true);

    useEffect(() => {
        void loadRecentFiles();
    }, []);

    const loadRecentFiles = async () => {
        setIsLoading(true);
        try {
            const files = await window.electron.getRecentFiles();
            setRecentFiles(files);
        } catch (error) {
            console.error("Failed to load recent files:", error);
            await ensureFullEnTranslations();
            toastError(t("launchpage.files.failedToLoadRecent"));
        } finally {
            setIsLoading(false);
        }
    };

    const handleOpenFile = async (file: RecentFile) => {
        try {
            const result = await window.electron.openRecentFile(file.path);
            if (result === 200) {
                // File opened successfully, the app will reload
                console.log("File opened successfully");
            } else {
                await ensureFullEnTranslations();
                toastError(t("launchpage.files.failedToOpen"));

                // Edge case that file moved/deleted after recent file fetch
                if (!file.isMissing) {
                    // refresh the recent files list, which should confirm file is missing
                    await loadRecentFiles();
                }
            }
        } catch (error) {
            console.error("Failed to open file:", error);
            await ensureFullEnTranslations();
            toastError(t("launchpage.files.failedToOpen"));
        }
    };

    const handleRemoveFile = async (
        filePath: string,
        event: React.MouseEvent,
    ) => {
        event.stopPropagation(); // Prevent opening the file when clicking the remove button
        try {
            await window.electron.removeRecentFile(filePath);
            void loadRecentFiles(); // Reload the list
        } catch (error) {
            console.error("Failed to remove file from recent list:", error);
            await ensureFullEnTranslations();
            toastError(t("launchpage.files.failedToRemoveRecent"));
        }
    };

    const handleClearAllRecentFiles = async () => {
        try {
            await window.electron.clearRecentFiles();
            setRecentFiles([]);
        } catch (error) {
            console.error("Failed to clear all recent files:", error);
            await ensureFullEnTranslations();
            toastError(t("launchpage.files.failedToClearAllRecentFiles"));
        }
    };

    const handleClearMissingRecentFiles = async () => {
        try {
            await window.electron.clearMissingRecentFiles();
            void loadRecentFiles();
        } catch (error) {
            console.error(
                "Failed to clear missing / moved recent files:",
                error,
            );
            await ensureFullEnTranslations();
            toastError(t("launchpage.files.failedToClearMissingRecentFiles"));
        }
    };

    return (
        <div
            role="tabpanel"
            data-state="active"
            className="flex w-full min-w-0 flex-col items-center overflow-y-auto p-6"
        >
            <div className="flex h-full w-full flex-col p-6">
                {isLoading ? (
                    <div className="flex h-full w-full" aria-label="Loading" />
                ) : recentFiles.length === 0 ? (
                    <WelcomeContent />
                ) : (
                    <Suspense fallback={null}>
                        <RecentFilesGrid
                            recentFiles={recentFiles}
                            onOpenFile={(file) => void handleOpenFile(file)}
                            onRemoveFile={(filePath, event) =>
                                void handleRemoveFile(filePath, event)
                            }
                            onClearAll={() => void handleClearAllRecentFiles()}
                            onClearMissing={() =>
                                void handleClearMissingRecentFiles()
                            }
                        />
                    </Suspense>
                )}
            </div>
        </div>
    );
}
