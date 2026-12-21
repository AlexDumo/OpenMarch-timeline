import { describe, expect, it } from "vitest";
import {
    formatJoinLink,
    parseJoinLink,
    snapshotUrl,
    socketUrl,
    uploadUrl,
} from "../joinLink";
import {
    cleanUserName,
    collabServerUrl,
    DEFAULT_COLLAB_SERVER_URL,
    parseServerUrl,
} from "../settings";

const TOKEN = "AbCdEfGhIjKlMnOpQrStUv";

describe("parseJoinLink", () => {
    it("reads the origin, session and token", () => {
        expect(
            parseJoinLink(` http://127.0.0.1:8787/s/7K3M9QXT2B#${TOKEN}\n`),
        ).toEqual({
            origin: "http://127.0.0.1:8787",
            sessionId: "7K3M9QXT2B",
            token: TOKEN,
        });
    });

    it("refuses what isn't a join link", () => {
        for (const text of [
            "",
            "hello",
            `ftp://host/s/7K3M9QXT2B#${TOKEN}`,
            `http://host/s/7K3M9QXT2B`, // no token
            `http://host/s/7K3M9QXT2B#short`,
            `http://host/s/7K3M9QXTIL#${TOKEN}`, // I and L aren't Crockford
            `http://host/x/7K3M9QXT2B#${TOKEN}`,
            `http://user:pw@host/s/7K3M9QXT2B#${TOKEN}`,
        ])
            expect(parseJoinLink(text)).toBeNull();
    });

    it("builds the protocol's URLs from it", () => {
        const link = parseJoinLink(
            `https://collab.example/s/7K3M9QXT2B#${TOKEN}`,
        )!;
        expect(formatJoinLink(link)).toBe(
            `https://collab.example/s/7K3M9QXT2B#${TOKEN}`,
        );
        expect(socketUrl(link)).toBe(
            `wss://collab.example/sessions/7K3M9QXT2B/socket?token=${TOKEN}`,
        );
        expect(snapshotUrl(link, 200, "c1")).toBe(
            `https://collab.example/sessions/7K3M9QXT2B/snapshots/200?token=${TOKEN}&clientId=c1`,
        );
        expect(uploadUrl(link, "c1", 4)).toBe(
            `https://collab.example/sessions/7K3M9QXT2B/uploads/c1/4?token=${TOKEN}`,
        );
        expect(socketUrl({ ...link, origin: "http://127.0.0.1:8787" })).toMatch(
            /^ws:\/\/127\.0\.0\.1:8787\//,
        );
    });
});

describe("collab settings", () => {
    it("keeps only http(s) server origins", () => {
        expect(parseServerUrl("http://127.0.0.1:8787/")).toBe(
            "http://127.0.0.1:8787",
        );
        expect(parseServerUrl("javascript:alert(1)")).toBeNull();
        expect(parseServerUrl(42)).toBeNull();
        expect(collabServerUrl(undefined)).toBe(DEFAULT_COLLAB_SERVER_URL);
    });

    it("cleans names to one short line", () => {
        expect(cleanUserName("  Sam \n  Lee ")).toBe("Sam Lee");
        expect(cleanUserName("x".repeat(100))).toHaveLength(40);
        expect(cleanUserName(undefined)).toBe("");
    });
});
