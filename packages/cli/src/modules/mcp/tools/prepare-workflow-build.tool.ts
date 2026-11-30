/**
 * PROTOTYPE (Code Mode study). Not for production.
 *
 * One lookup tool for a workflow build. It runs fixed n8n code: no code from
 * the model. It calls the same handlers as search_nodes, get_node_types and
 * get_workflow_best_practices, so scopes and telemetry are the same.
 */
import { z } from 'zod';

import type { ToolDefinition, ToolHandlerResult } from '../mcp.types';
import type { ScriptableTool } from './run-script.tool';

export const MCP_PREPARE_WORKFLOW_BUILD_TOOL_NAME = 'prepare_workflow_build';

const SEARCH_NODES = 'search_nodes';
const GET_NODE_TYPES = 'get_node_types';
const GET_BEST_PRACTICES = 'get_workflow_best_practices';
const VALIDATE_WORKFLOW = 'validate_workflow';
const CREATE_WORKFLOW = 'create_workflow_from_code';

/** Descriptions that tell the client to send the workflow code one time. */
export const PLAIN_MODE_DESCRIPTIONS: Record<string, string> = {
	[CREATE_WORKFLOW]:
		'Create a workflow in n8n from n8n Workflow SDK code. The tool validates the code first. ' +
		'When the code is not valid, nothing is saved and the result lists the errors: fix them and ' +
		`call this tool again. Do not call ${VALIDATE_WORKFLOW} first: that sends the full code twice. ` +
		'If the code fails to parse, call get_workflow_sdk_reference and rewrite it.',
	[VALIDATE_WORKFLOW]:
		'Validate n8n Workflow SDK code without saving it. Optional: ' +
		`${CREATE_WORKFLOW} runs the same validation before it saves. Use this tool only when you ` +
		'want to check code that you do not want to save yet.',
};

/** The `code` argument of create_workflow_from_code, without the "validate first" rule. */
export const PLAIN_MODE_CREATE_CODE_DESCRIPTION =
	'Full TypeScript/JavaScript workflow code using the n8n Workflow SDK. The tool validates it before saving.';

const inputSchema = {
	queries: z
		.array(z.string())
		.optional()
		.describe(
			'Node searches, as for search_nodes: service names ("gmail", "slack"), trigger types ("schedule trigger", "webhook") or utility nodes ("set", "if", "code")',
		),
	nodeIds: z
		.array(
			z.object({
				nodeId: z.string().describe('The node type ID (e.g. "n8n-nodes-base.gmail")'),
				version: z.string().optional(),
				resource: z.string().optional(),
				operation: z.string().optional(),
				mode: z.string().optional(),
			}),
		)
		.optional()
		.describe(
			'Nodes whose TypeScript type definitions you need, as for get_node_types. Use it for node IDs you already know.',
		),
	techniques: z
		.array(z.string())
		.optional()
		.describe('Workflow techniques, as for get_workflow_best_practices (e.g. "scheduling")'),
} satisfies z.ZodRawShape;

function textOf(result: ToolHandlerResult): string {
	if (!('content' in result) || !Array.isArray(result.content)) return '';
	return result.content
		.map((item) => (item.type === 'text' ? item.text : ''))
		.filter((text) => text.length > 0)
		.join('\n');
}

export function createPrepareWorkflowBuildTool(
	tools: Map<string, ScriptableTool>,
): ToolDefinition<typeof inputSchema> | undefined {
	const search = tools.get(SEARCH_NODES);
	const types = tools.get(GET_NODE_TYPES);
	const practices = tools.get(GET_BEST_PRACTICES);
	if (!search || !types) return undefined;

	return {
		name: MCP_PREPARE_WORKFLOW_BUILD_TOOL_NAME,
		config: {
			description:
				'Do the lookups for a workflow build in one call. `queries` searches nodes, `nodeIds` ' +
				'returns the TypeScript type definitions of nodes, and `techniques` returns best ' +
				`practices. One call replaces separate calls to ${SEARCH_NODES}, ${GET_NODE_TYPES} and ` +
				`${GET_BEST_PRACTICES}, and it meets the rule to read the type definitions before you ` +
				'write workflow code. Pass every part you need at once. Call it in the same step as ' +
				'get_workflow_sdk_reference. When a search returns a node ID that you did not pass in ' +
				'`nodeIds`, call this tool again with that ID.',
			inputSchema,
			annotations: {
				title: 'Prepare workflow build',
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		handler: async ({ queries, nodeIds, techniques }, extra) => {
			const sections: string[] = [];
			const run = async (title: string, tool: ScriptableTool, args: unknown) => {
				try {
					const result = await tool.call(args, extra);
					sections.push(`# ${title}\n\n${textOf(result)}`);
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					sections.push(`# ${title}\n\nFailed: ${message}`);
				}
			};
			await Promise.all([
				queries?.length ? run('Node search', search, { queries }) : undefined,
				nodeIds?.length ? run('Node type definitions', types, { nodeIds }) : undefined,
				...(practices && techniques?.length
					? techniques.map(
							async (technique) =>
								await run(`Best practices: ${technique}`, practices, { technique }),
						)
					: []),
			]);
			if (sections.length === 0) {
				return {
					isError: true,
					content: [{ type: 'text', text: 'Pass at least one of queries, nodeIds or techniques.' }],
				};
			}
			return { content: [{ type: 'text', text: sections.join('\n\n') }] };
		},
	};
}
