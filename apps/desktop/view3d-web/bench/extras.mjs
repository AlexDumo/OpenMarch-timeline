// TEMPORARY, fork only (see README.md). Two measurements beside the rounds
// (fork #1267 item 7): the hitch a quality change costs (`--switch`), and
// Automatic quality's ladder under an artificial GPU load (`--ladder`).
// cspell:ignore hitchy renderbuffers
import fs from "node:fs";
import path from "node:path";
import { openScene, placeCameraOn } from "./driver.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r1 = (x) => Math.round(x * 10) / 10;

/**
 * Changes the quality the way another window saving it does (a `storage`
 * event the window's prefs sync picks up), so any tree takes it, then
 * records every animation frame for `ms`: the longest gap between two is the
 * hitch the viewer sees (a rebuild or a shader compile blocks it).
 */
async function timeChange(page, change, ms) {
    return page.evaluate(
        async ({ change, ms }) => {
            const times = [];
            let run = true;
            const loop = (t) => {
                times.push(t);
                if (run) requestAnimationFrame(loop);
            };
            requestAnimationFrame(loop);
            await new Promise((r) => setTimeout(r, 400));
            const before = window.__bench.status().renders;
            const t0 = performance.now();
            if (change.mode) {
                localStorage.setItem("view3d.quality", change.mode);
                window.dispatchEvent(
                    new StorageEvent("storage", { key: "view3d.quality" }),
                );
            } else window.__bench.setRung(change.rung);
            const callMs = performance.now() - t0;
            await new Promise((r) => setTimeout(r, ms));
            run = false;
            const after = times.filter((t) => t >= t0);
            let longest = 0;
            let prev = t0;
            for (const t of after) {
                longest = Math.max(longest, t - prev);
                prev = t;
            }
            const gaps = after.slice(1).map((t, i) => t - after[i]);
            const status = window.__bench.status();
            return {
                longestFrameMs: longest,
                over50: gaps.filter((g) => g > 50).length,
                callMs,
                frames: after.length,
                renders: status.renders - before,
                tier: status.quality,
                build: status.buildQuality ?? status.quality,
                renderScale: status.renderScale ?? 1,
                programs: status.programs,
            };
        },
        { change, ms },
    );
}

const label = (c) => (c.mode ? `mode ${c.mode}` : `rung ${c.rung}`);

/**
 * Opens each venue at `start`, then makes each change in `steps`, waiting
 * for the scene to settle (and the background compile to run) between them.
 */
export async function measureSwitches(browser, tree, show, opts, plan) {
    const out = [];
    for (const venue of plan.venues)
        for (const dpr of plan.dpr) {
            const { ctx, page } = await openScene(
                browser,
                tree,
                show,
                { venue, quality: plan.start, dpr },
                opts,
            );
            try {
                await placeCameraOn(page, "pressBox");
                await page.evaluate(() => window.__bench.settle(3000, 30_000));
                for (const step of plan.steps) {
                    const r = await timeChange(page, step, 3000);
                    out.push({ venue, dpr, change: label(step), ...r });
                    console.log(
                        `switch ${tree.info.branch} ${venue} ${dpr}x ${label(step)}: longest frame ${r1(r.longestFrameMs)} ms, ${r.over50} gaps > 50 ms, ${r.renders} renders, now ${r.tier}/${r.build} @${r.renderScale}`,
                    );
                    // Settle, then let the background compile run.
                    await page.evaluate(() =>
                        window.__bench.settle(2500, 30_000),
                    );
                    await sleep(1500);
                }
            } finally {
                await ctx.close();
            }
        }
    return out;
}

export function switchMarkdown(runs) {
    const lines = [
        "# Quality change hitch",
        "",
        "Longest gap between two animation frames in the 3 s after the change (a rebuild or a shader compile blocks the main thread), gaps over 50 ms, and render calls. Press box camera, paused show, 300 performers.",
        "",
        "| Tree | Venue | DPR | Change | Longest frame ms | Gaps > 50 ms | Renders | After |",
        "| ---- | ----- | --: | ------ | ---------------: | -----------: | ------: | ----- |",
    ];
    for (const { name, rows } of runs)
        for (const r of rows)
            lines.push(
                `| ${name} | ${r.venue} | ${r.dpr} | ${r.change} | ${r1(r.longestFrameMs)} | ${r.over50} | ${r.renders} | ${r.tier}, ${r.build} build, scale ${r.renderScale} |`,
            );
    return lines.join("\n") + "\n";
}

