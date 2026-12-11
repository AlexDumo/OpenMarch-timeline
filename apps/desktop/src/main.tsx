import React from "react";
import ReactDOM from "react-dom/client";
import "./styles/index.css";
// Load every weight the UI uses, or Chromium fakes medium/semibold/bold by smearing 400.
import "@fontsource/dm-sans/400.css";
import "@fontsource/dm-sans/500.css";
import "@fontsource/dm-sans/600.css";
import "@fontsource/dm-sans/700.css";
import "@fontsource/dm-mono/400.css";
import "@fontsource/dm-mono/500.css";
import { installClickFocusMarker } from "@/utilities/clickFocus";
import { startInputModeTracking } from "@/stores/InputModeStore";

installClickFocusMarker();

// The 3D View window loads this bundle with `?view=3d` (ADR 0010 D-3).
// Both roots are dynamically imported so the 3D window never parses or
// evaluates the 2D editor, analytics or Sentry, and the editor never pays
// for the 3D viewer.
const isView3dWindow =
    new URLSearchParams(window.location.search).get("view") === "3d";

// Touch or mouse layout (<html data-input>), for every window
startInputModeTracking();

if (isView3dWindow) {
    void mountView3dWindow();
} else {
    void import("./mountEditor").then(({ mountEditor }) => mountEditor());
}

async function mountView3dWindow() {
    const { default: View3dRoot } = await import("./view3d/window/View3dRoot");
    ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
        <React.StrictMode>
            <View3dRoot />
        </React.StrictMode>,
    );
}
