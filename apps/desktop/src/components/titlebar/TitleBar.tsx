import {
    MinusIcon,
    SquareIcon,
    ListIcon,
    XIcon,
    MagnifyingGlassIcon,
} from "@phosphor-icons/react";
import BugReport from "./BugReport";
import { lazy, Suspense, useEffect, useState } from "react";
import { version as currentVersion } from "../../../package.json";
import { useTolgee } from "@tolgee/react";
import { runAction } from "@/shortcuts/registry";
import { useIsTouchMode } from "@/stores/InputModeStore";
import { setToolbarTabsSlot } from "./toolbarSlot";
import clsx from "clsx";
import { useUiSettingsStore } from "@/stores/UiSettingsStore";
import MarcherLogo from "@/components/MarcherLogo";
import { isWebBuild, webChannel } from "@/utilities/webBuild";
import { useWebWelcomeStore } from "@/stores/WebWelcomeStore";
import { ensureFullEnTranslations } from "@/global/singletons/Tolgee";

const DbPathErrorDialog = lazy(() =>
    ensureFullEnTranslations().then(() => import("./DbPathErrorDialog")),
);
const VersionChecker = !isWebBuild
    ? lazy(() =>
          ensureFullEnTranslations().then(() => import("../VersionCheck")),
      )
    : null;
const FileControls = lazy(() => import("./FileControls"));
const ActionButton = lazy(() => import("@/shortcuts/ActionButton"));
const WebFileMenu = isWebBuild ? lazy(() => import("./WebFileMenu")) : null;
const WebSaveStatus = isWebBuild
    ? lazy(() => import("../web/WebSaveStatus"))
    : null;

/** Page zoom changes the viewport's CSS size, so it always fires a resize. */
function usePageZoomFactor() {
    const [zoomFactor, setZoomFactor] = useState(() =>
        window.electron.getZoomFactor(),
    );
    useEffect(() => {
        const update = () => setZoomFactor(window.electron.getZoomFactor());
        window.addEventListener("resize", update);
        return () => window.removeEventListener("resize", update);
    }, []);
    return zoomFactor;
}

