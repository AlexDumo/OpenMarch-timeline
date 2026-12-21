// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
    startCollabServer,
    type RunningCollabServer,
} from "@openmarch/collab/node-server";
import { createSession, downloadSnapshot, CollabHttpError } from "../http";
import { preflightJoin } from "../preflight";
import { byteHash } from "../sessionFiles";
import { parseJoinLink } from "../../../../src/collab/session/joinLink";

/**
 * The main process's HTTP and preflight calls against the real in-memory referee
 * (`@openmarch/collab/node-server`) on a free localhost port.
 *
 * Known flake until the node server is fixed: it listens for a socket's messages only after its
 * async token check, so a `join` sent as the socket opens can be dropped under load and the join
 * cases then wait out the 15 s preflight timeout.
 */

let server: RunningCollabServer;

beforeAll(async () => {
    server = await startCollabServer({ port: 0, log: () => undefined });
});

afterAll(async () => {
    await server.close();
});

const show = new Uint8Array([83, 81, 76, 105, 116, 101, 0, 1, 2, 3]);

const join = (joinUrl: string, appVersion = "0.2.0", maxFileVersion = 25) =>
    preflightJoin({
        link: parseJoinLink(joinUrl)!,
        clientId: crypto.randomUUID(),
        userName: "Sam",
        appVersion,
        maxFileVersion,
        minFileVersion: 7,
    });

describe("the main process against the referee", () => {
    it("makes a session, joins it and downloads the show it was made from", async () => {
        const created = await createSession(server.origin, show, {
            appVersion: "0.2.0",
            fileVersion: "25",
            showName: "Fall Show — Movement 1",
            checksum: "abc",
        });
        expect(parseJoinLink(created.joinUrl)).toEqual(created.link);

        const checked = await join(created.joinUrl);
        expect(checked.kind).toBe("welcome");
        if (checked.kind !== "welcome") return;
        expect(checked.fileVersion).toBe("25");
        expect(checked.welcome.session.showName).toBe("Fall Show — Movement 1");

        const bytes = await downloadSnapshot(
            created.link,
            checked.welcome.snapshot.seq,
        );
        expect([...bytes]).toEqual([...show]);
        expect(byteHash(bytes)).toBe(
            checked.welcome.snapshot.byteHash.toLowerCase(),
        );
    });

    it("joins a session pinned to an older file version this app opens", async () => {
        const created = await createSession(server.origin, show, {
            appVersion: "0.2.0",
            fileVersion: "21",
            showName: "Older",
            checksum: "abc",
        });
        const checked = await join(created.joinUrl);
        expect(checked.kind).toBe("welcome");
        if (checked.kind === "welcome") expect(checked.fileVersion).toBe("21");
    });

    it("is refused with the versions the session needs", async () => {
        const created = await createSession(server.origin, show, {
            appVersion: "0.3.0",
            fileVersion: "25",
            showName: "Newer",
            checksum: "abc",
        });
        const checked = await join(created.joinUrl, "0.2.0");
        expect(checked).toMatchObject({
            kind: "refused",
            code: "version_mismatch",
            required: { appVersion: "0.3.0" },
        });
    });

    it("is refused with a wrong token, and a missing snapshot is an HTTP error", async () => {
        const created = await createSession(server.origin, show, {
            appVersion: "0.2.0",
            fileVersion: "25",
            showName: "Locked",
            checksum: "abc",
        });
        const wrong = `${server.origin}/s/${created.link.sessionId}#${"x".repeat(22)}`;
        expect(await join(wrong)).toMatchObject({
            kind: "refused",
            code: "bad_token",
        });
        await expect(
            downloadSnapshot(created.link, 999),
        ).rejects.toBeInstanceOf(CollabHttpError);
    });

    it("says the server can't be reached", async () => {
        const checked = await join(
            `http://127.0.0.1:1/s/0123456789#${"y".repeat(22)}`,
        );
        expect(checked.kind).toBe("network");
    });
});
