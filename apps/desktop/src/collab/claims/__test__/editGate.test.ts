import { describe, expect, it } from "vitest";
import { createEditGate } from "../editGate";

/** An engine whose submitEdit reads `this`, as the real one does */
class FakeEngine {
    edits: string[] = [];
    private readonly name = "engine";
    status() {
        return { pending: 0 } as never;
    }
    subscribe() {
        return () => {};
    }
    async submitCommand() {
        return { kind: "applied" } as never;
    }
    async submitReplace() {
        return { kind: "sent" } as const;
    }
    async submitEdit(write: () => Promise<void>, label?: string) {
        await write();
        this.edits.push(`${this.name}:${label}`);
        return { kind: "sent" } as const;
    }
}

const timers = {
    now: () => 0,
    setTimeout: (fn: () => void) => {
        fn();
        return 0;
    },
    clearTimeout: () => {},
};

function gateFor(engine: FakeEngine, askClaim: () => Promise<boolean>) {
    const noted: number[][] = [];
    const gate = createEditGate({
        engine: engine as never,
        othersBusy: () => null,
        onOthersChange: () => () => {},
        setOwnBusy: () => {},
        fingerprint: async () => "f",
        editedIds: () => [7],
        othersClaims: () => [
            {
                clientId: "sam",
                name: "Sam",
                color: "#f80",
                claim: { ids: [7] } as never,
            },
        ],
        askClaim,
        noteEdit: (ids) => noted.push([...ids]),
        currentWrite: () => null,
        timers: timers as never,
    });
    return { gate, noted };
}

describe("edit gate, row changes", () => {
    it("sends a row-change edit through the engine's own submitEdit", async () => {
        const engine = new FakeEngine();
        const { gate, noted } = gateFor(engine, async () => true);
        let wrote = false;
        const sent = await gate.submitEdit!(async () => {
            wrote = true;
        }, "updateMarcherPages");
        expect(sent).toEqual({ kind: "sent" });
        expect(wrote).toBe(true);
        expect(engine.edits).toEqual(["engine:updateMarcherPages"]);
        expect(noted).toEqual([[7]]);
    });

    it("drops the edit when the person cancels at the claim prompt", async () => {
        const engine = new FakeEngine();
        const { gate } = gateFor(engine, async () => false);
        const sent = await gate.submitEdit!(
            async () => {},
            "updateMarcherPages",
        );
        expect(sent).toEqual({ kind: "blocked", reason: "claim_cancelled" });
        expect(engine.edits).toEqual([]);
    });
});
