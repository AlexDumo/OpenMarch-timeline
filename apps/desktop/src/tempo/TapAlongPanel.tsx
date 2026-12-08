/**
 * Tap along (fork #1555): what the Tap tempo panel's Tap along tab shows. Armed: how to start and
 * what pressing Play is. Tapping: the take so far, and presses that didn't count. Once the music
 * stops, the review: what the take found, how it joins the counts around it, the fit's guesses,
 * Follow my taps, tap timing, and Keep or Discard.
 */
import { useEffect, useState } from "react";
import clsx from "clsx";
import { getButtonClassName } from "@openmarch/ui";
import { T } from "@tolgee/react";
import Shortcut from "@/components/ui/Shortcut";
import tolgee from "@/global/singletons/Tolgee";
import type { FollowTaps } from "./tapFit";
import type { TapAlongResult } from "./tapAlongPlan";
import { LAG_STEP_MS, useTapAlong, type PlayIs } from "./tapAlongStore";
import { toolButton, withTextBody } from "./TempoToolbar";

export interface TapAlongPanelProps {
    /** The take's plan, while reviewing */
    result: TapAlongResult | null;
    /** A count in measure words: "m. 17 count 1" */
    countLabel: (beat: number) => string;
    /** Counts in measures: "m. 17–32" */
    measuresLabel: (from: number, to: number) => string;
    /** The count a live take starts on, in words, while tapping */
    liveFrom: string | null;
    /** About how fast the last few taps were, while tapping */
    liveBpm: number | null;
    onKeep: () => void;
}

const FOLLOW: { value: FollowTaps; label: () => string; hint: () => string }[] =
    [
        {
            value: "one",
            label: () => tolgee.t("tempoMode.tapAlong.follow.one", "One tempo"),
            hint: () =>
                tolgee.t(
                    "tempoMode.tapAlong.follow.oneHint",
                    "One steady tempo from your first tap to your last",
                ),
        },
        {
            value: "loose",
            label: () => tolgee.t("tempoMode.tapAlong.follow.loose", "Loosely"),
            hint: () =>
                tolgee.t(
                    "tempoMode.tapAlong.follow.looseHint",
                    "Steady stretches, gradual changes and sudden jumps, with the counts even inside each",
                ),
        },
        {
            value: "close",
            label: () => tolgee.t("tempoMode.tapAlong.follow.close", "Closely"),
            hint: () =>
                tolgee.t(
                    "tempoMode.tapAlong.follow.closeHint",
                    "Each count leans toward your tap: for rubato and ballads",
                ),
        },
    ];

const PLAY_IS: { value: PlayIs; label: () => string; hint: () => string }[] = [
    {
        value: "count",
        label: () => tolgee.t("tempoMode.tapAlong.playIs.count", "A count"),
        hint: () =>
            tolgee.t(
                "tempoMode.tapAlong.playIs.countHint",
                "Where the music starts is a count: tap the one after it",
            ),
    },
    {
        value: "hold",
        label: () => tolgee.t("tempoMode.tapAlong.playIs.hold", "A hold"),
        hint: () =>
            tolgee.t(
                "tempoMode.tapAlong.playIs.holdHint",
                "The count where the music starts is held until your first tap: an intro, applause",
            ),
    },
];

/** More of the fit's guesses than this fold away behind "Show" */
const FOLD_GUESSES = 4;

