import { z } from "zod";
import tolgee from "@/global/singletons/Tolgee";
import { db } from "@/global/database/db";
import { withTimelineWriteLock } from "@/db-functions/history";
import {
    deleteMovesCommand,
    moveDeletePlan,
    moveLabel,
    pageOfMove,
    readMoves,
    verifyListedMoves,
    type MoveSnapshot,
} from "@/commands/moveEdits";
import {
    deletePagesCommand,
    pageDeleteSnapshots,
    verifyListedPages,
    type PageSnapshot,
} from "@/commands/pageDeletes";
import { FIRST_PAGE_ID } from "@/db-functions/page";
import { notFound, refused } from "@/commands/runCommand";
import { readShowTiming } from "@/timeline/showTiming";
import { encodeId, encodeIds, idSchema } from "../agentIds";
import { agentRefusal } from "../agentResults";
import {
    checkAgentParams,
    jsonSchemaOf,
    listingOf,
    readResultSchema,
    type AgentToolSpec,
} from "../agentTool";
import {
    createRemoveConfirmTool,
    formatRemoveMarcherLine,
    idsFieldSchema,
} from "./marcherRequestTools";

/**
 * The show's moves and pages for agents (#357 wave 3): `list_moves` reads the moves with their
 * `mv_` ids, and `delete_moves` and `delete_pages` remove them only after the person approves the
 * request card (`createRemoveConfirmTool`), which lists every move or page and every performer
 * whose motion goes, checked again inside the write.
 */

// ---------------------------------------------------------------------------------------------
// list_moves

const listMovesParams = z
    .object({
        page: idSchema(
            "pg",
            "Only the moves over some of this page's counts, by id like pg_31.",
        ).optional(),
    })
    .strict();

const listMovesOutput = readResultSchema({
    moves: z.array(
        z
            .object({
                id: z.string(),
                name: z.string(),
                page: z.string().nullable(),
                start_beat: z.number(),
                end_beat: z.number(),
                members: z.array(z.string()),
            })
            .strict(),
    ),
});

async function runListMoves(args: Record<string, unknown>) {
    const parsed = checkAgentParams(listMovesParams, args);
    if ("refusal" in parsed) return { result: parsed.refusal };
    const show = await withTimelineWriteLock(() => readMoves(db));
    const { page } = parsed.data;
    const flag = show.flags.find((f) => f.page.id === page);
    if (page !== undefined && !flag)
        return {
            result: agentRefusal(
                notFound("page", [page]).refusal,
                listMovesParams,
            ),
        };
    const moves = show.moves
        .filter(
            (m) =>
                !flag ||
                (!!flag.range &&
                    m.start < flag.range.end &&
                    flag.range.start < m.end),
        )
        .sort((a, b) => a.start - b.start || a.end - b.end || a.id - b.id)
        .map((m) => {
            const own = pageOfMove(show, m);
            return {
                id: encodeId("mv", m.id),
                name: moveLabel(show, m),
                page: own ? encodeId("pg", own.id) : null,
                start_beat: m.start,
                end_beat: m.end,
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
// delete_moves

/** The card's lines for one move: its name and counts, then everyone whose motion goes */
export const formatDeleteMoveLines = (move: MoveSnapshot): string[] => [
    tolgee.t("agents.request.deleteMoves.line", {
        move: move.label,
        count: move.performers.length,
    }),
    ...move.performers.map(formatRemoveMarcherLine),
];

export function deleteMovesTool(): AgentToolSpec {
    return createRemoveConfirmTool<"moves", MoveSnapshot>({
        toolName: "delete_moves",
        paramKey: "moves",
        params: z
            .object({
                moves: idsFieldSchema(
                    "each move once",
                    "The moves to delete, by id like mv_5 (list_moves gives them): moves of their own, not a page's.",
                    "mv",
                ),
            })
            .strict(),
        titleKey: "agents.tools.deleteMoves.title",
        descriptionKey: "agents.tools.deleteMoves.description",
        waitingSummaryKey: "agents.tools.deleteMoves.waiting",
        listChangedKey: "agents.tools.deleteMoves.listChanged",
        blockedChangedKey: "agents.request.blocked.movesChanged",
        command: deleteMovesCommand,
        loadSnapshots: async (ids, schema) => {
            const planned = await moveDeletePlan(db, ids);
            return "refusal" in planned
                ? { refusal: agentRefusal(planned.refusal, schema) }
                : planned;
        },
        verifySnapshots: (snapshots) => verifyListedMoves(db, snapshots),
        formatLine: formatDeleteMoveLines,
        cardCopy: () => ({
            titleKey: "agents.request.deleteMoves.title",
            detailKey: "agents.request.deleteMoves.detail",
            confirmLabelKey: "agents.request.deleteMoves.confirm",
        }),
    });
}

// ---------------------------------------------------------------------------------------------
// delete_pages

const deletePagesParams = z
    .object({
        pages: idsFieldSchema(
            "each page once",
            "The pages to delete, by id like pg_31 (not their numbers). The first page (Home) can't be deleted.",
            "pg",
        ),
        moves: z
            .enum(["keep", "delete"])
            .describe(
                '"keep" is the person\'s Delete page: only the page goes, the page after it takes its counts, and motion doesn\'t change (this is how to merge a page into the next one). "delete" is Delete page and its moves: the page\'s own moves go with it, the page before takes its counts, and later pages can look different (the result lists them).',
            ),
    })
    .strict();

type DeletePagesInput = z.infer<typeof deletePagesParams>;

/** The card's lines for one page: the page, then everyone whose motion on it goes */
const formatDeletePageLines = (page: PageSnapshot): string[] => [
    tolgee.t(
        page.performers.length > 0
            ? "agents.request.deletePages.lineWithMoves"
            : "agents.request.deletePages.line",
        {
            page: page.name,
            counts: page.counts,
            count: page.performers.length,
        },
    ),
    ...page.performers.map(formatRemoveMarcherLine),
];

export function deletePagesTool(): AgentToolSpec {
    return createRemoveConfirmTool<"pages", PageSnapshot>({
        toolName: "delete_pages",
        paramKey: "pages",
        params: deletePagesParams,
        titleKey: "commands.deletePages.title",
        descriptionKey: "commands.deletePages.description",
        waitingSummaryKey: "agents.tools.deletePages.waiting",
        listChangedKey: "agents.tools.deletePages.listChanged",
        blockedChangedKey: "agents.request.blocked.pagesChanged",
        command: deletePagesCommand,
        loadSnapshots: async (ids, schema, input) => {
            const { pages } = await readShowTiming(db);
            const missing = ids.filter((id) => !pages.some((p) => p.id === id));
            const refusal = missing.length
                ? notFound("pages", missing)
                : ids.includes(FIRST_PAGE_ID) &&
                  refused("edit_refused", "commands.deletePages.refusedHome", {
                      param: "pages",
                      ids: [FIRST_PAGE_ID],
                  });
            if (refusal)
                return { refusal: agentRefusal(refusal.refusal, schema) };
            const { moves } = input as DeletePagesInput;
            return { snapshots: await pageDeleteSnapshots(db, ids, moves) };
        },
        verifySnapshots: (snapshots, input) =>
            verifyListedPages(db, snapshots, (input as DeletePagesInput).moves),
        formatLine: formatDeletePageLines,
        cardCopy: (_, input) => ({
            titleKey: "agents.request.deletePages.title",
            detailKey:
                (input as DeletePagesInput).moves === "delete"
                    ? "agents.request.deletePages.detailWithMoves"
                    : "agents.request.deletePages.detail",
            confirmLabelKey: "agents.request.deletePages.confirm",
        }),
    });
}
