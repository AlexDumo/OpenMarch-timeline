import type { KitBuilder, VenueKitId } from "../types";

/**
 * Loads one venue kit builder on demand, so the 3D View window only downloads
 * and parses the single kit the show opens in instead of all nine (~39k lines).
 * Each loader promise is cached for the window's lifetime.
 */
const KIT_LOADERS: Readonly<Record<VenueKitId, () => Promise<KitBuilder>>> = {
    hs: () => import("./hs").then((m) => m.buildHs),
    bighs: () => import("./bighs").then((m) => m.buildBighs),
    college: () => import("./college").then((m) => m.buildCollege),
    pro: () => import("./pro").then((m) => m.buildProKit),
    markDiesel: () => import("./markDiesel").then((m) => m.buildMarkDiesel),
    nightpound: () => import("./nightpound").then((m) => m.buildNightpound),
    gym: () => import("./gym").then((m) => m.buildGym),
    arena: () => import("./arena").then((m) => m.buildArena),
    blank: () => import("./blank").then((m) => m.buildBlank),
};

const cache = new Map<VenueKitId, Promise<KitBuilder>>();
const resolved = new Map<VenueKitId, KitBuilder>();

/** Returns the cached builder synchronously if already loaded, else null. */
export function peekKitBuilder(kitId: VenueKitId): KitBuilder | null {
    return resolved.get(kitId) ?? null;
}

/** Dynamically imports and caches `kitId`'s builder. */
export function loadKitBuilder(kitId: VenueKitId): Promise<KitBuilder> {
    let p = cache.get(kitId);
    if (!p) {
        p = KIT_LOADERS[kitId]()
            .then((builder) => {
                resolved.set(kitId, builder);
                return builder;
            })
            .catch((error: unknown) => {
                cache.delete(kitId);
                throw error;
            });
        cache.set(kitId, p);
    }
    return p;
}
