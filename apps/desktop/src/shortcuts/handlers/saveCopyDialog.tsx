import { toast } from "sonner";
import { T } from "@tolgee/react";
import { AlertDialogAction, AlertDialogCancel, Button } from "@openmarch/ui";
import { CircleNotchIcon } from "@phosphor-icons/react";
import { useAlertModalStore } from "@/stores/AlertModalStore";

export function openSaveCopyDialog(
    t: (key: string, params?: Record<string, string>) => string,
) {
    const {
        setTitle: setAlertModalTitle,
        setContent: setAlertModalContent,
        setActions: setAlertModalActions,
        setOpen: setAlertModalOpen,
    } = useAlertModalStore.getState();

    setAlertModalTitle("fileTab.saveFile");
    setAlertModalContent(<T keyName="fileTab.saveCopyDialogDescription" />);
    setAlertModalActions(
        <div className="flex justify-end gap-16">
            <AlertDialogAction>
                <Button
                    variant="primary"
                    onClick={(e) => {
                        e.preventDefault();

                        setAlertModalContent(
                            <div className="my-16 flex h-full w-full flex-col items-center justify-center gap-8 self-center">
                                <CircleNotchIcon
                                    size={32}
                                    aria-label={t("fileTab.saveSpinnerText")}
                                    className="text-text my-8 animate-spin"
                                />
                                <T keyName="fileTab.saveSpinnerText" />
                            </div>,
                        );

                        setAlertModalActions(undefined);

                        window.electron
                            .databaseSave()
                            .then((response) => {
                                setAlertModalOpen(false);

                                // User canceled dialog
                                if (response === 0) {
                                    return;
                                } else if (response === 200) {
                                    toast.success(t("fileTab.toasts.success"));
                                } else {
                                    toast.error(t("fileTab.toasts.error"));
                                }
                            })
                            .catch((err: Error) => {
                                setAlertModalOpen(false);
                                toast.error(
                                    t("fileTab.toasts.errorWithDetails", {
                                        error: err.message,
                                    }),
                                );
                            });
                    }}
                >
                    <T keyName="fileTab.saveFile" />
                </Button>
            </AlertDialogAction>
            <AlertDialogCancel>
                <Button
                    variant="secondary"
                    onClick={() => setAlertModalOpen(false)}
                >
                    <T keyName="fileTab.saveFileCancel" />
                </Button>
            </AlertDialogCancel>
        </div>,
    );
    setAlertModalOpen(true);
}