/**
 * Automatic quality under a load: opens `venue` with `?view3dGpuLoad=`,
 * switches to Automatic, orbits the camera so the window draws every frame,
 * and changes the load per `phases` ([seconds, iterations]). Records the
 * ladder's log lines and the tier and scale every second.
 */
export async function runLadder(browser, tree, show, opts, plan) {
    const { ctx, page, logs } = await openScene(
        browser,
        tree,
        show,
        { venue: plan.venue, quality: "high", dpr: plan.dpr },
        { ...opts, urlExtra: `&view3dGpuLoad=${plan.phases[0][1] || 1}` },
    );
    const lines = [];
    const t0 = Date.now();
    page.on("console", (m) => {
        if (m.text().startsWith("3D View:"))
            lines.push(
                `${((Date.now() - t0) / 1000).toFixed(1)} s  ${m.text()}`,
            );
    });
    const samples = [];
    try {
        await page.evaluate(() => {
            localStorage.removeItem("view3d.quality.learned");
            localStorage.setItem("view3d.quality", "auto");
            window.dispatchEvent(
                new StorageEvent("storage", { key: "view3d.quality" }),
            );
        });
        // Orbit: a camera that keeps moving keeps the window drawing.
        await page.evaluate(() => {
            const cams = window.__bench.cameras();
            const [cx, , cz] = cams.find((c) => c.id === "topDown")?.target ?? [
                0, 0, 0,
            ];
            const t0 = performance.now();
            const spin = (t) => {
                const a = ((t - t0) / 1000) * 0.15;
                window.__bench.setPose({
                    position: [
                        cx - Math.sin(a) * 90,
                        35,
                        cz + Math.cos(a) * 90,
                    ],
                    target: [cx, 0, cz],
                    fovDeg: 45,
                });
                requestAnimationFrame(spin);
            };
            requestAnimationFrame(spin);
        });
        for (const [seconds, load] of plan.phases) {
            await page.evaluate((n) => (window.__view3dGpuLoad = n), load);
            lines.push(
                `${((Date.now() - t0) / 1000).toFixed(1)} s  [bench] GPU load ${load} iterations per pixel for ${seconds} s`,
            );
            const end = Date.now() + seconds * 1000;
            while (Date.now() < end) {
                await sleep(1000);
                const s = await page.evaluate(() => {
                    const st = window.__bench.status();
                    const c = document.querySelector("canvas");
                    return {
                        tier: st.quality,
                        scale: st.renderScale,
                        width: c?.width ?? 0,
                        learned: localStorage.getItem("view3d.quality.learned"),
                    };
                });
                samples.push({ t: (Date.now() - t0) / 1000, ...s });
            }
        }
    } finally {
        await ctx.close();
    }
    return { lines, samples, logs: logs.slice(0, 20) };
}

/** Writes `<name>.json` and `<name>.md` with `write` (bench.mjs's formatter). */
export async function writeExtra(dir, name, data, md, write) {
    fs.mkdirSync(dir, { recursive: true });
    await write(path.join(dir, `${name}.json`), JSON.stringify(data, null, 2));
    if (md) await write(path.join(dir, `${name}.md`), md);
}

// ------------------------------------------------------------------ --ao

