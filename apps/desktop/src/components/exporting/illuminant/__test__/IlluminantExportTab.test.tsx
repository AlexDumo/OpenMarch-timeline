import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import IlluminantExportTab from "../IlluminantExportTab";

const authState = {
    isAuthenticated: false,
    isLoading: false,
    isSignInEnabled: true,
};

vi.mock("@/auth/useAuth", () => ({
    useAuth: () => authState,
}));
vi.mock("@/auth/AuthButton", () => ({
    SignInButton: () => <button type="button">Sign in</button>,
}));
vi.mock("../illuminantApiExport", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../illuminantApiExport")>()),
    checkIlluminantHealth: vi.fn(async () => ({ ok: true })),
    buildIlluminantExportSource: vi.fn(),
    exportIlluminantShow: vi.fn(),
}));

const exportButton = () =>
    screen.findByRole("button", { name: /export lighting data/i });

describe("IlluminantExportTab sign-in", () => {
    beforeEach(() => {
        authState.isAuthenticated = false;
        authState.isLoading = false;
        authState.isSignInEnabled = true;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (window as any).electron = {
            databaseGetPath: vi.fn(async () => "/shows/spring.dots"),
        };
    });

    it("signed out: Export is disabled, with the reason and a Sign in button", async () => {
        render(<IlluminantExportTab />);

        expect(await exportButton()).toBeDisabled();
        expect(
            screen.getByText("Sign in to export lighting."),
        ).toBeInTheDocument();
        expect(
            screen.getByRole("button", { name: "Sign in" }),
        ).toBeInTheDocument();
    });

    it("keeps the reason and the Sign in button while a sign-in is under way", async () => {
        authState.isLoading = true;
        render(<IlluminantExportTab />);

        expect(await exportButton()).toBeDisabled();
        expect(
            screen.getByText(
                "Waiting for sign-in. If nothing happens, select Sign in again.",
            ),
        ).toBeInTheDocument();
        expect(
            screen.getByRole("button", { name: "Sign in" }),
        ).toBeInTheDocument();
    });

    it("says why when the build has no sign-in", async () => {
        authState.isSignInEnabled = false;
        render(<IlluminantExportTab />);

        expect(await exportButton()).toBeDisabled();
        expect(
            screen.getByText(
                "Lighting export needs sign-in, which this build doesn't have.",
            ),
        ).toBeInTheDocument();
    });

    it("signed in: Export is enabled and nothing asks to sign in", async () => {
        authState.isAuthenticated = true;
        render(<IlluminantExportTab />);

        await waitFor(async () => expect(await exportButton()).toBeEnabled());
        expect(screen.queryByText(/sign in/i)).not.toBeInTheDocument();
    });
});
