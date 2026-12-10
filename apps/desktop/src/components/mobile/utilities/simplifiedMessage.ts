import tolgee from "@/global/singletons/Tolgee";
import { formatAndList } from "@/utilities/formatList";
import type { SimplifiedPart } from "./upload-fallback";

/** How many names the message lists before "and N more" */
const NAMES_SHOWN = 3;

/**
 * The one sentence an upload shows when parts the phone app learned last were left out
 * (`fitShowForUpload`): whose drill looks simpler on phones. Null when nothing was left out.
 */
export function simplifiedOnPhonesMessage(
    simplified: readonly SimplifiedPart[] | undefined,
): string | null {
    if (!simplified || simplified.length === 0) return null;
    const names = simplified.slice(0, NAMES_SHOWN).map((part) => part.name);
    const more = simplified.length - names.length;
    if (more > 0)
        names.push(
            tolgee.t("mobileExport.revision.simplifiedMore", {
                count: more,
            }),
        );
    return tolgee.t("mobileExport.revision.simplifiedOnPhones", {
        names: formatAndList(names),
        count: simplified.length,
    });
}
