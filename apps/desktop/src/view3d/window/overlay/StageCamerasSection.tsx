/**
 * The Cameras panel's Stage cameras (ADR 0021, fork #1518): named cameras
 * saved in the show for camera sequences, kept per venue and separate from
 * the views above them. Shown only where the Director is offered.
 *
 * - "New stage camera from this view" copies the view: where it is, where
 *   it looks, its zoom, roll, lens and focus.
 * - "Starting points" adds a built-in camera around the field.
 * - "Copy cameras from another venue…" adds copies of another venue's.
 * - A row's camera button looks through it. Moving the view then is free
 *   look; "Update camera to this view" in the row's menu saves it.
 * - A camera that shots use can't be deleted; its Delete says why.
 *
 * Each change is one step of the editor's Undo.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslate } from "@tolgee/react";
import {
    CopySimpleIcon,
    CrosshairSimpleIcon,
    DotsThreeIcon,
    MapPinAreaIcon,
    PencilSimpleIcon,
    PlusIcon,
    TrashIcon,
    VideoCameraIcon,
} from "@phosphor-icons/react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import clsx from "clsx";
import { STAGE_CAMERA_STARTS } from "@openmarch/core";
import { CAMERA_NAME_MAX } from "@/view3d/core/cameraList";
import {
    MAX_STAGE_CAMERAS,
    type StageCamera,
} from "@/view3d/core/stageCameraEdits";
import {
    MENU_CONTENT_CLASS,
    MENU_ITEM_CLASS,
    MENU_LABEL_CLASS,
    MENU_SEPARATOR_CLASS,
} from "@/components/ui/popupClasses";
import {
    MenuItemWithReason,
    TimelineMenuClose,
} from "@/components/timeline/TimelineRangeMenu";
import { useCameraStore } from "../camera/cameraStore";
import { ToggleButton } from "./Panel";
import { NameField } from "./NameField";
import { useStageCameraList, type StageCameraList } from "./useStageCameraList";

/** A text button that opens a menu, drawn as the panel's other buttons are. */
const MENU_TRIGGER_CLASS =
    "rounded-4 text-text text-body hover:bg-text/10 data-[state=open]:bg-text/10 focus-visible:outline-accent inline-flex h-28 shrink-0 items-center gap-6 border border-transparent px-10 font-medium whitespace-nowrap outline-hidden focus-visible:outline-2";

