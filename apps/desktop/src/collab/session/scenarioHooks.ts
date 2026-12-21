import { useIsPlayingStore } from "@/stores/IsPlayingStore";
import { isPlaywrightSession } from "@/utilities/playwrightSession";
import { openShowChecksum, sendsRowChanges } from "./appHost";
import { useCollabStore } from "./collabStore";

/**
 * Scenario reads for the two-instance end-to-end run (apps/desktop/e2e/collab): the session as
 * the UI sees it, and the open show's ADR 0026 §8 checksum taken under the engine's session lock,
 * so two windows can be compared once they have both confirmed the same entries. Installed only
 * under Playwright, like `window.openmarchResolver`.
 */

declare global {
    interface Window {
        openmarchCollab?: {
            state: () => {
                sessionId: string | null;
                joinUrl: string | null;
                phase: string | null;
                confirmed: number;
                head: number;
                pending: number;
                canUndo: boolean;
                canRedo: boolean;
                members: { name: string; connected: boolean; isMe: boolean }[];
            };
            /** The checksum and the confirmed seq it was taken at */
            checksum: () => Promise<{ confirmed: number; checksum: string }>;
            /** Every notice the engine gave this window (rejections, reloads, refusals) */
            notices: () => unknown[];
            /** Whether this window's show is playing (a watcher plays along with the writer) */
            playing: () => boolean;
        };
    }
}

if (typeof window !== "undefined" && isPlaywrightSession()) {
    const notices: unknown[] = [];
    let unhook: (() => void) | null = null;
    let hooked: unknown = null;
    useCollabStore.subscribe(({ engine }) => {
        if (engine === hooked) return;
        hooked = engine;
        unhook?.();
        unhook = engine
            ? engine.onNotice((notice) =>
                  notices.push({ ...notice, at: Date.now() }),
              )
            : null;
    });
    window.openmarchCollab = {
        state: () => {
            const { session, status, members, engine } =
                useCollabStore.getState();
            return {
                // Row changes: races lost, edits run again, rewinds, reloads, bytes sent
                stats:
                    (engine as { stats?: Record<string, number> } | null)
                        ?.stats ?? null,
                sessionId: session?.sessionId ?? null,
                joinUrl: session?.joinUrl ?? null,
                phase: status?.phase ?? null,
                confirmed: status?.confirmed ?? 0,
                head: status?.head ?? 0,
                pending: status?.pending ?? 0,
                canUndo: status?.canUndo ?? false,
                canRedo: status?.canRedo ?? false,
                members: members.map((member) => ({
                    name: member.name,
                    connected: member.connected,
                    isMe: member.isMe,
                })),
            };
        },
        checksum: async () => {
            const { engine } = useCollabStore.getState();
            const take = async () => ({
                confirmed: engine?.status().confirmed ?? 0,
                checksum: await openShowChecksum({
                    history: !(
                        window.electron?.collab &&
                        sendsRowChanges(window.electron.collab)
                    ),
                }),
            });
            return engine ? engine.withLock(take) : take();
        },
        notices: () => [...notices],
        playing: () => useIsPlayingStore.getState().isPlaying,
    };
}
