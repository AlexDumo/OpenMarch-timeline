import type { CollabEngineApi, CollabMember } from "@/collab/engine/contract";
import { parsePresence, type PresenceStateV1 } from "@/collab/presence";
import { presenceColor } from "./presenceColors";

/** The parts of the engine presence uses: who is here, their states, and sending ours */
export type PresenceEngine = Pick<
    CollabEngineApi,
    "members" | "subscribe" | "setPresence"
>;

/** One person in the session as the presence UI draws them */
export interface PresencePerson {
    readonly clientId: string;
    readonly name: string;
    /** One or two letters for their avatar and flags */
    readonly initials: string;
    /** Their palette index from the referee, and its color */
    readonly colorIndex: number;
    readonly color: string;
    readonly connected: boolean;
    readonly isMe: boolean;
    /** Joined to watch only (a watcher can't edit); absent for an editor */
    readonly role?: "watch";
    /** Their newest state, validated; null until they send one (or when it isn't valid) */
    readonly presence: PresenceStateV1 | null;
    /**
     * When their state last changed here (`performance.now()` milliseconds): a playing playhead
     * moves on from `presence.time.at` from this moment
     */
    readonly receivedAt: number;
}

/**
 * Everyone in the session, kept from the engine's `members()` each time it notifies. A state is
 * parsed once, when it changes, so the renderers can read `people()` every frame for free.
 */
export interface PresenceRoster {
    readonly people: () => readonly PresencePerson[];
    /** Called after anything about anyone changed */
    readonly subscribe: (listener: () => void) => () => void;
    /** Reads the engine again (also done on every engine notification) */
    readonly refresh: () => void;
    readonly dispose: () => void;
}

/** One or two letters from a name: the first letters of its first two words */
export function initialsOf(name: string): string {
    const words = name.trim().split(/\s+/).filter(Boolean);
    const letters = words
        .slice(0, 2)
        .map((word) => Array.from(word)[0] ?? "")
        .join("");
    return letters.toLocaleUpperCase() || "?";
}

const sameRaw = (a: unknown, b: unknown) => {
    if (a === b) return true;
    try {
        return JSON.stringify(a) === JSON.stringify(b);
    } catch {
        return false;
    }
};

export function createPresenceRoster(
    engine: Pick<PresenceEngine, "members" | "subscribe">,
    now: () => number = () => performance.now(),
): PresenceRoster {
    let people: readonly PresencePerson[] = [];
    /** Each person's last raw state, to see whether it changed */
    const raws = new Map<string, unknown>();
    const listeners = new Set<() => void>();

    const personOf = (
        member: CollabMember,
        previous: PresencePerson | undefined,
    ): PresencePerson => {
        const raw = member.presence;
        const changed = !previous || !sameRaw(raws.get(member.clientId), raw);
        raws.set(member.clientId, raw);
        const presence = changed
            ? parsePresence(raw)
            : (previous?.presence ?? null);
        const receivedAt = changed ? now() : previous!.receivedAt;
        if (
            previous &&
            !changed &&
            previous.name === member.name &&
            previous.colorIndex === member.color &&
            previous.connected === member.connected &&
            previous.isMe === member.isMe &&
            previous.role === (member.role === "watch" ? "watch" : undefined)
        )
            return previous;
        return {
            clientId: member.clientId,
            name: member.name,
            initials: initialsOf(member.name),
            colorIndex: member.color,
            color: presenceColor(member.color),
            connected: member.connected,
            isMe: member.isMe,
            ...(member.role === "watch" ? { role: "watch" as const } : {}),
            presence,
            receivedAt,
        };
    };

    const refresh = () => {
        const before = new Map(people.map((p) => [p.clientId, p]));
        const members = engine.members();
        const next = members.map((m) => personOf(m, before.get(m.clientId)));
        for (const id of before.keys())
            if (!members.some((m) => m.clientId === id)) raws.delete(id);
        const same =
            next.length === people.length &&
            next.every((person, i) => person === people[i]);
        if (same) return;
        people = next;
        for (const listener of [...listeners]) listener();
    };

    const unsubscribe = engine.subscribe(refresh);
    refresh();

    return {
        people: () => people,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        refresh,
        dispose: () => {
            unsubscribe();
            listeners.clear();
        },
    };
}

/** Everyone but me, connected or not */
export const othersOf = (people: readonly PresencePerson[]) =>
    people.filter((p) => !p.isMe);
