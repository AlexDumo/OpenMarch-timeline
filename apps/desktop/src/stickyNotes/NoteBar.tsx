/**
 * What the selected sticky note can be told, in a bar over it: Bold, Italic and a list while its
 * text is typed, then its color, its text size, when it shows and Delete.
 */
import {
    Fragment,
    useLayoutEffect,
    useReducer,
    useRef,
    useState,
    useEffect,
    type ReactNode,
} from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as Popover from "@radix-ui/react-popover";
import {
    CaretDownIcon,
    CheckIcon,
    ListBulletsIcon,
    TextAaIcon,
    TextBIcon,
    TextItalicIcon,
    TrashIcon,
} from "@phosphor-icons/react";
import { useTranslate } from "@tolgee/react";
import clsx from "clsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTriggerCompact,
} from "@openmarch/ui";
import { RichTips, Tip } from "@/components/ui/Tip";
import {
    MENU_BUTTON_CLASS,
    MENU_CONTENT_CLASS,
    MENU_ITEM_CLASS,
    POPOVER_CLASS,
} from "@/components/ui/popupClasses";
import {
    Divider,
    EDITOR_BAR,
    IconButton,
} from "@/shapes/editor/EditorBarParts";
import { keepFocus } from "@/shapes/editor/keepFocus";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { useTimingObjects } from "@/hooks/useTimingObjects";
import {
    NOTE_COLORS,
    NOTE_PAINT,
    NOTE_SIZES,
    type NoteContent,
    type NoteWhen,
} from "./noteModel";
import { useNoteEditorStore } from "./NoteTextEditor";
import { noteWhereText } from "./noteWhereText";
import { NOTE_UI_ATTRIBUTE } from "./stickyNotesStore";
import type { NoteCommands } from "./useNoteCommands";
import {
    noteBeatId,
    useNoteMoment,
    useNoteOrder,
    useNotePages,
} from "./useNoteMoment";

/** Between the bar and the note, and the bar and the field's edge, in px */
const GAP = 10;
const EDGE = 8;
/** The display bar's column at the field's right */
const RAIL = 48;

/** After a menu closes, typing goes on where it was; otherwise nothing takes the focus */
const backToText = (event: Event) => {
    event.preventDefault();
    useNoteEditorStore.getState().editor?.commands.focus();
};

export function NoteBar({
    commands,
    note,
    editing,
    over,
    liveHeight,
    field,
}: {
    commands: NoteCommands;
    note: NoteContent;
    editing: boolean;
    /** The note's box on the field's element, in px */
    over: { left: number; top: number; width: number; height: number };
    /** How tall it is while its text is typed */
    liveHeight?: number;
    field: { width: number; height: number };
}) {
    const { t } = useTranslate();
    const ref = useRef<HTMLDivElement>(null);
    const [size, setSize] = useState({ width: 0, height: 0 });
    useLayoutEffect(() => {
        const bar = ref.current;
        if (!bar) return;
        const measure = () =>
            setSize({ width: bar.offsetWidth, height: bar.offsetHeight });
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(bar);
        return () => observer.disconnect();
    }, []);
    const clampTo = (value: number, high: number) =>
        Math.max(EDGE, Math.min(value, high));
    const above = over.top - GAP - size.height;
    const top =
        above >= EDGE ? above : over.top + (liveHeight ?? over.height) + GAP;
    return (
        <div
            ref={ref}
            role="toolbar"
            aria-label={t("stickyNotes.bar")}
            data-testid="stickyNoteBar"
            data-field-control=""
            {...{ [NOTE_UI_ATTRIBUTE]: "" }}
            onPointerDown={(e) => e.stopPropagation()}
            className={clsx(
                EDITOR_BAR,
                "text-text pointer-events-auto absolute z-[1] gap-4 whitespace-nowrap",
            )}
            style={{
                left: clampTo(
                    over.left + over.width / 2 - size.width / 2,
                    field.width - RAIL - size.width,
                ),
                top: clampTo(top, field.height - EDGE - size.height),
                visibility: size.width === 0 ? "hidden" : undefined,
            }}
        >
            <RichTips>
                {editing && <TextButtons />}
                <div
                    role="radiogroup"
                    aria-label={t("stickyNotes.color")}
                    className="flex items-center"
                >
                    {NOTE_COLORS.map((color) => (
                        <Tip
                            key={color}
                            label={t(`stickyNotes.colors.${color}`)}
                        >
                            <button
                                type="button"
                                role="radio"
                                aria-checked={note.color === color}
                                aria-label={t(`stickyNotes.colors.${color}`)}
                                data-testid={`stickyNote-color-${color}`}
                                onPointerDown={keepFocus}
                                onClick={() => commands.change({ color })}
                                className="touch:size-32 flex size-24 items-center justify-center"
                            >
                                <span
                                    className={clsx(
                                        "size-16 rounded-full border",
                                        note.color === color &&
                                            "ring-accent ring-2",
                                    )}
                                    style={{
                                        background: NOTE_PAINT[color].paper,
                                        borderColor: NOTE_PAINT[color].edge,
                                    }}
                                />
                            </button>
                        </Tip>
                    ))}
                </div>
                <Divider />
                <SizeMenu note={note} commands={commands} />
                <Divider />
                <WhenMenu note={note} commands={commands} />
                <Divider />
                <IconButton
                    label={t("actions.ui.deleteStickyNote")}
                    testId="stickyNote-delete"
                    onClick={commands.remove}
                >
                    <TrashIcon size={16} />
                </IconButton>
            </RichTips>
        </div>
    );
}

