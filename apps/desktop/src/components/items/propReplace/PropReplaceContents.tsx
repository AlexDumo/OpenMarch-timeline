import { useId, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, UploadSimpleIcon } from "@phosphor-icons/react";
import { T, useTranslate } from "@tolgee/react";
import clsx from "clsx";
import { Button } from "@openmarch/ui";
import {
    allItemsQueryOptions,
    replacePropsWithModelMutationOptions,
} from "@/hooks/queries/useItems";
import { showAssetsQueryOptions } from "@/hooks/queries/useShowAssets";
import type { DatabaseItem } from "@/db-functions/items";
import type { ShowAsset } from "@/db-functions/showAssets";
import type { Size3 } from "@/db-functions/itemReplace";
import { showAssetRefValue } from "@/showAssets/ref";
import { useModelImportSession } from "@/showAssets/modelImport/review/modelImportSession";
import {
    pickModelFiles,
    readPickedFiles,
} from "@/showAssets/modelImport/review/modelFiles";
import { useSelectedMarchers } from "@/context/SelectedMarchersContext";
import { dbMarcherToMarcher } from "@/global/classes/Marcher";
import { useSidebarModalStore } from "@/stores/SidebarModalStore";
import { useShowLengths } from "@/hooks/useMeasurementSystem";
import ItemPanelHeader from "../ItemPanelHeader";
import { itemLabel, type ItemWithMarcher } from "../ItemRows";
import {
    importedModels,
    MODEL_TILE_CLASS,
    ModelThumbnail,
} from "../modelImport/ImportedModels";
import ModelImportReview from "../modelImport/ModelImportReview";

/** A model a prop can be replaced with */
export interface ModelChoice {
    /** The `items.model` value that names it */
    value: string;
    name: string;
    /** Its picture's blob hash, if it has one */
    thumbnailHash?: string;
    /** Its real size, in meters */
    sizeM: Size3;
}

/**
 * The models to pick from, by group. Only the show's imported models today; the built-in prop
 * models join as a group of their own (with no Import tile) when they ship.
 */
export interface ModelChoiceGroup {
    id: "imported";
    choices: ModelChoice[];
}

export function modelChoiceGroups(
    assets: readonly ShowAsset[] | undefined,
): ModelChoiceGroup[] {
    return [
        {
            id: "imported",
            choices: importedModels(assets).map((asset) => ({
                value: showAssetRefValue(asset),
                name: asset.name,
                thumbnailHash: asset.parts.thumbnail,
                sizeM: asset.sidecar.sizeM,
            })),
        },
    ];
}

export interface PropReplaceProps {
    /** The props to replace (`items.id`) */
    itemIds: readonly number[];
    /** Leaves without a change */
    onBack: () => void;
    /** After the replace: the props now in each place */
    onReplaced: (items: readonly DatabaseItem[]) => void;
    /** A model to start picked: one just imported from here */
    picked?: string | null;
}

/**
 * The Props panel's Replace with a 3D prop view: pick one of the show's models, or import one,
 * and Replace makes a new prop wearing it in each prop's place, in one undo step
 * (`replacePropsWithModel`). The new props end up selected.
 */
export default function PropReplaceContents(props: PropReplaceProps) {
    const { itemIds, onBack, picked } = props;
    const { data: items } = useQuery(allItemsQueryOptions());
    const { data: assets } = useQuery(showAssetsQueryOptions());
    const groups = useMemo(() => modelChoiceGroups(assets), [assets]);
    const targets = useMemo(
        () =>
            (items ?? []).filter(
                (item) => item.kind === "prop" && itemIds.includes(item.id),
            ),
        [items, itemIds],
    );
    const [choice, setChoice] = useState<string | null>(picked ?? null);
    const replace = useReplace(props, targets);
    const chosen = groups
        .flatMap((g) => g.choices)
        .find((c) => c.value === choice);
    const wornByAll = (value: string) =>
        targets.length > 0 && targets.every((item) => item.model === value);
    // A prop already wearing the picked model stays as it is
    const changing = chosen
        ? targets.filter((item) => item.model !== chosen.value)
        : targets;
    const skipped = targets.length - changing.length;

    return (
        <div
            className="animate-scale-in text-text flex h-full w-fit flex-col gap-16"
            data-testid="prop-replace"
        >
            <ItemPanelHeader
                title={<T keyName="props.replace.title" />}
                onBack={onBack}
            />
            <div className="flex w-[28rem] grow flex-col gap-16 overflow-y-auto">
                <p className="text-body text-text-subtitle">
                    {changing.length === 1 ? (
                        <T
                            keyName="props.replace.introOne"
                            params={{ name: itemLabel(changing[0]!) }}
                        />
                    ) : (
                        <T
                            keyName="props.replace.introMany"
                            params={{ count: changing.length }}
                        />
                    )}
                    {skipped > 0 && (
                        <>
                            {" "}
                            <T
                                keyName="props.replace.skipped"
                                params={{ count: skipped }}
                            />
                        </>
                    )}
                </p>
                {groups.map((group) => (
                    <ChoiceGroup
                        key={group.id}
                        group={group}
                        choice={choice}
                        onChoose={setChoice}
                        isCurrent={wornByAll}
                        onImport={() =>
                            void importHere({ ...props, picked: choice })
                        }
                    />
                ))}
            </div>
            <footer className="border-stroke flex justify-end gap-8 border-t pt-12">
                <Button size="compact" variant="secondary" onClick={onBack}>
                    <T keyName="props.replace.cancel" />
                </Button>
                <Button
                    size="compact"
                    variant="primary"
                    disabled={
                        !chosen || changing.length === 0 || replace.isPending
                    }
                    onClick={() => chosen && replace.run(chosen, changing)}
                    data-testid="prop-replace-confirm"
                >
                    <T keyName="props.replace.confirm" />
                </Button>
            </footer>
        </div>
    );
}

