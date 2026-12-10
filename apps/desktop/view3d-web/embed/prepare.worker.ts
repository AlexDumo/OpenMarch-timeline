/**
 * TEMPORARY (see ../host.ts). Brings a show up to this build's file format
 * as the app does when it opens one (`openShowAt` in `web/worker/index.ts`,
 * `openShowDatabase` in Electron): a parked floor-model file is set back to
 * a timeline file, a page-era file (version 7, every show from OpenMarch
 * 0.1 and older) is converted to timelines, and a fork build's file is
 * repaired and migrated. It runs the app's own code on the web editor's
 * SQLite stand-ins (`web/worker/`), in memory, and answers with the bytes
 * of the updated file. Nothing is written anywhere.
 *
 * `../host.ts` applies plain pending migrations itself, which is all a file
 * from a current build needs, so `prepare.ts` starts this only when a file
 * needs more.
 */
// Before any main-process module: their `process` global
import "../../web/worker/process";
import { MIGRATIONS_FOLDER } from "../../web/worker/fs";
import { prepareFile } from "./prepareFile";
import type { PrepareReply, PrepareRequest } from "./prepare";

const scope = globalThis as unknown as {
    postMessage(message: PrepareReply, transfer?: Transferable[]): void;
    onmessage: ((event: MessageEvent<PrepareRequest>) => void) | null;
};

scope.onmessage = (event) => {
    prepareFile(event.data.bytes, MIGRATIONS_FOLDER).then(
        (reply) =>
            scope.postMessage(reply, reply.ok ? [reply.bytes.buffer] : []),
        (error: unknown) =>
            scope.postMessage({
                ok: false,
                reason: "failed",
                detail: String(error),
            }),
    );
};
