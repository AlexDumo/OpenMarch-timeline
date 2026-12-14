import fs from "fs";
import os from "os";
import path from "path";
import { DatabaseSync } from "node:sqlite";
import { sql } from "drizzle-orm";
import { afterEach, expect } from "vitest";
import {
    createExactPathReader,
    fromOpenMarchSchemaFile,
    toOpenMarchFile,
    type OpenMarchShowData,
} from "@openmarch/schema";
import {
    createResolver,
    FieldProperties,
    TICKS_PER_BEAT,
} from "@openmarch/core";
import { betterSqliteTestWithProxy, getTempDotsPath } from "@/test/base";
import type { DB } from "@/global/database/db";
import * as DatabaseServices from "@/../electron/database/database.services";
import type { ConvertOnOpenDialogs } from "@/../electron/main/convertOnOpenFlow";
import { openShowFile } from "@/../electron/main/openShow";
import { readAllShapeRecipes } from "@/db-functions/shapeRecipes";
import { FieldPropertiesSchema } from "@/components/field/fieldPropertiesSchema";
import { readShowTiming } from "@/timeline/showTiming";
import { pageEndBeat } from "@/timeline/pageEndBeat";
import { readTimelineTables } from "@/timeline/timelineRows";
import { readTimelinePageSnapshot } from "@/timeline/timelinePagePositions";
import { stopTimelineResolver } from "@/timeline/timelineStore";
import { toOpenMarchSchema } from "../dots-to-om";
import { stepAxesOf } from "../exact-paths-export";
import {
    straightLines,
    worstGapToApp,
    type AppPositions,
} from "./exactPathPlayback";

/**
 * The bean run's fixture (bean council P10): `bean-run/bean-run.dots`, a small show with one of
 * each kind the run built (a turning box, a walk round a circle, a slide round a smooth closed
 * curve, a bean and a stretched bean; see `bean-run/README.md`), and `bean-run/bean-run.om`, its
 * export to the phone.
 *
 * - **The show** opens through the main process's open path, plays back onto the spots it stores
 *   (every member of a move lands on its slot's spot), and saved (Save Copy, `VACUUM INTO`) and
 *   opened again it holds the same motion and shapes, row for row.
 * - **The `.om`** reads back, its exact paths play onto its stored coordinates (each page's set),
 *   and saved and read again it is the same show. The show's export today plays as the committed
 *   file does, and as the app plays the show, within 1/100 of a step at every tick.
 */

const DIR = path.resolve(__dirname, "bean-run");
const SHOW = path.join(DIR, "bean-run.dots");
const OM = path.join(DIR, "bean-run.om");
const MIGRATIONS = path.resolve(
    __dirname,
    "../../../../../electron/database/migrations",
);

/** 1/100 of a step, in steps */
const TOLERANCE_STEPS = 0.01;
/** How close two numbers worked out the same way from the same rows must be, in steps */
const SAME = 1e-6;

const noDialogs: ConvertOnOpenDialogs = {
    whilePreparing: (work) => work(undefined),
    backupFailed: async () => {},
    conversionFailed: async () => {},
};

/** Opens `file` through the main process's open path, as the app does, and closes it */
async function openAsApp(file: string) {
    try {
        const result = await openShowFile(
            file,
            false,
            { migrationsFolder: MIGRATIONS, dialogs: () => noDialogs },
            { conversionConfirmed: true },
        );
        result.db?.close();
        if (result.sqlSuspension !== undefined)
            DatabaseServices.resumeSqlProxy(result.sqlSuspension);
        expect(result.status).toBe(200);
    } finally {
        DatabaseServices.forceResumeSqlProxy();
        DatabaseServices.closePersistentConnection();
        DatabaseServices.setDbPath("", false);
    }
}

/** Every row of the show's motion and shapes, table by table, in row order */
function motionRows(file: string) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
        const tables = (
            db
                .prepare(
                    "SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'timeline%' OR name IN ('marchers', 'beats', 'pages', 'measures', 'field_properties')) ORDER BY name",
                )
                .all() as { name: string }[]
        ).map((t) => t.name);
        return Object.fromEntries(
            tables.map((t) => [
                t,
                db.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all(),
            ]),
        );
    } finally {
        db.close();
    }
}

const readOm = async (bytes: Uint8Array): Promise<OpenMarchShowData> =>
    await fromOpenMarchSchemaFile(
        bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength,
        ) as ArrayBuffer,
    );

