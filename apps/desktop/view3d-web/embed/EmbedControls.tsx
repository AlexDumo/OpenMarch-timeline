/**
 * TEMPORARY (see ../host.ts). The embed's only controls, along the bottom:
 * play or pause, a scrubber over the whole show with the set and count
 * there, and fullscreen. No music, so no mute. It also feeds the host the
 * window's pages, as the web preview's title bar does.
 *
 * Keys: Space plays or pauses and F toggles fullscreen; the arrow keys move
 * the scrubber once it has focus.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
    CornersInIcon,
    CornersOutIcon,
    PauseIcon,
    PlayIcon,
} from "@phosphor-icons/react";
import { Button, Slider } from "@openmarch/ui";
import { useTimingObjects } from "@/hooks/useTimingObjects";
import {
    pageCountAt,
    type PageCount,
} from "@/view3d/window/overlay/readoutMath";
import { requestDraw } from "@/view3d/window/drawWake";
import { host } from "../host";

function useHost<T>(read: () => T): T {
    return useSyncExternalStore((listener) => host.subscribe(listener), read);
}

/** `m:ss` for the scrubber's spoken value. */
function formatClock(ms: number): string {
    const total = Math.max(0, Math.round(ms / 1000));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** "Set 2A", plus "5/16" once the set has counts. */
export function readoutText(current: PageCount | null): {
    set: string;
    count: string | null;
    spoken: string;
} {
    if (!current) return { set: "", count: null, spoken: "" };
    const set = `Set ${current.pageName}`;
    if (current.total === 0) return { set, count: null, spoken: set };
    return {
        set,
        count: `${current.count}/${current.total}`,
        spoken: `${set}, count ${current.count} of ${current.total}`,
    };
}

/** Whether this page may go fullscreen: not on iPhone, nor in a frame without `allow="fullscreen"`. */
function canFullscreen(): boolean {
    return (
        typeof document.documentElement.requestFullscreen === "function" &&
        document.fullscreenEnabled
    );
}

function useFullscreen() {
    const [isFullscreen, setIsFullscreen] = useState(
        () => !!document.fullscreenElement,
    );
    useEffect(() => {
        const onChange = () => setIsFullscreen(!!document.fullscreenElement);
        document.addEventListener("fullscreenchange", onChange);
        return () => document.removeEventListener("fullscreenchange", onChange);
    }, []);
    const toggle = () => {
        const request = document.fullscreenElement
            ? document.exitFullscreen()
            : document.documentElement.requestFullscreen({
                  navigationUI: "hide",
              });
        request.catch((error: unknown) =>
            console.warn("Fullscreen failed", error),
        );
    };
    return { isFullscreen, toggle };
}

export default function EmbedControls({
    containerRef,
}: {
    /** Gets the bar's element, which the opening view keeps the field above. */
    containerRef?: (element: HTMLDivElement | null) => void;
}) {
    const { pages } = useTimingObjects();
    const playing = useHost(() => host.playing);
    const endMs = useHost(() => host.endMs);
    const { isFullscreen, toggle: toggleFullscreen } = useFullscreen();
    const fullscreenAllowed = useState(canFullscreen)[0];

    // The host plays the pages the window reads, timed as the window times them.
    useEffect(() => {
        host.setPages(
            pages.map((page) => ({
                id: page.id,
                order: page.order,
                endMs: (page.timestamp + page.duration) * 1000,
            })),
        );
    }, [pages]);

    // The show time, every frame while playing; React renders only on change
    // of a whole 50 ms step or of the readout.
    const [showMs, setShowMs] = useState(0);
    const [current, setCurrent] = useState<PageCount | null>(null);
    const pagesRef = useRef(pages);
    pagesRef.current = pages;
    useEffect(() => {
        let frame = 0;
        const update = () => {
            const now = host.showMs();
            setShowMs((prev) => (Math.abs(prev - now) >= 50 ? now : prev));
            const next = pageCountAt(pagesRef.current, now);
            setCurrent((prev) =>
                prev &&
                next &&
                prev.pageId === next.pageId &&
                prev.count === next.count &&
                prev.pageName === next.pageName &&
                prev.total === next.total
                    ? prev
                    : next,
            );
            frame = requestAnimationFrame(update);
        };
        update();
        return () => cancelAnimationFrame(frame);
    }, []);

    // A scrub while playing pauses, and plays on when let go.
    const resumeAfterScrub = useRef(false);
    const seek = (ms: number) => {
        if (host.playing) resumeAfterScrub.current = true;
        host.seek(ms);
        setShowMs(ms);
        requestDraw(300);
    };
    const endScrub = () => {
        if (resumeAfterScrub.current) {
            resumeAfterScrub.current = false;
            host.togglePlaying();
        }
    };

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.repeat || event.ctrlKey || event.metaKey || event.altKey)
                return;
            if (event.key === " ") {
                event.preventDefault();
                host.togglePlaying();
            } else if (event.key.toLowerCase() === "f" && canFullscreen()) {
                event.preventDefault();
                toggleFullscreen();
            }
        };
        window.addEventListener("keydown", onKeyDown, { capture: true });
        return () =>
            window.removeEventListener("keydown", onKeyDown, {
                capture: true,
            });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const readout = readoutText(current);
    const ready = pages.length > 0 && endMs > 0;
    const iconButton =
        "size-36 shrink-0 p-0 touch:size-44 enabled:hover:translate-y-0 enabled:focus-visible:translate-y-0 enabled:active:translate-y-0";

    return (
        <div
            className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center p-8 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
            data-testid="embed-controls"
        >
            <div
                ref={containerRef}
                role="group"
                aria-label="Playback"
                className="border-stroke bg-modal backdrop-blur-32 rounded-6 shadow-modal text-text pointer-events-auto flex w-full max-w-[60rem] flex-wrap items-center gap-x-8 gap-y-4 border p-6 min-[480px]:flex-nowrap"
            >
                <Button
                    variant="primary"
                    content="icon"
                    className={iconButton}
                    disabled={!ready}
                    onClick={() => host.togglePlaying()}
                    aria-label={playing ? "Pause" : "Play"}
                    title={playing ? "Pause (Space)" : "Play (Space)"}
                    data-testid="embed-play"
                >
                    {playing ? (
                        <PauseIcon size={18} weight="fill" />
                    ) : (
                        <PlayIcon size={18} weight="fill" />
                    )}
                </Button>
                <div
                    className="text-sub flex min-w-0 shrink-0 items-baseline gap-8 font-mono tabular-nums min-[480px]:order-last min-[480px]:w-[9.5rem] min-[480px]:justify-end"
                    aria-live="off"
                    data-testid="embed-readout"
                    data-page-id={current?.pageId ?? ""}
                >
                    <span className="text-text truncate font-medium">
                        {readout.set}
                    </span>
                    {readout.count && (
                        <span className="text-text/60">{readout.count}</span>
                    )}
                </div>
                {fullscreenAllowed && (
                    <Button
                        variant="ghost"
                        content="icon"
                        className={`${iconButton} text-text enabled:hover:bg-text/10 ml-auto min-[480px]:order-last min-[480px]:ml-0`}
                        onClick={toggleFullscreen}
                        aria-label={
                            isFullscreen ? "Exit fullscreen" : "Fullscreen"
                        }
                        title={
                            isFullscreen
                                ? "Exit fullscreen (F)"
                                : "Fullscreen (F)"
                        }
                        data-testid="embed-fullscreen"
                    >
                        {isFullscreen ? (
                            <CornersInIcon size={18} />
                        ) : (
                            <CornersOutIcon size={18} />
                        )}
                    </Button>
                )}
                <Slider
                    aria-label="Show position"
                    aria-valuetext={
                        readout.spoken
                            ? `${readout.spoken}, ${formatClock(showMs)}`
                            : formatClock(showMs)
                    }
                    className="order-last h-36 w-full min-w-0 basis-full min-[480px]:order-none min-[480px]:flex-1 min-[480px]:basis-auto"
                    min={0}
                    max={Math.max(endMs, 1)}
                    step={100}
                    value={[Math.min(showMs, endMs)]}
                    disabled={!ready}
                    onValueChange={([ms]) => seek(ms)}
                    onValueCommit={endScrub}
                    data-testid="embed-scrubber"
                />
            </div>
        </div>
    );
}
