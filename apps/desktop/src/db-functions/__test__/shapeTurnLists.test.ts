// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Turning shapes (#355) rely on two lists that a new file could quietly break. Each test fails
 * when a file joins or leaves its list, so whoever adds one decides how it treats turning shapes.
 */

const SRC = resolve(__dirname, "../..");

/** Every non-test `.ts`/`.tsx` file under `src`, as a path from `src` */
function sources(dir = SRC): string[] {
    return readdirSync(dir).flatMap((name) => {
        const full = join(dir, name);
        if (statSync(full).isDirectory())
            return name === "__test__" || name === "test" ? [] : sources(full);
        return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)
            ? [relative(SRC, full)]
            : [];
    });
}

const read = (file: string) => readFileSync(join(SRC, file), "utf8");

/** The file cut into its top-level declarations (a line starting at column 0 opens one) */
function declarations(source: string): { name: string; body: string }[] {
    const out: { name: string; body: string }[] = [];
    const opener =
        /^(?:export\s+)?(?:async\s+)?(?:function\s+(\w+)|const\s+(\w+)\s*[=:])/;
    for (const line of source.split("\n")) {
        const m = opener.exec(line);
        if (m) out.push({ name: m[1] ?? m[2]!, body: line });
        else if (out.length > 0) out[out.length - 1]!.body += `\n${line}`;
    }
    return out;
}

