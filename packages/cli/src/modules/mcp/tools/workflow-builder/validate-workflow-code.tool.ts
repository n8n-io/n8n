import type { TelemetryProxy } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { toEngineConnections, toGroupValidationNodes } from '@n8n/workflow-sdk';
import { validateWorkflowGroups, type INodeTypes } from 'n8n-workflow';
import z from 'zod';

import { makeGetNodeTypeForGrouping } from '@/workflow-helpers';

import { rememberToolError } from '../../mcp-tool-error-reason';
import { USER_CALLED_MCP_TOOL_EVENT } from '../../mcp.constants';
import type { ToolDefinition, UserCalledMCPToolEventPayload } from '../../mcp.types';
import { getSdkReferenceHint } from '../workflow-validation.utils';
import { buildInvalidAiToolSourceErrorResponse } from './connection-structure-check';
import { CODE_BUILDER_VALIDATE_TOOL, MAX_WORKFLOW_CODE_LENGTH } from './constants';
import { createHttpCredentialCheck, type ReadCredential } from './http-credential-warnings';
import { validateScheduleTriggerIntervals } from './schedule-trigger-validation';

const buildInputSchema = (maxWorkflowCodeLength: number) =>
	({
		code: z
			.string()
			.max(maxWorkflowCodeLength)
			.describe(
				`Full TypeScript/JavaScript workflow code using the n8n Workflow SDK. Must include the workflow export. Max ${maxWorkflowCodeLength} characters.`,
			),
	}) satisfies z.ZodRawShape;

type ValidateWorkflowCodeInputSchema = ReturnType<typeof buildInputSchema>;

const outputSchema = {
	valid: z.boolean().describe('Whether the workflow code is valid'),
	nodeCount: z.number().optional().describe('The number of nodes in the workflow (if valid)'),
	warnings: z
		.array(
			z.object({
				code: z.string().describe('The warning code identifying the type of warning'),
				message: z.string().describe('The warning message'),
				nodeName: z.string().optional().describe('The node that triggered the warning'),
				parameterPath: z
					.string()
					.optional()
					.describe('The parameter path that triggered the warning'),
			}),
		)
		.optional()
		.describe('Validation warnings (if any)'),
	errors: z.array(z.string()).optional().describe('Validation errors (if invalid)'),
	hint: z
		.string()
		.optional()
		.describe(
			'Actionable hint for recovering from the error. When present, follow the suggested action before retrying.',
		),
} satisfies z.ZodRawShape;

/**
 * MCP tool that validates n8n Workflow SDK code.
 * Parses and validates the code, returning the workflow JSON if valid or errors if not.
 */
export const createValidateWorkflowCodeTool = (
	user: User,
	telemetry: TelemetryProxy,
	nodeTypes: INodeTypes,
	maxWorkflowCodeLength: number = MAX_WORKFLOW_CODE_LENGTH,
	readCredential?: ReadCredential,
): ToolDefinition<ValidateWorkflowCodeInputSchema> => ({
	name: CODE_BUILDER_VALIDATE_TOOL.toolName,
	config: {
		description:
			'Validate n8n Workflow SDK code without saving it. create_workflow_from_code runs the same code checks before it saves, so do not call this before it. One difference: this tool reports invalid node groups as errors, and create_workflow_from_code skips them and lists them in skippedGroups. If you have not already read get_workflow_sdk_reference, call that first; guessing SDK syntax commonly creates invalid workflows.',
		inputSchema: buildInputSchema(maxWorkflowCodeLength),
		outputSchema,
		annotations: {
			title: CODE_BUILDER_VALIDATE_TOOL.displayTitle,
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false,
		},
	},
	handler: async ({ code }: { code: string }) => {
		const telemetryPayload: UserCalledMCPToolEventPayload = {
			user_id: user.id,
			tool_name: CODE_BUILDER_VALIDATE_TOOL.toolName,
			parameters: { codeLength: code.length },
		};

		try {
			const { ParseValidateHandler, stripImportStatements } = await import(
				'@n8n/ai-workflow-builder'
			);
			const handler = new ParseValidateHandler({
				generatePinData: false,
				nodeTypesProvider: nodeTypes,
			});
			const strippedCode = stripImportStatements(code);
			const result = await handler.parseAndValidate(strippedCode);
			await validateScheduleTriggerIntervals(result.workflow.nodes);

			const invalidToolSourceResponse = buildInvalidAiToolSourceErrorResponse(
				result.workflow,
				nodeTypes,
				(errorMessage) => ({ valid: false, errors: [errorMessage] }),
				telemetryPayload,
				telemetry,
			);
			if (invalidToolSourceResponse) return invalidToolSourceResponse;

			// Report node-group rule violations as validation errors, with the same
			// messages the save path rejects with — like the ai_tool-source check
			// above, they hard-block saving.
			if ((result.workflow.nodeGroups?.length ?? 0) > 0) {
				const groupsResult = validateWorkflowGroups({
					nodes: toGroupValidationNodes(result.workflow.nodes),
					connectionsBySourceNode: toEngineConnections(result.workflow.connections),
					nodeGroups: result.workflow.nodeGroups,
					getNodeType: makeGetNodeTypeForGrouping(nodeTypes),
				});
				if (!groupsResult.valid) {
					const errorMessages = groupsResult.violations.map((violation) => violation.message);

					telemetryPayload.results = {
						success: false,
						error: errorMessages.join(' '),
						data: {
							groupCount: result.workflow.nodeGroups?.length ?? 0,
							groupViolationCount: groupsResult.violations.length,
							groupViolationCodes: [
								...new Set(groupsResult.violations.map((violation) => violation.code)),
							],
						},
					};
					telemetry.track(USER_CALLED_MCP_TOOL_EVENT, telemetryPayload);

					const output = { valid: false, errors: errorMessages };
					return {
						content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
						structuredContent: output,
						isError: true,
					};
				}
			}

			const checkCredentials = createHttpCredentialCheck(readCredential);
			result.warnings.push(...(await checkCredentials(result.workflow.nodes)));
			telemetryPayload.results = {
				success: true,
				data: {
					nodeCount: result.workflow.nodes.length,
					warningCount: result.warnings.length,
					groupCount: result.workflow.nodeGroups?.length ?? 0,
				},
			};
			telemetry.track(USER_CALLED_MCP_TOOL_EVENT, telemetryPayload);

			const response: Record<string, unknown> = {
				valid: true,
				nodeCount: result.workflow.nodes.length,
			};

			if (result.warnings.length > 0) {
				response.warnings = result.warnings;
			}

			return {
				content: [{ type: 'text', text: JSON.stringify(response, null, 2) }],
				structuredContent: response,
			};
		} catch (error) {
			const errorMessage = error instanceof Error ? error.message : String(error);

			telemetryPayload.results = {
				success: false,
				error: errorMessage,
			};
			telemetry.track(USER_CALLED_MCP_TOOL_EVENT, telemetryPayload);

			const hint = getSdkReferenceHint(error);

			const output = {
				valid: false,
				errors: [errorMessage],
				...(hint ? { hint } : {}),
			};

			return rememberToolError(
				{
					content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
					structuredContent: output,
					isError: true,
				},
				error,
			);
		}
	},
});
