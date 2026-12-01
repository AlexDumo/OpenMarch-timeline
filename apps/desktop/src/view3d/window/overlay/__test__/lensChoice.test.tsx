import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TolgeeProvider } from "@tolgee/react";
import tolgee from "@/global/singletons/Tolgee";
import type { ViewCamera } from "@/view3d/core/cameraList";
import { LensChoice } from "../CamerasPanel";

/** A camera row's Lens switch in the Cameras panel. */

const camera = (
    kind: ViewCamera["kind"],
    lens?: ViewCamera["lens"],
): ViewCamera => ({
    id: "cam",
    labelKey: "view3d.camera.judges",
    kind,
    position: [0, 10, 20],
    target: [0, 0, 0],
    ...(lens ? { lens } : {}),
});

const show = (cam: ViewCamera) => {
    const edit = vi.fn();
    render(
        <TolgeeProvider tolgee={tolgee}>
            <LensChoice camera={cam} list={{ edit }} />
        </TolgeeProvider>,
    );
    const option = (value: string) =>
        screen
            .getByTestId("view3d-camera-lens")
            .querySelector(`[data-value="${value}"]`) as HTMLElement;
    return { edit, option };
};

beforeAll(async () => {
    await tolgee.run();
});
afterEach(cleanup);

describe("LensChoice", () => {
    it("shows Human eye at a seat camera by default", () => {
        const { option } = show(camera("seat"));
        expect(option("eye").getAttribute("data-state")).toBe("on");
        expect(option("camera").getAttribute("data-state")).toBe("off");
        expect(option("eye").hasAttribute("data-unavailable")).toBe(false);
    });

    it("stores Camera when picked, and clears it when Human eye is picked again", () => {
        const first = show(camera("floor"));
        fireEvent.click(first.option("camera"));
        expect(first.edit).toHaveBeenCalledWith({
            kind: "setLens",
            id: "cam",
            lens: "camera",
        });
        cleanup();
        const second = show(camera("floor", "camera"));
        expect(second.option("camera").getAttribute("data-state")).toBe("on");
        fireEvent.click(second.option("eye"));
        expect(second.edit).toHaveBeenCalledWith({
            kind: "setLens",
            id: "cam",
            lens: null,
        });
    });

    it.each(["aerial", "topDown", "saved"] as const)(
        "is greyed out with the reason off a person's eye (%s)",
        (kind) => {
            const { edit, option } = show(camera(kind));
            for (const value of ["eye", "camera"]) {
                expect(option(value).hasAttribute("data-unavailable")).toBe(
                    true,
                );
                expect(option(value).getAttribute("title")).toBe(
                    "Only for seat and floor cameras",
                );
            }
            expect(
                screen.queryByTestId("view3d-camera-lens-reason"),
            ).toBeNull();
            // A click says why instead of doing nothing.
            fireEvent.click(option("eye"));
            expect(edit).not.toHaveBeenCalled();
            expect(
                screen.getByTestId("view3d-camera-lens-reason").textContent,
            ).toBe("Only for seat and floor cameras");
        },
    );
});
