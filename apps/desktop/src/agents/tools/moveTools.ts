import { z } from "zod";
import tolgee from "@/global/singletons/Tolgee";
import { db } from "@/global/database/db";
import { withTimelineWriteLock } from "@/db-functions/history";
import { withShowParam } from "@/commands/registry";
import { refuse, runCommand } from "@/commands/runCommand";
import { isolationRefusal } from "@/commands/when";
import {
    deleteMoveCommand,
    loadMoveDeleteSnapshot,
    readMoves,
    verifyMoveDeleteSnapshot,
    type MoveDeleteSnapshot,
} from "@/commands/moveEdits";
import { isBasicMode } from "@/stores/EditorModeStore";
import { getIsPlaying } from "@/stores/IsPlayingStore";
import { isPreviewMode } from "@/stores/PreviewModeStore";
import { encodeId, encodeIds, idSchema } from "../agentIds";
import { createAgentRequest } from "../agentRequestStore";
import { agentRefusal, agentResult } from "../agentResults";
import {
    checkAgentParams,
    jsonSchemaOf,
    listingOf,
    readResultSchema,
    type AgentToolSpec,
} from "../agentTool";
import { personRequestResultSchema, recheckShowRequest } from "./requestTools";

/**
 * Move tools outside the quiet command registry:
 * - `list_moves` (R3): read-only list of the show's moves with typed `mv_` ids, names, beat spans,
 *   page association, and members.
 * - `delete_move` (P8): destructive removal of a custom move, gated behind the person's
 *   confirmation on the request card (`createAgentRequest`, ADR 0022 amendment 2026-12-13).
 */

// ---------------------------------------------------------------------------------------------
// list_moves (R3)

const listMovesParams = z
    .object({
        page: idSchema(
            "pg",
            "Optional: only moves overlapping this page's counts, by page id like pg_31.",
        ).optional(),
    })
    .strict();

const moveEntrySchema = z
    .object({
        id: z.string(),
        name: z.string(),
        is_page_move: z.boolean(),
        page_id: z.string().nullable(),
        start_beat: z.number(),
        end_beat: z.number(),
        counts: z.number(),
        members: z.array(z.string()),
    })
    .strict();

const listMovesOutput = readResultSchema({
    moves: z.array(moveEntrySchema),
});

async function runListMoves(args: Record<string, unknown>) {
    const parsed = checkAgentParams(listMovesParams, args);
    if ("refusal" in parsed) return { result: parsed.refusal };
    const show = await withTimelineWriteLock(() => readMoves(db));
    let filterRange: { start: number; end: number } | null | undefined;
    if (parsed.data.page !== undefined) {
        const flag = show.flags.find((f) => f.page.id === parsed.data.page);
        if (!flag)
            return {
                result: agentRefusal(
                    refuse(
                        "not_found",
                        tolgee.t("commands.refusals.notFound", {
                            param: "page",
                        }),
                        { param: "page", ids: [parsed.data.page] },
                    ),
                    listMovesParams,
                ),
            };
        filterRange = flag.range;
    }
    const matching =
        filterRange === null
            ? []
            : show.moves
                  .filter(
                      (m) =>
                          filterRange === undefined ||
                          (m.start < filterRange.end &&
                              filterRange.start < m.end),
                  )
                  .sort(
                      (a, b) =>
                          a.start - b.start || a.end - b.end || a.id - b.id,
                  );
    const moves = matching.map((m) => {
        const isPageMove = show.pageMoveIds.has(m.id);
        const page = show.pageOfMove.get(m.id);
        const name = isPageMove
            ? page
                ? tolgee.t("timeline.rangeName.pageMove", { page: page.name })
                : tolgee.t("timeline.moveName.unnamed")
            : (show.labels.get(m.id) ??
              m.name ??
              tolgee.t("timeline.moveName.unnamed"));
        return {
            id: encodeId("mv", m.id),
            name,
            is_page_move: isPageMove,
            page_id: page ? encodeId("pg", page.id) : null,
            start_beat: m.start,
            end_beat: m.end,
            counts: m.end - m.start,
            members: encodeIds(
                "m",
                [...m.marcherIds].sort((a, b) => a - b),
            ),
        };
    });
    return {
        result: {
            ok: true,
            summary: tolgee.t("agents.tools.listMoves.summary", {
                count: moves.length,
            }),
            moves,
        },
    };
}

export function listMovesTool(): AgentToolSpec {
    return {
        listing: listingOf({
            name: "list_moves",
            titleKey: "agents.tools.listMoves.title",
            descriptionKey: "agents.tools.listMoves.description",
            input: jsonSchemaOf(listMovesParams, "input"),
            output: listMovesOutput,
            readOnly: true,
            idempotent: true,
        }),
        output: listMovesOutput,
        takesShow: false,
        run: runListMoves,
    };
}

// ---------------------------------------------------------------------------------------------
// delete_move (P8: destructive request card)

