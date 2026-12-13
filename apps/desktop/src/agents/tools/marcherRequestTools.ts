import { z } from "zod";
import tolgee from "@/global/singletons/Tolgee";
import { db } from "@/global/database/db";
import { withShowParam } from "@/commands/registry";
import { refuse, runCommand } from "@/commands/runCommand";
import type { AnyCommand } from "@/commands/types";
import {
    removeMarchersCommand,
    verifyListedMarchers,
    type ListedMarcherSnapshot,
} from "@/commands/marchers";
import {
    removePropsCommand,
    verifyListedProps,
    type ListedPropSnapshot,
} from "@/commands/props";
import { sectionDisplayName } from "@/components/marcher/sectionDisplayName";
import { getItems } from "@/db-functions/items";
import { getMarchers } from "@/db-functions/marcher";
import { compare, dbMarcherToMarcher } from "@/global/classes/Marcher";
import { getIsPlaying } from "@/stores/IsPlayingStore";
import { isPreviewMode } from "@/stores/PreviewModeStore";
import { pitFamily } from "@/view3d/core/pit/catalog";
import { idSchema } from "../agentIds";
import { createAgentRequest } from "../agentRequestStore";
import { agentRefusal, agentResult } from "../agentResults";
import {
    checkAgentParams,
    jsonSchemaOf,
    listingOf,
    type AgentToolSpec,
} from "../agentTool";
import { personRequestResultSchema, recheckShowRequest } from "./requestTools";

/**
 * Person-confirmed destructive removal tools (`remove_marchers` and `remove_props`):
 * Removing performers, props, or front ensemble equipment deletes their positions, outlines, paths,
 * cues, and holds from every page of the show, so both require explicit confirmation on the
 * non-modal destructive request card (`requiresPerson`, `createAgentRequest`, fork #1649 / #1505).
 *
 * Both share `createRemoveConfirmTool` so pre-checks, card creation, post-click re-checks, and
 * snapshot-verified command execution stay in one place.
 */

const removeConfirmOutput = personRequestResultSchema();

type SnapshotVerifyResult =
    | { readonly ok: true }
    | {
          readonly ok: false;
          readonly reason: "missing" | "changed";
          readonly ids: number[];
      };

interface CardCopy {
    readonly titleKey: string;
    readonly detailKey: string;
    readonly confirmLabelKey: string;
}

interface RemoveConfirmConfig<TSnapshot extends { readonly id: number }> {
    readonly toolName: string;
    readonly paramKey: string;
    readonly paramDescription: string;
    readonly uniqueMessage: string;
    readonly titleKey: string;
    readonly descriptionKey: string;
    readonly waitingSummaryKey: string;
    readonly listChangedKey: string;
    readonly blockedChangedKey: string;
    readonly command: AnyCommand;
    readonly loadSnapshots: (
        ids: readonly number[],
        schema: z.ZodType,
    ) => Promise<
        | { readonly snapshots: TSnapshot[] }
        | { readonly refusal: ReturnType<typeof agentRefusal> }
    >;
    readonly verifySnapshots: (
        snapshots: readonly TSnapshot[],
    ) => Promise<SnapshotVerifyResult>;
    readonly formatLine: (snapshot: TSnapshot) => string;
    readonly cardCopy: (snapshots: readonly TSnapshot[]) => CardCopy;
}

function checkRemovePreconditions(show: { readonly id: string } | null) {
    if (!show) {
        return refuse("no_show_open", tolgee.t("agents.refusals.noShowOpen"));
    }
    if (isPreviewMode()) {
        return refuse(
            "read_only_view",
            tolgee.t("commands.refusals.readOnlyView"),
        );
    }
    if (getIsPlaying()) {
        return refuse("playing", tolgee.t("commands.refusals.playing"));
    }
    return null;
}

async function recheckRemoveSnapshots<
    TSnapshot extends { readonly id: number },
>(
    config: RemoveConfirmConfig<TSnapshot>,
    params: z.ZodType,
    showId: string,
    snapshots: readonly TSnapshot[],
) {
    const showBlocked = recheckShowRequest(showId, {
        disallowPlaying: true,
        disallowPreview: true,
    });
    if (showBlocked) return showBlocked;

    const check = await config.verifySnapshots(snapshots);
    if (!check.ok) {
        return {
            refusal: agentRefusal(
                refuse(
                    check.reason === "missing" ? "not_found" : "stale_revision",
                    tolgee.t(config.listChangedKey),
                    { param: config.paramKey, ids: check.ids },
                ),
                params,
            ),
            personMessage: tolgee.t(config.blockedChangedKey),
        };
    }
    return null;
}

