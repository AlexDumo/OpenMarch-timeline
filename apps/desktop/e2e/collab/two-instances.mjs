// cspell:ignore libx veryfast drawtext Colour HFFFFFF
// Two OpenMarch windows in one collaborative session (ADR 0026), driven end to end through the
// real built app: settings, Make collaborative, Join, edits both ways, presence, undo and a
// concurrent edit. See README.md beside this file for how to run it (run.sh does it in Docker).
//
//   node e2e/collab/two-instances.mjs        (cwd apps/desktop, a display in $DISPLAY)
//
// Environment:
//   OUT        where screenshots, the screen video, logs and results.json go (default /tmp/collab-e2e)
//   REFEREE    memory (node packages/collab/dist/cli.js) or wrangler (`wrangler dev`, local only)
//   REFEREE_RUNNING=1  don't start a referee; one is already on 127.0.0.1:8787
//   DOTS       the show A opens (default the desktop's blank migration show)
//   STEPS      which steps to run: "all" (default), "short" (settings, make, join, A edits, B edits),
//              "watch" (Sam joins to watch only: the watch bar follows Alex, edits are refused),
//              "claims" (settings, make, join, then claims and the count-change pause),
//              or "comments" (short, then comments with a drawing, a reply, the list, resolve)
//   WIN        one window's size, default 1280x880; the screen must be two windows wide
//   RECORD=1   record the whole screen (both windows side by side) to OUT/screen.mp4
//   OM_GPU=1   render with ANGLE on Vulkan (the NVIDIA GPU passed into the container)
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import path from "node:path";
import fs from "node:fs";

const desktop = process.cwd();
const root = path.resolve(desktop, "../..");
const req = createRequire(path.join(desktop, "package.json"));
const { _electron: electron } = req("playwright");

const OUT = process.env.OUT || "/tmp/collab-e2e";
const REFEREE = process.env.REFEREE || "memory";
const STEPS = process.env.STEPS || "all";
const [W, H] = (process.env.WIN || "1280x880").split("x").map(Number);
const PORT = 8787;
const SERVER = `http://127.0.0.1:${PORT}`;
fs.mkdirSync(OUT, { recursive: true });

const log = (...args) => console.log(...args);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const children = [];

// ---------------------------------------------------------------------------------------------
// Referee

async function waitForHttp(url, ms = 90000) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
        try {
            const res = await fetch(url);
            if (res.status < 500) return;
        } catch {
            /* not up yet */
        }
        await sleep(500);
    }
    throw new Error(`nothing answered at ${url}`);
}

async function startReferee() {
    if (process.env.REFEREE_RUNNING) return;
    const logFile = fs.createWriteStream(
        path.join(OUT, `referee-${REFEREE}.log`),
    );
    const child =
        REFEREE === "wrangler"
            ? spawn(
                  "pnpm",
                  [
                      "exec",
                      "wrangler",
                      "dev",
                      "--config",
                      "durable-object/wrangler.toml",
                      "--port",
                      String(PORT),
                      "--ip",
                      "127.0.0.1",
                      "--persist-to",
                      path.join(OUT, "wrangler-state"),
                  ],
                  {
                      cwd: path.join(root, "packages/collab"),
                      env: {
                          ...process.env,
                          WRANGLER_SEND_METRICS: "false",
                          CI: "1",
                          NO_UPDATE_NOTIFIER: "1",
                      },
                      detached: true,
                  },
              )
            : spawn(
                  "node",
                  [
                      path.join(root, "packages/collab/dist/cli.js"),
                      "--host",
                      "127.0.0.1",
                      "--port",
                      String(PORT),
                  ],
                  {
                      detached: true,
                  },
              );
    child.stdout.pipe(logFile);
    child.stderr.pipe(logFile);
    children.push(child);
    await waitForHttp(`${SERVER}/`, REFEREE === "wrangler" ? 180000 : 30000);
    log(`note: referee (${REFEREE}) is up on ${SERVER}`);
}

// ---------------------------------------------------------------------------------------------
// Screen recording (both windows side by side)

let ff;
let recStart = 0;
const captions = [];
function startRecording() {
    recStart = Date.now();
    if (process.env.RECORD !== "1" || !process.env.DISPLAY) return;
    ff = spawn(
        "ffmpeg",
        [
            "-loglevel",
            "error",
            "-y",
            "-f",
            "x11grab",
            "-video_size",
            `${W * 2}x${H}`,
            "-framerate",
            "20",
            "-i",
            process.env.DISPLAY,
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-pix_fmt",
            "yuv420p",
            "-crf",
            "24",
            path.join(OUT, "screen.mp4"),
        ],
        { stdio: "inherit" },
    );
}
async function stopRecording() {
    if (!ff) return;
    const done = new Promise((r) => ff.on("exit", r));
    ff.kill("SIGINT");
    await done;
    ff = undefined;
    await burnCaptions();
}

const srtTime = (ms) => {
    const t = Math.max(0, Math.round(ms));
    const pad = (n, w = 2) => String(n).padStart(w, "0");
    return `${pad(Math.floor(t / 3600000))}:${pad(Math.floor(t / 60000) % 60)}:${pad(Math.floor(t / 1000) % 60)},${pad(t % 1000, 3)}`;
};