const deleteMoveInputParams = z
    .object({
        move: idSchema(
            "mv",
            "The custom move to delete, by id like mv_5 (list_moves gives them). Deleting a move removes its motion and requires the person's confirmation. Page moves cannot be deleted here (use delete_pages).",
        ),
    })
    .strict();

const deleteMoveOutput = personRequestResultSchema();

/** Formats one summary line on the confirmation card for a move to delete */
export function formatDeleteMoveLine(snapshot: MoveDeleteSnapshot): string {
    return tolgee.t("agents.request.deleteMove.line", {
        label: snapshot.label,
        start: snapshot.start_beat,
        end: snapshot.end_beat,
        count: snapshot.members.length,
    });
}

async function recheckDeleteMove(showId: string, snapshot: MoveDeleteSnapshot) {
    const showBlocked = recheckShowRequest(showId, {
        disallowPlaying: true,
        disallowPreview: true,
    });
    if (showBlocked) return showBlocked;
    if (isBasicMode()) {
        return {
            refusal: agentRefusal(
                refuse(
                    "expert_only",
                    tolgee.t("commands.refusals.expertOnly", {
                        command: tolgee.t("agents.tools.deleteMove.title"),
                    }),
                ),
            ),
            personMessage: tolgee.t("agents.request.blocked.basicMode"),
        };
    }
    const isolated = isolationRefusal();
    if (isolated) {
        return {
            refusal: agentRefusal(
                { ...isolated, param: "move" },
                deleteMoveInputParams,
            ),
            personMessage: isolated.reason,
        };
    }
    const check = await verifyMoveDeleteSnapshot(db, snapshot);
    if (!check.ok) {
        return {
            refusal: agentRefusal(
                refuse(
                    check.reason === "missing" ? "not_found" : "stale_revision",
                    tolgee.t("agents.tools.deleteMove.moveChanged"),
                    { param: "move", ids: [snapshot.id] },
                ),
                deleteMoveInputParams,
            ),
            personMessage: tolgee.t("agents.request.blocked.moveChanged"),
        };
    }
    return null;
}

async function runDeleteMove(
    args: Record<string, unknown>,
    agent: string,
    requester: string,
    show: { readonly id: string } | null,
) {
    const parsed = checkAgentParams(deleteMoveInputParams, args);
    if ("refusal" in parsed) return { result: parsed.refusal };
    if (!show)
        return {
            result: refuse(
                "no_show_open",
                tolgee.t("agents.refusals.noShowOpen"),
            ),
        };
    if (isBasicMode())
        return {
            result: refuse(
                "expert_only",
                tolgee.t("commands.refusals.expertOnly", {
                    command: tolgee.t("agents.tools.deleteMove.title"),
                }),
            ),
        };
    if (isPreviewMode())
        return {
            result: refuse(
                "read_only_view",
                tolgee.t("commands.refusals.readOnlyView"),
            ),
        };
    if (getIsPlaying())
        return {
            result: refuse("playing", tolgee.t("commands.refusals.playing")),
        };
    const loaded = await loadMoveDeleteSnapshot(db, parsed.data.move);
    if ("refusal" in loaded)
        return {
            result: agentRefusal(loaded.refusal, deleteMoveInputParams),
        };
    const { snapshot } = loaded;
    const created = createAgentRequest({
        tool: "delete_move",
        agent,
        requester,
        titleKey: "agents.request.deleteMove.title",
        detailKey: "agents.request.deleteMove.detail",
        detailParams: { count: snapshot.members.length },
        detailItems: [formatDeleteMoveLine(snapshot)],
        confirmLabelKey: "agents.request.deleteMove.confirm",
        destructive: true,
        recheck: () => recheckDeleteMove(show.id, snapshot),
        execute: async () => {
            const outcome = await runCommand(
                deleteMoveCommand,
                { move: snapshot.id, expected: snapshot },
                { surface: "agent", agent, db },
            );
            return agentResult(outcome.result, deleteMoveCommand.params);
        },
    });
    if (!created.ok) return { result: created.refusal };
    return {
        result: {
            ok: true,
            status: "waiting_for_person",
            request_id: created.id,
            summary: tolgee.t("agents.tools.deleteMove.waiting", {
                count: snapshot.members.length,
            }),
        },
    };
}

export function deleteMoveTool(): AgentToolSpec {
    return {
        listing: listingOf({
            name: "delete_move",
            titleKey: "agents.tools.deleteMove.title",
            descriptionKey: "agents.tools.deleteMove.description",
            input: withShowParam(jsonSchemaOf(deleteMoveInputParams, "input")),
            output: deleteMoveOutput,
            readOnly: false,
            destructive: true,
            idempotent: false,
        }),
        output: deleteMoveOutput,
        takesShow: true,
        requiresPerson: true,
        run: (args, { agent, requester, show }) =>
            runDeleteMove(args, agent, requester, show),
    };
}
