import fs from "fs";
import path from "path";
import { gzipSync } from "zlib";
import { sql } from "drizzle-orm";
import { afterEach, expect } from "vitest";
import {
    fromOpenMarchSchemaFile,
    toOpenMarchFile,
    toOpenMarchJson,
    type OpenMarchShowData,
} from "@openmarch/schema";
import {
    createExactPathConverter,
    exactPlayer,
    FieldProperties,
    TICKS_PER_BEAT,
    type ExactMove,
    type Resolver,
} from "@openmarch/core";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import type { DB } from "@/global/database/db";
import { FieldPropertiesSchema } from "@/components/field/fieldPropertiesSchema";
import { readShowTiming } from "@/timeline/showTiming";
import { pageEndBeat } from "@/timeline/pageEndBeat";
import { readTimelinePageSnapshot } from "@/timeline/timelinePagePositions";
import { stopTimelineResolver } from "@/timeline/timelineStore";
import {
    BEAN_KINDS,
    buildBeanRunShow,
    type BeanKind,
} from "@/db-functions/__test__/beanRunShow";
import { toOpenMarchSchema } from "../dots-to-om";
import {
    exactToleranceFor,
    stepAxesOf,
    type StepAxes,
} from "../exact-paths-export";
import { worstGapToApp, type AppPositions } from "./exactPathPlayback";

/**
 * Everything the bean run built exports exactly (bean council P10, ADR 0018): a show with a turning
 * box, a walk round a circle, a slide round a smooth closed curve, a bean (a circle turning a
 * quarter while its members walk 3 round it) and a stretched bean (a round arc into an oval), all
 * written through the app's writers (`beanRunShow.ts`). For each kind, every member's walk, as
 *
 * - the exact-path converter gives it (EP-C, `createExactPathConverter`, field units), and
 * - the phone gets it (`toOpenMarchSchema`, the `.om` file written, read back and played by the
 *   schema package's reader),
 *
 * is within 1/100 of a step of playback (`positionAt`) at every tick. The test reports the bytes
 * each kind's walk takes in the `.om` file's exact paths, per member (ADR 0018, "Measured").
 *
 * `BEAN_RUN_WRITE=<dir>` also writes the show as `bean-run.dots`, its `.om` export as
 * `bean-run.om` and the members of each kind as `bean-run.json`: the fixture in `bean-run/`
 * (see its README), which `dots-to-om.beanRunFixture.test.ts` opens.
 */

const TOLERANCE_STEPS = 0.01;
const WRITE = process.env.BEAN_RUN_WRITE ?? "";

afterEach(() => stopTimelineResolver());

async function axesOf(db: DbConnection): Promise<StepAxes> {
    const row = await db.query.field_properties.findFirst();
    return stepAxesOf(
        new FieldProperties(
            FieldPropertiesSchema.parse(JSON.parse(row!.json_data)),
        ),
    );
}

/** The worst gap between a converted move and the resolver, in field units, at every tick of it */
function worstExactGap(
    move: ExactMove,
    resolver: Pick<Resolver, "positionAt">,
): number {
    const player = exactPlayer(move.path);
    const last = move.path.keys[move.path.keys.length - 1]!.tick;
    let worst = 0;
    for (let tick = 0; tick <= last; tick++) {
        const beat = Math.min(move.end, move.start + tick / TICKS_PER_BEAT);
        const [x, y] = player.pointAt(tick);
        const [rx, ry] = resolver.positionAt(move.marcherId, beat);
        worst = Math.max(worst, Math.hypot(x - rx, y - ry));
    }
    return worst;
}

/** The bytes the routes linked to shape `shapeKey` store: geometry and exact path */
async function storedBytesOf(
    db: DbConnection,
    shapeKey: number,
): Promise<number> {
    const links = await db.select().from(schema.timeline_route_sources).all();
    const routes = new Set(
        links
            .filter(
                (l) =>
                    l.data !== null &&
                    (JSON.parse(l.data) as { shapeKey?: number }).shapeKey ===
                        shapeKey,
            )
            .map((l) => l.route_id),
    );
    expect(routes.size).toBeGreaterThan(0);
    return (await db.select().from(schema.timeline_routes).all())
        .filter((r) => routes.has(r.id))
        .reduce(
            (sum, r) => sum + r.geometry.length + (r.exact_path?.length ?? 0),
            0,
        );
}

/** What one kind's exact paths take in the `.om` file */
interface KindSize {
    kind: BeanKind;
    members: number;
    shapes: Record<string, number>;
    keys: number;
    /** The kind's `exactPaths` entries over the walk's move as JSON, per member */
    bytesPerMember: number;
    /** The same gzipped (the phone's `.omz`), per member */
    gzipBytesPerMember: number;
    /** What the show file stores for each member's walk: its route's geometry and exact path */
    storedBytesPerMember: number;
    worstConvertedSteps: number;
    worstPhoneSteps: number;
}

