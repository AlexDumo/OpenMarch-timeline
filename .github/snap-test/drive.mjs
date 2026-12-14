// TEMPORARY: drives the installed Snap over CDP for the Snap test.
// node drive.mjs <step> [path]  — prints one JSON line per result and saves <step>.png.
//   info          renderer, update state, documents folder, open show
//   create PATH   makes a new show at PATH
//   open PATH     opens the show at PATH
//   edit-save     changes the open show and saves it
//   open-dialog   presses the app's Open (the dialog itself is checked from run.sh)
import { createRequire } from "node:module";

const require = createRequire(
    `${process.env.GITHUB_WORKSPACE}/apps/desktop/package.json`,
);
const { chromium } = require("@playwright/test");
const [step, arg] = process.argv.slice(2);
const out = `${process.env.RUNNER_TEMP}/results`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const print = (what, value) =>
    console.log(step, what, JSON.stringify(value ?? null));

// A step that hangs is reported and the test moves on
setTimeout(() => {
    print("error", "step timed out after 120 s");
    process.exit(2);
}, 120_000).unref();

let browser;
for (let i = 0; i < 90 && !browser; i++) {
    try {
        browser = await chromium.connectOverCDP("http://127.0.0.1:9333");
    } catch {
        await sleep(1000);
    }
}
if (!browser) {
    print("error", "no CDP after 90 s");
    process.exit(1);
}
// The main window: a show also opens a "3D View" window, which has no show controls
const mainPage = async () => {
    for (let i = 0; i < 60; i++) {
        const pages = browser
            .contexts()
            .flatMap((c) => c.pages())
            .filter((p) => !p.url().startsWith("devtools"));
        for (const page of pages) {
            try {
                await page.waitForLoadState("domcontentloaded");
                const isMain = await page.evaluate(
                    () =>
                        !!window.electron?.databaseGetPath &&
                        !document.title.startsWith("3D View"),
                );
                if (isMain) return page;
            } catch {
                // reloading
            }
        }
        await sleep(1000);
    }
    throw new Error("no app window");
};
let page;
try {
    page = await mainPage();
} catch (e) {
    print("error", e.message);
    process.exit(1);
}
const call = (fn, a) => page.evaluate(fn, a);

try {
    if (step === "info") {
        print(
            "renderer",
            await call(() => {
                const gl = document
                    .createElement("canvas")
                    .getContext("webgl2");
                const ext = gl && gl.getExtension("WEBGL_debug_renderer_info");
                return gl && ext
                    ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)
                    : "no webgl";
            }),
        );
        let s;
        for (let i = 0; i < 30; i++) {
            s = await call(() => window.electron.updates?.getState());
            if (s && s.phase.kind !== "checking") break;
            await sleep(1000);
        }
        print("update", s);
        print(
            "documents",
            await call(() => window.electron.getDefaultDocumentsPath()),
        );
        print("showPath", await call(() => window.electron.databaseGetPath()));
        print(
            "audio",
            await call(async () => {
                const ctx = new AudioContext();
                await ctx.resume().catch(() => {});
                const r = { state: ctx.state, sampleRate: ctx.sampleRate };
                await ctx.close();
                return r;
            }),
        );
    } else if (step === "create") {
        print(
            "result",
            await call((p) => window.electron.databaseCreateAtPath(p), arg),
        );
        await sleep(5000);
        page = await mainPage();
        print("showPath", await call(() => window.electron.databaseGetPath()));
    } else if (step === "open") {
        print(
            "result",
            await call(async (p) => {
                try {
                    return await window.electron.openRecentFile(p);
                } catch (e) {
                    return `error: ${e.message}`;
                }
            }, arg),
        );
        await sleep(8000);
        page = await mainPage();
        print("showPath", await call(() => window.electron.databaseGetPath()));
        print(
            "refusal",
            await call(() => window.electron.takeLoadFileRefusal?.()),
        );
    } else if (step === "edit-save") {
        print(
            "edit",
            await call(async () => {
                const sql = (q) =>
                    window.electron.invoke("sql:proxy", q, [], "run");
                await sql("CREATE TABLE IF NOT EXISTS snap_test (note TEXT)");
                await sql(
                    "INSERT INTO snap_test VALUES ('saved from the Snap')",
                );
                return window.electron.workingCopy.getStatus();
            }),
        );
        print(
            "save",
            await call(async () => {
                await window.electron.workingCopy.saveNow();
                return window.electron.workingCopy.getStatus();
            }),
        );
    } else if (step === "open-dialog") {
        // Don't wait: the promise settles only when the dialog closes
        await call(() => {
            void window.electron.databaseLoad();
        });
        print("pressed", "Open");
    }
} catch (e) {
    print("error", e.message);
}
await page.screenshot({ path: `${out}/${step}.png` }).catch(() => {});
await browser.close().catch(() => {});