/** Where `show` puts each performer at every tick to `endTick`, as a reader plays it */
function played(show: OpenMarchShowData, endTick: number) {
    const reader = createExactPathReader(show);
    const straight = straightLines(show, endTick);
    return (id: string, tick: number) =>
        reader.positionAt(id, tick) ?? straight(id, tick);
}

afterEach(() => stopTimelineResolver());

const it = betterSqliteTestWithProxy.extend<{ show: string }>({
    show: async ({ task }, use) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openmarch-bean-"));
        const file = path.join(dir, "bean-run.dots");
        fs.copyFileSync(SHOW, file);
        await openAsApp(file);
        fs.copyFileSync(file, getTempDotsPath(task));
        await use(file);
        fs.rmSync(dir, { recursive: true, force: true });
    },
});

it("bean-run.dots opens, plays onto the spots it stores, and saves and opens again unchanged", async ({
    show,
    db,
    task,
}) => {
    const { snapshot } = await readTimelineTables(db);
    const resolver = createResolver(snapshot);
    let checked = 0;
    for (const row of snapshot.assignments) {
        const spot = snapshot.transitions[row.transition]!.points[row.slot];
        if (!spot) continue;
        const [x, y] = resolver.positionAt(row.marcher, row.end);
        expect(
            Math.hypot(x - spot[0], y - spot[1]),
            `marcher ${row.marcher} at count ${row.end}`,
        ).toBeLessThan(1e-9);
        checked++;
    }
    expect(checked).toBeGreaterThan(54 * 5);
    // Every kind's shape is there: five shapes, two marks for each that changes on page 3
    const recipes = await readAllShapeRecipes(db);
    expect(new Set(recipes.map((r) => r.shapeKey)).size).toBe(5);

    // Save Copy, as the File menu does it, then the copy opened as the app opens a show
    const copy = path.join(path.dirname(show), "bean-run copy.dots");
    await db.run(sql.raw(`VACUUM INTO '${copy.replace(/'/g, "''")}'`));
    const saved = motionRows(copy);
    await openAsApp(copy);
    expect(motionRows(copy)).toEqual(saved);
    expect(saved).toEqual(motionRows(getTempDotsPath(task)));
});

it("bean-run.om reads, plays onto its stored coordinates, saves unchanged, and matches the show's export", async ({
    show: _,
    db,
}) => {
    const committed = await readOm(new Uint8Array(fs.readFileSync(OM)));
    const { pages } = await readShowTiming(db);
    const endTick =
        Math.max(...pages.map((p) => pageEndBeat(p))) * TICKS_PER_BEAT;

    // Its exact paths play onto its own coordinates: each page's set, where its walk into the set
    // ends (its start plus its counts)
    const at = played(committed, endTick);
    const setAt = new Map(
        committed.pages.map((p) => [
            p.id,
            (p.startBeatIndex + (p.counts ?? 0)) * TICKS_PER_BEAT,
        ]),
    );
    for (const c of committed.coordinates) {
        const [x, y] = at(c.marcherId, setAt.get(c.pageId)!);
        expect(
            Math.hypot(x - c.xSteps, y - c.ySteps),
            `marcher ${c.marcherId} on page ${c.pageId}`,
        ).toBeLessThan(SAME);
    }

    // Saved and read again: the same show
    for (const compressed of [false, true])
        expect(
            await readOm(await toOpenMarchFile(committed, { compressed })),
        ).toEqual(committed);

    // The show's export today plays as the committed file does at every tick, and as the app
    const today = await toOpenMarchSchema(db as unknown as DB);
    expect(today.performers.map((p) => p.id)).toEqual(
        committed.performers.map((p) => p.id),
    );
    const now = played(today, endTick);
    let worst = 0;
    for (let tick = 0; tick <= endTick; tick++)
        for (const p of committed.performers) {
            const [ax, ay] = at(String(p.id), tick);
            const [bx, by] = now(String(p.id), tick);
            worst = Math.max(worst, Math.hypot(ax - bx, ay - by));
        }
    expect(worst).toBeLessThan(SAME);

    const snapshot = await readTimelinePageSnapshot(db);
    const field = await db.query.field_properties.findFirst();
    const axes = stepAxesOf(
        new FieldProperties(
            FieldPropertiesSchema.parse(JSON.parse(field!.json_data)),
        ),
    );
    const app = worstGapToApp({
        show: committed,
        app: snapshot.walks!.resolver as unknown as AppPositions,
        axes,
        endTick,
    });
    expect(app.worst, app.at).toBeLessThan(TOLERANCE_STEPS);
});
