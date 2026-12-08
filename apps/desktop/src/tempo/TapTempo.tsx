/**
 * Tempo mode: the Tap tempo button in tempo mode's header and its panel, in two tabs.
 *
 * - Find a tempo: tap along to music you know to see roughly what tempo it is (owner, 2026-11-01),
 *   then put that tempo on the selected counts or the stretch under the playhead.
 * - Tap along (#1555): arms a take; pressing Play starts it (`tapAlongStore.ts`). The panel shows
 *   the take and its review, and stays open until it's kept or discarded.
 *
 * The panel opens on the tab it was left on.
 */
import * as Popover from "@radix-ui/react-popover";
import { useRef } from "react";
import { twMerge } from "tailwind-merge";
import { HandTapIcon, RecordIcon } from "@phosphor-icons/react";
import { T } from "@tolgee/react";
import { ShortcutTooltip } from "@/components/timeline/ShortcutTooltip";
import Shortcut from "@/components/ui/Shortcut";
import tolgee from "@/global/singletons/Tolgee";
import { tapBpm } from "./tapTempoMath";
import { toolButton, withTextBody } from "./TempoToolbar";
import { useTempoUi } from "./tempoUi";
import { useTapAlong, type TapTab } from "./tapAlongStore";
import {
    getButtonClassName,
    TabContent,
    TabItem,
    Tabs,
    TabsList,
} from "@openmarch/ui";
import { POPOVER_CLASS } from "@/components/ui/popupClasses";

