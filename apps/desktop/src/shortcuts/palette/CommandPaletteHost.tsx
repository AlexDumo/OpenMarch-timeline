import { lazy, Suspense, useState } from "react";
import { ensureFullEnTranslations } from "@/global/singletons/Tolgee";
import { useActionHandler } from "../useActionHandler";

const LazyCommandPalette = lazy(() =>
    ensureFullEnTranslations().then(() => import("./CommandPalette")),
);

/**
 * Registers the `openCommandPalette` shortcut eagerly while deferring the
 * CommandPalette dialog, search index, and category icons until first open.
 */
export default function CommandPaletteHost() {
    const [openRequestId, setOpenRequestId] = useState(0);

    useActionHandler("openCommandPalette", () => {
        setOpenRequestId((id) => id + 1);
    });

    if (openRequestId === 0) return null;

    return (
        <Suspense fallback={null}>
            <LazyCommandPalette openRequestId={openRequestId} />
        </Suspense>
    );
}
