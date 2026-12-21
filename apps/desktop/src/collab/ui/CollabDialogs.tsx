import { useEffect, useState, type FormEvent } from "react";
import { T, useTranslate } from "@tolgee/react";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogTitle,
    Input,
} from "@openmarch/ui";
import { CheckIcon, CopyIcon } from "@phosphor-icons/react";
import { useCollabStore } from "../session/collabStore";
import { flowErrorText } from "../session/notices";
import { openShowChecksum, sendsRowChanges } from "../session/appHost";
import { MAX_USER_NAME_LENGTH, cleanUserName } from "../session/settings";
import { parseJoinLink } from "../session/joinLink";
import { rememberUserName } from "./useCollabSettings";

/**
 * Make collaborative…, Join session… and the invite link (ADR 0026 §3, §4). Only mounted while
 * the setting is on or a session is open (`CollabRoot`).
 */

const close = () => useCollabStore.getState().openDialog(null);

/** Where a message waits for the window to reload (Make collaborative going back) */
export const PENDING_MESSAGE_KEY = "openmarch.collab.pendingMessage";

function sayAfterReload(text: string | null) {
    if (text) sessionStorage.setItem(PENDING_MESSAGE_KEY, text);
}

/** The remembered name, else the OS user's */
function useDefaultName(open: boolean): [string, (name: string) => void] {
    const remembered = useCollabStore((state) => state.userName);
    const [name, setName] = useState(remembered);
    useEffect(() => {
        if (!open) return;
        if (remembered) {
            setName(remembered);
            return;
        }
        let live = true;
        void window.electron.collab.defaultName().then((osName) => {
            if (live) setName(osName);
        });
        return () => {
            live = false;
        };
    }, [open, remembered]);
    return [name, setName];
}

function NameField({
    id,
    value,
    onChange,
}: {
    id: string;
    value: string;
    onChange: (value: string) => void;
}) {
    const { t } = useTranslate();
    return (
        <div className="flex flex-col gap-4">
            <label htmlFor={id} className="text-body text-text">
                <T keyName="collab.name.label" />
            </label>
            <Input
                id={id}
                value={value}
                maxLength={MAX_USER_NAME_LENGTH}
                placeholder={t("collab.name.placeholder")}
                onChange={(event) => onChange(event.target.value)}
            />
            <p className="text-sub text-text-subtitle">
                <T keyName="collab.name.hint" />
            </p>
        </div>
    );
}

function ErrorText({ text }: { text: string | null }) {
    if (!text) return null;
    return (
        <p role="alert" className="text-sub text-red">
            {text}
        </p>
    );
}

