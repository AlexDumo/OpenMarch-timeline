import { AlertDialogAction, AlertDialogCancel, Button } from "@openmarch/ui";
import { T } from "@tolgee/react";

/** Cancel, or recover the show from the leftover journal (it goes to the backups). */
export default function LeftoverJournalActions({
    close,
}: {
    close: () => void;
}) {
    return (
        <div className="flex justify-end gap-8">
            <AlertDialogCancel>
                <Button variant="secondary" onClick={close}>
                    <T keyName="fileAccessDialogError.leftoverJournal.cancel" />
                </Button>
            </AlertDialogCancel>
            <AlertDialogAction>
                <Button
                    variant="primary"
                    onClick={() => {
                        close();
                        void window.electron.recoverLeftoverJournal?.();
                    }}
                >
                    <T keyName="fileAccessDialogError.leftoverJournal.recover" />
                </Button>
            </AlertDialogAction>
        </div>
    );
}
