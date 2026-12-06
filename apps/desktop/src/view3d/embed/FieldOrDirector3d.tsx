/**
 * SPIKE (fork #1532), not for merge: the field, the in-editor 3D, or both,
 * by the dev flag's mode (`director3dFlag.ts`).
 */
import { lazy, Suspense, type ReactNode } from "react";
import { useDirector3dStore } from "./director3dFlag";

// Loaded only when the flag is on, like the 3D window's own bundle
const InEditor3d = lazy(() => import("./InEditor3d"));

export default function FieldOrDirector3d({ field }: { field: ReactNode }) {
    const mode = useDirector3dStore((s) => s.mode);
    if (mode === "off") return <Suspense>{field}</Suspense>;
    const three = (
        <Suspense>
            <InEditor3d />
        </Suspense>
    );
    if (mode === "swap") return three;
    if (mode === "both")
        return (
            <div className="flex h-full min-h-0 w-full min-w-0 gap-8">
                <div className="relative h-full min-w-0 flex-1">
                    <Suspense>{field}</Suspense>
                </div>
                <div className="relative h-full min-w-0 flex-1">{three}</div>
            </div>
        );
    // hidden: the field stays mounted, out of sight
    return (
        <>
            <div className="hidden">
                <Suspense>{field}</Suspense>
            </div>
            {three}
        </>
    );
}
