import {
    MinusIcon,
    SquareIcon,
    ListIcon,
    XIcon,
    MagnifyingGlassIcon,
    QuestionIcon,
} from "@phosphor-icons/react";
import BugReport from "./BugReport";
import { lazy, Suspense, useEffect, useState } from "react";
import { version as currentVersion } from "../../../package.json";
import { useTranslate } from "@tolgee/react";
import { useIsTouchMode } from "@/stores/InputModeStore";
import { setToolbarTabsSlot } from "./toolbarSlot";
import clsx from "clsx";
import { useUiSettingsStore } from "@/stores/UiSettingsStore";
import MarcherLogo from "@/components/MarcherLogo";
import { isWebBuild, webChannel } from "@/utilities/webBuild";
import { useWorkingCopyStatus } from "@/hooks/useWorkingCopyStatus";
import { useWebWelcomeStore } from "@/stores/WebWelcomeStore";
import { getInitialBootstrap } from "@/global/bootstrap";
import { runAction } from "@/shortcuts/registry";

const ActionButton = lazy(() => import("@/shortcuts/ActionButton"));
const UpdatePill = lazy(() => import("@/updates/UpdatePill"));
const AgentIndicator = lazy(() => import("@/agents/AgentIndicator"));
const FileControls = lazy(() => import("./FileControls"));
const WebFileMenu = lazy(() => import("./WebFileMenu"));
const WebSaveStatus = lazy(() => import("../web/WebSaveStatus"));
const WorkingCopySaveStatus = lazy(
    () => import("../workingCopy/WorkingCopySaveStatus"),
);
const DbPathErrorDialog = lazy(() => import("./DbPathErrorDialog"));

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

type TitleBarProps =
    | {
          showControls?: boolean;
          /** "settings" is a minimal bar: no version, update check, file controls or file path. */
          variant?: "main" | "settings";
          windowTitle?: undefined;
      }
    | {
          /** A secondary window's title, such as the 3D View's. */
          windowTitle: string;
          isMacOS: boolean;
      };

/**
 * The app's title bar. With `windowTitle` it renders the slim bar for a
 * secondary window (the 3D View): the logo and the title, with the window
 * controls drawn by the system. That bar doesn't touch `window.electron`,
 * which secondary windows don't have, and makes no network requests.
 */
export default function TitleBar(props: TitleBarProps) {
    if (props.windowTitle !== undefined) {
        return (
            <SecondaryWindowTitleBar
                title={props.windowTitle}
                isMacOS={props.isMacOS}
            />
        );
    }
    return (
        <EditorTitleBar
            showControls={props.showControls}
            variant={props.variant}
        />
    );
}

function SecondaryWindowTitleBar({
    title,
    isMacOS,
}: {
    title: string;
    isMacOS: boolean;
}) {
    return (
        <div
            className="main-app-titlebar text-text relative flex h-fit w-full items-center"
            // Leave room for the system's window controls overlay. On Linux
            // they follow the desktop's layout (Electron 43+), so they can sit
            // on the left, the right or both.
            style={{
                paddingLeft: "env(titlebar-area-x, 0px)",
                paddingRight:
                    "calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw))",
            }}
        >
            <div
                className={`flex min-w-0 items-center gap-12 px-24 py-8 ${isMacOS ? "ml-64" : ""}`}
            >
                <MarcherLogo width={8} height={21} className="text-accent" />
                <p className="text-body min-w-0 truncate leading-none">
                    {title}
                </p>
            </div>
        </div>
    );
}