/** screen.mp4 with each step's name under it: screen-captioned.mp4 (and captions.srt) */
async function burnCaptions() {
    const srt = captions
        .map(
            (c, i) =>
                `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end ?? c.start + 4000)}\n${c.text}\n`,
        )
        .join("\n");
    const file = path.join(OUT, "captions.srt");
    fs.writeFileSync(file, srt);
    const title =
        REFEREE === "wrangler"
            ? "Referee - wrangler dev, the Durable Object adapter on this machine"
            : "Referee - in-memory, node packages/collab/dist/cli.js";
    await new Promise((resolve) => {
        const p = spawn(
            "ffmpeg",
            [
                "-loglevel",
                "error",
                "-y",
                "-i",
                path.join(OUT, "screen.mp4"),
                "-vf",
                `pad=iw:ih+64:0:0:black,subtitles=${file}:force_style='FontName=Liberation Sans,FontSize=11,PrimaryColour=&HFFFFFF&,Alignment=1,MarginL=12,MarginV=6,BorderStyle=1,Outline=0,Shadow=0',` +
                    `drawtext=text='${title}':fontcolor=0xAAAAAA:fontsize=20:x=w-tw-16:y=h-40`,
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "24",
                "-pix_fmt",
                "yuv420p",
                path.join(OUT, "screen-captioned.mp4"),
            ],
            { stdio: "inherit" },
        );
        p.on("exit", resolve);
    });
}

// ---------------------------------------------------------------------------------------------
// The two app instances

const GL_FLAGS =
    process.env.OM_GPU === "1"
        ? [
              "--ignore-gpu-blocklist",
              "--use-gl=angle",
              "--use-angle=vulkan",
              "--enable-features=Vulkan",
          ]
        : [
              "--disable-gpu",
              "--ignore-gpu-blocklist",
              "--use-gl=angle",
              "--use-angle=swiftshader",
              "--enable-unsafe-swiftshader",
          ];

async function launch(name, x, file) {
    const userData = path.join(OUT, `userdata-${name}`);
    fs.rmSync(userData, { recursive: true, force: true });
    fs.mkdirSync(userData, { recursive: true });
    const app = await electron.launch({
        executablePath: req("electron"),
        // The app folder, so the app reads its package.json (its real version, as a session pins)
        args: [
            desktop,
            ...(file ? [file] : []),
            "--no-sandbox",
            "--no-audio",
            ...GL_FLAGS,
        ],
        env: {
            ...process.env,
            NODE_ENV: "development",
            PLAYWRIGHT_SESSION: "true",
            OPENMARCH_USER_DATA_DIR: userData,
        },
    });
    const logs = [];
    app.process().stdout?.on("data", (d) => logs.push(d.toString()));
    app.process().stderr?.on("data", (d) => logs.push(d.toString()));
    const page = await app.firstWindow();
    const hook = (p) => {
        p.on("console", (m) =>
            logs.push(`[${name} renderer ${m.type()}] ${m.text()}`),
        );
        p.on("pageerror", (e) =>
            logs.push(`[${name} pageerror] ${e.stack || e}`),
        );
    };
    hook(page);
    app.on("window", hook);
    await place(app, x);
    await page.waitForLoadState("domcontentloaded");
    return { name, app, page, logs, x };
}

async function place(app, x) {
    await app.evaluate(
        ({ BrowserWindow }, [x, w, h]) => {
            const win =
                BrowserWindow.getAllWindows().find(
                    (b) => !b.getParentWindow(),
                ) ?? BrowserWindow.getAllWindows()[0];
            win.setBounds({ x, y: 0, width: w, height: h });
            win.show();
        },
        [x, W, H],
    );
}

// ---------------------------------------------------------------------------------------------
// Shots, steps, checks

let shotN = 0;
/** A still of one window ("a" / "b") or the whole screen (both side by side) */
async function shot(name, who) {
    const file = path.join(
        OUT,
        `${String(++shotN).padStart(2, "0")}-${name}.png`,
    );
    if (who) {
        await who.page.screenshot({ path: file });
    } else if (process.env.DISPLAY) {
        await new Promise((resolve) => {
            const p = spawn("ffmpeg", [
                "-loglevel",
                "error",
                "-y",
                "-f",
                "x11grab",
                "-video_size",
                `${W * 2}x${H}`,
                "-i",
                process.env.DISPLAY,
                "-frames:v",
                "1",
                file,
            ]);
            p.on("exit", resolve);
        });
    }
    log("screenshot", file);
    return file;
}

async function step(label, fn) {
    log("step:", label);
    const started = Date.now();
    const caption = { start: started - recStart, text: label };
    captions.push(caption);
    try {
        const detail = await fn();
        results.push({
            step: label,
            ok: true,
            ms: Date.now() - started,
            ...(detail ? { detail } : {}),
        });
        log(`  ok: ${label}${detail ? ` ${JSON.stringify(detail)}` : ""}`);
        // A moment to see the result in the recording
        await sleep(1500);
        caption.end = Date.now() - recStart;
        return true;
    } catch (error) {
        results.push({
            step: label,
            ok: false,
            ms: Date.now() - started,
            error: String(error?.message ?? error),
        });
        log(`  FAILED: ${label}: ${error?.message ?? error}`);
        await shot(
            `failed-${label.replace(/[^a-z0-9]+/gi, "-").slice(0, 40)}`,
        ).catch(() => {});
        caption.text += " (FAILED)";
        caption.end = Date.now() - recStart;
        return false;
    }
}

async function until(what, fn, ms = 20000, every = 250) {
    const end = Date.now() + ms;
    let last;
    while (Date.now() < end) {
        try {
            last = await fn();
            if (last) return last;
        } catch (error) {
            last = error;
        }
        await sleep(every);
    }
    throw new Error(
        `timed out waiting for ${what} (last: ${last instanceof Error ? last.message : JSON.stringify(last)})`,
    );
}

const notices = (who) =>
    who.page.evaluate(() => window.openmarchCollab?.notices() ?? []);
