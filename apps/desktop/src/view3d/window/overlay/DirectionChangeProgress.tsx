/**
 * Direction changes the 3D View builds after a show opens (`LiveChanges`):
 * a ring beside the settings button while they build, and the count in
 * Settings › Performers. Until a change is built, or when it can't be, its
 * performers snap into the new direction on the count.
 */
import { useTranslate } from "@tolgee/react";
import { ToggleButton } from "./Panel";
import {
    liveTotal,
    useLiveProgressStore,
} from "../performers/liveProgressStore";

/** A ring filled to `part` (0 to 1). */
function Ring({ part }: { part: number }) {
    const r = 6.5;
    const around = 2 * Math.PI * r;
    return (
        <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden>
            <circle
                cx={8}
                cy={8}
                r={r}
                fill="none"
                stroke="currentColor"
                strokeOpacity={0.25}
                strokeWidth={2.5}
            />
            <circle
                cx={8}
                cy={8}
                r={r}
                fill="none"
                stroke="currentColor"
                strokeWidth={2.5}
                strokeLinecap="round"
                strokeDasharray={around}
                strokeDashoffset={around * (1 - part)}
                transform="rotate(-90 8 8)"
            />
        </svg>
    );
}

/** The ring: shown only while direction changes are still to build. */
export function DirectionChangeRing({ onOpen }: { onOpen: () => void }) {
    const { t } = useTranslate();
    const progress = useLiveProgressStore();
    if (progress.waiting === 0) return null;
    const total = liveTotal(progress);
    const done = total - progress.waiting;
    const label = t("view3d.directionChanges.building", {
        done,
        total,
    });
    return (
        <ToggleButton
            onClick={onOpen}
            icon={<Ring part={total > 0 ? done / total : 0} />}
            label={label}
            tooltip={`${label}. ${t("view3d.directionChanges.snapUntilBuilt")}`}
            iconOnly
            testId="view3d-direction-change-ring"
        />
    );
}

/** Settings › Performers: how many are built, and how many snap for good. */
export function DirectionChangeStatus() {
    const { t } = useTranslate();
    const progress = useLiveProgressStore();
    const total = liveTotal(progress);
    if (total === 0) return null;
    const done = total - progress.waiting;
    return (
        <div
            className="flex flex-col gap-6"
            data-testid="view3d-direction-change-status"
        >
            <span className="text-body">
                {t("view3d.directionChanges.title")}
            </span>
            <p className="text-sub text-text/60">
                {progress.waiting > 0
                    ? `${t("view3d.directionChanges.building", { done, total })}. ${t("view3d.directionChanges.snapUntilBuilt")}`
                    : progress.failed + progress.noRoom > 0
                      ? t("view3d.directionChanges.built", {
                            count: progress.built,
                        })
                      : t("view3d.directionChanges.allBuilt", {
                            count: progress.built,
                        })}
            </p>
            {progress.waiting > 0 && (
                <div className="bg-text/10 h-4 overflow-hidden rounded-full">
                    <div
                        className="bg-accent h-full rounded-full"
                        style={{ width: `${(done / total) * 100}%` }}
                    />
                </div>
            )}
            {progress.failed > 0 && (
                <p className="text-sub text-text/60">
                    {t("view3d.directionChanges.cantBuild", {
                        count: progress.failed,
                    })}
                </p>
            )}
            {progress.noRoom > 0 && (
                <p className="text-sub text-text/60">
                    {t("view3d.directionChanges.noRoom", {
                        count: progress.noRoom,
                    })}
                </p>
            )}
        </div>
    );
}