/** Bold, Italic and a list, lit where the text cursor is in one */
function TextButtons() {
    const { t } = useTranslate();
    const editor = useNoteEditorStore((s) => s.editor);
    const [, redraw] = useReducer((n: number) => n + 1, 0);
    useEffect(() => {
        editor?.on("transaction", redraw);
        return () => {
            editor?.off("transaction", redraw);
        };
    }, [editor]);
    if (!editor) return null;
    const button = (
        mark: "bold" | "italic" | "bulletList",
        label: string,
        icon: ReactNode,
        toggle: () => void,
    ) => (
        <IconButton
            label={label}
            testId={`stickyNote-${mark}`}
            pressed={editor.isActive(mark)}
            onClick={toggle}
        >
            {icon}
        </IconButton>
    );
    return (
        <>
            {button(
                "bold",
                t("stickyNotes.bold"),
                <TextBIcon size={16} />,
                () => editor.chain().focus().toggleBold().run(),
            )}
            {button(
                "italic",
                t("stickyNotes.italic"),
                <TextItalicIcon size={16} />,
                () => editor.chain().focus().toggleItalic().run(),
            )}
            {button(
                "bulletList",
                t("stickyNotes.list"),
                <ListBulletsIcon size={16} />,
                () => editor.chain().focus().toggleBulletList().run(),
            )}
            <Divider />
        </>
    );
}

const MENU_TRIGGER_CLASS =
    "rounded-4 text-body hover:text-accent data-[state=open]:text-accent focus-visible:ring-accent touch:min-h-32 flex min-h-24 items-center gap-4 px-4 outline-hidden focus-visible:ring-2";

function SizeMenu({
    note,
    commands,
}: {
    note: NoteContent;
    commands: NoteCommands;
}) {
    const { t } = useTranslate();
    return (
        <DropdownMenu.Root modal={false}>
            <Tip label={t("stickyNotes.size")}>
                <DropdownMenu.Trigger
                    aria-label={t("stickyNotes.size")}
                    data-testid="stickyNote-size"
                    className={MENU_TRIGGER_CLASS}
                >
                    <TextAaIcon size={16} />
                    <CaretDownIcon size={12} />
                </DropdownMenu.Trigger>
            </Tip>
            <DropdownMenu.Portal>
                <DropdownMenu.Content
                    align="start"
                    sideOffset={6}
                    collisionPadding={8}
                    onCloseAutoFocus={backToText}
                    className={MENU_CONTENT_CLASS}
                    {...{ [NOTE_UI_ATTRIBUTE]: "" }}
                >
                    <DropdownMenu.RadioGroup value={note.textSize}>
                        {NOTE_SIZES.map((textSize) => (
                            <DropdownMenu.RadioItem
                                key={textSize}
                                value={textSize}
                                data-testid={`stickyNote-size-${textSize}`}
                                onSelect={() => commands.change({ textSize })}
                                className={MENU_ITEM_CLASS}
                            >
                                <span className="flex w-16 justify-center">
                                    <DropdownMenu.ItemIndicator>
                                        <CheckIcon size={16} />
                                    </DropdownMenu.ItemIndicator>
                                </span>
                                {t(`stickyNotes.sizes.${textSize}`)}
                            </DropdownMenu.RadioItem>
                        ))}
                    </DropdownMenu.RadioGroup>
                </DropdownMenu.Content>
            </DropdownMenu.Portal>
        </DropdownMenu.Root>
    );
}