/** Where the other person's selection is drawn in `who`'s window (collab-field-halo rings), in page pixels */
const haloCenters = (who) =>
    who.page.evaluate(() => {
        const out = [];
        for (const path of document.querySelectorAll(
            '[data-testid="collab-field-halo"]',
        )) {
            const root = path
                .closest('[data-testid="collab-field-presence"]')
                .getBoundingClientRect();
            for (const m of (path.getAttribute("d") || "").matchAll(
                /M(-?[\d.]+) (-?[\d.]+)a([\d.]+)/g,
            ))
                out.push({
                    x: root.x + Number(m[1]) - Number(m[3]),
                    y: root.y + Number(m[2]),
                });
        }
        return out;
    });
const collab = (who) =>
    who.page.evaluate(() => window.openmarchCollab?.state() ?? null);
const checksum = (who) =>
    who.page.evaluate(() => window.openmarchCollab?.checksum() ?? null);
const toasts = async (who) =>
    (
        await who.page
            .locator("[data-sonner-toast]")
            .allInnerTexts()
            .catch(() => [])
    )
        .filter(Boolean)
        .join(" | ")
        .replace(/\n/g, " ");
const dismissToasts = (who) =>
    who.page
        .locator("[data-sonner-toast]")
        .evaluateAll((els) =>
            els.forEach((e) => {
                e.style.visibility = "hidden";
                e.style.pointerEvents = "none";
            }),
        )
        .catch(() => {});

/** Every marcher's resolved position at `beats` (window.openmarchResolver) */
const positions = (who, beats) =>
    who.page.evaluate(
        (b) => window.openmarchResolver?.positionsAt(b) ?? {},
        beats,
    );
function changedIds(before, after) {
    const out = [];
    for (const id of Object.keys(after)) {
        if (JSON.stringify(before[id]) !== JSON.stringify(after[id]))
            out.push(Number(id));
    }
    return out;
}

/** Both windows confirmed the same seq and their checksums agree */
async function converged(a, b, ms = 30000) {
    return until(
        "both windows to converge",
        async () => {
            const [sa, sb] = [await collab(a), await collab(b)];
            if (!sa || !sb || sa.phase !== "live" || sb.phase !== "live")
                return false;
            if (
                sa.pending ||
                sb.pending ||
                sa.confirmed !== sb.confirmed ||
                sa.confirmed !== sa.head
            )
                return false;
            const [ca, cb] = [await checksum(a), await checksum(b)];
            if (ca.confirmed !== cb.confirmed) return false;
            if (ca.checksum !== cb.checksum)
                return { mismatch: true, a: ca, b: cb };
            return { seq: ca.confirmed, checksum: ca.checksum.slice(0, 16) };
        },
        ms,
        500,
    ).then((r) => {
        if (r.mismatch)
            throw new Error(
                `checksums differ at seq ${r.a.confirmed}: ${r.a.checksum} vs ${r.b.checksum}`,
            );
        return r;
    });
}

/** Clicks an item of the app's own menu (File ▸ …) by its label */
async function menu(who, label) {
    const found = await who.app.evaluate(({ Menu, BrowserWindow }, label) => {
        const win = BrowserWindow.getAllWindows().find(
            (b) => !b.getParentWindow(),
        );
        const walk = (items) => {
            for (const item of items) {
                if (item.label === label) {
                    item.click(undefined, win, win?.webContents);
                    return true;
                }
                if (item.submenu && walk(item.submenu.items)) return true;
            }
            return false;
        };
        const m = Menu.getApplicationMenu();
        return m ? walk(m.items) : false;
    }, label);
    if (!found) throw new Error(`no menu item "${label}"`);
}

/** Runs a palette entry by typing its name (Ctrl+K), then Enter */
async function palette(who, text) {
    await who.page.keyboard.press("Control+k");
    const input = who.page.getByPlaceholder("Search commands…");
    await input.waitFor({ timeout: 5000 });
    await input.pressSequentially(text, { delay: 35 });
    await sleep(500);
    await input.press("Enter");
    await sleep(300);
}

// ---- The field (fixture timeline-marchers-and-pages.dots at WIN 1280x880) ----
const pageBox = (who, n) =>
    who.page.locator(`[data-timeline-range-page="${n}"]`).first();
async function goToPage(who, n) {
    await pageBox(who, n).click();
    await sleep(700);
}
async function seekInPage(who, n, fraction = 0.5) {
    const box = await pageBox(who, n).boundingBox();
    await who.page.mouse.click(
        box.x + box.width * fraction,
        box.y + box.height + 50,
    );
    await sleep(500);
}
/** Rubber band on the field, starting on empty field */
async function boxSelect(who, x1, y1, x2, y2) {
    // Nothing selected first: a press on the old selection's box would drag or scale it
    await emptyClick(who);
    await who.page.mouse.move(x1, y1);
    await who.page.mouse.down();
    await who.page.mouse.move(x2, y2, { steps: 12 });
    await who.page.mouse.up();
    await sleep(500);
}
async function drag(who, x1, y1, x2, y2) {
    await who.page.mouse.move(x1, y1);
    await who.page.mouse.down();
    await who.page.mouse.move(x2, y2, { steps: 20 });
    await who.page.mouse.up();
}
async function emptyClick(who) {
    // The field's right edge below the hashes: no performer goes there in this scenario
    await who.page.mouse.click(870, 615);
    await sleep(300);
}
const BEATS = Array.from({ length: 64 }, (_, i) => i);

