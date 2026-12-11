import { create } from "zustand";
import { useExportOptionsStore } from "@/components/exporting/exportOptionsStore";

export type ExportTab =
    | "mobile"
    | "coordinate-sheets"
    | "drill-charts"
    | "video";

/** Open state for app-level dialogs, so actions (shortcuts, the command palette) can open them from anywhere. */
interface AppDialogStore {
    exportOpen: boolean;
    exportTab: ExportTab;
    setExportOpen: (open: boolean) => void;
    setExportTab: (tab: ExportTab) => void;
    openExport: (tab?: ExportTab) => void;
}

export const useAppDialogStore = create<AppDialogStore>((set) => ({
    exportOpen: false,
    exportTab: "mobile",
    setExportOpen: (exportOpen) => {
        set({ exportOpen });
        if (!exportOpen) useExportOptionsStore.getState().reset();
    },
    setExportTab: (exportTab) => set({ exportTab }),
    openExport: (tab = "mobile") => set({ exportOpen: true, exportTab: tab }),
}));
