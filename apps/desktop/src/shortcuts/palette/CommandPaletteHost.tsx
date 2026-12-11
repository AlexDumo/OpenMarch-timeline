import { lazy, Suspense, useEffect, useState } from "react";
import { ensureFullTranslations } from "@/global/singletons/Tolgee";
import { ensureAnalyticsKnownWords } from "@/utilities/analyticsConsent";
import { useActionHandler } from "../useActionHandler";
import { openPalette, useCommandBarStore } from "./commandBar";

const LazyCommandPalette = lazy(() =>
    ensureFullTranslations().then(() => import("./CommandPalette")),
);

function CommandPaletteTriggers({ onActivate }: { onActivate: () => void }) {
    const trigger = () => {
        ensureAnalyticsKnownWords();
        onActivate();
        openPalette();
    };
    useActionHandler("openCommandPalette", trigger);
    useActionHandler("openCommandBar", trigger);
    return null;
}

/**
 * Defers loading `CommandPalette` (and its dialog/action-source graph) until
 * the palette or command bar is first opened.
 */
export default function CommandPaletteHost() {
    const active = useCommandBarStore(
        (s) => s.palette !== null || s.docked !== null,
    );
    const [mounted, setMounted] = useState(active);

    useEffect(() => {
        if (active && !mounted) {
            ensureAnalyticsKnownWords();
            setMounted(true);
        }
    }, [active, mounted]);

    if (!mounted) {
        return <CommandPaletteTriggers onActivate={() => setMounted(true)} />;
    }

    return (
        <Suspense fallback={null}>
            <LazyCommandPalette />
        </Suspense>
    );
}
