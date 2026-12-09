/**
 * Tap along (fork #1555): what the Tap tempo panel's Tap along tab shows. Armed: what pressing
 * Play is. Tapping: the take so far, and presses that didn't count. Once the music stops, the
 * review: what the take found, how it joins the counts around it, the fit's guesses, Follow my
 * taps, tap timing, and Keep or Discard.
 *
 * Built from the app's parts (docs/conventions/ui-styling.md): the segmented switch for every
 * choice, pill buttons, `text-body` with `text-sub` for secondary lines.
 */
import { useEffect, useState } from "react";
import { getButtonClassName, SegmentedTextSwitch } from "@openmarch/ui";
import { T } from "@tolgee/react";
import Shortcut from "@/components/ui/Shortcut";
import tolgee from "@/global/singletons/Tolgee";
import type { FollowTaps } from "./tapFit";
import {
    hasIntro,
    type TapAlongPlan,
    type TapAlongResult,
} from "./tapAlongPlan";
import { useTapAlong, type PlayIs } from "./tapAlongStore";
import { CALIBRATION_CLICKS } from "./tapCalibration";
import { toolButton, withTextBody } from "./TempoToolbar";
import { useTempoUi } from "./tempoUi";
import {
    displayedBeat,
    useTimelineSelectionStore,
} from "@/stores/TimelineSelectionStore";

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

/** More of the fit's guesses than this fold away behind "Show" */
const FOLD_GUESSES = 4;

/** A clicked switch or button lets go of focus: Space plays, never presses it again */
const letGo = () => (document.activeElement as HTMLElement | null)?.blur();

const followOptions = () =>
    (
        [
            ["one", tolgee.t("tempoMode.tapAlong.follow.one", "One tempo")],
            ["loose", tolgee.t("tempoMode.tapAlong.follow.loose", "Loosely")],
            ["close", tolgee.t("tempoMode.tapAlong.follow.close", "Closely")],
        ] as const
    ).map(([value, label]) => ({
        value,
        label,
        testId: `tap-follow-${value}`,
    }));

const playIsOptions = () =>
    (
        [
            ["count", tolgee.t("tempoMode.tapAlong.playIs.count", "A count")],
            ["hold", tolgee.t("tempoMode.tapAlong.playIs.hold", "A hold")],
        ] as const
    ).map(([value, label]) => ({
        value,
        label,
        testId: `tap-play-is-${value}`,
    }));

/** A labelled choice: its name over the app's segmented switch */
function Choice(props: {
    name: string;
    value: string;
    options: { value: string; label: React.ReactNode; testId?: string }[];
    onChange: (value: string) => void;
    testId?: string;
}) {
    return (
        <div className="flex flex-col gap-4">
            <span className="text-sub text-text-subtitle">{props.name}</span>
            <SegmentedTextSwitch
                ariaLabel={props.name}
                testId={props.testId}
                selected={props.value}
                setSelected={(value) => {
                    props.onChange(value);
                    letGo();
                }}
                className="self-start"
                itemClassName="whitespace-nowrap"
                options={props.options}
            />
        </div>
    );
}

export function TapAlongPanel(props: TapAlongPanelProps) {
    const phase = useTapAlong((s) => s.phase);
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
                useTapAlong.getState().discard();
            }
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [phase, plan, props]);

    if (phase === "armed") return <Armed />;
    if (phase === "tapping") return <Tapping {...props} />;
    if (phase === "review") return <Review {...props} />;
    return null;
}

/** Armed or tapping, in red with a dot, as Record path's bar shows it */
function Live({ label }: { label: string }) {
    return (
        <h2 className="text-body text-red flex items-center gap-6 font-medium">
            <span aria-hidden className="bg-red block size-8 rounded-full" />
            {label}
        </h2>
    );
}

