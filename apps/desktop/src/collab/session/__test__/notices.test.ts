import { describe, expect, it } from "vitest";
import { compareVersions, flowErrorText, noticeText } from "../notices";

const t = (key: string, params?: Record<string, string | number>) =>
    params ? `${key} ${JSON.stringify(params)}` : key;

describe("compareVersions", () => {
    it("compares dotted versions and prereleases", () => {
        expect(compareVersions("0.2.1", "0.2.0")).toBe(1);
        expect(compareVersions("0.2.0", "0.10.0")).toBe(-1);
        expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
        expect(compareVersions("0.2.0", "0.2.0-beta.8")).toBe(1);
        expect(compareVersions("0.2.0-beta.10", "0.2.0-beta.9")).toBe(1);
    });
});

describe("flowErrorText", () => {
    it("says which version a session needs (ADR 0026 §11)", () => {
        expect(
            flowErrorText(
                {
                    ok: false,
                    kind: "refused",
                    code: "version_mismatch",
                    required: { appVersion: "0.3.0", fileVersion: "25" },
                    appVersion: "0.2.0",
                },
                t,
            ),
        ).toBe('collab.version.needsNewer {"version":"0.3.0","yours":"0.2.0"}');
        expect(
            flowErrorText(
                {
                    ok: false,
                    kind: "refused",
                    code: "version_mismatch",
                    required: { appVersion: "0.1.0", fileVersion: "25" },
                    appVersion: "0.2.0",
                },
                t,
            ),
        ).toBe("collab.version.olderSession");
    });

    it("says nothing when the person cancelled", () => {
        expect(flowErrorText({ ok: false, kind: "cancelled" }, t)).toBeNull();
    });
});

describe("noticeText", () => {
    it("words a stale base and other rejections", () => {
        expect(
            noticeText({ kind: "rejected", code: "stale_base", label: "" }, t)
                ?.text,
        ).toBe("collab.notice.staleBase");
        expect(
            noticeText({ kind: "rejected", code: "too_large", label: "" }, t)
                ?.text,
        ).toBe("collab.notice.rejected");
    });

    it("keeps routine reloads and leaving quiet", () => {
        expect(
            noticeText({ kind: "reloaded", because: "reordered" }, t),
        ).toBeNull();
        expect(noticeText({ kind: "ended", code: "left" }, t)).toBeNull();
    });

    it("says the session was left when an entry failed here", () => {
        expect(noticeText({ kind: "ended", code: "entry_failed" }, t)).toEqual({
            text: "collab.notice.entryFailed",
            warning: true,
        });
    });
});
