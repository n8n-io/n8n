import { AgentIntegrationSchema } from '@n8n/api-types';

/** The first connection of a type has no number. Later ones are `slack_2_context`, `slack_3_action`, and so on. */
export function getIntegrationToolNames(
	type: string,
	connectionNumber: number,
): { contextToolName: string; actionToolName: string } {
	const baseName = connectionNumber === 1 ? type : `${type}_${connectionNumber}`;
	return { contextToolName: `${baseName}_context`, actionToolName: `${baseName}_action` };
}

// Only these types get channel tools at runtime; n8n Chat and webhook do not.
const INTEGRATION_TYPES = AgentIntegrationSchema.options.map((option) => option.shape.type.value);

const INTEGRATION_TOOL_SUFFIX_PATTERN = /^(?:[2-9]_|[1-9]\d+_)?(?:context|action)$/;

/** True when `name` is a context or action tool name of any connection of a channel type. */
export function isIntegrationToolName(name: string): boolean {
	return INTEGRATION_TYPES.some(
		(type) =>
			name.startsWith(`${type}_`) &&
			INTEGRATION_TOOL_SUFFIX_PATTERN.test(name.slice(type.length + 1)),
	);
}