/** Armed: what pressing Play is, and the keys */
function Armed() {
    const playIs = useTapAlong((s) => s.playIs);
    // Play starts the take at the show start: from count 1, with no counts selected
    const fromCountOne = useTimelineSelectionStore(
        (s) => displayedBeat(s) <= 1.001,
    );
    const noSelection = useTempoUi((s) => s.range === null);
    const atShowStart = fromCountOne && noSelection;
    const calibrating = useTapAlong((s) => s.calibration !== null);
    if (calibrating) return <Calibrating />;
    const keys = {
        play: () => <Shortcut action="playPause" />,
        tap: () => <Shortcut action="tapTempo" />,
        hold: () => <Shortcut action="tapHold" />,
    };
    return (
        <div className="flex flex-col gap-8" data-testid="tap-along-armed">
            <Live
                label={tolgee.t(
                    "tempoMode.tapAlong.armed",
                    "Armed: Play starts the take",
                )}
            />
            <Choice
                name={tolgee.t(
                    "tempoMode.tapAlong.playIsLabel",
                    "Pressing Play is",
                )}
                testId="tap-play-is"
                value={playIs}
                options={playIsOptions()}
                onChange={(v) => useTapAlong.getState().setPlayIs(v as PlayIs)}
            />
            {/* what each choice means: both, so the difference is plain */}
            <ul className="text-sub text-text-subtitle flex list-disc flex-col gap-2 pl-16">
                {(
                    [
                        [
                            "count",
                            tolgee.t(
                                "tempoMode.tapAlong.playIs.countMeaning",
                                "the music starts on a count. Your first tap is the next count.",
                            ),
                        ],
                        [
                            "hold",
                            // at the show start the wait goes before the show (council,
                            // 2026-12-08); anywhere else it's a fermata on that count
                            atShowStart
                                ? tolgee.t(
                                      "tempoMode.tapAlong.playIs.holdAtStart",
                                      "an intro or applause before the first count. Your first tap is count 1, and the music moves to meet it.",
                                  )
                                : tolgee.t(
                                      "tempoMode.tapAlong.playIs.holdMeaning",
                                      "a fermata. The count the music starts on lasts until your first tap.",
                                  ),
                        ],
                    ] as const
                ).map(([value, meaning]) => (
                    <li key={value}>
                        <span className="text-text font-medium">
                            {
                                playIsOptions().find((o) => o.value === value)!
                                    .label
                            }
                        </span>
                        {": "}
                        {meaning}
                    </li>
                ))}
            </ul>
            <p className="text-sub text-text-subtitle">
                <T
                    keyName="tempoMode.tapAlong.armedKeys"
                    defaultValue="Press <play></play>, then tap <tap></tap> on each count. <hold></hold> holds a count (a fermata)."
                    params={keys}
                />
            </p>
            <TapTiming />
        </div>
    );
}

/** Tap timing: what Calibrate measured, and Calibrate */
function TapTiming() {
    const lagMs = useTapAlong((s) => s.lagMs);
    const calibrated = useTapAlong((s) => s.calibrated);
    // a link in the sentence, as the field display panel's footer has: a fix, not a step
    const link = (chunk: React.ReactNode) => (
        <button
            type="button"
            data-testid="tap-calibrate"
            className="text-accent focus-visible:ring-accent touch:min-h-44 rounded-4 outline-hidden hover:underline focus-visible:ring-2"
            onClick={() => {
                useTapAlong.getState().calibrate();
                letGo();
            }}
        >
            {chunk}
        </button>
    );
    return (
        <p className="text-sub text-text-subtitle">
            {calibrated === "tooFew" ? (
                <T
                    keyName="tempoMode.tapAlong.calibrateTooFew"
                    defaultValue="Too few taps landed on the clicks. <link>Calibrate again</link>"
                    params={{ link }}
                />
            ) : lagMs === 0 ? (
                <T
                    keyName="tempoMode.tapAlong.timingNone"
                    defaultValue="Taps not landing on the beat? <link>Calibrate</link>"
                    params={{ link }}
                />
            ) : lagMs > 0 ? (
                <T
                    keyName="tempoMode.tapAlong.timingLate"
                    defaultValue="Your taps run {ms} ms late; that's corrected. <link>Calibrate again</link>"
                    params={{ link, ms: lagMs }}
                />
            ) : (
                <T
                    keyName="tempoMode.tapAlong.timingEarly"
                    defaultValue="Your taps run {ms} ms early; that's corrected. <link>Calibrate again</link>"
                    params={{ link, ms: -lagMs }}
                />
            )}
        </p>
    );
}

