import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { JsonStore } from "../json-store";

let mockUserDataDir = "";

vi.mock("electron", () => ({
    app: {
        getPath: (name: string) => {
            if (name === "userData") return mockUserDataDir;
            return mockUserDataDir;
        },
    },
}));

describe("JsonStore", () => {
    beforeEach(() => {
        mockUserDataDir = fs.mkdtempSync(
            path.join(os.tmpdir(), "openmarch-json-store-"),
        );
    });

    afterEach(() => {
        fs.rmSync(mockUserDataDir, { recursive: true, force: true });
    });

    it("loads lazily and reads/writes electron-store compatible <name>.json files", () => {
        const storePath = path.join(mockUserDataDir, "config.json");
        const store = new JsonStore<{ theme?: string; count?: number }>({
            defaults: { theme: "dark" },
        });

        expect(fs.existsSync(storePath)).toBe(false);
        expect(store.get("theme")).toBe("dark");
        expect(store.get("count", 42)).toBe(42);

        store.set("theme", "light");
        store.set("count", 7);

        expect(fs.existsSync(storePath)).toBe(true);
        const onDisk = JSON.parse(fs.readFileSync(storePath, "utf8"));
        expect(onDisk).toEqual({ theme: "light", count: 7 });

        // Fresh instance reads persisted values from disk
        const reloaded = new JsonStore<{ theme?: string; count?: number }>();
        expect(reloaded.get("theme")).toBe("light");
        expect(reloaded.get("count")).toBe(7);

        reloaded.delete("count");
        expect(reloaded.get("count")).toBeUndefined();
    });

    it("recovers gracefully from corrupt JSON on disk", () => {
        const storePath = path.join(mockUserDataDir, "recent.json");
        fs.writeFileSync(storePath, "{not-valid-json", "utf8");

        const store = new JsonStore<{ recentFiles: string[] }>({
            name: "recent",
            defaults: { recentFiles: [] },
        });
        expect(store.get("recentFiles")).toEqual([]);
    });
});
