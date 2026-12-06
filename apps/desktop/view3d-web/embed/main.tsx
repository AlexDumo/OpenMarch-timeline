/**
 * TEMPORARY (see ../host.ts). Entry of the embeddable viewer
 * (`embed.html?src=<url of a .dots>`, ../README.md "Embed"): fetches the
 * show, brings an older file up to date (`prepare.ts`), installs the stand-in `window.view3d` without music, then mounts
 * the scene with the embed's controls. It tells the framing page when the
 * first frame is drawn or why it failed, and shows the reason in the frame.
 */
import { StrictMode } from "react";
import ReactDOM from "react-dom/client";
import "../styles.css";
import "@fontsource/dm-mono";
import "@fontsource/dm-sans";
import { host } from "../host";
import { fetchShow, openShow } from "./load";
import { prepareShow } from "./prepare";
import {
    EmbedError,
    fileNameOf,
    parseEmbedParams,
    postToParent,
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

async function start() {
    setState("loading");
    const params = parseEmbedParams(window.location.search);
    // Never music: the host doesn't even decode it.
    host.musicEnabled = false;
    window.view3d = host.api;
    // Older and fork files go through the app's own open steps first.
    const bytes = await prepareShow(await fetchShow(params.src));
    const fileName = fileNameOf(params.src);
    const { marchers } = await openShow(host, bytes, fileName);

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

start().catch(showError);