/** Calibrating: clicks play; tap on each one */
function Calibrating() {
    const taps = useTapAlong((s) => s.calibrationTaps);
    return (
        <div className="flex flex-col gap-8" data-testid="tap-calibrating">
            <div className="flex items-baseline gap-8">
                <h2 className="text-body font-medium">
                    {tolgee.t("tempoMode.tapAlong.calibrating", "Calibrating")}
                </h2>
                <span className="text-sub text-text-subtitle ml-auto tabular-nums">
                    {tolgee.t(
                        "tempoMode.tapAlong.calibrateTaps",
                        "{count, plural, one {# tap} other {# taps}}",
                        { count: taps },
                    )}
                </span>
            </div>
            <p className="text-sub text-text-subtitle">
                <T
                    keyName="tempoMode.tapAlong.calibrateHow"
                    defaultValue="Listen to the first few clicks, then tap <tap></tap> or Tap on each one, as you would on a count. {clicks} clicks in all."
                    params={{
                        tap: () => <Shortcut action="tapTempo" />,
                        clicks: CALIBRATION_CLICKS,
                    }}
                />
            </p>
            <button
                type="button"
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
                    useTapAlong.getState().calibration?.tap(e.timeStamp);
                }}
            >
                {tolgee.t("tempoMode.tap.tap", "Tap")}
            </button>
            <button
                type="button"
                className={toolButton(false, false, "self-start")}
                onClick={() => {
                    useTapAlong.getState().cancelCalibration();
                    letGo();
                }}
            >
                {tolgee.t("tempoMode.tapAlong.calibrateCancel", "Cancel")}
            </button>
        </div>
    );
}

/** Tapping: how far the take has got */
function Tapping(props: TapAlongPanelProps) {
    const taps = useTapAlong((s) => s.taps);
    const holdTaps = useTapAlong((s) => s.holdTaps);
    const ignored = useTapAlong((s) => s.ignored);
    const ignoredWhy = useTapAlong((s) => s.ignoredWhy);
    // at the show start, a hold from Play isn't a count: the intro goes before the show
    const selected = useTempoUi((s) => s.range !== null);
    const intro = useTapAlong((s) => hasIntro(s, selected));
    return (
        <div className="flex flex-col gap-8" data-testid="tap-along">
            <div className="flex items-baseline gap-8">
                <Live
                    label={tolgee.t(
                        "tempoMode.tapAlong.tapping",
                        "Tapping along",
                    )}
                />
                <span className="text-sub text-text-subtitle ml-auto tabular-nums">
                    {tolgee.t(
                        "tempoMode.tapAlong.liveCount",
                        "{count, plural, one {# count} other {# counts}}",
                        { count: taps.length - (intro ? 1 : 0) },
                    )}
                    {props.liveBpm !== null &&
                        ` · ${tolgee.t("tempoMode.tapAlong.about", "about ♩{bpm}", { bpm: Math.round(props.liveBpm) })}`}
                </span>
            </div>
            {props.liveFrom && (
                <p className="text-body">
                    {tolgee.t("tempoMode.tapAlong.from", "From {where}", {
                        where: props.liveFrom,
                    })}
                    {holdTaps.size > 0 &&
                        ` · ${tolgee.t("tempoMode.tapAlong.holds", "{count, plural, one {# hold} other {# holds}}", { count: holdTaps.size })}`}
                </p>
            )}
            {ignored > 0 && (
                <p
                    className="text-sub text-yellow"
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
                </p>
            )}
            <p className="text-sub text-text-subtitle">
                <T
                    keyName="tempoMode.tapAlong.instructions"
                    defaultValue="Tap <tap></tap> on every count. <hold></hold> holds a count (a fermata, applause). Stop the music to review."
                    params={{
                        tap: () => <Shortcut action="tapTempo" />,
                        hold: () => <Shortcut action="tapHold" />,
                    }}
                />
            </p>
        </div>
    );
}

