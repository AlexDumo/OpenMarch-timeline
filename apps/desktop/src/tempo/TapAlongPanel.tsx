/**
 * Tap along (fork #1555): what the Tap tempo panel shows while you tap along to the music, and the
 * review once the music stops: what the take found, how it joins the counts around it, Follow my
 * taps, tap timing, and Keep or Discard.
 */
import { useEffect } from "react";
import clsx from "clsx";
import { getButtonClassName } from "@openmarch/ui";
import { T } from "@tolgee/react";
import Shortcut from "@/components/ui/Shortcut";
import tolgee from "@/global/singletons/Tolgee";
import type { FollowTaps } from "./tapFit";
import type { TapAlongResult } from "./tapAlongPlan";
import { LAG_STEP_MS, useTapAlong } from "./tapAlongStore";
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

export function TapAlongPanel(props: TapAlongPanelProps) {
    const phase = useTapAlong((s) => s.phase);
    const taps = useTapAlong((s) => s.taps);
    const holdTaps = useTapAlong((s) => s.holdTaps);
    const follow = useTapAlong((s) => s.follow);
    const lagMs = useTapAlong((s) => s.lagMs);
    const keepAsTapped = useTapAlong((s) => s.keepAsTapped);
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
                            {plan.start.kind === "count1"
                                ? tolgee.t(
                                      "tempoMode.tapAlong.startCount1",
                                      "Your first tap is count 1: the music moves {seconds} s to meet it.",
                                      {
                                          seconds: Math.abs(
                                              plan.start.moved,
                                          ).toFixed(2),
                                      },
                                  )
                                : plan.start.kind === "pinned"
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

                    {/* the fit's guesses, each one undoable */}
                    {(filled.length > 0 ||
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
                                        onClick={() => store().toggleFix(f.tap)}
                                    >
                                        {f.kind === "filled"
                                            ? tolgee.t(
                                                  "tempoMode.tapAlong.filledAt",
                                                  "Filled in at {where}",
                                                  {
                                                      where: props.countLabel(
                                                          plan.from + f.count,
                                                      ),
                                                  },
                                              )
                                            : tolgee.t(
                                                  "tempoMode.tapAlong.droppedAt",
                                                  "Dropped at {where}",
                                                  {
                                                      where: props.countLabel(
                                                          plan.from + f.count,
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
                                        onClick={() => store().toggleFix(tap)}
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
                    {fit.gaps.map((g) => (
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
                                    className={toolButton(g.reading === "hold")}
                                    onClick={() =>
                                        store().setGapReading(g.tap, "hold")
                                    }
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
                                    onClick={() =>
                                        store().setGapReading(g.tap, "missed")
                                    }
                                >
                                    {tolgee.t(
                                        "tempoMode.tapAlong.gapMissed",
                                        "{count, plural, one {# count I didn't tap} other {# counts I didn't tap}}",
                                        { count: Math.max(1, g.missedCounts) },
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
                <T
                    keyName="tempoMode.tapAlong.reviewHint"
                    defaultValue="The lanes show the take. Tap <tap></tap> while the music plays to tap it again."
                    params={{ tap: () => <Shortcut action="tapTempo" /> }}
                />
            </div>

            <div className="flex gap-8">
                <button
                    type="button"
                    className={toolButton(
                        false,
                        false,
                        "flex-1 justify-center",
                    )}
                    onClick={() => store().discard()}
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
