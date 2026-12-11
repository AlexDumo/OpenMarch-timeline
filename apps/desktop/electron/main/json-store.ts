import { app } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";

export interface JsonStoreOptions<T extends Record<string, unknown>> {
    /** File basename without `.json` extension (defaults to `"config"`). */
    name?: string;
    /** Default values returned when a key is not present on disk. */
    defaults?: Partial<T>;
    /** Override storage directory (primarily for tests). */
    cwd?: string;
}

/**
 * Lightweight, lazy-loading JSON key-value store compatible with `electron-store`'s
 * on-disk format (`<userData>/<name>.json`). Avoids loading `conf` / `ajv` / `semver`
 * at startup and guards against silent data loss on transient I/O or parse errors.
 */
export class JsonStore<
    T extends Record<string, unknown> = Record<string, unknown>,
> {
    private readonly name: string;
    private readonly defaults: Partial<T>;
    private readonly cwdOverride?: string;
    private resolvedPath: string | null = null;
    private data: Record<string, unknown> | null = null;
    /**
     * Set when loading the existing file failed due to an unexpected I/O error
     * (anything other than `ENOENT` or JSON corruption). While true, writes are
     * refused so a transient lock/permission failure never wipes user data.
     */
    private unreadable = false;

    constructor(options: JsonStoreOptions<T> = {}) {
        this.name = options.name ?? "config";
        this.defaults = options.defaults ? { ...options.defaults } : {};
        this.cwdOverride = options.cwd;
    }

    get path(): string {
        if (!this.resolvedPath) {
            const dir = this.cwdOverride ?? app.getPath("userData");
            this.resolvedPath = path.join(dir, `${this.name}.json`);
        }
        return this.resolvedPath;
    }

    private ensureLoaded(): Record<string, unknown> {
        if (this.data !== null) return this.data;

        const filePath = this.path;
        let raw: string;
        try {
            raw = fs.readFileSync(filePath, "utf8");
        } catch (error) {
            const code = (error as NodeJS.ErrnoException)?.code;
            if (code === "ENOENT") {
                this.data = { ...this.defaults };
                this.unreadable = false;
                return this.data;
            }
            console.error(
                `[JsonStore] Failed to read "${filePath}" (${code ?? "unknown"}); refusing to overwrite:`,
                error,
            );
            this.data = { ...this.defaults };
            this.unreadable = true;
            return this.data;
        }

        try {
            const parsed: unknown = JSON.parse(raw);
            if (
                parsed === null ||
                typeof parsed !== "object" ||
                Array.isArray(parsed)
            ) {
                throw new SyntaxError("Expected a JSON object");
            }
            this.data = {
                ...this.defaults,
                ...(parsed as Record<string, unknown>),
            };
            this.unreadable = false;
        } catch (error) {
            console.error(
                `[JsonStore] Corrupt JSON in "${filePath}"; backing up before resetting to defaults:`,
                error,
            );
            this.backupCorruptFile(filePath);
            this.data = { ...this.defaults };
            this.unreadable = false;
        }
        return this.data;
    }

    private backupCorruptFile(filePath: string): void {
        const backupPath = `${filePath}.corrupt-${Date.now()}.bak`;
        try {
            fs.copyFileSync(filePath, backupPath);
        } catch (backupError) {
            console.error(
                `[JsonStore] Failed to back up corrupt file "${filePath}":`,
                backupError,
            );
        }
    }

    private persist(): void {
        if (this.unreadable || this.data === null) return;
        const filePath = this.path;
        const dir = path.dirname(filePath);
        const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
        const serialized = `${JSON.stringify(this.data, null, "\t")}\n`;
        try {
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(tmpPath, serialized, "utf8");
            fs.renameSync(tmpPath, filePath);
        } catch (error) {
            try {
                fs.rmSync(tmpPath, { force: true });
            } catch {
                // ignore cleanup failure
            }
            console.error(`[JsonStore] Failed to write "${filePath}":`, error);
        }
    }

    get<K extends keyof T>(key: K): T[K];
    get<K extends keyof T>(key: K, defaultValue: T[K]): T[K];
    get(key: string): unknown;
    get<V>(key: string, defaultValue: V): V;
    get(key: string, defaultValue?: unknown): unknown {
        const data = this.ensureLoaded();
        if (Object.prototype.hasOwnProperty.call(data, key)) {
            const value = data[key];
            return value === undefined ? defaultValue : value;
        }
        return defaultValue;
    }

    set<K extends keyof T>(key: K, value: T[K]): void;
    set(key: string, value: unknown): void;
    set(object: Partial<T>): void;
    set(keyOrObject: keyof T | string | Partial<T>, value?: unknown): void {
        const data = this.ensureLoaded();
        if (this.unreadable) {
            console.error(
                `[JsonStore] Skipping write to "${this.path}" because initial read failed.`,
            );
            return;
        }
        if (typeof keyOrObject === "object" && keyOrObject !== null) {
            for (const [k, v] of Object.entries(keyOrObject)) {
                if (v === undefined) {
                    delete data[k];
                } else {
                    data[k] = v;
                }
            }
        } else {
            const key = String(keyOrObject);
            if (value === undefined) {
                delete data[key];
            } else {
                data[key] = value;
            }
        }
        this.persist();
    }

    has(key: keyof T | string): boolean {
        const data = this.ensureLoaded();
        return Object.prototype.hasOwnProperty.call(data, String(key));
    }

    delete(key: keyof T | string): void {
        const data = this.ensureLoaded();
        if (this.unreadable) return;
        const k = String(key);
        if (!Object.prototype.hasOwnProperty.call(data, k)) return;
        delete data[k];
        this.persist();
    }

    clear(): void {
        this.ensureLoaded();
        if (this.unreadable) return;
        this.data = { ...this.defaults };
        this.persist();
    }

    get size(): number {
        return Object.keys(this.ensureLoaded()).length;
    }

    get store(): T {
        return { ...this.ensureLoaded() } as T;
    }

    set store(value: T) {
        this.ensureLoaded();
        if (this.unreadable) return;
        this.data = { ...value };
        this.persist();
    }
}

let sharedConfigStore: JsonStore | null = null;

/** Shared `config.json` store so main modules never parse the same file multiple times. */
export function getAppConfigStore(): JsonStore {
    sharedConfigStore ??= new JsonStore();
    return sharedConfigStore;
}

export default JsonStore;
