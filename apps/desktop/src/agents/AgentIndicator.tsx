import { useEffect, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import clsx from "clsx";
import { T, useTranslate } from "@tolgee/react";
import { Button } from "@openmarch/ui";
import { RobotIcon } from "@phosphor-icons/react";
import { POPOVER_CLASS } from "@/components/ui/popupClasses";
import { openSettingsAt } from "@/settings/openSettingsAt";
import { agentDisplayName } from "./runAgentCall";
import type { AgentsActivityEvent } from "./settingsProtocol";

/**
 * The editor's "agent at work" pill in the title bar (ADR 0022 §2 "What the person sees"): while
 * agents are calling, it names which agent is at work, and stays a few seconds after the last call
 * so a quick one is seen. Its popover says so, with a way to turn the server off and a link to
 * Settings > Experimental, where AI agents are. Desktop only.
 */

/** How long the pill stays after the last call ends, in ms */
const LINGER_MS = 5000;

export default function AgentIndicator() {
    const { t } = useTranslate();
    const [working, setWorking] = useState<readonly (string | null)[]>([]);
    /** The agents seen in the last call, while the pill lingers */
    const [recent, setRecent] = useState<readonly (string | null)[]>([]);
    const [lingering, setLingering] = useState(false);
    const [open, setOpen] = useState(false);

    useEffect(() => {
        const api = window.electron?.agents;
        if (!api) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const stop = api.onActivity((event: AgentsActivityEvent) => {
            setWorking(event.working);
            if (event.working.length > 0) {
                setRecent(event.working);
                setLingering(true);
                if (timer) clearTimeout(timer);
            } else {
                setRecent([event.client]);
                if (timer) clearTimeout(timer);
                timer = setTimeout(() => setLingering(false), LINGER_MS);
            }
        });
        return () => {
            stop();
            if (timer) clearTimeout(timer);
        };
    }, []);

    const atWork = working.length > 0;
    if (!atWork && !lingering && !open) return null;
    const names = [
        ...new Set((atWork ? working : recent).map(agentDisplayName)),
    ];
    const label = names.join(", ");

    return (
        <Popover.Root open={open} onOpenChange={setOpen}>
            <Popover.Trigger asChild>
                <button
                    type="button"
                    data-testid="agent-indicator"
                    data-working={atWork || undefined}
                    aria-label={t(
                        atWork
                            ? "agents.indicator.working"
                            : "agents.indicator.worked",
                        { names: label },
                    )}
                    className={clsx(
                        "titlebar-button text-sub touch:size-44 touch:justify-center touch:px-0 text-accent hover:bg-text/10 focus-visible:ring-accent flex cursor-pointer items-center gap-6 rounded-full px-8 py-2 leading-none outline-hidden duration-150 ease-out focus-visible:ring-2",
                        atWork && "bg-accent/10",
                    )}
                >
                    <RobotIcon size={14} weight={atWork ? "fill" : "regular"} />
                    <span className="touch:hidden max-w-160 truncate">
                        {label}
                    </span>
                </button>
            </Popover.Trigger>
            <Popover.Portal>
                <Popover.Content
                    side="bottom"
                    align="start"
                    sideOffset={8}
                    className={clsx(
                        POPOVER_CLASS,
                        "z-50 flex w-[20rem] flex-col gap-12",
                    )}
                    data-testid="agent-indicator-popover"
                >
                    <p className="text-body">
                        {t(
                            atWork
                                ? "agents.indicator.working"
                                : "agents.indicator.worked",
                            { names: label },
                        )}
                    </p>
                    <p className="text-sub text-text-subtitle">
                        <T keyName="agents.indicator.undoNote" />
                    </p>
                    <div className="flex flex-wrap justify-end gap-8">
                        <Button
                            variant="secondary"
                            size="compact"
                            onClick={() => {
                                setOpen(false);
                                openSettingsAt("experimental");
                            }}
                        >
                            <T keyName="agents.indicator.settings" />
                        </Button>
                        <Button
                            variant="secondary"
                            size="compact"
                            onClick={() => {
                                setOpen(false);
                                setLingering(false);
                                window.electron.send("settings:set", {
                                    agentsEnabled: false,
                                });
                            }}
                        >
                            <T keyName="agents.indicator.turnOff" />
                        </Button>
                    </div>
                </Popover.Content>
            </Popover.Portal>
        </Popover.Root>
    );
}
