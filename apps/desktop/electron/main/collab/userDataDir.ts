import { app } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * A second copy of the app on one computer, for trying collaborative sessions (ADR 0026,
 * docs/collaboration/two-instance-demo.md). Working copies, settings, recent files and the
 * single-instance lock all live in the app's user data, so a second instance needs its own:
 *
 *     OPENMARCH_USER_DATA_DIR=/tmp/om-b pnpm desktop dev
 *     openmarch --openmarch-user-data-dir=/tmp/om-b
 *
 * `start.ts` applies it before anything reads the user data folder; with it set, the instance
 * doesn't take the single-instance lock either (index.ts). A development aid: nothing in the app
 * offers it, and a packaged (released) app ignores it.
 */

export const USER_DATA_DIR_ENV = "OPENMARCH_USER_DATA_DIR";
export const USER_DATA_DIR_FLAG = "--openmarch-user-data-dir";

/** The folder asked for, from the flag (`--flag=dir` or `--flag dir`) or else the environment */
export function userDataDirFrom(
    argv: readonly string[],
    env: Readonly<Record<string, string | undefined>>,
): string | null {
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg.startsWith(`${USER_DATA_DIR_FLAG}=`))
            return clean(arg.slice(USER_DATA_DIR_FLAG.length + 1));
        if (arg === USER_DATA_DIR_FLAG && i + 1 < argv.length)
            return clean(argv[i + 1]);
    }
    return clean(env[USER_DATA_DIR_ENV]);
}

function clean(value: string | undefined): string | null {
    const text = value?.trim();
    return text ? path.resolve(text) : null;
}

let overridden: string | null = null;

/** Points the app's user data at the folder asked for, if any. Call before `app` is ready */
export function applyUserDataDirOverride(): string | null {
    // Development builds only: a released app keeps one user data folder and one instance
    if (app.isPackaged) return null;
    const dir = userDataDirFrom(process.argv, process.env);
    if (!dir) return null;
    fs.mkdirSync(dir, { recursive: true });
    app.setPath("userData", dir);
    overridden = dir;
    console.log("Using a separate user data folder (development)");
    return dir;
}

/** Whether this instance runs with its own user data folder */
export const userDataDirOverridden = (): boolean => overridden !== null;
