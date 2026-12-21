import { useTranslate } from "@tolgee/react";
import {
    AlertDialog,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogTitle,
    Button,
} from "@openmarch/ui";
import { useClaimsStore } from "./claimsStore";

/**
 * "Sam is editing these performers." with Cancel and Edit anyway: before you edit performers
 * someone else in the session has claimed (`editGate.ts`). A warning, never a lock: Edit anyway
 * goes on, and you aren't asked again while their claim lasts. Esc and the close button cancel.
 * Plain buttons, so a tap reaches the same actions as a click.
 */
export function ClaimPrompt() {
    const { t } = useTranslate();
    const prompt = useClaimsStore((s) => s.prompt);
    const names = prompt ? [...new Set(prompt.claims.map((c) => c.name))] : [];
    const who =
        names.length <= 1
            ? (names[0] ?? "")
            : t("collab.claims.andList", {
                  first: names.slice(0, -1).join(", "),
                  last: names[names.length - 1],
              });
    return (
        <AlertDialog
            open={prompt !== null}
            onOpenChange={(open) => {
                if (!open) prompt?.answer(false);
            }}
        >
            <AlertDialogContent data-testid="collab-claim-prompt">
                <AlertDialogTitle>
                    {t("collab.claims.promptTitle", {
                        name: who,
                        count: names.length,
                    })}
                </AlertDialogTitle>
                <AlertDialogDescription>
                    {t("collab.claims.promptBody")}
                </AlertDialogDescription>
                <div className="flex justify-end gap-8">
                    <Button
                        variant="secondary"
                        size="compact"
                        data-testid="collab-claim-cancel"
                        onClick={() => prompt?.answer(false)}
                    >
                        {t("collab.cancel")}
                    </Button>
                    <Button
                        variant="primary"
                        size="compact"
                        data-testid="collab-claim-edit-anyway"
                        onClick={() => prompt?.answer(true)}
                    >
                        {t("collab.claims.editAnyway")}
                    </Button>
                </div>
            </AlertDialogContent>
        </AlertDialog>
    );
}
