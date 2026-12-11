import { useFileActionHandlers } from "./handlers/useFileActionHandlers";

/** Handlers available before a show is open (launch page). */
export function FileActionHandlers() {
    useFileActionHandlers();
    return null;
}