/** Replace (which carries the new props' settings), then their selection, then `onReplaced` */
function useReplace(
    { onReplaced }: PropReplaceProps,
    targets: readonly ItemWithMarcher[],
) {
    const queryClient = useQueryClient();
    const mutation = useMutation(
        replacePropsWithModelMutationOptions(queryClient),
    );
    const { setSelectedMarchers } = useSelectedMarchers()!;
    const run = (chosen: ModelChoice, changing: readonly ItemWithMarcher[]) =>
        mutation.mutate(
            changing.map((item) => ({
                itemId: item.id,
                model: chosen.value,
                sizeM: chosen.sizeM,
            })),
            {
                onSuccess: (replaced) => {
                    // Their drills are the old props': select them as the field does
                    setSelectedMarchers(
                        targets.map((item) => dbMarcherToMarcher(item.marcher)),
                    );
                    // The props now in each place, the ones left as they were too
                    const newFor = new Map(
                        changing.map((item, i) => [item.id, replaced[i]!]),
                    );
                    onReplaced(
                        targets.map((item) => newFor.get(item.id) ?? item),
                    );
                },
            },
        );
    return { run, isPending: mutation.isPending };
}

/** Import… from here: the review, then back here with the new model picked */
async function importHere(props: PropReplaceProps) {
    const files = await pickModelFiles();
    if (!files) return;
    const { setContent } = useSidebarModalStore.getState();
    useModelImportSession.getState().open(await readPickedFiles(files));
    setContent(
        <ModelImportReview
            onDone={(modelValue) =>
                setContent(
                    <PropReplaceContents
                        {...props}
                        picked={modelValue ?? props.picked}
                    />,
                    "props",
                )
            }
        />,
        "props",
    );
}

function ChoiceGroup({
    group,
    choice,
    onChoose,
    isCurrent,
    onImport,
}: {
    group: ModelChoiceGroup;
    choice: string | null;
    onChoose: (value: string) => void;
    isCurrent: (value: string) => boolean;
    onImport: () => void;
}) {
    const { t } = useTranslate();
    return (
        <section
            className="flex flex-col gap-12"
            aria-label={t(`props.replace.${group.id}`)}
        >
            <h5 className="text-text/70 text-body font-medium">
                <T keyName={`props.replace.${group.id}`} />
            </h5>
            <div className="grid grid-cols-4 gap-6">
                <button
                    type="button"
                    onClick={onImport}
                    className={MODEL_TILE_CLASS}
                    data-testid="prop-replace-import"
                >
                    <span className="rounded-4 bg-fg-2 border-stroke text-text-subtitle flex aspect-[4/3] items-center justify-center border border-dashed">
                        <UploadSimpleIcon size={24} aria-hidden />
                    </span>
                    <span className="text-sub text-text min-w-0 truncate px-2 leading-tight font-medium">
                        <T keyName="props.imported.import" />
                    </span>
                </button>
                {group.choices.map((c) => (
                    <ChoiceTile
                        key={c.value}
                        choice={c}
                        pressed={choice === c.value}
                        current={isCurrent(c.value)}
                        onChoose={() => onChoose(c.value)}
                    />
                ))}
            </div>
            {group.choices.length === 0 && (
                <p className="text-sub text-text-subtitle">
                    <T keyName="props.replace.empty" />
                </p>
            )}
        </section>
    );
}

function ChoiceTile({
    choice,
    pressed,
    current,
    onChoose,
}: {
    choice: ModelChoice;
    pressed: boolean;
    current: boolean;
    onChoose: () => void;
}) {
    const { t } = useTranslate();
    const lengths = useShowLengths();
    const detailId = useId();
    const label = t("props.replace.pick", { name: choice.name });
    return (
        <button
            type="button"
            onClick={onChoose}
            disabled={current}
            aria-pressed={pressed}
            aria-label={label}
            aria-describedby={detailId}
            title={label}
            className={clsx(
                MODEL_TILE_CLASS,
                pressed && "border-accent bg-accent/10",
                current && "cursor-default opacity-60",
            )}
            data-testid="prop-replace-tile"
        >
            <span className="relative">
                <ModelThumbnail
                    hash={choice.thumbnailHash}
                    className="aspect-[4/3]"
                />
                {pressed && (
                    <CheckIcon
                        size={16}
                        weight="bold"
                        aria-hidden
                        className="bg-accent text-text-invert absolute top-4 right-4 rounded-full p-2"
                    />
                )}
            </span>
            <span className="text-sub text-text min-w-0 truncate px-2 leading-tight font-medium">
                {choice.name}
            </span>
            <span
                id={detailId}
                className="text-sub text-text-subtitle min-w-0 truncate px-2 leading-tight tabular-nums"
            >
                {current
                    ? t("props.replace.current")
                    : t("frontEnsemble.footprintSize", {
                          width: lengths.format(choice.sizeM.width),
                          depth: lengths.format(choice.sizeM.depth),
                      })}
            </span>
        </button>
    );
}
