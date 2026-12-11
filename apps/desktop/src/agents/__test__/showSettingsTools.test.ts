import { afterEach, beforeEach, expect } from "vitest";
import { describeDbTests, type DbConnection } from "@/test/base";
import { isJsonSafe } from "@/commands/result";
import { getCurrentUndoGroup } from "@/db-functions/history";
import { resetHistorySteps } from "@/db-functions/historySteps";
import {
    getWorkspaceSettingsParsed,
    updateWorkspaceSettingsParsed,
} from "@/db-functions/workspaceSettings";
import { useIsPlayingStore } from "@/stores/IsPlayingStore";
import {
    resetAgentRevertEntries,
    useAgentRevertStore,
} from "../agentRevertStore";
import { showClosed, showOpened } from "../openShow";
import type { AgentCall } from "../protocol";
import { runAgentCall } from "../runAgentCall";
import { configureShowSettingsTool } from "../tools/showSettingsTools";

/**
 * `configure_show_settings`: the Show settings dialog's per-show values, outside undo as the
 * dialog saves them, with previous values in the result and a show-scoped Revert entry. Never the
 * mobile production link (owner).
 */

const tools = () =>
    new Map([
        [configureShowSettingsTool().listing.name, configureShowSettingsTool()],
    ]);

let callSeq = 0;
const call = (args: Record<string, unknown>): AgentCall => ({
    callId: `ss_${++callSeq}`,
    tool: "configure_show_settings",
    args,
    client: "Claude Desktop",
});

const run = (args: Record<string, unknown>) =>
    runAgentCall(call(args), tools(), new AbortController().signal);

const settingsNow = (db: DbConnection) => getWorkspaceSettingsParsed({ db });

afterEach(() => {
    showClosed();
    useIsPlayingStore.setState({ isPlaying: false });
});

describeDbTests("configure_show_settings", (it) => {
    beforeEach(() => {
        resetHistorySteps();
        resetAgentRevertEntries();
    });

    it("changes the show's settings with no undo step, keeps the mobile link, and logs a Revert per change", async ({
        db,
    }) => {
        await updateWorkspaceSettingsParsed({
            db,
            settings: { ...(await settingsNow(db)), otmProductionId: 42 },
        });
        const show = showOpened("Fall 2027");
        const group = await getCurrentUndoGroup(db);
        const answer = await run({
            show: show.id,
            show_name: "Fall 2027: Tides",
            default_tempo: 144,
            page_number_offset: 0,
            performer_defaults: { step_off_foot: "right" },
        });
        expect(isJsonSafe(answer.result)).toBe(true);
        expect(answer.result).toMatchObject({
            ok: true,
            summary: "Changed 3 show settings.",
            previous: {
                show_name: null,
                default_tempo: 120,
                page_number_offset: 0,
                "performer_defaults.step_off_foot": null,
            },
            current: {
                show_name: "Fall 2027: Tides",
                default_tempo: 144,
                "performer_defaults.step_off_foot": "right",
            },
            changed: [
                "show_name",
                "default_tempo",
                "performer_defaults.step_off_foot",
            ],
        });
        expect(await getCurrentUndoGroup(db)).toBe(group);
        const stored = await settingsNow(db);
        expect(stored).toMatchObject({
            projectName: "Fall 2027: Tides",
            defaultTempo: 144,
            otmProductionId: 42,
            performerDefaults: { stepOffFoot: "right" },
        });

        const entries = useAgentRevertStore.getState().entries;
        expect(entries.map((e) => [e.category, e.labelKey])).toEqual([
            ["show", "workspaceSettings.performer.stepOffFoot.label"],
            ["show", "workspaceSettings.defaultTempo"],
            ["show", "workspaceSettings.showInfo.projectName"],
        ]);
        // The person's own text isn't shown as a value in the drawer
        expect(entries[2]).not.toHaveProperty("fromValue");
        expect(entries[1]).toMatchObject({ fromValue: 120, toValue: 144 });

        // Reverting the tempo puts back that setting alone, keeping the rest and the mobile link
        const tempo = entries[1]!.id;
        expect(await useAgentRevertStore.getState().revertEntry(tempo)).toBe(
            true,
        );
        expect(await settingsNow(db)).toMatchObject({
            projectName: "Fall 2027: Tides",
            defaultTempo: 120,
            otmProductionId: 42,
        });
        // Show-scoped: a show closing drops them
        useAgentRevertStore.getState().clearShowEntries();
        expect(useAgentRevertStore.getState().entries).toEqual([]);
    });

    it("refuses the mobile production link, unknown settings and playback, changing nothing", async ({
        db,
    }) => {
        const show = showOpened("Fall 2027");
        const before = JSON.stringify(await settingsNow(db));
        expect(
            (await run({ show: show.id, otmProductionId: 7 })).result,
        ).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "otmProductionId",
        });
        expect(
            (await run({ show: show.id, mobile_production_id: 7 })).result,
        ).toMatchObject({ ok: false, code: "invalid_params" });
        expect(
            (await run({ show: show.id, audio_offset: 1 })).result,
        ).toMatchObject({ ok: false, code: "invalid_params" });
        expect((await run({ show: show.id })).result).toMatchObject({
            ok: false,
            code: "invalid_params",
        });
        useIsPlayingStore.setState({ isPlaying: true });
        expect(
            (await run({ show: show.id, default_tempo: 100 })).result,
        ).toMatchObject({ ok: false, code: "playing" });
        expect(JSON.stringify(await settingsNow(db))).toBe(before);
        expect(useAgentRevertStore.getState().entries).toEqual([]);
    });
});