export function TapTempo(props: {
    /** The counts "Use" sets, in words ("m. 3–12"), or null when there's nowhere to put it */
    target: string | null;
    onUse: (bpm: number) => void;
    /** Tap along's take or review (TapAlongPanel), shown instead while there is one */
    tapAlong?: React.ReactNode;
}) {
    const phase = useTapAlong((s) => s.phase);
    const tab = useTapAlong((s) => s.tab);
    const taking = phase === "tapping" || phase === "review";
    // armed or tapping: red, as Record path shows it (owner, 2026-12-03), so it's plain that Play
    // will start a take
    const live = phase === "armed" || phase === "tapping";
    /** The tab was changed by a click (not the arrow keys) */
    const clickedTab = useRef(false);
    const open = useTempoUi((s) => s.tapOpen) || phase !== "idle";
    const taps = useTempoUi((s) => s.tapTimes);
    const setOpen = useTempoUi((s) => s.setTapOpen);
    const tap = useTempoUi((s) => s.tap);
    const reset = useTempoUi((s) => s.resetTaps);
    const bpm = tapBpm(taps);
    const rounded = bpm === null ? null : Math.round(bpm);
    const name = tolgee.t("tempoMode.tap.name", "Tap tempo");
    // "Use ♩120", then the counts it goes on in a lighter span, as one sentence
    const muted = (chunk: React.ReactNode) => (
        <span className="text-text-subtitle font-normal">{chunk}</span>
    );
    return (
        <Popover.Root
            open={open}
            // a take or its review stays open until it's kept or discarded
            onOpenChange={(next) => {
                if (taking) return;
                setOpen(next);
                const take = useTapAlong.getState();
                if (!next) take.disarm();
                else if (take.tab === "along") take.arm();
            }}
        >
            <ShortcutTooltip
                closeOnPress
                label={name}
                shortcut="T"
                hint={tolgee.t(
                    "tempoMode.tap.hint",
                    "Tap along to find roughly what tempo the music is",
                )}
            >
                <Popover.Trigger asChild>
                    <button
                        type="button"
                        aria-label={name}
                        data-armed={live || undefined}
                        className={toolButton(
                            open && !live,
                            false,
                            live ? "border-red text-red" : undefined,
                        )}
                    >
                        {live ? (
                            <RecordIcon
                                size={12}
                                weight="fill"
                                aria-hidden
                                className="text-red"
                            />
                        ) : (
                            <HandTapIcon size={12} aria-hidden />
                        )}
                        <span className="@max-[860px]:hidden">{name}</span>
                    </button>
                </Popover.Trigger>
            </ShortcutTooltip>
            <Popover.Portal>
                <Popover.Content
                    side="top"
                    align="start"
                    sideOffset={6}
                    collisionPadding={8}
                    data-testid="tap-tempo"
                    // a long review scrolls inside it, with Keep and Discard below
                    className={twMerge(
                        POPOVER_CLASS,
                        "z-[100] flex max-h-[var(--radix-popover-content-available-height)] w-320 flex-col gap-8",
                        live && "border-red",
                    )}
                    onPointerDown={(e) => e.stopPropagation()}
                    // the T key taps; focus stays where it was so Space still plays
                    onOpenAutoFocus={(e) => e.preventDefault()}
                    // ...nor goes back to the toolbar button on close: Space would press it (and
                    // reopen the panel, armed) instead of playing
                    onCloseAutoFocus={(e) => e.preventDefault()}
                    // it stays open (above the toolbar, clear of the lanes) while counts are
                    // selected and played: the toolbar button or Esc closes it
                    onInteractOutside={(e) => e.preventDefault()}
                >
                    {taking ? (
                        props.tapAlong
                    ) : (
                        // the app's tabs (as in the Field edit panel), across the panel's top
                        <Tabs
                            value={tab}
                            onValueChange={(value) => {
                                const take = useTapAlong.getState();
                                take.setTab(value as TapTab);
                                setOpen(true);
                                if (value === "along") take.arm();
                                else take.disarm();
                                // a clicked tab lets go of focus, so Space plays rather than
                                // pressing it again; arrow keys between tabs keep it
                                if (clickedTab.current)
                                    (
                                        document.activeElement as HTMLElement | null
                                    )?.blur();
                                clickedTab.current = false;
                            }}
                            className="gap-0"
                        >
                            <TabsList className="-mx-12 -mt-8 px-2">
                                <TabItem
                                    value="along"
                                    data-testid="tap-tab-along"
                                    onPointerDown={() => {
                                        clickedTab.current = true;
                                    }}
                                >
                                    {tolgee.t(
                                        "tempoMode.tap.alongTab",
                                        "Tap along",
                                    )}
                                </TabItem>
                                <TabItem
                                    value="find"
                                    data-testid="tap-tab-find"
                                    onPointerDown={() => {
                                        clickedTab.current = true;
                                    }}
                                >
                                    {tolgee.t(
                                        "tempoMode.tap.findTab",
                                        "Find a tempo",
                                    )}
                                </TabItem>
                                {tab === "find" && taps.length > 0 && (
                                    <span className="text-text-subtitle text-sub ml-auto self-center pr-10">
                                        {tolgee.t(
                                            "tempoMode.tap.count",
                                            "{count, plural, one {# tap} other {# taps}}",
                                            { count: taps.length },
                                        )}
                                    </span>
                                )}
                            </TabsList>
                            <TabContent
                                value={tab}
                                className="flex flex-col gap-8 pt-8"
                            >
                                {phase !== "idle" ? (
                                    props.tapAlong
                                ) : (
                                    <>
                                        <div
                                            data-testid="tap-tempo-bpm"
                                            className="text-h3 text-center leading-[32px] font-bold tabular-nums"
                                        >
                                            {/* i18n-ignore: a quarter note and a number (or a dash), the same in every language */}
                                            {rounded === null
                                                ? "♩ –"
                                                : `♩${rounded}`}
                                        </div>
                                        <div className="text-text-subtitle text-sub -mt-4 text-center">
                                            {bpm === null ? (
                                                <span className="inline-flex items-center gap-4">
                                                    <T
                                                        keyName="tempoMode.tap.instructions"
                                                        defaultValue="Tap <key></key> or the button on each beat"
                                                        params={{
                                                            key: () => (
                                                                <Shortcut action="tapTempo" />
                                                            ),
                                                        }}
                                                    />
                                                </span>
                                            ) : (
                                                tolgee.t(
                                                    "tempoMode.tap.average",
                                                    "Average {bpm} · starts over after 2 s",
                                                    { bpm: bpm.toFixed(1) },
                                                )
                                            )}
                                        </div>
                                        <button
                                            type="button"
                                            aria-label={tolgee.t(
                                                "tempoMode.tap.tap",
                                                "Tap",
                                            )}
                                            // No press bounce: it would jump on every beat you tap
                                            className={withTextBody(
                                                getButtonClassName({
                                                    variant: "secondary",
                                                    className:
                                                        "border-accent text-accent w-full select-none enabled:hover:translate-y-0 enabled:focus-visible:translate-y-0 enabled:active:translate-y-0",
                                                }),
                                            )}
                                            // on press, not on release: a click lands later than the beat it's for
                                            onPointerDown={(e) => {
                                                e.preventDefault();
                                                tap(e.timeStamp);
                                            }}
                                        >
                                            {tolgee.t(
                                                "tempoMode.tap.tap",
                                                "Tap",
                                            )}
                                        </button>
                                        <div className="flex gap-8">
                                            <button
                                                type="button"
                                                className={toolButton()}
                                                disabled={taps.length === 0}
                                                onClick={(e) => {
                                                    reset();
                                                    // Space plays, never re-presses this
                                                    e.currentTarget.blur();
                                                }}
                                            >
                                                {tolgee.t(
                                                    "tempoMode.tap.reset",
                                                    "Reset",
                                                )}
                                            </button>
                                            <ShortcutTooltip
                                                closeOnPress
                                                label={
                                                    props.target
                                                        ? tolgee.t(
                                                              "tempoMode.tap.setTarget",
                                                              "Set {target} to ♩{bpm}",
                                                              {
                                                                  target: props.target,
                                                                  bpm:
                                                                      rounded ??
                                                                      "–",
                                                              },
                                                          )
                                                        : tolgee.t(
                                                              "tempoMode.tap.selectFirst",
                                                              "Select some counts first",
                                                          )
                                                }
                                                hint={tolgee.t(
                                                    "tempoMode.tap.useHint",
                                                    "A steady tempo on the selected counts, or else on the tempo stretch under the playhead",
                                                )}
                                            >
                                                {/* a disabled button gets no hover, so the box around it takes the
                                tooltip: "Select some counts first" still shows */}
                                                <span className="flex flex-1">
                                                    <button
                                                        type="button"
                                                        data-testid="tap-tempo-use"
                                                        className={toolButton(
                                                            true,
                                                            false,
                                                            "flex-1 justify-center disabled:pointer-events-none",
                                                        )}
                                                        disabled={
                                                            rounded === null ||
                                                            !props.target
                                                        }
                                                        onClick={(e) => {
                                                            e.currentTarget.blur();
                                                            if (
                                                                rounded !== null
                                                            )
                                                                props.onUse(
                                                                    rounded,
                                                                );
                                                        }}
                                                    >
                                                        {rounded === null &&
                                                        !props.target ? (
                                                            tolgee.t(
                                                                "tempoMode.tap.use",
                                                                "Use",
                                                            )
                                                        ) : rounded === null ? (
                                                            <T
                                                                keyName="tempoMode.tap.useOn"
                                                                defaultValue="Use <muted>on {target}</muted>"
                                                                params={{
                                                                    target: props.target,
                                                                    muted,
                                                                }}
                                                            />
                                                        ) : !props.target ? (
                                                            tolgee.t(
                                                                "tempoMode.tap.useBpm",
                                                                "Use ♩{bpm}",
                                                                {
                                                                    bpm: rounded,
                                                                },
                                                            )
                                                        ) : (
                                                            <T
                                                                keyName="tempoMode.tap.useBpmOn"
                                                                defaultValue="Use ♩{bpm} <muted>on {target}</muted>"
                                                                params={{
                                                                    bpm: rounded,
                                                                    target: props.target,
                                                                    muted,
                                                                }}
                                                            />
                                                        )}
                                                    </button>
                                                </span>
                                            </ShortcutTooltip>
                                        </div>
                                    </>
                                )}
                            </TabContent>
                        </Tabs>
                    )}
                </Popover.Content>
            </Popover.Portal>
        </Popover.Root>
    );
}