/** Waits until `who` resolves positions other than `before`; returns the marcher ids that moved */
async function sawMove(who, before, ms = 20000) {
    return until(
        `${who.name} to show the change`,
        async () => {
            const moved = changedIds(before, await positions(who, BEATS));
            return moved.length ? moved : false;
        },
        ms,
    );
}
/** A and B resolve the same positions at every beat */
async function samePositions(a, b) {
    const [pa, pb] = [await positions(a, BEATS), await positions(b, BEATS)];
    const differ = changedIds(pa, pb);
    if (differ.length)
        throw new Error(
            `positions differ between the windows for ${differ.length} marchers`,
        );
    return Object.keys(pa).length;
}

// ---------------------------------------------------------------------------------------------
// Steps

async function turnOnCollaboration(who, name) {
    const [settings] = await Promise.all([
        who.app.waitForEvent("window", { timeout: 15000 }),
        who.page.evaluate(() => window.electron.openSettingsWindow()),
    ]);
    await settings.waitForLoadState("domcontentloaded");
    await settings
        .getByRole("button", { name: "Experimental", exact: true })
        .click();
    await settings.getByTestId("experimental-collab").waitFor();
    const toggle = settings.locator("#collab-enabled");
    if ((await toggle.getAttribute("aria-checked")) !== "true")
        await toggle.click();
    const field = settings.locator("#collab-user-name");
    await field.waitFor();
    await field.fill(name);
    await field.press("Tab");
    await sleep(500);
    const file = path.join(
        OUT,
        `${String(++shotN).padStart(2, "0")}-settings-${who.name}.png`,
    );
    await settings.screenshot({ path: file });
    log("screenshot", file);
    await settings.close();
    // The editor hears the setting
    await until(`${who.name} to see Collaboration on`, () =>
        who.page.evaluate(
            async () =>
                (await window.electron.invoke(
                    "settings:get",
                    "collabEnabled",
                )) === true,
        ),
    );
}

async function waitForEditor(who) {
    // A file that needs converting asks first
    const convert = who.page.getByRole("button", { name: "Confirm" });
    if (await convert.isVisible({ timeout: 3000 }).catch(() => false))
        await convert.click();
    await who.page
        .getByTestId("threeField")
        .or(who.page.locator("canvas").first())
        .first()
        .waitFor({ timeout: 60000 });
}

async function chipLive(who) {
    await until(
        `${who.name}'s chip to say Live`,
        async () =>
            (
                await who.page
                    .getByTestId("collab-session-chip")
                    .innerText()
                    .catch(() => "")
            ).includes("Live"),
        45000,
    );
}

// ---------------------------------------------------------------------------------------------
// STEPS=watch: Sam (right) joined to watch only

const watchBar = (who) =>
    who.page
        .getByTestId("collab-watch-bar")
        .innerText()
        .catch(() => "");

async function watchSteps(a, b) {
    await step(
        "W1 Sam watches: the bar says Watching · Following Alex, the facepile shows Sam with an eye",
        async () => {
            const bar = await until(
                "Sam's bar to follow Alex",
                async () => {
                    const text = await watchBar(b);
                    return /Following Alex/.test(text) ? text : false;
                },
                20000,
            );
            const eyes = await until(
                "Alex's facepile to show Sam watching",
                async () =>
                    (await a.page
                        .getByTestId("collab-avatar-watching")
                        .count()) || false,
                15000,
            );
            await sleep(800);
            await shot("watch-following");
            return { bar, eyesInA: eyes };
        },
    );

    await step(
        "W2 Alex goes to page 3 and plays; Sam's window goes there and plays along",
        async () => {
            await goToPage(a, 3);
            await sleep(1200);
            await shot("watch-page-3");
            await a.page.keyboard.press("Space");
            const playing = await until(
                "Sam to play along",
                () => b.page.evaluate(() => window.openmarchCollab.playing()),
                10000,
            );
            await sleep(1500);
            await shot("watch-playing-along");
            await a.page.keyboard.press("Space");
            const stopped = await until(
                "Sam to stop with Alex",
                async () =>
                    !(await b.page.evaluate(() =>
                        window.openmarchCollab.playing(),
                    )),
                10000,
            );
            return { samPlaying: playing, samStopped: stopped };
        },
    );

    await step(
        "W3 Sam tries to edit: Create page at playhead (F) and Undo are refused with a toast",
        async () => {
            const headBefore = (await collab(a))?.head;
            await b.page.mouse.move(W / 2, 40);
            await b.page.keyboard.press("f");
            const said = await until(
                "a watching toast in Sam's window",
                async () => {
                    const text = await toasts(b);
                    return /You're watching/.test(text) ? text : false;
                },
                8000,
            );
            await sleep(600);
            await shot("watch-refused-toast", b);
            await b.page.keyboard.press("Control+z");
            await sleep(500);
            const headAfter = (await collab(a))?.head;
            if (headAfter !== headBefore)
                throw new Error(`head moved ${headBefore} → ${headAfter}`);
            return { said, headBefore, headAfter };
        },
    );

    await step(
        "W4 Sam clicks a page on the timeline: following stops, and Follow Alex brings it back",
        async () => {
            await dismissToasts(b);
            await goToPage(b, 1);
            const off = await until(
                "Sam's bar to say Not following",
                async () => {
                    const text = await watchBar(b);
                    return /Not following/.test(text) ? text : false;
                },
                8000,
            );
            await sleep(500);
            await shot("watch-not-following", b);
            await b.page.getByTestId("collab-watch-follow").click();
            const on = await until(
                "Sam's bar to follow Alex again",
                async () => {
                    const text = await watchBar(b);
                    return /Following Alex/.test(text) ? text : false;
                },
                8000,
            );
            await sleep(800);
            await shot("watch-follow-again");
            return { off, on };
        },
    );
}

/** Ends the claims run early (STEPS=claims), past the other steps, into the usual wrap-up */
const CLAIMS_DONE = Symbol("claims done");

