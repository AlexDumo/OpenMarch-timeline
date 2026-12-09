import { describe, expect, it } from "vitest";
import { embedCsp, headersFile, parseAllowedOrigins } from "../release";

describe("parseAllowedOrigins", () => {
    it("reads origins separated by commas or spaces, once each", () => {
        expect(
            parseAllowedOrigins(
                " https://community.openmarch.com, http://localhost:3175 https://community.openmarch.com/ ",
            ),
        ).toEqual(["https://community.openmarch.com", "http://localhost:3175"]);
        expect(parseAllowedOrigins(undefined)).toEqual([]);
        expect(parseAllowedOrigins("")).toEqual([]);
    });

    it("refuses anything that isn't a bare http(s) origin", () => {
        for (const bad of [
            "community.openmarch.com",
            "https://community.openmarch.com/shows",
            "ftp://files.example",
        ])
            expect(() => parseAllowedOrigins(bad)).toThrow(
                /VIEW3D_EMBED_ALLOWED_ORIGINS/,
            );
    });
});

describe("embedCsp", () => {
    const origins = ["https://community.openmarch.com"];
    const directive = (csp: string, name: string) =>
        csp
            .split("; ")
            .find((part) => part.startsWith(`${name} `))
            ?.split(" ")
            .slice(1);

    it("fetches only from itself and the show's site", () => {
        const csp = embedCsp(origins, { frameAncestors: true });
        expect(directive(csp, "default-src")).toEqual(["'self'"]);
        expect(directive(csp, "connect-src")).toEqual([
            "'self'",
            "https://community.openmarch.com",
            "blob:",
            "data:",
        ]);
        expect(directive(csp, "img-src")).toEqual(["'self'", "blob:", "data:"]);
        expect(directive(csp, "script-src")).toEqual([
            "'self'",
            "'wasm-unsafe-eval'",
        ]);
        expect(directive(csp, "frame-ancestors")).toEqual(origins);
    });

    it("leaves frame-ancestors out of a <meta> policy", () => {
        expect(
            directive(
                embedCsp(origins, { frameAncestors: false }),
                "frame-ancestors",
            ),
        ).toBeUndefined();
    });

    it("without origins, may be framed by no one", () => {
        expect(
            directive(
                embedCsp([], { frameAncestors: true }),
                "frame-ancestors",
            ),
        ).toEqual(["'none'"]);
    });
});

describe("headersFile", () => {
    it("is a Pages _headers file for every path", () => {
        const lines = headersFile(["https://community.openmarch.com"]).split(
            "\n",
        );
        const rule = lines.indexOf("/*");
        expect(rule).toBeGreaterThan(-1);
        expect(lines[rule + 1]).toMatch(
            /^ {2}Content-Security-Policy: default-src 'self';.*frame-ancestors https:\/\/community\.openmarch\.com$/,
        );
        expect(lines[rule + 2]).toBe("  X-Content-Type-Options: nosniff");
    });
});