/** The review: what Keep would write, the fit's guesses, and Keep or Discard */
function Review(props: TapAlongPanelProps) {
    const taps = useTapAlong((s) => s.taps);
    const follow = useTapAlong((s) => s.follow);
    const keepAsTapped = useTapAlong((s) => s.keepAsTapped);
    const [showGuesses, setShowGuesses] = useState(false);
    const store = useTapAlong.getState;
    const result = props.result;
    const plan = result?.ok ? result.plan : null;
    const fit = plan?.fit;
    const moved = plan?.firstTapMoved != null ? 1 : 0;
    const guesses =
        (fit?.fixes.length ?? 0) +
        keepAsTapped.size +
        moved +
        (fit?.gaps.length ?? 0);
    return (
        <div
            className="flex min-h-0 flex-col gap-8"
            data-testid="tap-along-review"
        >
            <div className="flex items-baseline gap-8">
                <h2 className="text-body font-medium">
                    {tolgee.t("tempoMode.tapAlong.yourTaps", "Your taps")}
                </h2>
                <span className="text-sub text-text-subtitle ml-auto">
                    {tolgee.t(
                        "tempoMode.tapAlong.tapCount",
                        "{count, plural, one {# tap} other {# taps}}",
                        { count: taps.length },
                    )}
                </span>
            </div>

            {/* a long review scrolls here; Keep and Discard stay below it */}
            <div className="flex min-h-0 flex-col gap-12 overflow-y-auto overscroll-contain">
                {result && !result.ok && (
                    <p
                        className="text-body text-red"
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
                    </p>
                )}

                {plan && (
                    <div className="flex flex-col gap-4">
                        <p
                            className="text-body"
                            data-testid="tap-along-summary"
                        >
                            {props.measuresLabel(plan.from, plan.to)}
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
                                { count: plan.fit.tempoChanges },
                            )}
                            {plan.fit.holds.size > 0 &&
                                ` · ${tolgee.t("tempoMode.tapAlong.holds", "{count, plural, one {# hold} other {# holds}}", { count: plan.fit.holds.size })}`}
                        </p>
                        <Joins {...props} plan={plan} />
                    </div>
                )}

                {plan && guesses > 0 && (
                    <div
                        className="flex flex-col gap-8"
                        data-testid="tap-along-fixes"
                    >
                        <div className="flex items-center gap-8">
                            <span className="text-sub text-yellow">
                                {tolgee.t(
                                    "tempoMode.tapAlong.guesses",
                                    "{fixes, plural, =0 {} one {# tap fixed. } other {# taps fixed. }}{gaps, plural, =0 {} one {# silence.} other {# silences.}}",
                                    {
                                        fixes:
                                            plan.fit.fixes.length +
                                            keepAsTapped.size +
                                            moved,
                                        gaps: plan.fit.gaps.length,
                                    },
                                )}
                            </span>
                            {guesses > FOLD_GUESSES && (
                                <button
                                    type="button"
                                    data-testid="tap-along-show-guesses"
                                    className={toolButton(
                                        false,
                                        false,
                                        "ml-auto",
                                    )}
                                    onClick={() => {
                                        setShowGuesses(!showGuesses);
                                        letGo();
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
                            )}
                        </div>
                        {(guesses <= FOLD_GUESSES || showGuesses) && (
                            <Guesses {...props} plan={plan} />
                        )}
                    </div>
                )}

                <Choice
                    name={tolgee.t(
                        "tempoMode.tapAlong.followLabel",
                        "Follow my taps",
                    )}
                    testId="tap-follow"
                    value={follow}
                    options={followOptions()}
                    onChange={(v) => store().setFollow(v as FollowTaps)}
                />
            </div>

            <div className="border-stroke flex gap-8 border-t pt-8">
                <button
                    type="button"
                    className={toolButton(
                        false,
                        false,
                        "flex-1 justify-center",
                    )}
                    onClick={() => {
                        store().discard();
                        letGo();
                    }}
                >
                    {tolgee.t("tempoMode.tapAlong.discard", "Discard")}
                </button>
                <button
                    type="button"
                    data-testid="tap-along-keep"
                    disabled={!plan}
                    className={withTextBody(
                        getButtonClassName({
                            variant: "primary",
                            size: "compact",
                            className: "flex-1 justify-center",
                        }),
                    )}
                    onClick={props.onKeep}
                >
                    {tolgee.t("tempoMode.tapAlong.keep", "Keep")}
                </button>
            </div>
        </div>
    );
}

type PlanProps = TapAlongPanelProps & { plan: TapAlongPlan };

/** How the take joins the counts before and after it */
function Joins({ plan, countLabel, measuresLabel }: PlanProps) {
    const start =
        plan.start.kind === "count1" && Math.abs(plan.start.moved) >= 0.005
            ? plan.start.moved < 0
                ? tolgee.t(
                      "tempoMode.tapAlong.startCount1Intro",
                      "Your first tap is count 1: the music moves {seconds} s earlier to meet it, and what's before it won't play.",
                      { seconds: (-plan.start.moved).toFixed(2) },
                  )
                : tolgee.t(
                      "tempoMode.tapAlong.startCount1",
                      "Your first tap is count 1: the music moves {seconds} s to meet it.",
                      { seconds: plan.start.moved.toFixed(2) },
                  )
            : plan.start.kind !== "leadIn"
              ? tolgee.t(
                    "tempoMode.tapAlong.startPinned",
                    "Starts on {where}, where it was.",
                    { where: countLabel(plan.from) },
                )
              : tolgee.t(
                    "tempoMode.tapAlong.startLeadIn",
                    "Starts on {where}. {before} are re-spaced to meet your first tap.",
                    {
                        where: countLabel(plan.from),
                        before: measuresLabel(plan.start.from, plan.start.to),
                    },
                );
    const end =
        plan.end.kind === "stays"
            ? tolgee.t(
                  "tempoMode.tapAlong.endStays",
                  "The counts after it stay on the music.",
              )
            : plan.end.kind === "end"
              ? tolgee.t(
                    "tempoMode.tapAlong.endEnd",
                    "It runs to the end of the counts.",
                )
              : plan.end.seconds > 0
                ? tolgee.t(
                      "tempoMode.tapAlong.endMovesLater",
                      "The counts from {where} on move {seconds} s later.",
                      {
                          where: countLabel(plan.end.at),
                          seconds: plan.end.seconds.toFixed(2),
                      },
                  )
                : tolgee.t(
                      "tempoMode.tapAlong.endMovesEarlier",
                      "The counts from {where} on move {seconds} s earlier.",
                      {
                          where: countLabel(plan.end.at),
                          seconds: (-plan.end.seconds).toFixed(2),
                      },
                  );
    return (
        <ul className="text-sub text-text-subtitle flex list-none flex-col gap-2 p-0">
            <li>{start}</li>
            <li>{end}</li>
        </ul>
    );
}