/** When the note shows: on this count while paused, on a page or a run of them, or always */
function WhenMenu({
    note,
    commands,
}: {
    note: NoteContent;
    commands: NoteCommands;
}) {
    const { t } = useTranslate();
    const pages = useNotePages();
    const order = useNoteOrder();
    const moment = useNoteMoment();
    const { beats } = useTimingObjects();
    const pageBoxes = useTimelineSelectionStore((s) => s.pageBoxes);
    const { when } = note;
    const set = (next: NoteWhen) => commands.change({ when: next });
    const here = moment.pageId ?? pages[0]?.id;
    const choices: readonly {
        kind: NoteWhen["kind"];
        label: string;
        pick: () => void;
    }[] = [
        {
            kind: "count",
            label: t("stickyNotes.when.count"),
            pick: () =>
                set({
                    kind: "count",
                    beatId: noteBeatId(beats, moment.pausedBeat ?? 0),
                }),
        },
        {
            kind: "pages",
            label: t("stickyNotes.when.pages"),
            pick: () =>
                here !== undefined &&
                set({ kind: "pages", firstPageId: here, lastPageId: here }),
        },
        {
            kind: "show",
            label: t("stickyNotes.when.show"),
            pick: () => set({ kind: "show" }),
        },
    ];
    /** One end of the run of pages; the other end follows where they would cross */
    const setEnd = (end: "first" | "last", id: number) => {
        if (when.kind !== "pages") return;
        const index = (page: number) => order.pageIndex.get(page) ?? 0;
        const first = end === "first" ? id : when.firstPageId;
        const last = end === "last" ? id : when.lastPageId;
        const crossed = index(first) > index(last);
        set({
            kind: "pages",
            firstPageId: crossed ? id : first,
            lastPageId: crossed ? id : last,
        });
    };
    return (
        <Popover.Root>
            <Tip label={t("stickyNotes.when.label")}>
                <Popover.Trigger
                    data-testid="stickyNote-when"
                    className={MENU_TRIGGER_CLASS}
                >
                    {noteWhereText(when, { t, pages, pageBoxes, order })}
                    <CaretDownIcon size={12} />
                </Popover.Trigger>
            </Tip>
            <Popover.Portal>
                <Popover.Content
                    align="start"
                    sideOffset={6}
                    collisionPadding={8}
                    aria-label={t("stickyNotes.when.label")}
                    onCloseAutoFocus={backToText}
                    data-testid="stickyNote-when-panel"
                    className={clsx(
                        POPOVER_CLASS,
                        "z-50 flex min-w-208 flex-col gap-2",
                    )}
                    {...{ [NOTE_UI_ATTRIBUTE]: "" }}
                >
                    <div
                        role="radiogroup"
                        aria-label={t("stickyNotes.when.label")}
                        className="flex flex-col gap-2"
                    >
                        {choices.map(({ kind, label, pick }) => (
                            <Fragment key={kind}>
                                <button
                                    type="button"
                                    role="radio"
                                    aria-checked={when.kind === kind}
                                    data-testid={`stickyNote-when-${kind}`}
                                    onClick={() => {
                                        if (when.kind !== kind) pick();
                                    }}
                                    className={MENU_BUTTON_CLASS}
                                >
                                    <span className="flex w-16 justify-center">
                                        {when.kind === kind && (
                                            <CheckIcon size={16} />
                                        )}
                                    </span>
                                    {label}
                                </button>
                                {kind === "pages" && when.kind === "pages" && (
                                    <div className="text-body flex items-center gap-8 px-8 pb-4 pl-32">
                                        {(
                                            [
                                                ["first", when.firstPageId],
                                                ["last", when.lastPageId],
                                            ] as const
                                        ).map(([end, id], i) => (
                                            <span
                                                key={end}
                                                className="flex items-center gap-8"
                                            >
                                                {i === 1 && (
                                                    <span aria-hidden>–</span>
                                                )}
                                                <Select
                                                    value={String(id)}
                                                    onValueChange={(value) =>
                                                        setEnd(
                                                            end,
                                                            Number(value),
                                                        )
                                                    }
                                                >
                                                    <SelectTriggerCompact
                                                        label={t(
                                                            `stickyNotes.when.${end}`,
                                                        )}
                                                    />
                                                    <SelectContent>
                                                        {pages.map((page) => (
                                                            <SelectItem
                                                                key={page.id}
                                                                value={String(
                                                                    page.id,
                                                                )}
                                                            >
                                                                {page.name}
                                                            </SelectItem>
                                                        ))}
                                                    </SelectContent>
                                                </Select>
                                            </span>
                                        ))}
                                    </div>
                                )}
                            </Fragment>
                        ))}
                    </div>
                </Popover.Content>
            </Popover.Portal>
        </Popover.Root>
    );
}