// eslint-disable-next-line max-lines-per-function
export function StageCamerasSection() {
    const { t } = useTranslate();
    const list = useStageCameraList();
    const lookingThrough = useCameraStore((s) => s.lookingThrough);
    // A camera just made from the view: its name field takes focus to name it
    const made = useRef<Set<number> | null>(null);
    const [focusId, setFocusId] = useState<number | null>(null);
    const onFocused = useCallback(() => setFocusId(null), []);
    useEffect(() => {
        if (!made.current) return;
        const before = made.current;
        const added = list.cameras.find((camera) => !before.has(camera.id));
        if (!added) return;
        made.current = null;
        setFocusId(added.id);
        // The view is where the new camera is
        useCameraStore.setState({ lookingThrough: added.id });
    }, [list.cameras]);

    const full = t("view3d.stageCameras.full", { max: MAX_STAGE_CAMERAS });
    const venueName = (venue: string) => t(`view3d.kit.${venue}`, venue);

    return (
        <section
            className="border-stroke mt-4 flex flex-col gap-8 border-t pt-12"
            aria-labelledby="view3d-stage-cameras-title"
            data-testid="view3d-stage-cameras"
        >
            <div className="flex flex-col gap-2">
                <h3
                    id="view3d-stage-cameras-title"
                    className="text-body font-medium"
                >
                    {t("view3d.stageCameras.title")}
                </h3>
                <p className="text-sub text-text/60">
                    {t("view3d.stageCameras.hint")}
                </p>
            </div>
            {list.ready && list.cameras.length === 0 ? (
                <p
                    className="text-body text-text/60"
                    data-testid="view3d-stage-cameras-empty"
                >
                    {t("view3d.stageCameras.empty")}
                </p>
            ) : (
                <ol className="flex flex-col gap-2">
                    {list.cameras.map((camera) => (
                        <StageCameraRow
                            key={camera.id}
                            camera={camera}
                            list={list}
                            looking={camera.id === lookingThrough}
                            focus={camera.id === focusId}
                            onFocused={onFocused}
                            onRename={() => setFocusId(camera.id)}
                        />
                    ))}
                </ol>
            )}
            {lookingThrough !== null &&
                list.cameras.some((c) => c.id === lookingThrough) && (
                    <p
                        className="text-sub text-text/60"
                        data-testid="view3d-stage-cameras-looking"
                    >
                        {t("view3d.stageCameras.lookingHint")}
                    </p>
                )}
            <div className="flex flex-wrap items-center gap-4">
                <ToggleButton
                    onClick={() => {
                        const before = new Set(list.cameras.map((c) => c.id));
                        if (list.newFromView()) made.current = before;
                    }}
                    icon={<PlusIcon size={16} />}
                    label={t("view3d.stageCameras.newFromView")}
                    tooltip={t("view3d.stageCameras.newFromViewTooltip")}
                    unavailable={list.room === 0 ? full : undefined}
                    tooltipSide="top"
                    disabled={!list.ready}
                    testId="view3d-stage-cameras-new"
                />
                {list.room === 0 || !list.ready ? (
                    <ToggleButton
                        onClick={() => {}}
                        icon={<MapPinAreaIcon size={16} />}
                        label={t("view3d.stageCameras.starts")}
                        unavailable={list.ready ? full : undefined}
                        disabled={!list.ready}
                        tooltipSide="top"
                        testId="view3d-stage-cameras-starts"
                    />
                ) : (
                    <DropdownMenu.Root modal={false}>
                        <DropdownMenu.Trigger
                            className={MENU_TRIGGER_CLASS}
                            title={t("view3d.stageCameras.startsTooltip")}
                            data-testid="view3d-stage-cameras-starts"
                        >
                            <MapPinAreaIcon size={16} aria-hidden />
                            {t("view3d.stageCameras.starts")}
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Portal>
                            <DropdownMenu.Content
                                align="start"
                                side="top"
                                sideOffset={4}
                                collisionPadding={8}
                                className={clsx(
                                    MENU_CONTENT_CLASS,
                                    "min-w-[12rem]",
                                )}
                            >
                                {STAGE_CAMERA_STARTS.map((start) => (
                                    <DropdownMenu.Item
                                        key={start.id}
                                        className={MENU_ITEM_CLASS}
                                        onSelect={() => list.addStart(start)}
                                        data-testid={`view3d-stage-cameras-start-${start.id}`}
                                    >
                                        {t(
                                            `view3d.stageCameras.start.${start.id}`,
                                        )}
                                    </DropdownMenu.Item>
                                ))}
                            </DropdownMenu.Content>
                        </DropdownMenu.Portal>
                    </DropdownMenu.Root>
                )}
                {list.otherVenues.length === 0 ? (
                    <ToggleButton
                        onClick={() => {}}
                        icon={<CopySimpleIcon size={16} />}
                        label={t("view3d.stageCameras.copyFromVenue")}
                        unavailable={
                            list.ready
                                ? t("view3d.stageCameras.noOtherVenues")
                                : undefined
                        }
                        disabled={!list.ready}
                        tooltipSide="top"
                        testId="view3d-stage-cameras-copy"
                    />
                ) : (
                    <CopyFromVenueMenu list={list} venueName={venueName} />
                )}
            </div>
        </section>
    );
}

function CopyFromVenueMenu({
    list,
    venueName,
}: {
    list: StageCameraList;
    venueName: (venue: string) => string;
}) {
    const { t } = useTranslate();
    const [open, setOpen] = useState(false);
    const close = useCallback(() => setOpen(false), []);
    return (
        <DropdownMenu.Root open={open} onOpenChange={setOpen} modal={false}>
            <DropdownMenu.Trigger
                className={MENU_TRIGGER_CLASS}
                title={t("view3d.stageCameras.copyFromVenueTooltip")}
                data-testid="view3d-stage-cameras-copy"
            >
                <CopySimpleIcon size={16} aria-hidden />
                {t("view3d.stageCameras.copyFromVenue")}
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
                <TimelineMenuClose.Provider value={close}>
                    <DropdownMenu.Content
                        align="start"
                        side="top"
                        sideOffset={4}
                        collisionPadding={8}
                        className={clsx(MENU_CONTENT_CLASS, "min-w-[14rem]")}
                    >
                        <DropdownMenu.Label className={MENU_LABEL_CLASS}>
                            {t("view3d.stageCameras.copyFromVenueLabel")}
                        </DropdownMenu.Label>
                        {list.otherVenues.map(({ venue, count }) => (
                            <MenuItemWithReason
                                key={venue}
                                testId={`view3d-stage-cameras-copy-${venue}`}
                                reasonTestId={`view3d-stage-cameras-copy-${venue}-reason`}
                                reason={
                                    count > list.room
                                        ? t("view3d.stageCameras.noRoom", {
                                              room: list.room,
                                          })
                                        : null
                                }
                                onSelect={() => list.copyFrom(venue)}
                            >
                                {t("view3d.stageCameras.venueCount", {
                                    venue: venueName(venue),
                                    count,
                                })}
                            </MenuItemWithReason>
                        ))}
                    </DropdownMenu.Content>
                </TimelineMenuClose.Provider>
            </DropdownMenu.Portal>
        </DropdownMenu.Root>
    );
}

