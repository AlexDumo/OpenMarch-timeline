import { ipcMain, type BrowserWindow } from "electron";
import {
    AGENTS_READY_CHANNEL,
    AGENTS_RESULT_CHANNEL,
} from "../../../src/agents/protocol";
import {
    AGENTS_CHOOSE_FOLDER_CHANNEL,
    AGENTS_CLIENT_SETUP_CHANNEL,
    AGENTS_INSTALL_CHANNEL,
    AGENTS_NEW_TOKEN_CHANNEL,
    AGENTS_STATUS_CHANNEL,
    type AgentsInstallRequest,
} from "../../../src/agents/settingsProtocol";
import type { AgentsHost } from "./agentsHost";
import { readAgentsSettings } from "./agentsSettings";

/**
 * Keeps `@modelcontextprotocol/*`, `fflate`, and `zod` out of main startup when
 * Agents is disabled (the default). Registers the IPC channels immediately and
 * dynamically imports `agentsHost.ts` only when Agents is enabled or Settings
 * queries it.
 */
export function startLazyAgentsHost(options: {
    userData: string;
    version: string;
    getSetting: (key: string) => unknown;
}): AgentsHost {
    let attachedWindow: BrowserWindow | null = null;
    let lastReady: { senderId: number; payload: unknown } | null = null;
    let hostPromise: Promise<AgentsHost> | null = null;
    let host: AgentsHost | null = null;
    let closed = false;

    const ensureHost = (): Promise<AgentsHost> => {
        if (hostPromise) return hostPromise;
        hostPromise = import("./agentsHost").then(({ startAgentsHost }) => {
            const started = startAgentsHost({
                ...options,
                registerIpc: false,
            });
            host = started;
            if (attachedWindow && !attachedWindow.isDestroyed()) {
                started.attachWindow(attachedWindow);
            }
            if (lastReady) {
                started.ipcHandlers?.onReady(
                    lastReady.senderId,
                    lastReady.payload,
                );
            }
            if (closed) void started.close();
            return started;
        });
        return hostPromise;
    };

    ipcMain.on(AGENTS_READY_CHANNEL, (event, payload) => {
        if (event.senderFrame !== event.sender.mainFrame) return;
        lastReady = { senderId: event.sender.id, payload };
        host?.ipcHandlers?.onReady(event.sender.id, payload);
    });
    ipcMain.on(AGENTS_RESULT_CHANNEL, (event, payload) => {
        if (event.senderFrame !== event.sender.mainFrame) return;
        host?.ipcHandlers?.onResult(event.sender.id, payload);
    });
    ipcMain.handle(AGENTS_STATUS_CHANNEL, async () => {
        const started = await ensureHost();
        return started.ipcHandlers?.getStatus();
    });
    ipcMain.handle(AGENTS_NEW_TOKEN_CHANNEL, async () => {
        const started = await ensureHost();
        return started.ipcHandlers?.newToken();
    });
    ipcMain.handle(AGENTS_CLIENT_SETUP_CHANNEL, async () => {
        const started = await ensureHost();
        return started.ipcHandlers?.clientInstall.getClientSetup();
    });
    ipcMain.handle(
        AGENTS_INSTALL_CHANNEL,
        async (_event, request: AgentsInstallRequest) => {
            const started = await ensureHost();
            return started.ipcHandlers?.clientInstall.installClient(request);
        },
    );
    ipcMain.handle(AGENTS_CHOOSE_FOLDER_CHANNEL, async (event) => {
        const started = await ensureHost();
        return started.ipcHandlers?.clientInstall.chooseFolder(event);
    });

    // If Agents is already enabled in settings, start immediately.
    if (readAgentsSettings(options.getSetting).enabled) {
        void ensureHost();
    }

    return {
        attachWindow(window: BrowserWindow) {
            attachedWindow = window;
            host?.attachWindow(window);
        },
        async applySettings() {
            const settings = readAgentsSettings(options.getSetting);
            if (!settings.enabled && !hostPromise) return;
            const started = await ensureHost();
            await started.applySettings();
        },
        async close() {
            closed = true;
            if (!hostPromise) return;
            const started = await hostPromise;
            await started.close();
        },
    };
}
