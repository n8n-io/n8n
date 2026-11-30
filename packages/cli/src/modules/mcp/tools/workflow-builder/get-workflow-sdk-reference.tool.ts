import type { TelemetryProxy } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import z from 'zod';

import { MCP_GET_SDK_REFERENCE_TOOL } from './constants';
import { getSdkReferenceContent, type SdkReferenceSection } from './sdk-reference-content';
import { USER_CALLED_MCP_TOOL_EVENT } from '../../mcp.constants';
import type { ToolDefinition, UserCalledMCPToolEventPayload } from '../../mcp.types';

const VALID_SECTIONS: SdkReferenceSection[] = [
	'patterns',
	'patterns_detailed',
	'expressions',
	'functions',
	'rules',
	'import',
	'guidelines',
	'design',
	'groups',
	'all',
];

const inputSchema = {
	section: z
		.enum(VALID_SECTIONS as [string, ...string[]])
		.optional()
		.describe(
			'Optional section to retrieve. Omit this for the full reference, or use a section for targeted lookup.',
		),
} satisfies z.ZodRawShape;

const outputSchema = {
	reference: z.string().describe('SDK reference documentation content for the requested section'),
} satisfies z.ZodRawShape;

/**
 * MCP tool that returns the n8n Workflow SDK reference documentation.
 * This should be called first when building workflows to learn the SDK patterns and syntax.
 */
/** PROTOTYPE (Code Mode study): the sections a build needs first, small enough to arrive inline. */
const LEAN_SECTIONS: SdkReferenceSection[] = [
	'import',
	'rules',
	'patterns',
	'expressions',
	'guidelines',
];
const LEAN_NOTE =
	'This is the core of the reference. More sections exist: call this tool again with `section` set to ' +
	'"patterns_detailed" (more examples), "functions" (helper functions), "design" (design guidance) ' +
	'or "groups" (node groups) when you need one of them.';

export const createGetWorkflowSdkReferenceTool = (
	user: User,
	telemetry: TelemetryProxy,
	leanDefault = false,
): ToolDefinition<typeof inputSchema> => ({
	name: MCP_GET_SDK_REFERENCE_TOOL.toolName,
	config: {
		description:
			'Required reference when building a workflow, and only then. Call this BEFORE writing workflow code to learn workflow(), trigger()/node(), .add()/.to(), expr(), and credential patterns.',
		inputSchema,
		outputSchema,
		annotations: {
			title: MCP_GET_SDK_REFERENCE_TOOL.displayTitle,
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false,
		},
	},
	handler: ({ section }: { section?: string }) => {
		const telemetryPayload: UserCalledMCPToolEventPayload = {
			user_id: user.id,
			tool_name: MCP_GET_SDK_REFERENCE_TOOL.toolName,
			parameters: { section },
		};

		const content =
			leanDefault && !section
				? [...LEAN_SECTIONS.map((name) => getSdkReferenceContent(name)), LEAN_NOTE].join('\n\n')
				: getSdkReferenceContent(section as SdkReferenceSection | undefined);

		telemetryPayload.results = { success: true };
		telemetry.track(USER_CALLED_MCP_TOOL_EVENT, telemetryPayload);

		return {
			content: [{ type: 'text', text: content }],
			structuredContent: { reference: content },
		};
	},
});