// eslint-disable-next-line max-lines-per-function
export default function TitleBar({
    showControls,
    variant = "main",
}: {
    showControls?: boolean;
    /** "settings" is a minimal bar: no version, update check, file controls or file path. */
    variant?: "main" | "settings";
}) {
    const { t } = useTolgee();
    const isTouch = useIsTouchMode();
    // Touch mode in the editor: the toolbar's tabs take the middle of this row (one row of chrome)
    const tabsInTitleBar = isTouch && variant === "main" && !!showControls;
    const showFilePath = variant === "main" && !tabsInTitleBar;
    // In a browser there are no traffic lights, native menu or window buttons.
    const isMacOS = window.electron.isMacOS && !isWebBuild;
    const showWindowControls = !isMacOS && !isWebBuild;
    const { uiSettings } = useUiSettingsStore();
    const zoomFactor = usePageZoomFactor();
    const openWebWelcome = useWebWelcomeStore((state) => state.setOpen);

    const [dbPath, setDbPath] = useState<string>("");
    const [dbPathError, setDbPathError] = useState<boolean>(false);
    const [versionCheckMounted, setVersionCheckMounted] = useState(false);

    useEffect(() => {
        if (!VersionChecker || variant !== "main") return;
        const timer = setTimeout(() => setVersionCheckMounted(true), 0);
        return () => clearTimeout(timer);
    }, [variant]);

    useEffect(() => {
        if (!showFilePath) return;
        const fetchDbPath = async () => {
            try {
                const path = await window.electron.databaseGetPath();
                setDbPath(path);
            } catch (error) {
                setDbPath(
                    "Failed to fetch .dots file path! Fully quit the app and try again. If the issue persists, please reach out to support",
                );
                setDbPathError(true);
                console.error("Error fetching database path:", error);
            }
        };

        void fetchDbPath();
    }, [showFilePath]);

    const displayDbPath = uiSettings.showFullDatabasePath
        ? dbPath
        : (dbPath
              .split(/[/\\]/)
              .filter((segment) => segment.length > 0)
              .pop() ?? dbPath);

    return (
        <>
            {dbPathError && (
                <Suspense fallback={null}>
                    <DbPathErrorDialog
                        open={dbPathError}
                        onDismiss={() => setDbPathError(false)}
                    />
                </Suspense>
            )}
            <div
                className={clsx(
                    "main-app-titlebar text-text grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-12",
                    isMacOS && "titlebar-mac",
                )}
                // The traffic lights ignore page zoom, so the bar does too or they drift apart.
                style={isMacOS ? { zoom: 1 / zoomFactor } : undefined}
            >
                <div className="titlebar-leading touch:gap-8 touch:px-12 touch:py-6 flex items-center gap-20 px-24 py-8">
                    {WebFileMenu && variant === "main" && (
                        <Suspense fallback={null}>
                            <WebFileMenu />
                        </Suspense>
                    )}
                    {showWindowControls && (
                        <button
                            className="titlebar-button hover:text-accent touch:flex touch:size-44 touch:items-center touch:justify-center cursor-pointer outline-hidden duration-150 ease-out focus-visible:-translate-y-4"
                            aria-label={t("titlebar.menu")}
                            onClick={() => {
                                window.electron.openMenu();
                            }}
                        >
                            <ListIcon size={18} />
                        </button>
                    )}
                    <div className="flex items-center gap-12">
                        <MarcherLogo
                            width={8}
                            height={21}
                            className="text-accent"
                        />
                        {/* Touch mode: the logo alone, to leave the row for the toolbar tabs */}
                        <p className="text-body touch:hidden min-w-0 leading-none">
                            OpenMarch
                        </p>
                        {variant === "main" && (
                            <>
                                <p className="text-body touch:hidden leading-none opacity-50">
                                    {currentVersion}
                                    {webChannel === "nightly" && " nightly"}
                                </p>
                                {isWebBuild && (
                                    <button
                                        type="button"
                                        className="touch:hidden bg-accent hover:bg-accent/80 focus-visible:ring-accent cursor-pointer rounded-full px-8 py-2 text-xs leading-none font-medium text-white outline-hidden duration-150 ease-out focus-visible:ring-2"
                                        onClick={() => openWebWelcome(true)}
                                    >
                                        Web
                                    </button>
                                )}
                                {VersionChecker && versionCheckMounted && (
                                    <Suspense fallback={null}>
                                        <VersionChecker />
                                    </Suspense>
                                )}
                                {showControls && (
                                    <Suspense fallback={null}>
                                        <FileControls />
                                    </Suspense>
                                )}
                            </>
                        )}
                    </div>
                </div>
                {tabsInTitleBar ? (
                    <div
                        ref={setToolbarTabsSlot}
                        className="titlebar-button flex min-w-0 items-center"
                        data-testid="titlebar-toolbar-tabs"
                    />
                ) : (
                    <p className="text-sub truncate text-center">
                        {showFilePath ? displayDbPath : null}
                    </p>
                )}
                <div
                    className={`titlebar-button touch:gap-4 flex items-center gap-12 ${isMacOS ? "pr-24" : ""} ${isWebBuild ? "touch:pr-8 pr-16" : ""}`}
                >
                    {WebSaveStatus && variant === "main" && showControls && (
                        <Suspense fallback={null}>
                            <WebSaveStatus />
                        </Suspense>
                    )}
                    {variant === "main" &&
                        (showControls ? (
                            <Suspense
                                fallback={
                                    <button
                                        type="button"
                                        aria-label={t(
                                            "actions.ui.openCommandPalette",
                                        )}
                                        className="titlebar-button hover:text-accent touch:size-44 touch:[&>svg]:size-24 flex cursor-pointer items-center justify-center"
                                        onClick={() =>
                                            runAction("openCommandPalette")
                                        }
                                    >
                                        <MagnifyingGlassIcon size={18} />
                                    </button>
                                }
                            >
                                <ActionButton
                                    action="openCommandPalette"
                                    aria-label={t(
                                        "actions.ui.openCommandPalette",
                                    )}
                                    className="titlebar-button hover:text-accent touch:size-44 touch:[&>svg]:size-24 flex cursor-pointer items-center justify-center"
                                >
                                    <MagnifyingGlassIcon size={18} />
                                </ActionButton>
                            </Suspense>
                        ) : (
                            <button
                                type="button"
                                aria-label={t("actions.ui.openCommandPalette")}
                                title={t("actions.ui.openCommandPalette")}
                                onClick={() => runAction("openCommandPalette")}
                                className="titlebar-button hover:text-accent touch:size-44 touch:[&>svg]:size-24 flex cursor-pointer items-center justify-center outline-hidden duration-150 ease-out focus-visible:-translate-y-4"
                            >
                                <MagnifyingGlassIcon size={18} />
                            </button>
                        ))}
                    <BugReport />
                    {showWindowControls && (
                        <div className="titlebar-button flex">
                            <button
                                className="hover:text-accent focus-visible:text-accent touch:flex touch:min-h-44 touch:items-center cursor-pointer px-16 py-8 outline-hidden duration-150 ease-out"
                                onClick={() => {
                                    window.electron.minimizeWindow();
                                }}
                            >
                                <MinusIcon size={20} />
                            </button>
                            <button
                                className="hover:text-accent focus-visible:text-accent touch:flex touch:min-h-44 touch:items-center cursor-pointer px-16 py-8 outline-hidden duration-150 ease-out"
                                onClick={() => {
                                    window.electron.maximizeWindow();
                                }}
                            >
                                <SquareIcon size={20} />
                            </button>
                            <button
                                className="hover:text-red focus-visible:text-red touch:flex touch:min-h-44 touch:items-center cursor-pointer px-16 py-8 pr-24 outline-hidden duration-150 ease-out"
                                onClick={() => {
                                    window.electron.closeWindow();
                                }}
                            >
                                <XIcon size={20} />
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </>
    );
}