export function TapAlongPanel(props: TapAlongPanelProps) {
    const phase = useTapAlong((s) => s.phase);
    const taps = useTapAlong((s) => s.taps);
    const holdTaps = useTapAlong((s) => s.holdTaps);
    const follow = useTapAlong((s) => s.follow);
    const lagMs = useTapAlong((s) => s.lagMs);
    const keepAsTapped = useTapAlong((s) => s.keepAsTapped);
    const playIs = useTapAlong((s) => s.playIs);
    const ignored = useTapAlong((s) => s.ignored);
    const ignoredWhy = useTapAlong((s) => s.ignoredWhy);
    const [showGuesses, setShowGuesses] = useState(false);
    const store = useTapAlong.getState;
    const plan = props.result?.ok ? props.result.plan : null;

    // Enter keeps the take, Esc discards it (while reviewing)
    useEffect(() => {
        if (phase !== "review") return;
        const onKey = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
            const target = e.target as HTMLElement | null;
            if (
                target?.closest(
                    "input, textarea, select, [contenteditable=true]",
                )
            )
                return;
            if (e.key === "Enter" && plan) {
                e.preventDefault();
                e.stopPropagation();
                props.onKeep();
            } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                store().discard();
            }
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [phase, plan, props, store]);

    if (phase === "armed")
        return (
            <div className="flex flex-col gap-8" data-testid="tap-along-armed">
                <div className="flex items-center gap-6">
                    <span
                        className="border-red size-8 shrink-0 rounded-full border-2"
                        aria-hidden
                    />
                    <span className="text-body font-bold">
                        {tolgee.t(
                            "tempoMode.tapAlong.armed",
                            "Ready to tap along",
                        )}
                    </span>
                </div>
                <div className="text-text-subtitle text-sub">
                    <T
                        keyName="tempoMode.tapAlong.armedInstructions"
                        defaultValue="Press <play></play> to start the music, then tap <tap></tap> on every count. <hold></hold> holds a count. Stop the music to review."
                        params={{
                            play: () => <Shortcut action="playPause" />,
                            tap: () => <Shortcut action="tapTempo" />,
                            hold: () => <Shortcut action="tapHold" />,
                        }}
                    />
                </div>
                <div className="flex flex-col gap-4">
                    <span className="text-text-subtitle text-sub">
                        {tolgee.t(
                            "tempoMode.tapAlong.playIsLabel",
                            "Pressing Play is",
                        )}
                    </span>
                    <div className="flex gap-4" role="radiogroup">
                        {PLAY_IS.map((p) => (
                            <button
                                key={p.value}
                                type="button"
                                role="radio"
                                data-testid={`tap-play-is-${p.value}`}
                                aria-checked={playIs === p.value}
                                title={p.hint()}
                                className={toolButton(
                                    playIs === p.value,
                                    false,
                                    "flex-1 justify-center",
                                )}
                                onClick={(e) => {
                                    store().setPlayIs(p.value);
                                    e.currentTarget.blur();
                                }}
                            >
                                {p.label()}
                            </button>
                        ))}
                    </div>
                    <span className="text-text-subtitle text-sub">
                        {PLAY_IS.find((p) => p.value === playIs)!.hint()}
                    </span>
                </div>
            </div>
        );

    if (phase === "tapping")
        return (
            <div className="flex flex-col gap-8" data-testid="tap-along">
                <div className="flex items-center gap-6">
                    <span
                        className="bg-red size-8 shrink-0 animate-pulse rounded-full"
                        aria-hidden
                    />
                    <span className="text-body font-bold">
                        {tolgee.t(
                            "tempoMode.tapAlong.tapping",
                            "Tapping along",
                        )}
                    </span>
                    <span className="text-text-subtitle text-sub ml-auto tabular-nums">
                        {tolgee.t(
                            "tempoMode.tapAlong.liveCount",
                            "{count, plural, one {# count} other {# counts}}",
                            { count: taps.length },
                        )}
                        {props.liveBpm !== null &&
                            ` · ${tolgee.t("tempoMode.tapAlong.about", "about ♩{bpm}", { bpm: Math.round(props.liveBpm) })}`}
                    </span>
                </div>
                {props.liveFrom && (
                    <div className="text-text-subtitle text-sub">
                        {tolgee.t("tempoMode.tapAlong.from", "From {where}", {
                            where: props.liveFrom,
                        })}
                        {holdTaps.size > 0 &&
                            ` · ${tolgee.t("tempoMode.tapAlong.holds", "{count, plural, one {# hold} other {# holds}}", { count: holdTaps.size })}`}
                    </div>
                )}
                {ignored > 0 && (
                    <div
                        className="text-yellow text-sub"
                        data-testid="tap-along-ignored"
                    >
                        {ignoredWhy === "noMusic"
                            ? tolgee.t(
                                  "tempoMode.tapAlong.ignoredNoMusic",
                                  "{count, plural, one {# press didn't count} other {# presses didn't count}}: the music hadn't started.",
                                  { count: ignored },
                              )
                            : tolgee.t(
                                  "tempoMode.tapAlong.ignoredTooClose",
                                  "{count, plural, one {# press didn't count} other {# presses didn't count}}: too soon after the one before.",
                                  { count: ignored },
                              )}
                    </div>
                )}
                <div className="text-text-subtitle text-sub">
                    <T
                        keyName="tempoMode.tapAlong.instructions"
                        defaultValue="Tap <tap></tap> on every count. <hold></hold> holds a count (a fermata, applause). Stop the music to review."
                        params={{
                            tap: () => <Shortcut action="tapTempo" />,
                            hold: () => <Shortcut action="tapHold" />,
                        }}
                    />
                </div>
            </div>
        );

    if (phase !== "review") return null;

    const result = props.result;
    const fit = plan?.fit;
    const filled = fit?.fixes.filter((f) => f.kind === "filled") ?? [];
    const dropped = fit?.fixes.filter((f) => f.kind === "dropped") ?? [];
    const guesses =
        (fit?.fixes.length ?? 0) + keepAsTapped.size + (fit?.gaps.length ?? 0);
    const folded = guesses > FOLD_GUESSES && !showGuesses;
    const lagLabel =
        lagMs === 0
            ? tolgee.t("tempoMode.tapAlong.lagNone", "as tapped")
            : lagMs > 0
              ? tolgee.t("tempoMode.tapAlong.lagEarlier", "{ms} ms earlier", {
                    ms: lagMs,
                })
              : tolgee.t("tempoMode.tapAlong.lagLater", "{ms} ms later", {
                    ms: -lagMs,
                });

    return (
        <div className="flex flex-col gap-8" data-testid="tap-along-review">
            <div className="flex items-baseline justify-between gap-8">
                <span className="text-body font-bold">
                    {tolgee.t("tempoMode.tapAlong.yourTaps", "Your taps")}
                </span>
                <span className="text-text-subtitle text-sub">
                    {tolgee.t(
                        "tempoMode.tapAlong.tapCount",
                        "{count, plural, one {# tap} other {# taps}}",
                        { count: taps.length },
                    )}
                </span>
            </div>

            {result && !result.ok && (
                <div
                    className="text-red text-sub"
                    data-testid="tap-along-problem"
                >
                    {result.reason === "tooFew"
                        ? tolgee.t(
                              "tempoMode.tapAlong.tooFew",
                              "Tap at least 3 counts.",
                          )
                        : result.reason === "noRoom"
                          ? tolgee.t(
                                "tempoMode.tapAlong.noRoom",
                                "Select at least 2 counts to tap, or clear the selection.",
                            )
                          : tolgee.t(
                                "tempoMode.tapAlong.tooFar",
                                "Your first tap is far from any count. Start the music a little earlier and tap again, or select the counts first.",
                            )}
                </div>
            )}

            {plan && fit && (
                <>
                    <div className="text-body" data-testid="tap-along-summary">
                        <b>{props.measuresLabel(plan.from, plan.to)}</b>
                        {" · "}
                        {tolgee.t(
                            "tempoMode.tapAlong.counts",
                            "{count, plural, one {# count} other {# counts}}",
                            { count: plan.to - plan.from },
                        )}
                        {" · "}
                        {tolgee.t(
                            "tempoMode.tapAlong.changes",
                            "{count, plural, =0 {no tempo changes} one {# tempo change} other {# tempo changes}}",
                            { count: fit.tempoChanges },
                        )}
                        {fit.holds.size > 0 &&
                            ` · ${tolgee.t("tempoMode.tapAlong.holds", "{count, plural, one {# hold} other {# holds}}", { count: fit.holds.size })}`}
                    </div>

                    {/* how the take joins the counts around it */}
                    <ul className="text-text-subtitle text-sub flex list-none flex-col gap-2 p-0">
                        <li>
                            {plan.start.kind === "count1" &&
                            Math.abs(plan.start.moved) >= 0.005
                                ? tolgee.t(
                                      "tempoMode.tapAlong.startCount1",
                                      "Your first tap is count 1: the music moves {seconds} s to meet it.",
                                      {
                                          seconds: Math.abs(
                                              plan.start.moved,
                                          ).toFixed(2),
                                      },
                                  )
                                : plan.start.kind !== "leadIn"
                                  ? tolgee.t(
                                        "tempoMode.tapAlong.startPinned",
                                        "Starts on {where}, where it was.",
                                        { where: props.countLabel(plan.from) },
                                    )
                                  : tolgee.t(
                                        "tempoMode.tapAlong.startLeadIn",
                                        "Starts on {where}. {before} are re-spaced to meet your first tap.",
                                        {
                                            where: props.countLabel(plan.from),
                                            before: props.measuresLabel(
                                                plan.start.from,
                                                plan.start.to,
                                            ),
                                        },
                                    )}
                        </li>
                        <li>
                            {plan.end.kind === "stays"
                                ? tolgee.t(
                                      "tempoMode.tapAlong.endStays",
                                      "The counts after it stay on the music.",
                                  )
                                : plan.end.kind === "moves"
                                  ? plan.end.seconds > 0
                                      ? tolgee.t(
                                            "tempoMode.tapAlong.endMovesLater",
                                            "The counts from {where} on move {seconds} s later.",
                                            {
                                                where: props.countLabel(
                                                    plan.end.at,
                                                ),
                                                seconds:
                                                    plan.end.seconds.toFixed(2),
                                            },
                                        )
                                      : tolgee.t(
                                            "tempoMode.tapAlong.endMovesEarlier",
                                            "The counts from {where} on move {seconds} s earlier.",
                                            {
                                                where: props.countLabel(
                                                    plan.end.at,
                                                ),
                                                seconds: (-plan.end
                                                    .seconds).toFixed(2),
                                            },
                                        )
                                  : tolgee.t(
                                        "tempoMode.tapAlong.endEnd",
                                        "It runs to the end of the counts.",
                                    )}
                        </li>
                    </ul>

                    {/* many guesses fold away: Keep and Discard stay in reach */}
                    {guesses > FOLD_GUESSES && (
                        <div className="flex items-center gap-8">
                            <span className="text-yellow text-sub mr-auto">
                                {tolgee.t(
                                    "tempoMode.tapAlong.guesses",
                                    "{fixes, plural, =0 {} one {# tap fixed. } other {# taps fixed. }}{gaps, plural, =0 {} one {# silence.} other {# silences.}}",
                                    {
                                        fixes:
                                            fit.fixes.length +
                                            keepAsTapped.size,
                                        gaps: fit.gaps.length,
                                    },
                                )}
                            </span>
                            <button
                                type="button"
                                data-testid="tap-along-show-guesses"
                                className={toolButton(showGuesses)}
                                onClick={(e) => {
                                    setShowGuesses(!showGuesses);
                                    e.currentTarget.blur();
                                }}
                            >
                                {showGuesses
                                    ? tolgee.t(
                                          "tempoMode.tapAlong.hideGuesses",
                                          "Hide",
                                      )
                                    : tolgee.t(
                                          "tempoMode.tapAlong.showGuesses",
                                          "Show",
                                      )}
                            </button>
                        </div>
                    )}

                    {/* the fit's guesses, each one undoable */}
                    {!folded &&
                        (filled.length > 0 ||
                            dropped.length > 0 ||
                            keepAsTapped.size > 0) && (
                            <div
                                className="flex flex-col gap-4"
                                data-testid="tap-along-fixes"
                            >
                                <span className="text-yellow text-sub">
                                    {tolgee.t(
                                        "tempoMode.tapAlong.fixes",
                                        "{filled, plural, =0 {} one {# missed tap filled in. } other {# missed taps filled in. }}{dropped, plural, =0 {} one {# extra tap dropped.} other {# extra taps dropped.}} Click one to undo it.",
                                        {
                                            filled: filled.length,
                                            dropped: dropped.length,
                                        },
                                    )}
                                </span>
                                <div className="flex flex-wrap gap-4">
                                    {fit.fixes.map((f) => (
                                        <button
                                            key={`${f.kind}-${f.tap}`}
                                            type="button"
                                            className={toolButton(false)}
                                            onClick={(e) => {
                                                store().toggleFix(f.tap);
                                                e.currentTarget.blur();
                                            }}
                                        >
                                            {f.kind === "filled"
                                                ? tolgee.t(
                                                      "tempoMode.tapAlong.filledAt",
                                                      "Filled in at {where}",
                                                      {
                                                          where: props.countLabel(
                                                              plan.from +
                                                                  f.count,
                                                          ),
                                                      },
                                                  )
                                                : tolgee.t(
                                                      "tempoMode.tapAlong.droppedAt",
                                                      "Dropped at {where}",
                                                      {
                                                          where: props.countLabel(
                                                              plan.from +
                                                                  f.count,
                                                          ),
                                                      },
                                                  )}
                                        </button>
                                    ))}
                                    {[...keepAsTapped].map((tap) => (
                                        <button
                                            key={`kept-${tap}`}
                                            type="button"
                                            className={toolButton(true)}
                                            onClick={(e) => {
                                                store().toggleFix(tap);
                                                e.currentTarget.blur();
                                            }}
                                        >
                                            {tolgee.t(
                                                "tempoMode.tapAlong.keptTap",
                                                "Tap {n} as tapped",
                                                { n: tap + 1 },
                                            )}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}

                    {/* silences in the take: a hold, or counts you didn't tap */}
                    {!folded &&
                        fit.gaps.map((g) => (
                            <div
                                key={g.tap}
                                className="flex flex-col gap-4"
                                data-testid="tap-along-gap"
                            >
                                <span className="text-sub">
                                    {tolgee.t(
                                        "tempoMode.tapAlong.gap",
                                        "No taps for {seconds} s at {where}:",
                                        {
                                            seconds: g.seconds.toFixed(1),
                                            where: props.countLabel(
                                                plan.from + g.count,
                                            ),
                                        },
                                    )}
                                </span>
                                <div className="flex gap-4">
                                    <button
                                        type="button"
                                        className={toolButton(
                                            g.reading === "hold",
                                        )}
                                        onClick={(e) => {
                                            store().setGapReading(
                                                g.tap,
                                                "hold",
                                            );
                                            e.currentTarget.blur();
                                        }}
                                    >
                                        {tolgee.t(
                                            "tempoMode.tapAlong.gapHold",
                                            "A hold",
                                        )}
                                    </button>
                                    <button
                                        type="button"
                                        className={toolButton(
                                            g.reading === "missed",
                                        )}
                                        onClick={(e) => {
                                            store().setGapReading(
                                                g.tap,
                                                "missed",
                                            );
                                            e.currentTarget.blur();
                                        }}
                                    >
                                        {tolgee.t(
                                            "tempoMode.tapAlong.gapMissed",
                                            "{count, plural, one {# count I didn't tap} other {# counts I didn't tap}}",
                                            {
                                                count: Math.max(
                                                    1,
                                                    g.missedCounts,
                                                ),
                                            },
                                        )}
                                    </button>
                                </div>
                            </div>
                        ))}
                </>
            )}

            {/* Follow my taps */}
            <div className="flex flex-col gap-4">
                <span className="text-text-subtitle text-sub">
                    {tolgee.t(
                        "tempoMode.tapAlong.followLabel",
                        "Follow my taps",
                    )}
                </span>
                <div className="flex gap-4" role="radiogroup">
                    {FOLLOW.map((f) => (
                        <button
                            key={f.value}
                            type="button"
                            role="radio"
                            aria-checked={follow === f.value}
                            title={f.hint()}
                            className={toolButton(
                                follow === f.value,
                                false,
                                "flex-1 justify-center",
                            )}
                            onClick={(e) => {
                                store().setFollow(f.value);
                                e.currentTarget.blur();
                            }}
                        >
                            {f.label()}
                        </button>
                    ))}
                </div>
            </div>

            {/* tap timing: for Bluetooth lag and people who tap behind the beat */}
            <div className="flex items-center gap-4">
                <span className="text-text-subtitle text-sub mr-auto">
                    {tolgee.t(
                        "tempoMode.tapAlong.timing",
                        "Tap timing: {lag}",
                        { lag: lagLabel },
                    )}
                </span>
                <button
                    type="button"
                    className={toolButton()}
                    onClick={(e) => {
                        store().nudgeLag(LAG_STEP_MS);
                        e.currentTarget.blur();
                    }}
                >
                    {tolgee.t("tempoMode.tapAlong.earlierButton", "Earlier")}
                </button>
                <button
                    type="button"
                    className={toolButton()}
                    onClick={(e) => {
                        store().nudgeLag(-LAG_STEP_MS);
                        e.currentTarget.blur();
                    }}
                >
                    {tolgee.t("tempoMode.tapAlong.laterButton", "Later")}
                </button>
            </div>

            <div className="text-text-subtitle text-sub">
                {tolgee.t(
                    "tempoMode.tapAlong.reviewHint",
                    "The lanes show the take. Discard to tap it again.",
                )}
            </div>

            {/* in view however long the review is: the panel scrolls behind it */}
            <div className="bg-modal backdrop-blur-32 sticky -bottom-12 -mx-12 -mb-12 flex gap-8 px-12 pt-4 pb-12">
                <button
                    type="button"
                    className={toolButton(
                        false,
                        false,
                        "flex-1 justify-center",
                    )}
                    onClick={(e) => {
                        store().discard();
                        e.currentTarget.blur();
                    }}
                >
                    {tolgee.t("tempoMode.tapAlong.discard", "Discard")}
                </button>
                <button
                    type="button"
                    data-testid="tap-along-keep"
                    disabled={!plan}
                    className={clsx(
                        withTextBody(
                            getButtonClassName({
                                variant: "primary",
                                size: "compact",
                                className: "flex-1 justify-center",
                            }),
                        ),
                    )}
                    onClick={props.onKeep}
                >
                    {tolgee.t("tempoMode.tapAlong.keep", "Keep")}
                </button>
            </div>
        </div>
    );
}