// eslint-disable-next-line max-lines-per-function
function StageCameraRow({
    camera,
    list,
    looking,
    focus,
    onFocused,
    onRename,
}: {
    camera: StageCamera;
    list: StageCameraList;
    looking: boolean;
    focus: boolean;
    onFocused: () => void;
    onRename: () => void;
}) {
    const { t } = useTranslate();
    const [menuOpen, setMenuOpen] = useState(false);
    const closeMenu = useCallback(() => setMenuOpen(false), []);
    const name = camera.name;
    const usedBy = list.usedBy(camera.id);
    const more = t("view3d.stageCameras.more", { name });
    const look = t("view3d.stageCameras.lookThroughName", { name });

    return (
        <li
            className={clsx(
                "rounded-4 flex items-center gap-4 p-2",
                looking && "bg-accent/10",
            )}
            data-testid="view3d-stage-camera-row"
            data-value={camera.id}
            data-state={looking ? "on" : "off"}
            data-rig={camera.camera.rig.kind}
            // A right-click opens the row's menu, as the ⋯ button does
            onContextMenu={(event) => {
                if ((event.target as HTMLElement).closest("input")) return;
                event.preventDefault();
                setMenuOpen(true);
            }}
        >
            <button
                type="button"
                onClick={() => list.lookThrough(camera)}
                aria-label={look}
                aria-pressed={looking}
                title={look}
                data-testid="view3d-stage-camera-look"
                className={clsx(
                    "rounded-4 border-stroke hover:bg-text/10 focus-visible:outline-accent flex size-28 shrink-0 items-center justify-center border outline-hidden focus-visible:outline-2",
                    looking && "border-accent text-accent",
                )}
            >
                <VideoCameraIcon size={16} />
            </button>
            <NameField
                value={name}
                focus={focus}
                onFocused={onFocused}
                maxLength={CAMERA_NAME_MAX}
                label={t("view3d.stageCameras.name")}
                testId="view3d-stage-camera-name"
                onCommit={(next) => list.rename(camera.id, next)}
            />
            <DropdownMenu.Root
                open={menuOpen}
                onOpenChange={setMenuOpen}
                modal={false}
            >
                <DropdownMenu.Trigger
                    aria-label={more}
                    title={more}
                    data-testid="view3d-stage-camera-more"
                    className="rounded-4 hover:bg-text/10 data-[state=open]:bg-text/10 focus-visible:outline-accent flex size-28 shrink-0 items-center justify-center outline-hidden focus-visible:outline-2"
                >
                    <DotsThreeIcon size={16} weight="bold" />
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                    <TimelineMenuClose.Provider value={closeMenu}>
                        <DropdownMenu.Content
                            align="end"
                            side="bottom"
                            sideOffset={4}
                            collisionPadding={8}
                            className={clsx(
                                MENU_CONTENT_CLASS,
                                "min-w-[14rem]",
                            )}
                            data-testid="view3d-stage-camera-menu-items"
                        >
                            <DropdownMenu.Item
                                className={MENU_ITEM_CLASS}
                                onSelect={() => list.lookThrough(camera)}
                                data-testid="view3d-stage-camera-menu-look"
                            >
                                <VideoCameraIcon size={14} aria-hidden />
                                {t("view3d.stageCameras.lookThrough")}
                            </DropdownMenu.Item>
                            <DropdownMenu.Item
                                className={MENU_ITEM_CLASS}
                                onSelect={() => list.updateToView(camera.id)}
                                data-testid="view3d-stage-camera-update"
                            >
                                <CrosshairSimpleIcon size={14} aria-hidden />
                                {t("view3d.stageCameras.updateToView")}
                            </DropdownMenu.Item>
                            <DropdownMenu.Item
                                className={MENU_ITEM_CLASS}
                                onSelect={onRename}
                                data-testid="view3d-stage-camera-rename"
                            >
                                <PencilSimpleIcon size={14} aria-hidden />
                                {t("view3d.stageCameras.rename")}
                            </DropdownMenu.Item>
                            <DropdownMenu.Separator
                                className={MENU_SEPARATOR_CLASS}
                            />
                            <MenuItemWithReason
                                testId="view3d-stage-camera-delete"
                                reasonTestId="view3d-stage-camera-delete-reason"
                                reason={
                                    usedBy.length > 0
                                        ? t("view3d.stageCameras.inUse", {
                                              sequences: usedBy.join(", "),
                                          })
                                        : null
                                }
                                className={clsx(MENU_ITEM_CLASS, "text-red")}
                                onSelect={() => list.remove(camera.id)}
                            >
                                <TrashIcon size={14} aria-hidden />
                                {t("view3d.stageCameras.delete")}
                            </MenuItemWithReason>
                        </DropdownMenu.Content>
                    </TimelineMenuClose.Provider>
                </DropdownMenu.Portal>
            </DropdownMenu.Root>
        </li>
    );
}
