import { Button, ListItem } from "@openmarch/ui";
import TitleBar from "../titlebar/TitleBar";
import clsx from "clsx";
import {
    DiscordLogoIcon,
    FolderIcon,
    GearSixIcon,
    GithubLogoIcon,
    LightbulbIcon,
    PatreonLogoIcon,
    PlusIcon,
    TShirtIcon,
} from "@phosphor-icons/react";
import {
    lazy,
    Suspense,
    useCallback,
    useEffect,
    useState,
    type KeyboardEvent,
} from "react";
import { T } from "@tolgee/react";
import { runAction } from "@/shortcuts/registry";
import FilesContent from "./files/FilesContent";
import { isWebBuild } from "@/utilities/webBuild";
import { ensureFullEnTranslations } from "@/global/singletons/Tolgee";
import {
    clearNewShowDialogSessionFlag,
    OPEN_NEW_SHOW_DIALOG_EVENT,
    requestOpenNewShowDialog,
    shouldOpenNewShowDialogFromSession,
} from "@/utilities/openNewShowDialog";

const WebShowLibrary = isWebBuild
    ? lazy(() =>
          ensureFullEnTranslations().then(
              () => import("../web/WebShowLibrary"),
          ),
      )
    : null;
const LearnContent = lazy(() =>
    ensureFullEnTranslations().then(() => import("./learn/LearnContent")),
);
const NewShowDialogWithQuery = lazy(() =>
    ensureFullEnTranslations().then(() => import("./NewShowDialogWithQuery")),
);
const Toaster = lazy(() => import("../ui/Toaster"));

interface LaunchPageProps {
    setDatabaseIsReady: (isReady: boolean) => void;
}

type LaunchTab = "files" | "learn";

export default function LaunchPage({ setDatabaseIsReady }: LaunchPageProps) {
    const [selectedTab, setSelectedTab] = useState<LaunchTab>("files");
    const [newShowOpen, setNewShowOpen] = useState(false);
    const [toasterMounted, setToasterMounted] = useState(false);

    useEffect(() => {
        const timer = setTimeout(() => setToasterMounted(true), 0);
        return () => clearTimeout(timer);
    }, []);

    const openNewShowDialog = useCallback(() => {
        setNewShowOpen(true);
    }, []);

    useEffect(() => {
        const tryOpenFromPending = async () => {
            const pendingFromStore =
                (await window.electron.getPendingNewShowDialog()) === true;
            const pendingFromSession = shouldOpenNewShowDialogFromSession();

            if (pendingFromStore || pendingFromSession) {
                if (pendingFromStore) {
                    await window.electron.clearPendingNewShowDialog();
                }
                clearNewShowDialogSessionFlag();
                openNewShowDialog();
            }
        };

        void tryOpenFromPending();

        const handleOpenEvent = () => openNewShowDialog();
        window.addEventListener(OPEN_NEW_SHOW_DIALOG_EVENT, handleOpenEvent);

        const unsubscribe = window.electron.onNewShowOpen(() => {
            openNewShowDialog();
        });

        return () => {
            window.removeEventListener(
                OPEN_NEW_SHOW_DIALOG_EVENT,
                handleOpenEvent,
            );
            unsubscribe?.();
        };
    }, [openNewShowDialog]);

    const handleCreated = useCallback(() => {
        void Promise.all([
            import("@/queryClient"),
            import("@/hooks/useDatabaseReady"),
        ]).then(([{ queryClient }, { databaseReadyQueryOptions }]) =>
            queryClient.invalidateQueries({
                queryKey: databaseReadyQueryOptions().queryKey,
            }),
        );
        setDatabaseIsReady(true);
    }, [setDatabaseIsReady]);

    return (
        <div className="from-bg-1 to-accent flex h-full min-h-0 w-full flex-col bg-linear-to-br from-[60%] to-[150%]">
            <TitleBar />
            <div
                className={clsx(
                    "text-text z-10 flex h-full min-h-0 w-full min-w-0 gap-8 p-8",
                )}
            >
                <Sidebar
                    setDatabaseIsReady={setDatabaseIsReady}
                    onCreateNew={() => void requestOpenNewShowDialog()}
                    selectedTab={selectedTab}
                    onSelectTab={setSelectedTab}
                />
                {/* The web editor lists the shows kept in this browser */}
                {selectedTab === "files" &&
                    (WebShowLibrary ? (
                        <Suspense fallback={null}>
                            <WebShowLibrary />
                        </Suspense>
                    ) : (
                        <FilesContent />
                    ))}
                {selectedTab === "learn" && (
                    <Suspense fallback={null}>
                        <LearnContent />
                    </Suspense>
                )}
            </div>

            {newShowOpen && (
                <Suspense fallback={null}>
                    <NewShowDialogWithQuery
                        open={newShowOpen}
                        onOpenChange={setNewShowOpen}
                        onCreated={handleCreated}
                    />
                </Suspense>
            )}
            {toasterMounted && (
                <Suspense fallback={null}>
                    <Toaster />
                </Suspense>
            )}
        </div>
    );
}

