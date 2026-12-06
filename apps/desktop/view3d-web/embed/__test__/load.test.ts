import { describe, expect, it, vi } from "vitest";
import { fetchShow, isSqlite, NOT_A_SHOW, openShow } from "../load";

const sqliteBytes = () => {
    const bytes = new Uint8Array(100);
    bytes.set(new TextEncoder().encode("SQLite format 3\u0000"));
    return bytes;
};

const respond = (body: Uint8Array, status = 200) =>
    vi.fn(
        async () => new Response(body, { status }),
    ) as unknown as typeof fetch;

describe("isSqlite", () => {
    it("knows a SQLite file by its header", () => {
        expect(isSqlite(sqliteBytes())).toBe(true);
        expect(isSqlite(new TextEncoder().encode("<!doctype html>"))).toBe(
            false,
        );
        expect(isSqlite(new Uint8Array())).toBe(false);
    });
});

describe("fetchShow", () => {
    it("fetches with CORS and without cookies", async () => {
        const fetchImpl = respond(sqliteBytes());
        const bytes = await fetchShow("https://x.test/a.dots", fetchImpl);
        expect(bytes.length).toBe(100);
        expect(fetchImpl).toHaveBeenCalledWith("https://x.test/a.dots", {
            mode: "cors",
            credentials: "omit",
        });
    });

    it("says a refused or failed request is a download problem", async () => {
        const fetchImpl = vi.fn(async () => {
            throw new TypeError("Failed to fetch");
        }) as unknown as typeof fetch;
        await expect(
            fetchShow("https://x.test/a.dots", fetchImpl),
        ).rejects.toThrow("Couldn't download the show");
    });

    it.each([
        [404, "isn't available"],
        [410, "isn't available"],
        [500, "error 500"],
        [403, "error 403"],
    ])("explains HTTP %i", async (status, message) => {
        await expect(
            fetchShow(
                "https://x.test/a.dots",
                respond(new Uint8Array(), status),
            ),
        ).rejects.toThrow(message);
    });

    it("refuses a file that isn't SQLite", async () => {
        await expect(
            fetchShow(
                "https://x.test/a.dots",
                respond(new TextEncoder().encode("<html>")),
            ),
        ).rejects.toThrow(NOT_A_SHOW);
    });
});

describe("openShow", () => {
    const hostWith = (
        counts: Record<string, number>,
        open: () => Promise<void> = async () => {},
    ) => ({
        open: vi.fn(open),
        api: {
            sqlRead: vi.fn(async (sql: string) => {
                const table = /FROM (\w+)/.exec(sql)![1];
                if (!(table in counts))
                    throw new Error(`no such table: ${table}`);
                return { rows: [counts[table]] };
            }),
        },
    });

    it("counts the pages and performers", async () => {
        const host = hostWith({ pages: 12, marchers: 80 });
        await expect(openShow(host, sqliteBytes(), "x")).resolves.toEqual({
            pages: 12,
            marchers: 80,
        });
    });

    it("refuses a database that isn't a show", async () => {
        await expect(
            openShow(
                hostWith({}, async () => {
                    throw new Error("no such table: __drizzle_migrations");
                }),
                sqliteBytes(),
                "x",
            ),
        ).rejects.toThrow(NOT_A_SHOW);
        await expect(
            openShow(hostWith({ pages: 1 }), sqliteBytes(), "x"),
        ).rejects.toThrow(NOT_A_SHOW);
    });

    it("says when the show has nothing to play", async () => {
        await expect(
            openShow(hostWith({ pages: 0, marchers: 3 }), sqliteBytes(), "x"),
        ).rejects.toThrow("no pages");
    });

    it("says a failed migration is a damaged show", async () => {
        await expect(
            openShow(
                hostWith({}, async () => {
                    throw new Error("table `x` already exists");
                }),
                sqliteBytes(),
                "x",
            ),
        ).rejects.toThrow("may be damaged");
    });
});