/** Soft claims and the count-change pause (council 3, `claims` track) */
async function claimSteps(a, b) {
    await step(
        'C1 Sam selects the Trumpets; Alex sees a ring in Sam\'s colour and "Sam has Trumpet"',
        async () => {
            await goToPage(a, 2);
            await goToPage(b, 2);
            await emptyClick(a);
            await boxSelect(b, 70, 525, 760, 575); // the T row: every Trumpet
            await b.page.mouse.move(900, 300);
            const label = await until(
                "Sam's claim label in Alex's window",
                async () => {
                    const tag = a.page.getByTestId("collab-claim-label");
                    if (!(await tag.count())) return false;
                    const text = (await tag.first().innerText()).trim();
                    return text || false;
                },
                15000,
            );
            await sleep(600);
            await shot("claim-ring-label");
            return { label, rings: (await haloCenters(a)).length };
        },
    );

    await step(
        'C2 Alex drags a Trumpet: "Sam is editing these performers." Edit anyway, then the drag goes',
        async () => {
            const rings = await haloCenters(a);
            if (!rings.length) throw new Error("no rings in A");
            await boxSelect(a, 70, 525, 760, 575);
            const grab = rings[Math.floor(rings.length / 2)];
            await drag(a, grab.x, grab.y, grab.x, grab.y + 45);
            const prompt = a.page.getByTestId("collab-claim-prompt");
            await prompt.waitFor({ timeout: 10000 });
            const text = (await prompt.innerText()).replace(/\n+/g, " | ");
            await sleep(400);
            await shot("claim-edit-anyway-prompt");
            await a.page.getByTestId("collab-claim-edit-anyway").click();
            await sleep(400);
            const before = await positions(b, BEATS);
            await drag(a, grab.x, grab.y, grab.x, grab.y + 45);
            // The drag must reach Sam: an Edit anyway that sends nothing is a failure
            const moved = await sawMove(b, before, 30000);
            await sleep(800);
            await shot("claim-after-edit-anyway");
            const seq = await converged(a, b);
            return { prompt: text, movedInB: moved.length, ...seq };
        },
    );

    await step(
        'C3 Sam creates a page (a count change): Alex\'s field dims, "Sam is changing counts…"',
        async () => {
            await dismissToasts(a);
            await emptyClick(b);
            await emptyClick(a);
            await goToPage(b, 3);
            await seekInPage(b, 3, 0.5);
            const busy = a.page.getByTestId("collab-timing-busy");
            const seen = busy.waitFor({ timeout: 15000 }).then(async () => {
                await shot("timing-busy-overlay");
                return (await busy.innerText().catch(() => "")).trim();
            });
            await b.page.keyboard.press("f");
            const text = await seen;
            await busy.waitFor({ state: "detached", timeout: 15000 });
            const seq = await converged(a, b);
            return { overlay: text, ...seq, toastsA: await toasts(a) };
        },
    );
}

// ---- Comments (council-3 comments track) ----
async function commentSteps(a, b) {
    const pin = (who) => who.page.getByTestId("collab-comment-pin");
    await step(
        "C1 Alex: Comment, a press on the field, two lines drawn and words; Sam sees the pin and the drawing",
        async () => {
            await goToPage(a, 2);
            await goToPage(b, 2);
            await emptyClick(a);
            await a.page.getByTestId("collab-comment-tool").click();
            await a.page.mouse.click(560, 470);
            await a.page.getByTestId("collab-comment-text").waitFor();
            await a.page
                .getByTestId("collab-comment-text")
                .fill("Move this set 2 steps back");
            await a.page.getByTestId("collab-comment-pen").click();
            // An arrow drawn by hand: the shaft, then the head
            await drag(a, 300, 510, 520, 510);
            await drag(a, 500, 495, 522, 510);
            await drag(a, 522, 510, 500, 525);
            // A circle round the end of the row
            const cx = 230;
            const cy = 553;
            await a.page.mouse.move(cx + 40, cy);
            await a.page.mouse.down();
            for (let i = 1; i <= 24; i++) {
                const t = (i / 24) * Math.PI * 2;
                await a.page.mouse.move(
                    cx + 40 * Math.cos(t),
                    cy + 22 * Math.sin(t),
                );
            }
            await a.page.mouse.up();
            await shot("comment-composing", a);
            await a.page.getByTestId("collab-comment-submit").click();
            await pin(b).first().waitFor({ timeout: 15000 });
            await until(
                "Sam's window to draw the strokes",
                async () =>
                    (await b.page
                        .getByTestId("collab-comment-stroke")
                        .count()) >= 4,
            );
            await sleep(600);
            await shot("comment-pin-and-drawing");
            return {
                strokesInB: await b.page
                    .getByTestId("collab-comment-stroke")
                    .count(),
            };
        },
    );
    await step(
        "C2 Sam opens the pin's thread and replies; Alex's open thread shows the reply",
        async () => {
            await pin(b).first().click();
            await b.page.getByTestId("collab-comment-thread").waitFor();
            await b.page.getByTestId("collab-comment-reply").fill("On it");
            await b.page.getByTestId("collab-comment-send-reply").click();
            await until("the reply in Alex's thread", async () =>
                (
                    await a.page
                        .getByTestId("collab-comment-thread")
                        .innerText()
                        .catch(() => "")
                ).includes("On it"),
            );
            await sleep(500);
            await shot("comment-thread");
        },
    );
    await step(
        "C3 Comments list: Alex moves to page 4, picks the comment in the list and lands on page 2 with it open",
        async () => {
            await a.page.keyboard.press("Escape");
            await goToPage(a, 4);
            await a.page.getByTestId("collab-comments-list-button").click();
            await a.page.getByTestId("collab-comments-list").waitFor();
            await b.page.keyboard.press("Escape");
            await b.page.getByTestId("collab-comments-list-button").click();
            await sleep(400);
            await shot("comments-list");
            await a.page.getByTestId("collab-comments-row").first().click();
            await a.page.getByTestId("collab-comment-thread").waitFor();
            await b.page.keyboard.press("Escape");
            await sleep(500);
            await shot("comments-list-jumped", a);
        },
    );
    await step(
        "C4 Sam resolves it from the pin; the pin leaves both fields; the list's Resolved tab has it",
        async () => {
            await a.page.keyboard.press("Escape");
            await pin(b).first().click();
            await b.page.getByTestId("collab-comment-resolve").click();
            await until(
                "the pin gone from Alex's field",
                async () => (await pin(a).count()) === 0,
            );
            await b.page.keyboard.press("Escape");
            await until(
                "the pin gone from Sam's field",
                async () => (await pin(b).count()) === 0,
            );
            await a.page.getByTestId("collab-comments-list-button").click();
            await a.page.getByTestId("collab-comments-filter-resolved").click();
            await sleep(400);
            await shot("comment-resolved");
            await a.page.getByTestId("collab-comments-row").first().click();
            await a.page.getByTestId("collab-comment-reopen").waitFor();
            await sleep(400);
            await shot("comment-resolved-thread", a);
        },
    );
}

