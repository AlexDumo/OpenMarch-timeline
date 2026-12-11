import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogTitle,
    Button,
} from "@openmarch/ui";
import { SealWarningIcon } from "@phosphor-icons/react";
import { T } from "@tolgee/react";

export default function DbPathErrorDialog({
    open,
    onDismiss,
}: {
    open: boolean;
    onDismiss: () => void;
}) {
    return (
        <AlertDialog open={open}>
            <AlertDialogContent>
                <div className="flex flex-col items-center gap-12">
                    <SealWarningIcon size={48} className="text-red" />
                    <AlertDialogTitle>
                        <T keyName="titlebar.databasePathError" />
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                        <T keyName="titlebar.databasePathError.description" />
                    </AlertDialogDescription>
                    <AlertDialogAction>
                        <Button variant="primary" onClick={onDismiss}>
                            <T keyName="titlebar.databasePathError.dismiss" />
                        </Button>
                    </AlertDialogAction>
                </div>
            </AlertDialogContent>
        </AlertDialog>
    );
}