// eslint-disable-next-line max-lines-per-function
function EditorTitleBar({
    showControls,
    variant = "main",
}: {
    showControls?: boolean;
    variant?: "main" | "settings";
}) {
    const { t } = useTranslate();
    const isTouch = useIsTouchMode();
    // Touch mode in the editor: the toolbar's tabs take the middle of this row (one row of chrome)
    const tabsInTitleBar = isTouch && variant === "main" && !!showControls;
    const showFilePath = variant === "main" && !tabsInTitleBar;
    // In a browser there are no traffic lights, native menu or window buttons.
    const isMacOS = window.electron.isMacOS && !isWebBuild;
    const showWindowControls = !isMacOS && !isWebBuild;
    const showFullDatabasePath = useUiSettingsStore(
        (s) => s.uiSettings.showFullDatabasePath,
    );
    const zoomFactor = usePageZoomFactor();
    const openWebWelcome = useWebWelcomeStore((state) => state.setOpen);

    const initialBootstrap = getInitialBootstrap();
    const [dbPath, setDbPath] = useState<string>(() =>
        initialBootstrap && !initialBootstrap.databaseIsReady
            ? ""
            : (initialBootstrap?.databasePath ?? ""),
    );
    // The path stays shown as unavailable after its error dialog is dismissed
    const [dbPathUnavailable, setDbPathUnavailable] = useState(false);
    const [dbPathDialogOpen, setDbPathDialogOpen] = useState(false);

    useEffect(() => {
        if (!showFilePath) return;
        if (initialBootstrap && !initialBootstrap.databaseIsReady) return;
        const fetchDbPath = async () => {
            try {
                const path = await window.electron.databaseGetPath();
                setDbPath(path);
                setDbPathUnavailable(false);
            } catch (error) {
                setDbPath("");
                setDbPathUnavailable(true);
                setDbPathDialogOpen(true);
                console.error("Error fetching database path:", error);
            }
        };

        void fetchDbPath();
    }, [showFilePath, initialBootstrap]);

    // A working copy reports the show file, which Save As can change (ADR 0018).
    const workingCopyStatus = useWorkingCopyStatus();
    const showPath = workingCopyStatus?.showPath ?? dbPath;
    const displayDbPath = dbPathUnavailable
        ? t("titlebar.databasePathUnavailable")
        : showFullDatabasePath
          ? showPath
          : (showPath
                .split(/[/\\]/)
                .filter((segment) => segment.length > 0)
                .pop() ?? showPath);

    return (
        <>
            {dbPathDialogOpen && (
                <Suspense fallback={null}>
                    <DbPathErrorDialog
                        open={dbPathDialogOpen}
                        onDismiss={() => setDbPathDialogOpen(false)}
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
                    {isWebBuild && variant === "main" && (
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
                            {/* i18n-ignore: product name, the same in every language */}
                            OpenMarch
                        </p>
                        {variant === "main" && (
                            <>
                                <p className="text-body touch:hidden leading-none opacity-50">
                                    {currentVersion}
                                    {(webChannel === "nightly" ||
                                        webChannel === "preview" ||
                                        webChannel === "examples" ||
                                        webChannel === "lab") &&
                                        ` ${webChannel}`}
                                </p>
                                {isWebBuild && (
                                    <button
                                        type="button"
                                        className="touch:hidden bg-accent hover:bg-accent/80 focus-visible:ring-accent text-sub cursor-pointer rounded-full px-8 py-2 leading-none font-medium text-white outline-hidden duration-150 ease-out focus-visible:ring-2"
                                        onClick={() => openWebWelcome(true)}
                                    >
                                        {t("titlebar.webBadge")}
                                    </button>
                                )}
                                {!isWebBuild && (
                                    <Suspense fallback={null}>
                                        <UpdatePill />
                                    </Suspense>
                                )}
                                {!isWebBuild && showControls && (
                                    <Suspense fallback={null}>
                                        <AgentIndicator />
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
                    {isWebBuild && variant === "main" && showControls && (
                        <Suspense fallback={null}>
                            <WebSaveStatus />
                        </Suspense>
                    )}
                    {!isWebBuild &&
                        variant === "main" &&
                        showControls &&
                        workingCopyStatus && (
                            <Suspense fallback={null}>
                                <WorkingCopySaveStatus
                                    status={workingCopyStatus}
                                />
                            </Suspense>
                        )}
                    {variant === "main" && (
                        <Suspense
                            fallback={
                                <button
                                    type="button"
                                    aria-label={t(
                                        "actions.ui.openCommandPalette",
                                    )}
                                    onClick={() =>
                                        runAction("openCommandPalette")
                                    }
                                    className="titlebar-button hover:text-accent touch:size-44 touch:[&>svg]:size-24 flex cursor-pointer items-center justify-center"
                                >
                                    <MagnifyingGlassIcon size={18} />
                                </button>
                            }
                        >
                            <ActionButton
                                action="openCommandPalette"
                                aria-label={t("actions.ui.openCommandPalette")}
                                className="titlebar-button hover:text-accent touch:size-44 touch:[&>svg]:size-24 flex cursor-pointer items-center justify-center"
                            >
                                <MagnifyingGlassIcon size={18} />
                            </ActionButton>
                        </Suspense>
                    )}
                    {/* Touch editor: the toolbar tabs need the room; Help is in the ☰ menu (fork #1075) */}
                    {!tabsInTitleBar && (
                        <Suspense
                            fallback={
                                <button
                                    type="button"
                                    aria-label={t("actions.ui.openHelp")}
                                    onClick={() => runAction("openHelp")}
                                    className="titlebar-button hover:text-accent touch:size-44 touch:[&>svg]:size-24 flex cursor-pointer items-center justify-center"
                                    data-testid="titlebar-help"
                                >
                                    <QuestionIcon size={18} />
                                </button>
                            }
                        >
                            <ActionButton
                                action="openHelp"
                                aria-label={t("actions.ui.openHelp")}
                                className="titlebar-button hover:text-accent touch:size-44 touch:[&>svg]:size-24 flex cursor-pointer items-center justify-center"
                                data-testid="titlebar-help"
                            >
                                <QuestionIcon size={18} />
                            </ActionButton>
                        </Suspense>
                    )}
                    <BugReport />
                    {showWindowControls && (
                        <div className="titlebar-button flex">
                            <button
                                className="hover:text-accent focus-visible:text-accent touch:flex touch:min-h-44 touch:items-center cursor-pointer px-16 py-8 outline-hidden duration-150 ease-out"
                                aria-label={t("titlebar.window.minimize")}
                                onClick={() => {
                                    window.electron.minimizeWindow();
                                }}
                            >
                                <MinusIcon size={20} />
                            </button>
                            <button
                                className="hover:text-accent focus-visible:text-accent touch:flex touch:min-h-44 touch:items-center cursor-pointer px-16 py-8 outline-hidden duration-150 ease-out"
                                aria-label={t("titlebar.window.maximize")}
                                onClick={() => {
                                    window.electron.maximizeWindow();
                                }}
                            >
                                <SquareIcon size={20} />
                            </button>
                            <button
                                className="hover:text-red focus-visible:text-red touch:flex touch:min-h-44 touch:items-center cursor-pointer px-16 py-8 pr-24 outline-hidden duration-150 ease-out"
                                aria-label={t("titlebar.window.close")}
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