async function runRemoveConfirm<TSnapshot extends { readonly id: number }>(
    config: RemoveConfirmConfig<TSnapshot>,
    params: z.ZodType,
    args: Record<string, unknown>,
    agent: string,
    requester: string,
    show: { readonly id: string } | null,
) {
    const parsed = checkAgentParams(params, args);
    if ("refusal" in parsed) return { result: parsed.refusal };
    const blocked = checkRemovePreconditions(show);
    if (blocked) return { result: blocked };

    const ids = (parsed.data as Record<string, number[]>)[config.paramKey]!;
    const loaded = await config.loadSnapshots(ids, params);
    if ("refusal" in loaded) return { result: loaded.refusal };
    const { snapshots } = loaded;
    const count = snapshots.length;
    const copy = config.cardCopy(snapshots);

    const created = createAgentRequest({
        tool: config.toolName,
        agent,
        requester,
        titleKey: copy.titleKey,
        titleParams: { count },
        detailKey: copy.detailKey,
        detailParams: { count },
        detailItems: snapshots.map(config.formatLine),
        confirmLabelKey: copy.confirmLabelKey,
        confirmLabelParams: { count },
        destructive: true,
        recheck: () =>
            recheckRemoveSnapshots(config, params, show!.id, snapshots),
        execute: async () => {
            const outcome = await runCommand(
                config.command,
                {
                    [config.paramKey]: snapshots.map((s) => s.id),
                    expected: snapshots,
                },
                { surface: "agent", agent, db },
            );
            return agentResult(outcome.result, config.command.params);
        },
    });

    if (!created.ok) return { result: created.refusal };
    return {
        result: {
            ok: true,
            status: "waiting_for_person",
            request_id: created.id,
            summary: tolgee.t(config.waitingSummaryKey, { count }),
        },
    };
}

function createRemoveConfirmTool<TSnapshot extends { readonly id: number }>(
    config: RemoveConfirmConfig<TSnapshot>,
): AgentToolSpec {
    const params = z
        .object({
            [config.paramKey]: z
                .array(idSchema("m"))
                .min(1)
                .max(500)
                .refine((ids) => new Set(ids).size === ids.length, {
                    message: config.uniqueMessage,
                })
                .describe(config.paramDescription),
        })
        .strict();

    return {
        listing: listingOf({
            name: config.toolName,
            titleKey: config.titleKey,
            descriptionKey: config.descriptionKey,
            input: withShowParam(jsonSchemaOf(params, "input")),
            output: removeConfirmOutput,
            readOnly: false,
            destructive: true,
            idempotent: false,
        }),
        output: removeConfirmOutput,
        takesShow: true,
        requiresPerson: true,
        run: (args, { agent, requester, show }) =>
            runRemoveConfirm(config, params, args, agent, requester, show),
    };
}

// ---------------------------------------------------------------------------------------------
// remove_marchers

/** Formats one performer line on the confirmation card (drill number, optional name, section). */
export function formatRemoveMarcherLine(m: ListedMarcherSnapshot): string {
    const drillNumber = `${m.drill_prefix}${m.drill_order}`;
    const section = sectionDisplayName(m.section, tolgee.t);
    const name = m.name?.trim();
    return name
        ? `${drillNumber} · ${name} (${section})`
        : `${drillNumber} · ${section}`;
}

