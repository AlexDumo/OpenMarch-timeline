import { app } from "electron";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

export interface StoreLike<
    T extends Record<string, any> = Record<string, any>,
> {
    get<K extends keyof T>(key: K): T[K];
    get<K extends keyof T>(
        key: K,
        defaultValue: NonNullable<T[K]>,
    ): NonNullable<T[K]>;
    get(key: string, defaultValue?: unknown): unknown;
    set<K extends keyof T>(key: K, value: T[K]): void;
    set(key: string, value: unknown): void;
    delete<K extends keyof T>(key: K): void;
    delete(key: string): void;
}

export interface JsonStoreOptions<T extends Record<string, any>> {
    name?: string;
    defaults?: Partial<T>;
}

/**
 * Lightweight, lazy-loading JSON store compatible with electron-store's
 * `<userData>/<name>.json` files without pulling in `conf`/`ajv`/`semver` on startup.
 */
export class JsonStore<
    T extends Record<string, any> = Record<string, any>,
> implements StoreLike<T> {
    private readonly name: string;
    private readonly defaults: Partial<T>;
    private filePath: string | null = null;
    private cache: Record<string, unknown> | null = null;

    constructor(options: JsonStoreOptions<T> = {}) {
        this.name = options.name ?? "config";
        this.defaults = options.defaults ?? {};
    }

    private resolveFilePath(): string {
        if (!this.filePath) {
            this.filePath = path.join(
                app.getPath("userData"),
                `${this.name}.json`,
            );
        }
        return this.filePath;
    }

    private load(): Record<string, unknown> {
        if (this.cache !== null) return this.cache;

        const targetPath = this.resolveFilePath();
        let parsed: Record<string, unknown> = {};
        try {
            const raw = fs.readFileSync(targetPath, "utf8");
            const data = JSON.parse(raw);
            if (data && typeof data === "object" && !Array.isArray(data)) {
                parsed = data as Record<string, unknown>;
            }
        } catch {
            // File does not exist yet or is unreadable; start from defaults.
        }

        this.cache = { ...this.defaults, ...parsed };
        return this.cache;
    }

    private save(data: Record<string, unknown>): void {
        const targetPath = this.resolveFilePath();
        const dir = path.dirname(targetPath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        const serialized = JSON.stringify(data, null, "\t");
        const tempPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`;
        try {
            fs.writeFileSync(tempPath, serialized, "utf8");
            fs.renameSync(tempPath, targetPath);
        } catch {
            try {
                if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
            } catch {
                // best-effort cleanup
            }
            fs.writeFileSync(targetPath, serialized, "utf8");
        }
    }

    get<K extends keyof T>(key: K): T[K];
    get<K extends keyof T>(
        key: K,
        defaultValue: NonNullable<T[K]>,
    ): NonNullable<T[K]>;
    get(key: string, defaultValue?: unknown): unknown;
    get(key: string, defaultValue?: unknown): unknown {
        const data = this.load();
        const value = data[key];
        return value === undefined ? defaultValue : value;
    }

    set<K extends keyof T>(key: K, value: T[K]): void;
    set(key: string, value: unknown): void;
    set(key: string, value: unknown): void {
        const data = this.load();
        if (value === undefined) {
            delete data[key];
        } else {
            data[key] = value;
        }
        this.save(data);
    }

    delete<K extends keyof T>(key: K): void;
    delete(key: string): void;
    delete(key: string): void {
        const data = this.load();
        if (key in data) {
            delete data[key];
            this.save(data);
        }
    }
}

const stores = new Map<string, JsonStore<any>>();

/**
 * Returns a shared JsonStore instance for the given store name so reads and
 * writes across main-process modules stay coherent without redundant disk I/O.
 */
export function getJsonStore<
    T extends Record<string, any> = Record<string, any>,
>(options: JsonStoreOptions<T> = {}): JsonStore<T> {
    const name = options.name ?? "config";
    const existing = stores.get(name);
    if (existing) return existing as JsonStore<T>;
    const created = new JsonStore<T>(options);
    stores.set(name, created);
    return created;
}