const med = (xs) => {
    const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
    if (!s.length) return NaN;
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const r2 = (x) => Math.round(x * 100) / 100;

/**
 * Idle ambient occlusion (fork #1267 item 6), on one tree: each venue and
 * pixel ratio at High opened twice, occlusion on and switched off
 * (`?view3dAo=0`), timed in alternating batches. Per camera: a moving frame
 * (the camera turning every frame), a still frame once converged, and the
 * convergence after the camera stops (every frame until it converges, and
 * the same number of frames with it off). Plus memory, and the real-time
 * frames drawn after a stop and idle draws on each page.
 */
export async function measureAo(browser, tree, show, opts, plan) {
    const out = [];
    for (const venue of plan.venues)
        for (const dpr of plan.dpr) {
            const combo = { venue, quality: "high", dpr };
            const on = await openScene(browser, tree, show, combo, opts);
            const off = await openScene(browser, tree, show, combo, {
                ...opts,
                urlExtra: `${opts.urlExtra ?? ""}&view3dAo=0`,
            });
            try {
                for (const camera of plan.cameras) {
                    const pages = { on: on.page, off: off.page };
                    for (const p of Object.values(pages))
                        await placeCameraOn(p, camera);
                    const row = { venue, dpr, camera };
                    const series = {
                        on: {
                            moving: [],
                            still: [],
                            settle: [],
                            settleFrames: [],
                        },
                        off: { moving: [], still: [], settle: [] },
                    };
                    // Warm-up: Apple GPUs clock up from idle.
                    for (const p of Object.values(pages)) {
                        const t0 = Date.now();
                        while (Date.now() - t0 < opts.warmMs)
                            await p.evaluate(() =>
                                window.__bench.timeFrames(30, false),
                            );
                    }
                    // Both pages idle before every timing: a page's own
                    // frames (its camera's wake after a move) would land
                    // in the other's.
                    const quiet = () =>
                        Promise.all(
                            Object.values(pages).map((q) =>
                                q.evaluate(() =>
                                    window.__bench.settle(300, 15_000),
                                ),
                            ),
                        );
                    for (let b = 0; b < opts.batches; b++)
                        for (const name of b % 2
                            ? ["off", "on"]
                            : ["on", "off"]) {
                            const p = pages[name];
                            const s = series[name];
                            await quiet();
                            const settle = await p.evaluate(
                                (max) => window.__bench.timeSettle(max),
                                name === "on"
                                    ? 40
                                    : (series.on.settleFrames[b] ?? 13),
                            );
                            s.settle.push(
                                settle.frames.reduce((a, x) => a + x, 0),
                            );
                            if (name === "on") {
                                s.settleFrames.push(settle.frames.length);
                                s.converged = settle.status.converged;
                            }
                            await quiet();
                            s.still.push(
                                (
                                    await p.evaluate(
                                        (k) =>
                                            window.__bench.timeFrames(
                                                k,
                                                false,
                                                true,
                                            ),
                                        opts.syncedFrames,
                                    )
                                ).wallMs,
                            );
                            await quiet();
                            s.moving.push(
                                (
                                    await p.evaluate(
                                        (k) =>
                                            window.__bench.timeMoving(k, true),
                                        opts.syncedFrames,
                                    )
                                ).wallMs,
                            );
                        }
                    for (const name of ["on", "off"]) {
                        const s = series[name];
                        row[name] = {
                            movingMs: r2(med(s.moving)),
                            movingSpread: r2(
                                Math.max(...s.moving) - Math.min(...s.moving),
                            ),
                            stillMs: r2(med(s.still)),
                            stillSpread: r2(
                                Math.max(...s.still) - Math.min(...s.still),
                            ),
                            settleMs: r2(med(s.settle)),
                            settleFrames: s.settleFrames
                                ? med(s.settleFrames)
                                : null,
                            converged: s.converged ?? null,
                        };
                    }
                    if (opts.shots)
                        for (const [name, p] of Object.entries(pages)) {
                            await p.evaluate(() =>
                                window.__bench.timeSettle(40),
                            );
                            const png = await p.evaluate(() =>
                                window.__bench.capture(),
                            );
                            const file = path.join(
                                opts.largeDir,
                                "ao",
                                `${venue}--dpr${dpr}--${camera}--${name}.png`,
                            );
                            fs.mkdirSync(path.dirname(file), {
                                recursive: true,
                            });
                            fs.writeFileSync(
                                file,
                                Buffer.from(png.split(",")[1], "base64"),
                            );
                        }
                    out.push(row);
                    console.log(
                        `ao ${venue} ${dpr}x ${camera}: moving ${row.on.movingMs} vs ${row.off.movingMs}, still ${row.on.stillMs} vs ${row.off.stillMs}, settle ${row.on.settleFrames} frames ${row.on.settleMs} vs ${row.off.settleMs} ms`,
                    );
                }
                // Real time: frames drawn after the camera stops, then idle.
                const realtime = {};
                for (const [name, p] of Object.entries({
                    on: on.page,
                    off: off.page,
                })) {
                    await placeCameraOn(p, plan.cameras[0]);
                    const r = await p.evaluate(async () => {
                        // The camera jumps half a meter and back, as a short
                        // drag ends: every frame drawn in real time until
                        // the window goes quiet, then idle draws.
                        const before = window.__bench.status().renders;
                        await window.__bench.nudge(0.5);
                        await window.__bench.settle(1000, 20_000);
                        const afterStop =
                            window.__bench.status().renders - before;
                        const idle = await window.__bench.idleDraws(3000);
                        return {
                            afterStop,
                            idle,
                            status: window.__bench.aoStatus(),
                        };
                    });
                    const info = await p.evaluate(() => window.__bench.info());
                    realtime[name] = { ...r, info };
                }
                out.push({ venue, dpr, realtime });
                console.log(
                    `ao ${venue} ${dpr}x real time: renders after a nudge ${realtime.on.afterStop} vs ${realtime.off.afterStop}, idle ${realtime.on.idle} vs ${realtime.off.idle}; textures ${realtime.on.info.textureMB} vs ${realtime.off.info.textureMB} MB, renderbuffers ${realtime.on.info.renderBufferMB} vs ${realtime.off.info.renderBufferMB} MB`,
                );
            } finally {
                await on.ctx.close();
                await off.ctx.close();
            }
        }
    return out;
}

export function aoMarkdown(rows) {
    const lines = [
        "# Idle ambient occlusion",
        "",
        "High, 300 performers, paused show. Each venue and pixel ratio opened twice, occlusion on and off (`?view3dAo=0`), timed in alternating batches; synced ms per frame, median of batches (spread). Moving: the camera turns every frame. Still: converged, the camera still. Settle: every frame after the camera stops until the occlusion converges (frames), and the same number of frames with it off.",
        "",
        "| Venue | DPR | Camera | Moving on | Moving off | Still on | Still off | Settle frames | Settle on ms | Settle off ms | Settle extra ms |",
        "| ----- | --: | ------ | --------: | ---------: | -------: | --------: | ------------: | -----------: | ------------: | --------------: |",
    ];
    for (const r of rows.filter((x) => x.camera))
        lines.push(
            `| ${r.venue} | ${r.dpr} | ${r.camera} | ${r.on.movingMs} (${r.on.movingSpread}) | ${r.off.movingMs} (${r.off.movingSpread}) | ${r.on.stillMs} (${r.on.stillSpread}) | ${r.off.stillMs} (${r.off.stillSpread}) | ${r.on.settleFrames} | ${r.on.settleMs} | ${r.off.settleMs} | ${r2(r.on.settleMs - r.off.settleMs)} |`,
        );
    lines.push(
        "",
        "| Venue | DPR | Renders after a nudge, on / off | Idle draws in 3 s, on / off | Textures MB, on / off | Render buffers MB, on / off | Programs, on / off |",
        "| ----- | --: | -----------------------------: | --------------------------: | --------------------: | -------------------------: | -----------------: |",
    );
    for (const r of rows.filter((x) => x.realtime)) {
        const { on, off } = r.realtime;
        lines.push(
            `| ${r.venue} | ${r.dpr} | ${on.afterStop} / ${off.afterStop} | ${on.idle} / ${off.idle} | ${on.info.textureMB} / ${off.info.textureMB} | ${on.info.renderBufferMB} / ${off.info.renderBufferMB} | ${on.info.programs} / ${off.info.programs} |`,
        );
    }
    return lines.join("\n") + "\n";
}
