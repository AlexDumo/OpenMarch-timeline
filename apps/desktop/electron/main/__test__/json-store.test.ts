// @vitest-environment node
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JsonStore } from "../json-store";

describe("JsonStore", () => {
    let tempDir: string;

    beforeEach(() => {
        tempDir = fs.mkdtempSync(
            path.join(os.tmpdir(), "openmarch-json-store-"),
        );
    });

    afterEach(() => {
        vi.restoreAllMocks();
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it("reads defaults when file does not exist and persists across instances", () => {
        const store = new JsonStore<{ theme: string; count?: number }>({
            name: "config",
            cwd: tempDir,
            defaults: { theme: "light" },
        });

        expect(store.size).toBe(1);
        expect(store.get("theme")).toBe("light");
        expect(store.get("count", 42)).toBe(42);
        expect(fs.existsSync(store.path)).toBe(false);

        store.set("theme", "dark");
        store.set({ count: 7 });
        expect(store.get("theme")).toBe("dark");
        expect(store.get("count")).toBe(7);

        const reloaded = new JsonStore<{ theme: string; count?: number }>({
            name: "config",
            cwd: tempDir,
        });
        expect(reloaded.get("theme")).toBe("dark");
        expect(reloaded.get("count")).toBe(7);

        reloaded.delete("count");
        expect(reloaded.has("count")).toBe(false);
    });

    it("backs up corrupt JSON before falling back to defaults", () => {
        const errorSpy = vi
            .spyOn(console, "error")
            .mockImplementation(() => {});
        const filePath = path.join(tempDir, "config.json");
        fs.writeFileSync(filePath, "{ not valid json", "utf8");

        const store = new JsonStore<{ theme: string }>({
            name: "config",
            cwd: tempDir,
            defaults: { theme: "light" },
        });

        expect(store.get("theme")).toBe("light");
        expect(errorSpy).toHaveBeenCalled();

        const backups = fs
            .readdirSync(tempDir)
            .filter((name) => name.startsWith("config.json.corrupt-"));
        expect(backups.length).toBe(1);
        expect(fs.readFileSync(path.join(tempDir, backups[0]), "utf8")).toBe(
            "{ not valid json",
        );
    });

    it("refuses to overwrite the file after an unexpected read I/O error", () => {
        const errorSpy = vi
            .spyOn(console, "error")
            .mockImplementation(() => {});
        const filePath = path.join(tempDir, "config.json");
        // A directory at the config path triggers EISDIR (unexpected I/O error, not ENOENT)
        fs.mkdirSync(filePath);

        const store = new JsonStore<{ databasePath?: string; theme?: string }>({
            name: "config",
            cwd: tempDir,
        });

        expect(store.get("databasePath")).toBeUndefined();
        store.set("theme", "dark");

        expect(fs.statSync(filePath).isDirectory()).toBe(true);
        expect(errorSpy).toHaveBeenCalled();
    });
});
