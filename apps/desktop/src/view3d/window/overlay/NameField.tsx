import { useEffect, useRef, useState } from "react";
import { Input } from "@openmarch/ui";

/**
 * A name saved on Enter or when focus leaves, so one rename is one change;
 * Esc puts the saved name back. With a placeholder (a default camera's own
 * label), clearing the name gives the label back; without one, an empty
 * name is ignored.
 */
export function NameField({
    value,
    placeholder,
    focus = false,
    onFocused,
    maxLength,
    label,
    testId,
    onCommit,
}: {
    value: string;
    placeholder?: string;
    focus?: boolean;
    onFocused?: () => void;
    maxLength: number;
    label: string;
    testId: string;
    onCommit: (name: string) => void;
}) {
    const ref = useRef<HTMLInputElement>(null);
    const [draft, setDraft] = useState(value);
    useEffect(() => setDraft(value), [value]);
    useEffect(() => {
        if (!focus || !ref.current) return;
        ref.current.focus();
        ref.current.select();
        onFocused?.();
    }, [focus, onFocused]);

    const commit = () => {
        const name = draft.trim();
        if (!name && !placeholder) setDraft(value);
        else if (name !== value) onCommit(name);
        else setDraft(value);
    };
    return (
        <Input
            ref={ref}
            compact
            value={draft}
            maxLength={maxLength}
            placeholder={placeholder}
            aria-label={label}
            data-testid={testId}
            className="hover:border-stroke focus:border-accent min-w-0 flex-1 border-transparent bg-transparent"
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
                if (event.key === "Enter") {
                    event.currentTarget.blur();
                } else if (event.key === "Escape") {
                    setDraft(value);
                    event.preventDefault();
                }
            }}
        />
    );
}