/** The fit's guesses, each one undoable: filled-in and dropped taps, and silences */
function Guesses({ plan, countLabel }: PlanProps) {
    const keepAsTapped = useTapAlong((s) => s.keepAsTapped);
    const store = useTapAlong.getState;
    const fit = plan.fit;
    return (
        <>
            {fit.fixes.length +
                keepAsTapped.size +
                (plan.firstTapMoved != null ? 1 : 0) >
                0 && (
                <div className="flex flex-col gap-4">
                    <span className="text-sub text-text-subtitle">
                        {tolgee.t(
                            "tempoMode.tapAlong.fixesLabel",
                            "Fixed taps: click one to undo it",
                        )}
                    </span>
                    <div className="flex flex-wrap gap-4">
                        {/* after an intro: the first tap put on the beat the taps after it set */}
                        {plan.firstTapMoved != null && (
                            <button
                                type="button"
                                data-testid="tap-along-first-moved"
                                className={toolButton()}
                                onClick={() => {
                                    store().toggleFix(0);
                                    letGo();
                                }}
                            >
                                {plan.firstTapMoved > 0
                                    ? tolgee.t(
                                          "tempoMode.tapAlong.firstTapEarlier",
                                          "First tap {ms} ms earlier, on the beat",
                                          {
                                              ms: Math.round(
                                                  plan.firstTapMoved * 1000,
                                              ),
                                          },
                                      )
                                    : tolgee.t(
                                          "tempoMode.tapAlong.firstTapLater",
                                          "First tap {ms} ms later, on the beat",
                                          {
                                              ms: Math.round(
                                                  -plan.firstTapMoved * 1000,
                                              ),
                                          },
                                      )}
                            </button>
                        )}
                        {fit.fixes.map((f) => (
                            <button
                                key={`${f.kind}-${f.tap}`}
                                type="button"
                                className={toolButton()}
                                onClick={() => {
                                    store().toggleFix(f.tap);
                                    letGo();
                                }}
                            >
                                {f.kind === "filled"
                                    ? tolgee.t(
                                          "tempoMode.tapAlong.filledAt",
                                          "Filled in at {where}",
                                          {
                                              where: countLabel(
                                                  plan.from + f.count,
                                              ),
                                          },
                                      )
                                    : tolgee.t(
                                          "tempoMode.tapAlong.droppedAt",
                                          "Dropped at {where}",
                                          {
                                              where: countLabel(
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
                                onClick={() => {
                                    store().toggleFix(tap);
                                    letGo();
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
            {fit.gaps.map((g) => (
                <div key={g.tap} data-testid="tap-along-gap">
                    <Choice
                        name={tolgee.t(
                            "tempoMode.tapAlong.gap",
                            "No taps for {seconds} s at {where}:",
                            {
                                seconds: g.seconds.toFixed(1),
                                where: countLabel(plan.from + g.count),
                            },
                        )}
                        value={g.reading}
                        options={[
                            {
                                value: "hold",
                                label: tolgee.t(
                                    "tempoMode.tapAlong.gapHold",
                                    "A hold",
                                ),
                            },
                            {
                                value: "missed",
                                label: tolgee.t(
                                    "tempoMode.tapAlong.gapMissed",
                                    "{count, plural, one {# count I didn't tap} other {# counts I didn't tap}}",
                                    { count: Math.max(1, g.missedCounts) },
                                ),
                            },
                        ]}
                        onChange={(v) =>
                            store().setGapReading(g.tap, v as "hold" | "missed")
                        }
                    />
                </div>
            ))}
        </>
    );
}
