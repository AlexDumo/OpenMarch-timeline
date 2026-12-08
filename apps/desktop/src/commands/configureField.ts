import { z } from "zod";
import type { FieldProperties } from "@openmarch/core";
import tolgee from "@/global/singletons/Tolgee";
import { queryClient } from "@/global/queryClient";
import FieldPropertiesTemplates from "@/global/classes/FieldProperties.templates";
import {
    applyFieldEdits,
    getFieldPropertiesInTransaction,
} from "@/db-functions/fieldEdits";
import {
    FIELD_TEMPLATE_IDS,
    runFieldEdits,
    type FieldEditRequest,
    type FieldEditResult,
    type FieldTemplateId,
} from "@/field/edits";
import { fieldEditIssueMessage } from "@/field/edits/messages";
import { fieldPropertiesKeys } from "@/hooks/queries/useFieldProperties";
import { marcherAppearancesKeys } from "@/hooks/queries";
import { refuse, succeed } from "./runCommand";
import type { CommandResult } from "./result";
import type { CommandDefinition } from "./types";

const translate = (key: string, params?: Record<string, unknown>) =>
    tolgee.t(key, params as never);

const params = z
    .object({
        template: z
            .enum(FIELD_TEMPLATE_IDS as [FieldTemplateId, ...FieldTemplateId[]])
            .describe(
                "The field template to base the field on, e.g. COLLEGE_FOOTBALL_FIELD_NO_END_ZONES.",
            ),
        keep: z
            .enum(["none", "look", "lines"])
            .optional()
            .describe(
                'What to keep from the current field: "look" (default) takes the template\'s lines and size with the current colors, labels and image settings; "none" takes everything from the template; "lines" keeps the current lines and size with the template\'s look.',
            ),
    })
    .strict();

export type ConfigureFieldParams = z.infer<typeof params>;

/** A field edit's issue code as a snake_case command code ("asymmetric-x" → "asymmetric_x") */
const snake = (code: string) => code.replace(/-/g, "_");

/** The field edit's result as the command's, the edit's result kept as its detail */
function resultOf(
    template: FieldTemplateId,
    edit: FieldEditResult,
    dryRun: boolean,
): CommandResult {
    const error = edit.diff.errors[0];
    if (error) {
        const badParam =
            error.code === "unknown-template" || error.code === "invalid-args";
        return refuse(
            badParam ? "invalid_params" : "edit_refused",
            fieldEditIssueMessage(error, translate, true),
            badParam && error.code === "unknown-template"
                ? { param: "template" }
                : {},
            edit,
        );
    }
    const warnings = edit.diff.warnings.map((issue) => ({
        code: snake(issue.code),
        message: fieldEditIssueMessage(issue, translate),
    }));
    const name = (FieldPropertiesTemplates[template] as FieldProperties).name;
    return succeed(
        edit.diff.empty
            ? tolgee.t("commands.results.unchanged")
            : tolgee.t(
                  dryRun
                      ? "commands.configureField.summaryDryRun"
                      : "commands.configureField.summary",
                  { template: name },
              ),
        {
            ...(warnings.length > 0 ? { warnings } : {}),
            ...(dryRun ? { dryRun: true as const } : {}),
        },
        edit,
    );
}

/**
 * **Configure the field** (fork #1503's reference setting): bases the field on a template, as the
 * Field panel's template sheet does (#824), as one undo step. Running it again changes nothing.
 * A field edit (`applyTemplate`, #823) underneath: the same checks, warnings and dry run.
 */
export const configureFieldCommand: CommandDefinition<ConfigureFieldParams> = {
    id: "configureField",
    params,
    writes: true,
    forAgents: {
        name: "configure_field",
        titleKey: "commands.configureField.title",
        descriptionKey: "commands.configureField.description",
        destructive: true,
        idempotent: true,
    },
    run: async ({ template, keep }, ctx) => {
        const edits: FieldEditRequest[] = [
            {
                edit: "applyTemplate",
                args: keep === undefined ? { template } : { template, keep },
            },
        ];
        if (ctx.dryRun)
            return resultOf(
                template,
                runFieldEdits(
                    await getFieldPropertiesInTransaction({ tx: ctx.db }),
                    edits,
                ),
                true,
            );
        const edit = await applyFieldEdits({ db: ctx.db, edits });
        // The next read sees the new field (ADR 0022 §4.6)
        if (ctx.committed()) {
            await queryClient.invalidateQueries({
                queryKey: fieldPropertiesKeys.detail(),
            });
            await queryClient.invalidateQueries({
                queryKey: marcherAppearancesKeys.all(),
            });
        }
        return resultOf(template, edit, false);
    },
};
