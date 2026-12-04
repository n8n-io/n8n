import type { BuiltTool } from '@n8n/agents';
import { isZodSchema, zodToJsonSchema } from '@n8n/ai-utilities/json-schema';
import { isRecord } from '@n8n/utils/is-record';
import { scrubSecretsInText } from '@n8n/utils/scrub-secrets';
import { UnexpectedError, UserError } from '@n8n/errors';
import { z } from 'zod';

import { approvalArgsNeedRedaction } from '../execution-recorder';
import { buildToolRegistry } from '../tool-registry';

const DESCRIPTION_FIELD = '__approvalDescription';
const descriptionSchema = z.string().trim().min(1).max(500);

/** Add approval context to the model input. Keep it out of tool arguments. */
export function withApprovalDescription(
	tool: BuiltTool,
	requiresDescription?: (input: unknown) => boolean,
): BuiltTool {
	const registryEntry = buildToolRegistry([tool]).get(tool.name);
	const originalSchema = tool.inputSchema;
	const schema = zodToJsonSchema(originalSchema ?? z.object({}));
	if (!schema || Object.hasOwn(schema.properties ?? {}, DESCRIPTION_FIELD)) {
		throw new UnexpectedError(`Cannot add an approval description to tool "${tool.name}"`);
	}
	const approvalGuidance = requiresDescription
		? 'Some actions in this tool require approval. For those actions only, follow the approval guidance below.'
		: 'This tool requires approval before it runs.';
	return {
		...tool,
		description: `${tool.description}\n\n${approvalGuidance} Once you have the required inputs, call the tool directly. The approval flow asks for the decision. Do not ask for a separate confirmation in chat for the same action. In the same call, include __approvalDescription based on the arguments you are passing.`,
		inputSchema: {
			...schema,
			properties: {
				...schema.properties,
				[DESCRIPTION_FIELD]: {
					type: 'string',
					minLength: 1,
					maxLength: 500,
					description:
						'Required for calls that need approval. Summarize the arguments in this call in one or two short sentences. Use at most 500 characters. State the action, its target, its effect, and the values the reviewer needs to make a decision. Do not invent details. Use the language of the user. Do not include JSON, credentials, or secrets.',
				},
			},
			required: [...(schema.required ?? []), ...(requiresDescription ? [] : [DESCRIPTION_FIELD])],
		},
		onCancellation: tool.onCancellation
			? async (input, ctx) => {
					const argumentsInput = isRecord(input)
						? Object.fromEntries(Object.entries(input).filter(([key]) => key !== DESCRIPTION_FIELD))
						: input;
					await tool.onCancellation?.(argumentsInput, ctx);
				}
			: undefined,
		handler: async (input, ctx) => {
			if (!isRecord(input))
				throw new UserError('An approval request must include a short description.');
			const { [DESCRIPTION_FIELD]: description, ...argumentsInput } = input;
			const parsedDescription = descriptionSchema.safeParse(description);
			if (
				!parsedDescription.success &&
				!(description === undefined && requiresDescription?.(argumentsInput) === false)
			) {
				throw new UserError(
					'Include __approvalDescription with one or two short sentences about the action, its target, and its effect. Use at most 500 characters.',
				);
			}
			const toolInput = isZodSchema(originalSchema)
				? await originalSchema.parseAsync(argumentsInput)
				: argumentsInput;
			// A summary can repeat values that the approval display redacts.
			const approvalDescription =
				parsedDescription.success && !approvalArgsNeedRedaction(toolInput, registryEntry)
					? scrubSecretsInText(parsedDescription.data)
					: undefined;
			return await tool.handler?.(toolInput, { ...ctx, approvalDescription });
		},
	};
}
