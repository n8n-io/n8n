import type { InstanceAiGatewayActionAttachment, McpRegistryServerResponse } from '@n8n/api-types';
/** A Gateway credits action that the offer shows as a chip. */
export interface GatewayActionChip {
	slug: string;
	nodeTypeName: string;
	title: string;
	/** What the action does, shown on hover. */
	description?: string;
	iconUrl?: string;
	/** Phrases that tell the action fits a workflow, with words joined by `-`. */
	tags: readonly string[];
}

/** The active actions in the MCP registry list, as offer chips. */
export function toGatewayActionChips(
	servers: readonly McpRegistryServerResponse[],
): GatewayActionChip[] {
	return servers
		.filter((server) => server.aiGatewayKind === 'action' && server.status === 'active')
		.map((server) => ({
			slug: server.slug,
			nodeTypeName: server.nodeTypeName,
			title: server.title,
			description: server.description,
			iconUrl: server.icons[0]?.src,
			tags: server.tags ?? [],
		}));
}

/** The attachment that a chosen action adds to the message. */
export function toGatewayActionAttachment(
	action: GatewayActionChip,
): InstanceAiGatewayActionAttachment {
	return {
		type: 'gateway-action',
		slug: action.slug,
		nodeTypeName: action.nodeTypeName,
		title: action.title,
	};
}