export function MakeCollaborativeDialog() {
    const { t } = useTranslate();
    const open = useCollabStore((state) => state.dialog === "make");
    const serverUrl = useCollabStore((state) => state.serverUrl);
    const [name, setName] = useDefaultName(open);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (open) setError(null);
    }, [open]);

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        const userName = cleanUserName(name);
        if (!userName || busy) return;
        setBusy(true);
        setError(null);
        rememberUserName(userName);
        const api = window.electron.collab;
        try {
            const prepared = await api.makePrepare();
            if (!prepared.ok) {
                setError(flowErrorText(prepared, t));
                return;
            }
            // ADR 0026 §8 checksum of the copy main just opened (its history emptied)
            const result = await api.makeCreate({
                serverUrl,
                userName,
                // A session that sends row changes hashes no history (each client's own)
                checksum: await openShowChecksum({
                    history: !sendsRowChanges(api),
                }),
            });
            if (result.ok) {
                // The window reloads into the session; the invite shows after it
                close();
                return;
            }
            // The person's own show again: main reopens it and the window reloads, so the reason
            // is said after the reload
            sayAfterReload(flowErrorText(result, t));
            await api.makeAbort();
        } catch (failure) {
            console.error("Make collaborative failed", failure);
            sayAfterReload(t("collab.failed", { message: String(failure) }));
            await api.makeAbort().catch(() => undefined);
        } finally {
            setBusy(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={(next) => !next && !busy && close()}>
            <DialogContent className="w-[30rem]" aria-describedby={undefined}>
                <DialogTitle>
                    <T keyName="collab.make.title" />
                </DialogTitle>
                <form
                    className="flex flex-col gap-16"
                    onSubmit={(event) => void submit(event)}
                >
                    <DialogDescription>
                        <T keyName="collab.make.explanation" />
                    </DialogDescription>
                    <p className="text-sub text-text-subtitle">
                        <T keyName="collab.make.saveCopyHint" />
                    </p>
                    <NameField
                        id="collab-make-name"
                        value={name}
                        onChange={setName}
                    />
                    <p className="text-sub text-text-subtitle">
                        <T
                            keyName="collab.make.server"
                            params={{ server: serverUrl }}
                        />
                    </p>
                    <ErrorText text={error} />
                    <div className="flex justify-end gap-8">
                        <Button
                            type="button"
                            variant="secondary"
                            onClick={close}
                            disabled={busy}
                        >
                            <T keyName="collab.cancel" />
                        </Button>
                        <Button
                            type="submit"
                            variant="primary"
                            disabled={busy || !cleanUserName(name)}
                        >
                            {busy ? (
                                <T keyName="collab.make.working" />
                            ) : (
                                <T keyName="collab.make.submit" />
                            )}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}

export function JoinSessionDialog() {
    const { t } = useTranslate();
    const open = useCollabStore((state) => state.dialog === "join");
    const [name, setName] = useDefaultName(open);
    const [link, setLink] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (open) setError(null);
    }, [open]);

    const linkValid = parseJoinLink(link) !== null;

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        const userName = cleanUserName(name);
        if (!userName || busy) return;
        if (!linkValid) {
            setError(t("collab.join.badLink"));
            return;
        }
        setBusy(true);
        setError(null);
        rememberUserName(userName);
        try {
            const result = await window.electron.collab.join({
                joinUrl: link.trim(),
                userName,
            });
            if (result.ok) {
                close();
                return;
            }
            setError(flowErrorText(result, t));
        } catch (failure) {
            console.error("Join session failed", failure);
            setError(t("collab.failed", { message: String(failure) }));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={(next) => !next && !busy && close()}>
            <DialogContent className="w-[30rem]" aria-describedby={undefined}>
                <DialogTitle>
                    <T keyName="collab.join.title" />
                </DialogTitle>
                <form
                    className="flex flex-col gap-16"
                    onSubmit={(event) => void submit(event)}
                >
                    <DialogDescription>
                        <T keyName="collab.join.explanation" />
                    </DialogDescription>
                    <div className="flex flex-col gap-4">
                        <label
                            htmlFor="collab-join-link"
                            className="text-body text-text"
                        >
                            <T keyName="collab.join.link" />
                        </label>
                        <Input
                            id="collab-join-link"
                            value={link}
                            spellCheck={false}
                            placeholder="http://127.0.0.1:8787/s/…" // i18n-ignore: an example link
                            onChange={(event) => setLink(event.target.value)}
                        />
                    </div>
                    <NameField
                        id="collab-join-name"
                        value={name}
                        onChange={setName}
                    />
                    <ErrorText text={error} />
                    <div className="flex justify-end gap-8">
                        <Button
                            type="button"
                            variant="secondary"
                            onClick={close}
                            disabled={busy}
                        >
                            <T keyName="collab.cancel" />
                        </Button>
                        <Button
                            type="submit"
                            variant="primary"
                            disabled={
                                busy || !cleanUserName(name) || !link.trim()
                            }
                        >
                            {busy ? (
                                <T keyName="collab.join.working" />
                            ) : (
                                <T keyName="collab.join.submit" />
                            )}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}

/** The invite link with a Copy button */
export function CopyLinkButton({ link }: { link: string }) {
    const [copied, setCopied] = useState(false);
    useEffect(() => {
        if (!copied) return;
        const timer = setTimeout(() => setCopied(false), 1500);
        return () => clearTimeout(timer);
    }, [copied]);
    return (
        <Button
            type="button"
            variant="secondary"
            onClick={() => {
                void navigator.clipboard
                    .writeText(link)
                    .then(() => setCopied(true));
            }}
        >
            {copied ? <CheckIcon size={16} /> : <CopyIcon size={16} />}
            {copied ? (
                <T keyName="collab.invite.copied" />
            ) : (
                <T keyName="collab.invite.copy" />
            )}
        </Button>
    );
}

export function InviteDialog() {
    const open = useCollabStore((state) => state.dialog === "invite");
    const session = useCollabStore((state) => state.session);
    if (!session) return null;
    return (
        <Dialog open={open} onOpenChange={(next) => !next && close()}>
            <DialogContent className="w-[32rem]" aria-describedby={undefined}>
                <DialogTitle>
                    <T keyName="collab.invite.title" />
                </DialogTitle>
                <DialogDescription>
                    <T keyName="collab.invite.explanation" />
                </DialogDescription>
                <code
                    className="rounded-6 border-stroke bg-fg-2 text-sub border px-8 py-6 break-all select-all"
                    data-testid="collab-invite-link"
                >
                    {session.joinUrl}
                </code>
                <div className="flex justify-end gap-8">
                    <CopyLinkButton link={session.joinUrl} />
                    <Button type="button" variant="primary" onClick={close}>
                        <T keyName="collab.invite.done" />
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}
