import { useSelectedMarchers } from "@/context/SelectedMarchersContext";
import { useUnlockedOnly } from "@/items/lockedItems";
import { PathPenButton } from "./PathPenButton";
import { OrderButtons } from "./OrderButtons";
import { RecordPathToolButton } from "./RecordPath";
import { useSlidesFor } from "./followSlide";
import { useIsPlaying } from "@/context/IsPlayingContext";

/**
 * The top bar's Paths tab (pathways): drawing the way a marcher walks its move, kept apart from
 * the Shapes tab, which places marchers (owner, lab feedback on fork #674). Step 1 holds the
 * Path pen; curves and paths for groups join it later. Step 4g adds a line's order.
 * Record (a take becomes an exact path) sits beside the pen.
 */
export default function PathsTab() {
    const selected = useSelectedMarchers()?.selectedMarchers;
    // Marchers and props alike; a locked item takes no spot
    const performers = useUnlockedOnly(selected);
    // A placed loop shape selected, or one of its marchers: Follow slides it round (bean council D7)
    const slides = useSlidesFor(
        performers.map((m) => m.id),
        useIsPlaying()?.isPlaying ?? false,
    );
    return (
        <div className="flex w-full flex-wrap items-center gap-8">
            <PathPenButton performers={performers.length} slides={slides} />
            <RecordPathToolButton performers={performers.length} />
            <OrderButtons performers={performers.length} />
        </div>
    );
}