function Sidebar({
    setDatabaseIsReady,
    onCreateNew,
    selectedTab,
    onSelectTab,
}: LaunchPageProps & {
    onCreateNew: () => void;
    selectedTab: LaunchTab;
    onSelectTab: (tab: LaunchTab) => void;
}) {
    async function handleOpenExisting() {
        console.log("Opening existing file...");
        try {
            const dataBaseIsReady = await window.electron.databaseLoad();
            console.log("Database load result:", dataBaseIsReady);

            if (dataBaseIsReady === 200) {
                setDatabaseIsReady(true);
            }
        } catch (error) {
            console.error("Error opening existing file:", error);
        }
    }

    const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
        if (
            event.key === "ArrowDown" ||
            event.key === "ArrowUp" ||
            event.key === "ArrowLeft" ||
            event.key === "ArrowRight"
        ) {
            event.preventDefault();
            onSelectTab(selectedTab === "files" ? "learn" : "files");
        } else if (event.key === "Home") {
            event.preventDefault();
            onSelectTab("files");
        } else if (event.key === "End") {
            event.preventDefault();
            onSelectTab("learn");
        }
    };

    return (
        <div
            role="tablist"
            className="bg-fg-1 border-stroke rounded-6 flex h-full w-[350px] flex-col justify-between border p-12"
        >
            <section className="flex flex-col gap-12">
                <p className="text-body text-text/60">
                    <T keyName="launchpage.title" />
                </p>
                <div className="flex min-w-0 gap-8">
                    <Button
                        className="h-fit w-full min-w-0 flex-shrink px-8 leading-tight"
                        onClick={onCreateNew}
                    >
                        <PlusIcon size={24} className="flex-shrink-0" />
                        <span className="h-fit min-w-0 leading-tight break-words">
                            <T keyName="launchpage.files.createNew" />
                        </span>
                    </Button>
                    <Button
                        onClick={() => void handleOpenExisting()}
                        className="h-fit w-full min-w-0 flex-shrink px-8 leading-tight"
                        variant="secondary"
                    >
                        <FolderIcon size={24} className="flex-shrink-0" />
                        <span className="h-fit min-w-0 leading-tight break-words">
                            <T keyName="launchpage.files.openFile" />
                        </span>
                    </Button>
                </div>
                <div className="flex min-w-0 flex-col">
                    <button
                        type="button"
                        role="tab"
                        aria-selected={selectedTab === "files"}
                        data-state={
                            selectedTab === "files" ? "active" : "inactive"
                        }
                        tabIndex={selectedTab === "files" ? 0 : -1}
                        onClick={() => onSelectTab("files")}
                        onKeyDown={handleTabKeyDown}
                    >
                        <ListItem selected={selectedTab === "files"}>
                            <FolderIcon size={24} className="flex-shrink-0" />
                            <span className="min-w-0 break-words">
                                {isWebBuild ? (
                                    <T keyName="web.library.tab" />
                                ) : (
                                    <T keyName="launchpage.files.title" />
                                )}
                            </span>
                        </ListItem>
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={selectedTab === "learn"}
                        data-state={
                            selectedTab === "learn" ? "active" : "inactive"
                        }
                        tabIndex={selectedTab === "learn" ? 0 : -1}
                        onClick={() => onSelectTab("learn")}
                        onKeyDown={handleTabKeyDown}
                    >
                        <ListItem selected={selectedTab === "learn"}>
                            <LightbulbIcon
                                size={24}
                                className="flex-shrink-0"
                            />
                            <span className="min-w-0 break-words">
                                <T keyName="launchpage.learn.title" />
                            </span>
                        </ListItem>
                    </button>
                </div>
            </section>
            <section className="flex flex-col gap-8">
                <div className="flex flex-col">
                    <div className="flex gap-8">
                        <a
                            href="https://discord.gg/eTsQ98uZzq"
                            target="_blank"
                            rel="noreferrer"
                            className={`rounded-6 border-stroke text-text bg-fg-2 hover:border-accent relative mb-8 flex h-[2.5rem] w-full items-center justify-center gap-8 overflow-clip border px-12 duration-150 ease-out`}
                        >
                            <DiscordLogoIcon size={24} />
                        </a>
                        <a
                            href="https://github.com/OpenMarch/OpenMarch"
                            target="_blank"
                            rel="noreferrer"
                            className={`rounded-6 border-stroke text-text bg-fg-2 hover:border-accent relative mb-8 flex h-[2.5rem] w-full items-center justify-center gap-8 overflow-clip border px-12 duration-150 ease-out`}
                        >
                            <GithubLogoIcon size={24} />
                        </a>
                        <a
                            href="https://www.patreon.com/openmarch"
                            target="_blank"
                            rel="noreferrer"
                            className={`rounded-6 border-stroke text-text bg-fg-2 hover:border-accent relative mb-8 flex h-[2.5rem] w-full items-center justify-center gap-8 overflow-clip border px-12 duration-150 ease-out`}
                        >
                            <PatreonLogoIcon size={24} />
                        </a>
                    </div>
                    <a
                        href="https://store.openmarch.com"
                        target="_blank"
                        rel="noreferrer"
                        className={`rounded-6 border-stroke text-text bg-fg-2 hover:border-accent relative mb-8 flex min-h-[2.5rem] w-full min-w-0 items-center justify-start gap-8 overflow-hidden border px-12 duration-150 ease-out`}
                    >
                        <TShirtIcon size={24} className="flex-shrink-0" />
                        <span className="min-w-0 break-words">
                            <T keyName="launchpage.merch" />
                        </span>
                        <div className="bg-accent absolute right-[5%] bottom-[-15%] -z-10 h-[1rem] w-[6rem] rounded-full opacity-75 blur-xl">
                            a
                        </div>
                    </a>
                </div>
                <hr className="border-stroke w-full border" />
                <div className="flex min-w-0 flex-col">
                    <button
                        type="button"
                        onClick={() => void runAction("openSettings")}
                    >
                        <ListItem>
                            <GearSixIcon size={24} className="flex-shrink-0" />
                            <span className="min-w-0 break-words">
                                <T keyName="launchpage.settings.title" />
                            </span>
                        </ListItem>
                    </button>
                </div>
            </section>
        </div>
    );
}
