import type { BrowserWindow } from "electron";

/** The parts of Electron's `before-input-event` input that the close shortcut reads. */
export interface ShortcutInput {
    type: string;
    key: string;
    meta: boolean;
    control: boolean;
    alt: boolean;
    shift: boolean;
}

/**
 * Whether a key press is the system's close-window shortcut: Cmd+W on macOS, Ctrl+W elsewhere.
 *
 * The macOS app menu has no Close item (closing the editor quits the app), so a window that
 * should close on Cmd+W has to catch the key itself.
 */
export function isCloseWindowShortcut(
    input: ShortcutInput,
    isMacOS: boolean,
): boolean {
    if (input.type !== "keyDown" || input.key.toLowerCase() !== "w")
        return false;
    if (input.alt || input.shift) return false;
    return isMacOS
        ? input.meta && !input.control
        : input.control && !input.meta;
}

/**
 * Closes `win` on Cmd+W (Ctrl+W elsewhere), whatever has focus in it. The key is caught before
 * the page or the menu sees it, so it closes the window once.
 */
export function closeOnCloseShortcut(win: BrowserWindow, isMacOS: boolean) {
    win.webContents.on("before-input-event", (event, input) => {
        if (!isCloseWindowShortcut(input, isMacOS)) return;
        event.preventDefault();
        win.close();
    });
}
