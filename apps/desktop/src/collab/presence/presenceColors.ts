/**
 * One color per person in a collaboration session, used for everything that is theirs: the ring
 * round their avatar, their pointer, the halo round the performers they select, their playhead,
 * their range on the ruler and the frame while you follow them (PRESENCE-SPEC "Color").
 *
 * The referee hands out the index (`welcome.color`, `Member.color`: the lowest free one, kept on
 * reconnect). The eight colors read on the field in light and dark themes and stay clear of the
 * app's own selection blue (`SELECTION_COLOR`) and accent purple, so someone else's halo never
 * looks like your own selection. Each is light enough for dark text on it (the name labels).
 */
export const PRESENCE_COLORS = [
    { name: "coral", value: "#ff7a59" },
    { name: "amber", value: "#f5b014" },
    { name: "lime", value: "#a3d930" },
    { name: "teal", value: "#1fc7b6" },
    { name: "cyan", value: "#3cc8f0" },
    { name: "magenta", value: "#e25cd8" },
    { name: "rose", value: "#ff5c8a" },
    { name: "tan", value: "#d2a06a" },
] as const;

/** Text drawn on a presence color (labels, initials flags) */
export const PRESENCE_INK = "#151419";

/** The color for a palette index from the referee; any integer works (it wraps) */
export function presenceColor(index: number): string {
    const n = PRESENCE_COLORS.length;
    const i = Number.isFinite(index) ? ((Math.trunc(index) % n) + n) % n : 0;
    return PRESENCE_COLORS[i]!.value;
}