describeDbTests("the bean run's exports (P10)", (it) => {
    it("every kind's exact paths and phone export are within 1/100 of a step of playback at every tick", async ({
        db,
        marchersAndPages: _,
    }) => {
        const show = await buildBeanRunShow(db);
        const snapshot = await readTimelinePageSnapshot(db);
        const { host, resolver } = snapshot.walks!;
        const axes = await axesOf(db);
        const tolerance = exactToleranceFor(axes);

        // The phone's file, written and read back as the phone reads it
        const exported = await toOpenMarchSchema(db as unknown as DB);
        const bytes = await toOpenMarchFile(exported, { compressed: true });
        const data = await fromOpenMarchSchemaFile(
            bytes.buffer.slice(
                bytes.byteOffset,
                bytes.byteOffset + bytes.byteLength,
            ) as ArrayBuffer,
        );
        const { pages } = await readShowTiming(db);
        const endTick =
            Math.max(...pages.map((p) => pageEndBeat(p))) * TICKS_PER_BEAT;

        const converter = createExactPathConverter(host, resolver, {
            tolerance,
        });
        const sizes: KindSize[] = [];
        for (const kind of BEAN_KINDS) {
            const members = show.members[kind];
            const ids = new Set(members.map(String));

            // The converter: each member's move over the walk, at every tick
            let worstConverted = 0;
            for (const m of members) {
                const walk = [...converter.movesOf(m)].filter(
                    (move) =>
                        move.start < show.end - 1e-9 &&
                        move.end > show.start + 1e-9,
                );
                expect
                    .soft(walk.length, `${kind}: marcher ${m}`)
                    .toBeGreaterThan(0);
                for (const move of walk)
                    worstConverted = Math.max(
                        worstConverted,
                        worstExactGap(move, resolver),
                    );
            }
            expect
                .soft(worstConverted, `${kind}: converted`)
                .toBeLessThan(tolerance);

            // The phone: the file's exact paths, played by the schema package's reader
            const mine: OpenMarchShowData = {
                ...data,
                performers: data.performers.filter((p) =>
                    ids.has(String(p.id)),
                ),
            };
            expect(mine.performers).toHaveLength(members.length);
            const { worst, at } = worstGapToApp({
                show: mine,
                app: resolver as unknown as AppPositions,
                axes,
                endTick,
            });
            expect.soft(worst, `${kind}: ${at}`).toBeLessThan(TOLERANCE_STEPS);

            // Every member walks along an exact path over the walk: none fell back to straight lines
            const walkEntries = (data.exactPaths ?? []).filter(
                (e) =>
                    ids.has(e.marcherId) &&
                    e.startTick <= show.start * TICKS_PER_BEAT &&
                    e.endTick >= show.end * TICKS_PER_BEAT,
            );
            expect
                .soft(new Set(walkEntries.map((e) => e.marcherId)).size, kind)
                .toBe(members.length);
            const shapes: Record<string, number> = {};
            let keys = 0;
            for (const e of walkEntries) {
                keys += e.path.keys.length;
                for (const s of e.path.shapes)
                    shapes[s.kind] = (shapes[s.kind] ?? 0) + 1;
            }
            // A form turning about a pivot that stays put, and a walk round a circle, are true
            // arcs (R-21, D3); a walk round a smooth curve is its fitted arcs (D3). Only a walk
            // under a moving frame is sampled points (ADR 0018 allows them there).
            if (kind === "turningBox" || kind === "circleWalk")
                expect.soft(shapes, kind).toEqual({ arc: members.length });
            if (kind === "curveSlide")
                expect.soft(Object.keys(shapes), kind).toEqual(["arc"]);
            const json = JSON.stringify(walkEntries);
            sizes.push({
                kind,
                members: members.length,
                shapes,
                keys,
                bytesPerMember: Math.round(json.length / members.length),
                gzipBytesPerMember: Math.round(
                    gzipSync(json).byteLength / members.length,
                ),
                storedBytesPerMember: Math.round(
                    (await storedBytesOf(db, show.shapeKeys[kind])) /
                        members.length,
                ),
                worstConvertedSteps: worstConverted / axes.pixelsPerStep,
                worstPhoneSteps: worst,
            });
        }
        // The sizes ADR 0018 records (its amendment of 2026-12-13)
        // eslint-disable-next-line no-console
        console.log(
            `bean run exports, per kind:\n${JSON.stringify(sizes, null, 1)}\n.om ${toOpenMarchJson(data).length} bytes as JSON, ${bytes.byteLength} gzipped`,
        );

        if (WRITE) {
            fs.mkdirSync(WRITE, { recursive: true });
            const dots = path.join(WRITE, "bean-run.dots");
            fs.rmSync(dots, { force: true });
            // The fixture is the show, not how it was built: no undo or redo steps
            await db.run(sql.raw("DELETE FROM history_undo"));
            await db.run(sql.raw("DELETE FROM history_redo"));
            await db.run(sql.raw(`VACUUM INTO '${dots.replace(/'/g, "''")}'`));
            fs.writeFileSync(
                path.join(WRITE, "bean-run.om"),
                toOpenMarchJson(data),
            );
            fs.writeFileSync(
                path.join(WRITE, "bean-run.json"),
                JSON.stringify(
                    {
                        members: show.members,
                        walk: { start: show.start, end: show.end },
                    },
                    null,
                    4,
                ) + "\n",
            );
        }
    }, 600_000);
});