describe("recipe writers", () => {
    const tables = ["timeline_shape_recipes", "timeline_shape_recipe_marchers"];

    /** Whether `body` inserts, updates or deletes rows of a recipe table */
    function writes(source: string, body: string): boolean {
        const aliases = [
            ...source.matchAll(
                /(?:const|let)\s+(\w+)\s*=\s*schema\.(timeline_shape_recipes|timeline_shape_recipe_marchers)\b/g,
            ),
        ].map((m) => m[1]!);
        const targets = [...tables.map((t) => `schema\\.${t}`), ...aliases];
        return (
            targets.some((t) =>
                new RegExp(
                    `\\.(?:insert|update|delete)\\(\\s*${t}\\s*\\)`,
                ).test(body),
            ) ||
            /(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?timeline_shape_recipe/i.test(
                body,
            )
        );
    }

    /**
     * The upkeep after an edit lays a shape's turn again only for the shapes the edit's recipe
     * writes noted (`shapeMarksEdited.ts`), so every function that writes a recipe notes it. The
     * turning-shape upkeep itself only writes the turns of shapes it is already laying.
     */
    const NOTED =
        /\bnote(?:RecipesEdited|ShapeMarksEdited|ShapeMarkInserted|ShapesOf)\(/;
    const EXEMPT = new Set([
        "db-functions/shapeTurnUpkeep.ts:shareTurnsWithInsertedMarks",
    ]);

    it("note the shapes they write", () => {
        expect(
            writes(
                "const recipes = schema.timeline_shape_recipes;",
                "await tx.delete(recipes).where(x)",
            ),
        ).toBe(true);
        const found: string[] = [];
        const unnoted: string[] = [];
        for (const file of sources()) {
            const source = read(file);
            for (const { name, body } of declarations(source)) {
                if (!writes(source, body)) continue;
                const id = `${file}:${name}`;
                found.push(id);
                if (!NOTED.test(body) && !EXEMPT.has(id)) unnoted.push(id);
            }
        }
        expect(unnoted).toEqual([]);
        expect(found.sort()).toEqual([
            "db-functions/shapeRecipeUpkeep.ts:dropShapesWithNoArrivalInTransaction",
            "db-functions/shapeRecipeUpkeep.ts:followReTimedArrivalsInTransaction",
            "db-functions/shapeRecipes.ts:deleteEmptyRecipes",
            "db-functions/shapeRecipes.ts:deleteShapeRecipeInTransaction",
            "db-functions/shapeRecipes.ts:dropOrderMarksInTransaction",
            "db-functions/shapeRecipes.ts:dropUngroupedLeavers",
            "db-functions/shapeRecipes.ts:leaveShapesAtCountInTransaction",
            "db-functions/shapeRecipes.ts:refitShapeMarkInTransaction",
            "db-functions/shapeRecipes.ts:rippleShapeRecipesInTransaction",
            "db-functions/shapeRecipes.ts:saveShapeRecipeInTransaction",
            "db-functions/shapeRecipes.ts:settleRecipesMetInTransaction",
            "db-functions/shapeRecipes.ts:takeOutOfOthers",
            "db-functions/shapeTurnUpkeep.ts:shareTurnsWithInsertedMarks",
            "db-functions/timelineTrailRipple.ts:dealRecipesAgainInTransaction",
        ]);
    });
});

describe("lane readers", () => {
    /**
     * Every file that reads `timeline_lanes`, directly or through the lane helpers, and how it
     * treats a turning shape's rider lane (a lane whose route has a `recipe` link, R-21 frame).
     */
    const READERS: Record<string, string> = {
        "commands/paths.ts":
            "agent path tools read lanes through PathReads, which leaves riders out",
        "db-functions/basicRows.ts":
            "a rider lane doesn't make a row a drawn path, so Basic doesn't lock it (D1)",
        "db-functions/historyTriggers.ts":
            "undo history of every lane, riders too; undo and redo restore the same rows",
        "db-functions/shapeTurnUpkeep.ts": "lays, rewrites and removes riders",
        "db-functions/shapeWalkUpkeep.ts":
            "reads and drops only lanes whose route has a walk link (role walk), never a rider's",
        "db-functions/timelineAssignmentEdits.ts":
            "casting refuses drawn paths only; riders go first and are laid again",
        "db-functions/timelineChanges.ts":
            "only checks the lanes table exists before reading route violations",
        "db-functions/timelineExactPaths.ts":
            "an exact path set on a rider's slot rewrites its route as any own lane's; the upkeep then drops the link and the lane walks the exact path",
        "db-functions/timelineGroupRoutes.ts":
            "a group path drawn over a rider's slot moves its lane to the group route; the rider's route goes with its link (the sweep, or the upkeep)",
        "db-functions/timelineLanes.ts":
            "the helpers: riderRoutesOf, drawnLanesOfTransitions and lanedSlots leave riders out of 'has a drawn path'",
        "db-functions/timelineLoosePaths.ts":
            "regroups only copies whose geometry text is the same; riders' routes differ by their ends, so never",
        "db-functions/timelineMembership.ts":
            "compaction carries every lane with its slot, riders too; the upkeep reconciles after",
        "db-functions/timelineMoveCuts.ts":
            "lanedSlots leaves riders out, so a rider never keeps a marcher in its move",
        "db-functions/timelinePathAdjust.ts":
            "Adjust is for group paths and the routes the path tools show, never a rider",
        "db-functions/timelinePathEdits.ts":
            "edits routes the path tools picked, never a rider",
        "db-functions/timelineRouteGeometry.ts":
            "writes any route's geometry, a frame included, keeping its lanes' Adjust",
        "db-functions/timelineRoutes.ts":
            "readRoutes leaves riders out; refusals drop riders first; a cut at a count splits the frame",
        "db-functions/timelineShapeWalk.ts":
            "reads only lanes whose route has a walk link (role walk), to find a walk's routes and walkers, never a rider's; the window clear's firstLanedRow leaves riders out, and taking walkers into their own move drops riders first",
        "db-functions/timelineSplitAtBeat.ts":
            "cuts every own lane, a rider's through cutFrame (splitFrame)",
        "db-functions/timelineSplitMoves.ts":
            "refuses drawn paths only; riders on moves that move whole go first",
        "db-functions/timelineTrailDrag.ts":
            "firstLanedRow leaves riders out; a move that follows the leader drops them",
        "db-functions/timelineTrails.ts":
            "firstLanedRow leaves riders out; a move that follows the leader drops them",
        "db-functions/timelineTransitionsInTransaction.ts":
            "a move set to follow the leader drops its riders; deleting a move deletes its lanes",
        "pathways/pathTarget.ts":
            "PathReads reads drawn lanes only, so the path tools see no rider",
        "shapes/placed/turnSight.ts":
            "reads which lanes ride a turn, to draw the shape between its marks and its riders' walks; writes nothing",
        "timeline/fixtures/loadTimelineFixture.ts":
            "loads fixture lanes as stored",
        "timeline/timelineHost.ts":
            "mirrors every lane for the resolver, which walks a rider in its frame",
        "timeline/timelineRows.ts":
            "reads every lane into the snapshot the resolver plays",
    };

    it("are all listed, each with how it treats a turning shape's rider", () => {
        const reads =
            /\btimeline_lanes\b|\b(?:laneOn|lanesOfTransitions|lanesOfRoute|lanedSlots|firstLanedRow|drawnLanesOfTransitions|riderRoutesOf)\(|snapshot\.lanes\b/;
        const found = sources()
            .filter((file) => reads.test(read(file)))
            .sort();
        expect(found).toEqual(Object.keys(READERS).sort());
    });
});
