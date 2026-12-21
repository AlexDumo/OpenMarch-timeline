import type { CollabMember } from "@/collab/engine/contract";
import type { PresenceStateV1 } from "@/collab/presence";
import { useFieldViewStore } from "@/field/three/fieldView";
import { selectedPageSync } from "@/stores/SelectedPageStore";
import { pageAtPlayhead } from "@/timeline/timelinePlayhead";
import { connectCollabPresence } from "./collabPresenceStore";
import type { PresenceEngine } from "./presenceRoster";

/**
 * A stand-in for the collaboration engine's presence side (`members`, `subscribe`,
 * `setPresence`), for tests, stories and the development demo. It holds a list of members; tests
 * set their states with `setMember`, and `sent` records what this client published.
 */
export class FakeCollabEngine implements PresenceEngine {
    private list: CollabMember[];
    private readonly listeners = new Set<() => void>();
    /** Every state this client sent, oldest first */
    readonly sent: unknown[] = [];

    constructor(members: CollabMember[] = []) {
        this.list = members;
    }

    members = (): readonly CollabMember[] => this.list;

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };

    setPresence = (state: unknown): void => {
        this.sent.push(state);
        const me = this.list.find((m) => m.isMe);
        if (me) this.setMember(me.clientId, { presence: state });
    };

    /** Adds or changes a member, and notifies */
    setMember(clientId: string, change: Partial<CollabMember>): void {
        const at = this.list.findIndex((m) => m.clientId === clientId);
        if (at < 0)
            this.list = [
                ...this.list,
                {
                    clientId,
                    name: clientId,
                    color: this.list.length,
                    connected: true,
                    isMe: false,
                    ...change,
                },
            ];
        else
            this.list = this.list.map((m, i) =>
                i === at ? { ...m, ...change } : m,
            );
        this.notify();
    }

    removeMember(clientId: string): void {
        this.list = this.list.filter((m) => m.clientId !== clientId);
        this.notify();
    }

    private notify() {
        for (const listener of [...this.listeners]) listener();
    }
}

/** The people the demo adds, besides you */
const DEMO_PEOPLE = [
    { clientId: "demo-sam", name: "Sam Rivera", color: 1 },
    { clientId: "demo-jo", name: "Jo Park", color: 3 },
] as const;

let demo: { stop: () => void } | null = null;

/** The page holding a beat in the open show, as the timeline names it */
const pageAt = (beat: number): number | null =>
    pageAtPlayhead(selectedPageSync.pages, beat)?.id ?? null;

/**
 * The development demo (`window.collabPresenceDemo()`): connects a fake session in which Sam plays
 * through the show at two counts a second with their pointer circling, and Jo sits paused at count
 * 24 with counts 16–24 selected and performers 1–4 selected, their pointer wandering. `false`
 * disconnects it.
 */
export function startPresenceDemo(on: boolean): void {
    demo?.stop();
    demo = null;
    if (!on) {
        connectCollabPresence(null);
        return;
    }
    const engine = new FakeCollabEngine([
        {
            clientId: "demo-me",
            name: "You",
            color: 0,
            connected: true,
            isMe: true,
        },
        ...DEMO_PEOPLE.map((p) => ({
            ...p,
            connected: true,
            isMe: false,
        })),
    ]);
    const started = performance.now();
    const timer = window.setInterval(() => {
        const t = (performance.now() - started) / 1000;
        // Pointers wander over the middle of whatever field is shown
        const field = useFieldViewStore.getState().field;
        const w = field.width || 160;
        const h = field.height || 85;
        const top = field.top ?? 0;
        // Each state carries the playhead as it is when sent, as a real client's does
        const samAt = Math.round((1 + ((t * 2) % 64)) * 1000) / 1000;
        const sam: PresenceStateV1 = {
            v: 1,
            time: { at: samAt, pageId: pageAt(samAt) },
            playing: true,
            range: null,
            selection: { ids: [5, 6], count: 2 },
            cursor: {
                x: w * (0.35 + 0.12 * Math.cos(t * 1.3)),
                y: top + h * (0.32 + 0.12 * Math.sin(t * 1.3)),
            },
            activity: "active",
            following: null,
        };
        const jo: PresenceStateV1 = {
            v: 1,
            time: { at: 24, pageId: pageAt(24) },
            playing: false,
            range: { start: 16, end: 24 },
            selection: { ids: [1, 2, 3, 4], count: 4 },
            cursor: {
                x: w * (0.62 + 0.15 * Math.sin(t * 0.7)),
                y: top + h * (0.58 + 0.1 * Math.cos(t * 0.9)),
            },
            activity: "active",
            following: null,
        };
        engine.setMember("demo-sam", { presence: sam });
        engine.setMember("demo-jo", { presence: jo });
    }, 33);
    demo = { stop: () => window.clearInterval(timer) };
    connectCollabPresence(engine);
}
