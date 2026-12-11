import { useEffect } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/queryClient";
import { ensureIcuFormatter } from "@/global/singletons/Tolgee";
import NewShowDialog from "./NewShowDialog";

interface NewShowDialogWithQueryProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onCreated: () => void;
}

export default function NewShowDialogWithQuery(
    props: NewShowDialogWithQueryProps,
) {
    useEffect(() => {
        void ensureIcuFormatter();
    }, []);

    return (
        <QueryClientProvider client={queryClient}>
            <NewShowDialog {...props} />
        </QueryClientProvider>
    );
}
