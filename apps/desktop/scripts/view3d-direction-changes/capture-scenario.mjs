// No leg switch (direction change catalog): record the whole test show at half speed, following one lane.
// Config in /scenario/config.json: { follow: marcherId, mode: "third"|..., seconds, probe, clip }.
// /mnt/ssd/crab-reverse/noleg/make_show.py builds the show.
import fs from "node:fs";
export default async ({ page, app, shot, record, step }) => {
    const cfg = JSON.parse(fs.readFileSync("/scenario/config.json", "utf8"));
    let view3d;
    let logs = [];
    const bakedSince = async (n) => {
        for (
            let i = 0;
            i < 200 && !logs.slice(n).some((l) => l.includes("baked"));
            i++
        )
            await view3d.waitForTimeout(500);
        await view3d.waitForTimeout(3000);
    };
    const front3d = async () => {
        await app.evaluate(({ BrowserWindow }) => {
            const w = BrowserWindow.getAllWindows().find((x) =>
                x.getURL().includes("view=3d"),
            );
            w.show();
            w.focus();
        });
        await view3d.waitForTimeout(800);
    };
    await step("open the 3D View at high quality", async () => {
        const confirm = page.getByRole("button", { name: "Confirm" });
        if (await confirm.isVisible({ timeout: 8000 }).catch(() => false)) {
            await confirm.click();
            await page.waitForTimeout(4000);
        }
        await page
            .getByRole("button", { name: "Got it" })
            .click({ timeout: 2000 })
            .catch(() => {});
        await page.waitForFunction(
            () => (window.fieldTest?.marchers?.() ?? []).length > 0,
            null,
            { timeout: 90000 },
        );
        const opened = app.waitForEvent("window");
        await page
            .getByRole("button", { name: "Open 3D View" })
            .first()
            .click();
        view3d = await opened;
        view3d.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
        view3d.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));
        await view3d.waitForLoadState("domcontentloaded");
        await app.evaluate(({ BrowserWindow }) => {
            const w = BrowserWindow.getAllWindows().find((x) =>
                x.getURL().includes("view=3d"),
            );
            w.setBounds({ x: 0, y: 0, width: 1600, height: 1000 });
            w.show();
            w.focus();
        });
        await view3d.getByTestId("view3d-scene").waitFor({ timeout: 60000 });
        await view3d
            .getByRole("button", { name: "Got it" })
            .click({ timeout: 3000 })
            .catch(() => {});
        await bakedSince(0);
        await view3d.evaluate(() => {
            localStorage.setItem("view3d.quality", "high");
        });
        logs = [];
        await view3d.reload();
        await view3d.getByTestId("view3d-scene").waitFor({ timeout: 60000 });
        await view3d
            .getByRole("button", { name: "Got it" })
            .click({ timeout: 3000 })
            .catch(() => {});
        await bakedSince(0);
        const r = await view3d.evaluate(() => {
            const gl = document.createElement("canvas").getContext("webgl2");
            const e = gl.getExtension("WEBGL_debug_renderer_info");
            return gl.getParameter(e.UNMASKED_RENDERER_WEBGL);
        });
        console.log(
            "note WEBGL " +
                r +
                " quality=" +
                (await view3d
                    .getByTestId("view3d-scene")
                    .getAttribute("data-quality")),
        );
    });
    await step("follow the lane, half speed", async () => {
        await front3d();
        if (cfg.cam) {
            await view3d.getByTestId("view3d-camera-menu").click();
            await view3d
                .getByTestId("view3d-camera-picker")
                .locator(`[data-value="${cfg.cam}"]`)
                .click();
            await view3d.waitForTimeout(2000);
        }
        if (cfg.follow)
            await view3d.evaluate(
                ([id, mode]) => window.view3dFollowTest.follow(id, mode),
                [cfg.follow, cfg.mode ?? "third"],
            );
        if (cfg.zoom) {
            const [zx, zy] = cfg.zat ?? [800, 500];
            await view3d.mouse.move(zx, zy);
            for (let i = 0; i < Math.abs(cfg.zoom); i++) {
                await view3d.mouse.wheel(0, cfg.zoom > 0 ? -120 : 120);
                await view3d.waitForTimeout(100);
            }
        }
        await view3d.waitForTimeout(2500);
        const speed = view3d.getByRole("button", { name: /Playback speed/ });
        for (let i = 0; i < 8; i++) {
            const label =
                (await speed.getAttribute("aria-label").catch(() => "")) ||
                (await speed.textContent());
            if (/0\.5×|½/.test(label ?? "")) {
                console.log("note speed " + label);
                break;
            }
            await speed.click();
            await view3d.waitForTimeout(300);
        }
        await view3d.mouse.move(1590, 500);
        await view3d.waitForTimeout(800);
    });
    await shot("framing", { locator: view3d });
    if (cfg.probe) {
        // play a few seconds to see the framing while moving
        await view3d
            .getByRole("group", { name: "Playback" })
            .getByRole("button")
            .nth(1)
            .click();
        await view3d.waitForTimeout(cfg.probe * 1000);
        await shot("framing-moving", { locator: view3d });
        console.log(
            logs
                .filter((l) => /error/i.test(l))
                .slice(0, 5)
                .join("\n"),
        );
        return;
    }
    await step("play the show at half speed and record it", async () => {
        await front3d();
        await view3d.mouse.move(1590, 500);
        await record.start(cfg.clip ?? "noleg");
        const t0 = Date.now();
        await view3d
            .getByRole("group", { name: "Playback" })
            .getByRole("button")
            .nth(1)
            .click();
        console.log(
            "note play clicked at " +
                (Date.now() - t0) +
                " ms into the recording",
        );
        await view3d.mouse.move(1590, 500);
        await view3d.waitForTimeout((cfg.seconds ?? 360) * 1000);
        await record.stop();
    });
    console.log(
        logs
            .filter((l) => /error/i.test(l))
            .slice(0, 5)
            .join("\n"),
    );
};