async function main() {
    await startReferee();
    const dots =
        process.env.DOTS ||
        path.join(desktop, "electron/database/migrations/_blank.dots");
    const work = path.join(OUT, "Fall Show.dots");
    fs.copyFileSync(dots, work);

    const a = await launch("a", 0, work);
    const b = await launch("b", W, null);
    startRecording();
    await sleep(2500);
    let link = null;
    try {
        await step(
            "1 Settings: Collaboration on in both windows, names Alex (left) and Sam (right)",
            async () => {
                await waitForEditor(a);
                await turnOnCollaboration(a, "Alex");
                await turnOnCollaboration(b, "Sam");
                await shot("both-before-session");
            },
        );

        await step(
            "2 Alex: File > Make Collaborative… uploads the show and shows the invite link",
            async () => {
                await menu(a, "Make Collaborative…");
                const dialog = a.page.getByRole("dialog");
                await dialog.waitFor({ timeout: 10000 });
                await shot("make-dialog", a);
                await dialog
                    .getByRole("button", { name: "Make collaborative" })
                    .click();
                const invite = a.page.getByTestId("collab-invite-link");
                await invite.waitFor({ timeout: 45000 });
                link = (await invite.innerText()).trim();
                await shot("invite-link");
                await a.page.getByRole("button", { name: "Done" }).click();
                return { link: link.replace(/#.*/, "#…") };
            },
        );

        await step(
            "3 Sam: Join Session… with the link; both say Live and show each other's avatar",
            async () => {
                if (!link) throw new Error("no link from step 2");
                await b.page.getByTestId("launchpage-collab-join").click();
                const dialog = b.page.getByRole("dialog");
                await dialog.waitFor();
                await b.page.locator("#collab-join-link").fill(link);
                if (STEPS === "watch")
                    await b.page.getByTestId("collab-join-role-watch").click();
                await shot("join-dialog", b);
                await dialog
                    .getByRole("button", { name: "Join", exact: true })
                    .click();
                await chipLive(b);
                await chipLive(a);
                await until(
                    "two avatars in each window",
                    async () =>
                        (await a.page.getByTestId("collab-avatar").count()) >=
                            1 &&
                        (await b.page.getByTestId("collab-avatar").count()) >=
                            1,
                    15000,
                );
                await sleep(1500);
                await shot("both-live");
                return { a: await collab(a), b: await collab(b) };
            },
        );

        if (STEPS === "watch") {
            await watchSteps(a, b);
            return;
        }
        if (STEPS === "claims") {
            await claimSteps(a, b);
            throw CLAIMS_DONE;
        }

        await step(
            "4a Alex selects performers and runs Align vertically (a command); Sam sees it",
            async () => {
                await goToPage(a, 2);
                await goToPage(b, 2);
                const before = await positions(b, BEATS);
                // The U row and most of the B row on page 2
                await boxSelect(a, 95, 398, 745, 470);
                await shot("a-selected", a);
                await palette(a, "Align vertically");
                const moved = await sawMove(b, before);
                await sleep(800);
                await shot("align-seen-in-b");
                const seq = await converged(a, b);
                return {
                    movedInB: moved.length,
                    marchers: await samePositions(a, b),
                    ...seq,
                };
            },
        );

        await step(
            "4b Alex drags performers on the field (sent as its row changes); Sam sees it without a reload",
            async () => {
                await dismissToasts(a);
                const before = await positions(b, BEATS);
                // The M row on page 2, dragged down 60 px from M1
                await boxSelect(a, 238, 478, 645, 506);
                await drag(a, 251, 494, 251, 590);
                const dropped = Date.now();
                const moved = await sawMove(b, before, 30000);
                const seenAfterMs = Date.now() - dropped;
                await sleep(800);
                await shot("drag-seen-in-b");
                const seq = await converged(a, b);
                return {
                    movedInB: moved.length,
                    // From the drop returning to Sam's resolver showing it (polled)
                    seenAfterMs,
                    marchers: await samePositions(a, b),
                    ...seq,
                    statsA: (await collab(a))?.stats ?? null,
                    statsB: (await collab(b))?.stats ?? null,
                    toastsA: await toasts(a),
                };
            },
        );

        await step(
            "5 Sam: Create page at playhead (F) in page 3; Alex sees the new page",
            async () => {
                await emptyClick(b);
                const pagesBefore = await a.page
                    .locator("[data-timeline-range-page]")
                    .count();
                await goToPage(b, 3);
                await seekInPage(b, 3, 0.5);
                await b.page.keyboard.press("f");
                const pagesAfter = await until(
                    "A to show one more page",
                    async () => {
                        const n = await a.page
                            .locator("[data-timeline-range-page]")
                            .count();
                        return n > pagesBefore ? n : false;
                    },
                    30000,
                );
                await sleep(800);
                await shot("page-added-seen-in-a");
                const seq = await converged(a, b);
                return {
                    pagesBefore,
                    pagesAfter,
                    ...seq,
                    toastsB: await toasts(b),
                };
            },
        );

        if (STEPS === "comments") await commentSteps(a, b);

        if (STEPS === "all") {
            await step(
                "6a Presence: Sam's pointer and selection show in Alex's window",
                async () => {
                    await goToPage(a, 2);
                    await goToPage(b, 2);
                    await emptyClick(a);
                    await boxSelect(b, 70, 525, 760, 575); // B selects the T row
                    for (let i = 0; i <= 10; i++)
                        await b.page.mouse.move(200 + i * 40, 300 + i * 10, {
                            steps: 3,
                        });
                    const halos = await until(
                        "B's halos in A",
                        async () => {
                            const n = await a.page
                                .getByTestId("collab-field-halo")
                                .count();
                            return n > 0 ? n : false;
                        },
                        10000,
                    );
                    const cursor = await until(
                        "B's pointer in A",
                        async () =>
                            (await a.page
                                .getByTestId("collab-field-cursor")
                                .count()) > 0,
                        10000,
                    );
                    await sleep(500);
                    await shot("presence-pointer-halos");
                    return { halosInA: halos, cursorInA: cursor };
                },
            );

            await step(
                "6b Presence: Sam goes to another page; Alex sees Sam's playhead and page dot",
                async () => {
                    await goToPage(b, 4);
                    await b.page.mouse.move(600, 350, { steps: 5 });
                    const dot = await until(
                        "B's page dot or playhead in A",
                        async () => {
                            const dots = await a.page
                                .getByTestId("collab-timeline-page-dot")
                                .count();
                            const heads = await a.page
                                .getByTestId("collab-timeline-playhead")
                                .count();
                            return dots + heads > 0 ? { dots, heads } : false;
                        },
                        10000,
                    );
                    await sleep(500);
                    await shot("presence-page");
                    return dot;
                },
            );

            await step(
                "6c Presence: Alex clicks Sam's avatar to follow; Alex's view jumps to Sam's page",
                async () => {
                    const avatar = a.page.getByTestId("collab-avatar").first();
                    await avatar.hover();
                    await sleep(700);
                    await shot("avatar-tooltip", a);
                    await avatar.click();
                    await a.page.mouse.move(640, 700);
                    await a.page
                        .getByTestId("collab-follow-bar")
                        .waitFor({ timeout: 10000 });
                    const pageText = (who) =>
                        who.page
                            .locator("text=/^Pg \\d+/")
                            .first()
                            .innerText()
                            .catch(() => "");
                    const onPage = await until(
                        "A on B's page",
                        async () => {
                            const [ta, tb] = [
                                await pageText(a),
                                await pageText(b),
                            ];
                            const pa = ta.match(/Pg (\d+)/)?.[1];
                            return pa && pa === tb.match(/Pg (\d+)/)?.[1]
                                ? { a: ta, b: tb }
                                : false;
                        },
                        10000,
                    );
                    await sleep(500);
                    await shot("following-b");
                    return onPage;
                },
            );

            await step(
                "6d Presence: Sam plays; Alex, following, plays along",
                async () => {
                    const timeA = () =>
                        a.page
                            .locator("text=/\\d\\d:\\d\\d\\.\\d\\d\\d/")
                            .first()
                            .innerText();
                    const t0 = await timeA();
                    await b.page.getByTestId("timeline-play").first().click();
                    const t1 = await until(
                        "A's clock to move",
                        async () => {
                            const t = await timeA();
                            return t !== t0 ? t : false;
                        },
                        10000,
                    );
                    await sleep(2500);
                    await shot("b-plays-a-follows");
                    const t2 = await timeA();
                    await b.page.getByTestId("timeline-play").first().click();
                    await sleep(800);
                    await a.page.keyboard.press("Escape");
                    await sleep(500);
                    return {
                        t0,
                        t1,
                        t2,
                        followBarAfterEsc: await a.page
                            .getByTestId("collab-follow-bar")
                            .count(),
                    };
                },
            );

            await step(
                "7a Undo: Alex aligns, then Ctrl+Z; both windows go back",
                async () => {
                    await goToPage(a, 2);
                    await goToPage(b, 2);
                    await emptyClick(b);
                    const before = await positions(b, BEATS);
                    // Part of the T row and the M row Alex dragged down
                    await boxSelect(a, 238, 540, 645, 605);
                    await palette(a, "Align vertically");
                    await sawMove(b, before);
                    await converged(a, b);
                    await shot("a-aligned-before-undo");
                    const after = await positions(b, BEATS);
                    await sleep(1200);
                    await a.page.keyboard.press("Control+z");
                    await sawMove(b, after);
                    const back = changedIds(before, await positions(b, BEATS));
                    await sleep(600);
                    await shot("a-undid");
                    const seq = await converged(a, b);
                    if (back.length)
                        throw new Error(
                            `${back.length} marchers didn't go back in B`,
                        );
                    return { reverted: true, ...seq };
                },
            );

            await step(
                "7b Undo: Alex edits, Sam edits after; Alex's Undo is greyed out and says why",
                async () => {
                    await boxSelect(a, 238, 540, 645, 605);
                    const before = await positions(b, BEATS);
                    await palette(a, "Align vertically");
                    await sawMove(b, before);
                    await converged(a, b);
                    const own = await collab(a);
                    // Sam's edit after Alex's: a nudge of Sam's own selection (the U line)
                    await emptyClick(a);
                    await boxSelect(b, 95, 420, 745, 450);
                    const mid = await positions(a, BEATS);
                    await b.page.keyboard.press("ArrowUp");
                    await sawMove(a, mid, 30000);
                    await converged(a, b);
                    const status = await collab(a);
                    // Ctrl+Z says why in a toast; the greyed-out title bar Undo says it when pressed
                    await a.page.keyboard.press("Control+z");
                    const keySaid = await until(
                        "a toast saying why",
                        async () => {
                            const said = await toasts(a);
                            return /only your own newest change/.test(said)
                                ? said
                                : false;
                        },
                        5000,
                    ).catch(() => null);
                    await sleep(600);
                    await shot("undo-key-refused");
                    await dismissToasts(a);
                    const undo = a.page
                        .getByRole("button", { name: /^Undo/ })
                        .first();
                    await undo.click({ force: true });
                    await sleep(900);
                    const bubble = await a.page
                        .getByText("You can undo only your own newest change", {
                            exact: false,
                        })
                        .first()
                        .isVisible()
                        .catch(() => false);
                    await shot("undo-refused");
                    const after = await collab(a);
                    if (!bubble)
                        throw new Error(
                            "no reason shown for the greyed-out Undo",
                        );
                    if (!keySaid) throw new Error("Ctrl+Z said nothing");
                    if (after.confirmed !== status.confirmed)
                        throw new Error("something was undone");
                    return {
                        canUndoAfterOwnEdit: own.canUndo,
                        canUndoAfterSamEdit: status.canUndo,
                        keySaid,
                        buttonSaid: bubble,
                        confirmed: after.confirmed,
                    };
                },
            );

            await step(
                "8a Same moment: both align at once; both windows end with the same show (checksums match)",
                async () => {
                    await emptyClick(a);
                    await emptyClick(b);
                    await dismissToasts(a);
                    await dismissToasts(b);
                    const noticesBefore = [
                        (await notices(a)).length,
                        (await notices(b)).length,
                    ];
                    await boxSelect(a, 70, 540, 232, 565); // Alex: the left of the T row
                    await boxSelect(b, 70, 415, 850, 470); // Sam: the U line and the B row's last three
                    const before = await collab(a);
                    await Promise.all([
                        palette(a, "Align horizontally"),
                        palette(b, "Align vertically"),
                    ]);
                    await sleep(1500);
                    const seq = await converged(a, b, 45000);
                    await shot("concurrent-converged");
                    return {
                        before: before.confirmed,
                        ...seq,
                        marchers: await samePositions(a, b),
                        noticesA: (await notices(a)).slice(noticesBefore[0]),
                        noticesB: (await notices(b)).slice(noticesBefore[1]),
                    };
                },
            );

            await step(
                "8b Same moment: both drag at once; one drag is kept, the other is refused and said so",
                async () => {
                    await dismissToasts(a);
                    await dismissToasts(b);
                    const noticesBefore = [
                        (await notices(a)).length,
                        (await notices(b)).length,
                    ];
                    await boxSelect(a, 238, 555, 745, 590); // Alex: the merged line from 7b
                    // Sam's U line is still selected from 8a. Where to grab: each window draws the
                    // other's selection, at the same place on the same page
                    await sleep(800);
                    const grabA = (await haloCenters(b))[0];
                    const grabB = (await haloCenters(a))[0];
                    if (!grabA || !grabB)
                        throw new Error("no selection to grab");
                    await Promise.all([
                        drag(a, grabA.x, grabA.y, grabA.x, grabA.y + 45),
                        drag(b, grabB.x, grabB.y, grabB.x, grabB.y - 45),
                    ]);
                    const said = await until(
                        "a toast saying a change wasn't kept",
                        async () => {
                            const [ta, tb] = [await toasts(a), await toasts(b)];
                            return /change .* kept|same moment/i.test(ta + tb)
                                ? { toastsA: ta, toastsB: tb }
                                : false;
                        },
                        15000,
                    ).catch(() => null);
                    await sleep(500);
                    await shot("concurrent-drags");
                    const seq = await converged(a, b, 45000);
                    return {
                        ...seq,
                        marchers: await samePositions(a, b),
                        said,
                        noticesA: (await notices(a)).slice(noticesBefore[0]),
                        noticesB: (await notices(b)).slice(noticesBefore[1]),
                    };
                },
            );
        }
    } catch (error) {
        if (error !== CLAIMS_DONE) throw error;
    } finally {
        fs.writeFileSync(
            path.join(OUT, "results.json"),
            JSON.stringify(results, null, 2),
        );
        for (const who of [a, b])
            fs.writeFileSync(
                path.join(OUT, `app-${who.name}.log`),
                who.logs.join("\n"),
            );
        await stopRecording();
        for (const who of [a, b]) await who.app.close().catch(() => {});
        for (const child of children) {
            try {
                process.kill(-child.pid, "SIGTERM");
            } catch {
                /* gone */
            }
        }
    }
    const failed = results.filter((r) => !r.ok).length;
    log(
        `results: ${results.length - failed} ok, ${failed} failed (${OUT}/results.json)`,
    );
    process.exit(failed ? 1 : 0);
}

main().catch((error) => {
    console.error("SCENARIO FAILED:", error);
    process.exit(1);
});
