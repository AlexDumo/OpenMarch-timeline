/**
 * TEMPORARY (see ../host.ts). Entry of the embeddable viewer
 * (`embed.html?src=<url of a .dots>`, ../README.md "Embed"): fetches the
 * show (or, with `src=parent`, takes it from the framing page), brings an older file up to date (`prepare.ts`), installs the stand-in `window.view3d` without music, then mounts
 * the scene with the embed's controls. It tells the framing page when the
 * first frame is drawn or why it failed, and shows the reason in the frame.
 */
import { StrictMode } from "react";
import ReactDOM from "react-dom/client";
import "../styles.css";
import "@fontsource/dm-mono";
import "@fontsource/dm-sans";
import { host } from "../host";
import { fetchShow, openShow, receiveShow } from "./load";
import { prepareShow } from "./prepare";
import {
    EmbedError,
    fileNameOf,
    parseEmbedParams,
    parseParentRequest,
    postToParent,
    replyTo,
    SRC_FROM_PARENT,
    viewerReady,
    type EmbedParams,
} from "./params";

const rootElement = document.getElementById("root") as HTMLElement;
const statusElement = document.getElementById("status") as HTMLElement;
let settled = false;

function setState(state: "loading" | "ready" | "error") {
    document.documentElement.dataset.viewerState = state;
}

function showError(error: unknown) {
    if (settled && document.documentElement.dataset.viewerState === "error")
        return;
    settled = true;
    console.error(error, error instanceof Error ? error.cause : undefined);
    const message =
        error instanceof EmbedError
            ? error.message
            : "The show couldn't be shown. Try again later.";
    setState("error");
    rootElement.replaceChildren();
    statusElement.hidden = false;
    statusElement.textContent = message;
    statusElement.setAttribute("role", "alert");
    postToParent({ type: "om-viewer:error", message });
}

function ready() {
    if (settled) return;
    settled = true;
    setState("ready");
    statusElement.hidden = true;
    postToParent({ type: "om-viewer:ready" });
}

/** The show's bytes and name, downloaded or from the framing page. */
async function showFile(
    params: EmbedParams,
): Promise<{ bytes: Uint8Array; fileName: string }> {
    if (params.src === SRC_FROM_PARENT) return receiveShow();
    return {
        bytes: await fetchShow(params.src),
        fileName: fileNameOf(params.src),
    };
}

async function start() {
    setState("loading");
    const params = parseEmbedParams(window.location.search);
    // Never music: the host doesn't even decode it.
    host.musicEnabled = false;
    window.view3d = host.api;
    const file = await showFile(params);
    // Older and fork files go through the app's own open steps first.
    const bytes = await prepareShow(file.bytes);
    const { fileName } = file;
    const { marchers } = await openShow(host, bytes, fileName);
    host.forgetPerformerDetails();

    // Phones and tablets get the UI kit's finger-sized controls.
    if (window.matchMedia?.("(pointer: coarse)").matches)
        document.documentElement.dataset.input = "touch";

    const { default: EmbedRoot } = await import("./EmbedRoot");
    ReactDOM.createRoot(rootElement).render(
        <StrictMode>
            <EmbedRoot
                params={params}
                fileName={fileName}
                marchers={marchers}
                onReady={ready}
                onError={showError}
            />
        </StrictMode>,
    );
}

// Until the first frame is drawn, a capture gets an answer from here; then
// `useThumbnailControls` takes the requests.
window.addEventListener("message", (event) => {
    const request = parseParentRequest(event);
    if (request?.type !== "om-viewer:capture" || viewerReady()) return;
    replyTo(event, {
        type: "om-viewer:capture-error",
        id: request.id,
        message:
            document.documentElement.dataset.viewerState === "error"
                ? "The show couldn't be shown."
                : "The show isn't drawn yet.",
    });
});

// First, so the framing page knows the frame loaded and this is the viewer
// (a page that frames a host that is down gets an error page, and no message).
postToParent({ type: "om-viewer:loading" });
start().catch(showError);
