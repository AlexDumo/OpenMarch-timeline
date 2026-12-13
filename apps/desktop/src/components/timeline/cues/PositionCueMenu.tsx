/**
 * What a Position cue's menu adds to a cue's (fork #1297; the menu itself is `EquipmentLane.tsx`):
 *
 * - **Change to ›** every Position value that fits what the cue's performers hold on its count:
 *   positions first, then spins and tosses. The one in effect is ticked.
 * - **Toss number**, for a numbered toss: a number field kept whole and inside the toss's own
 *   range (1 to 10 for a rifle or a sabre's hilt toss, 1 to 4 for a flag, 1 to 3 for a blade
 *   toss). Enter or leaving the field writes it, as one undo step.
 *
 * Both run the cue commands (`useCueCommands`), which act on the picked cue: the menu's.
 */
import { useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { CaretRightIcon, CheckIcon } from "@phosphor-icons/react";
import { useTranslate } from "@tolgee/react";
import { cueSettingNumber, currentCueValueId } from "@openmarch/core";
import {
    KEEP_MENU_EVENTS,
    MenuItemWithReason,
    SUBMENU_TRIGGER_EVENTS,
    TIMELINE_MENU_CONTENT_CLASS,
} from "@/components/timeline/TimelineRangeMenu";
import {
    MENU_ITEM_CLASS,
    MENU_SEPARATOR_CLASS,
} from "@/components/ui/popupClasses";
import type { DatabaseCue } from "@/db-functions/cues";
import { latestCueCommands } from "@/cues/latestCueCommands";
import {
    carriesAt,
    isMomentaryOnly,
    positionKeyOf,
    positionValuesFor,
    tossNumberOf,
    tossTurnsField,
} from "@/cues/position";
import type { EditorCues } from "@/cues/useShowCues";

/** The tick after the entry in effect, where a menu lists choices of one thing */
export const MenuTick = () => (
    <CheckIcon size={14} aria-hidden className="ml-auto shrink-0 pl-2" />
);

/** Change to ›: the values that fit the cue's performers, positions then spins and tosses */
export function PositionValueMenu({
    cue,
    show,
}: {
    cue: DatabaseCue;
    show: EditorCues;
}) {
    const { t } = useTranslate();
    const count = show.countOfBeat.get(cue.beatId);
    const values =
        count === undefined
            ? []
            : positionValuesFor(
                  carriesAt(show.compiled, cue.marcherIds, count),
              );
    if (values.length === 0) return null;
    const current = currentCueValueId(cue.value);
    const entries = (momentary: boolean) =>
        values
            .filter((v) => isMomentaryOnly(v.id) === momentary)
            .map((v) => {
                const key = positionKeyOf(v.id)!;
                return (
                    <MenuItemWithReason
                        key={v.id}
                        testId={`cue-menu-position-${key}`}
                        reason={null}
                        reasonTestId={`cue-menu-position-${key}-reason`}
                        checked={v.id === current}
                        onSelect={() =>
                            v.id !== current &&
                            latestCueCommands()?.setCueValue(v.id)
                        }
                    >
                        {t(`cues.position.${key}`)}
                        {v.id === current && <MenuTick />}
                    </MenuItemWithReason>
                );
            });
    const positions = entries(false);
    const moves = entries(true);
    return (
        <DropdownMenu.Sub>
            <DropdownMenu.SubTrigger
                data-testid="cue-menu-change-to"
                {...SUBMENU_TRIGGER_EVENTS}
                className={MENU_ITEM_CLASS}
            >
                {t("cues.lane.changeTo")}
                <CaretRightIcon size={12} className="ml-auto" />
            </DropdownMenu.SubTrigger>
            <DropdownMenu.Portal>
                <DropdownMenu.SubContent
                    data-testid="cue-menu-change-to-content"
                    sideOffset={4}
                    collisionPadding={8}
                    {...KEEP_MENU_EVENTS}
                    className={TIMELINE_MENU_CONTENT_CLASS}
                >
                    {positions}
                    {positions.length > 0 && moves.length > 0 && (
                        <DropdownMenu.Separator
                            className={MENU_SEPARATOR_CLASS}
                        />
                    )}
                    {moves}
                </DropdownMenu.SubContent>
            </DropdownMenu.Portal>
        </DropdownMenu.Sub>
    );
}

/**
 * A numbered toss's number, typed. Nothing for a cue whose value takes no number. What's typed is
 * kept whole and inside the value's range (`cueSettingNumber`); text that isn't a number goes
 * back to the number it has.
 */
export function TossNumberField({ cue }: { cue: DatabaseCue }) {
    const { t } = useTranslate();
    const field = tossTurnsField(cue.value);
    const number = tossNumberOf(cue);
    const [text, setText] = useState(String(number ?? ""));
    if (!field || number === null) return null;
    const write = () => {
        const typed = text.trim();
        if (typed === "" || !Number.isFinite(Number(typed))) {
            setText(String(number));
            return;
        }
        const next = cueSettingNumber(field, typed);
        setText(String(next));
        if (next !== number) latestCueCommands()?.setTossNumber(next);
    };
    return (
        <label className="text-body flex items-center justify-between gap-16 px-8 py-4">
            <span className="flex flex-col">
                {t("cues.lane.tossNumber")}
                <span className="text-sub text-text-subtitle">
                    {t("cues.lane.tossRange", {
                        min: field.min ?? 1,
                        max: field.max ?? 10,
                    })}
                </span>
            </span>
            <input
                data-testid="cue-menu-toss-number"
                type="number"
                inputMode="numeric"
                min={field.min}
                max={field.max}
                step={field.whole ? 1 : "any"}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onBlur={write}
                // Typing stays in the field: the menu's own keys (type-ahead) would take it
                onKeyDown={(e) => {
                    if (e.key === "Escape") return;
                    e.stopPropagation();
                    if (e.key === "Enter") write();
                }}
                className="rounded-6 border-stroke bg-fg-2 text-body h-26 w-64 border px-8 text-right"
            />
        </label>
    );
}