export function removeMarchersTool(): AgentToolSpec {
    return createRemoveConfirmTool<ListedMarcherSnapshot>({
        toolName: "remove_marchers",
        paramKey: "marchers",
        paramDescription:
            "The marchers (performers) to remove, by id like m_41 (list_marchers gives them). Removing performers removes their positions, paths, cues, and holds on every page and requires the person's confirmation.",
        uniqueMessage: "each marcher once",
        titleKey: "agents.tools.removeMarchers.title",
        descriptionKey: "agents.tools.removeMarchers.description",
        waitingSummaryKey: "agents.tools.removeMarchers.waiting",
        listChangedKey: "agents.tools.removeMarchers.listChanged",
        blockedChangedKey: "agents.request.blocked.marchersChanged",
        command: removeMarchersCommand,
        loadSnapshots: async (marcherIds, schema) => {
            const performers = await getMarchers({ db });
            const byId = new Map(performers.map((m) => [m.id, m]));
            const missing = marcherIds.filter((id) => !byId.has(id));
            if (missing.length > 0) {
                return {
                    refusal: agentRefusal(
                        refuse(
                            "not_found",
                            tolgee.t("agents.tools.removeMarchers.notFound"),
                            { param: "marchers", ids: missing },
                        ),
                        schema,
                    ),
                };
            }
            const snapshots: ListedMarcherSnapshot[] = marcherIds
                .map((id) => dbMarcherToMarcher(byId.get(id)!))
                .sort(compare)
                .map((m) => ({
                    id: m.id,
                    drill_prefix: m.drill_prefix,
                    drill_order: m.drill_order,
                    name: m.name ?? null,
                    section: m.section,
                }));
            return { snapshots };
        },
        verifySnapshots: (snapshots) => verifyListedMarchers(db, snapshots),
        formatLine: formatRemoveMarcherLine,
        cardCopy: () => ({
            titleKey: "agents.request.removeMarchers.title",
            detailKey: "agents.request.removeMarchers.detail",
            confirmLabelKey: "agents.request.removeMarchers.confirm",
        }),
    });
}

// ---------------------------------------------------------------------------------------------
// remove_props

/** Formats one prop or piece of equipment on the confirmation card (drill number, name, kind). */
export function formatRemovePropLine(p: ListedPropSnapshot): string {
    const drillNumber = `${p.drill_prefix}${p.drill_order}`;
    const family = p.kind === "equipment" ? pitFamily(p.model) : null;
    const category =
        p.kind === "equipment"
            ? family
                ? tolgee.t(family.labelKey)
                : tolgee.t("frontEnsemble.list.equipment")
            : p.surface_type
              ? tolgee.t(`props.surface.${p.surface_type}`)
              : tolgee.t("props.title");
    const name = p.name?.trim();
    return name
        ? `${drillNumber} · ${name} (${category})`
        : `${drillNumber} · ${category}`;
}

export function removePropsTool(): AgentToolSpec {
    return createRemoveConfirmTool<ListedPropSnapshot>({
        toolName: "remove_props",
        paramKey: "props",
        paramDescription:
            "The props or front ensemble equipment to remove, by id like m_41 (list_props gives them). Removing them deletes their positions, outlines, paths, cues, and holds on every page and requires the person's confirmation.",
        uniqueMessage: "each prop once",
        titleKey: "agents.tools.removeProps.title",
        descriptionKey: "agents.tools.removeProps.description",
        waitingSummaryKey: "agents.tools.removeProps.waiting",
        listChangedKey: "agents.tools.removeProps.listChanged",
        blockedChangedKey: "agents.request.blocked.propsChanged",
        command: removePropsCommand,
        loadSnapshots: async (propIds, schema) => {
            const items = await getItems({ db });
            const byId = new Map(items.map((item) => [item.marcher_id, item]));
            const missing = propIds.filter((id) => !byId.has(id));
            if (missing.length > 0) {
                return {
                    refusal: agentRefusal(
                        refuse(
                            "not_found",
                            tolgee.t("agents.tools.removeProps.notFound"),
                            { param: "props", ids: missing },
                        ),
                        schema,
                    ),
                };
            }
            const snapshots: ListedPropSnapshot[] = propIds
                .map((id) => byId.get(id)!)
                .sort((a, b) =>
                    compare(
                        dbMarcherToMarcher(a.marcher),
                        dbMarcherToMarcher(b.marcher),
                    ),
                )
                .map((item) => ({
                    id: item.marcher_id,
                    drill_prefix: item.marcher.drill_prefix,
                    drill_order: item.marcher.drill_order,
                    name: item.marcher.name ?? null,
                    kind: item.kind,
                    surface_type: item.surface_type ?? null,
                    model: item.model ?? null,
                }));
            return { snapshots };
        },
        verifySnapshots: (snapshots) => verifyListedProps(db, snapshots),
        formatLine: formatRemovePropLine,
        cardCopy: (snapshots) => {
            const allProps = snapshots.every((s) => s.kind === "prop");
            const allEquipment = snapshots.every((s) => s.kind === "equipment");
            const titleKey = allProps
                ? "agents.request.removeProps.titleProps"
                : allEquipment
                  ? "agents.request.removeProps.titleEquipment"
                  : "agents.request.removeProps.titleMixed";
            return {
                titleKey,
                detailKey: "agents.request.removeProps.detail",
                confirmLabelKey: titleKey,
            };
        },
    });
}
