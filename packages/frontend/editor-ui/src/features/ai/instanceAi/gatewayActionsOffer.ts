import type { McpRegistryServerResponse } from '@n8n/api-types';

/** A Gateway credits action that the offer shows as a chip. */
export interface GatewayActionChip {
	slug: string;
	nodeTypeName: string;
	title: string;
	iconUrl?: string;
}

export interface GatewayActionsOffer {
	workflowId: string;
	/** Empty while the user has attached every action, so the offer row stays. */
	chips: GatewayActionChip[];
}

export interface GatewayActionsOfferInput {
	isRunSettled: boolean;
	latestBuildWorkflowId: string | null;
	lastRunSucceeded: boolean;
	isAiGatewayEnabled: boolean;
	/** `undefined` until the wallet is loaded. */
	balance: number | undefined;
	actions: readonly GatewayActionChip[];
	/** `undefined` until the workflow is loaded. */
	workflowNodeTypes: readonly string[] | undefined;
	attachedSlugs: readonly string[];
	dismissedKeys: readonly string[];
}

/**
 * Dismissal key for the offer, stored with the other keys in
 * `dismissedContextKeys`. Scoped per workflow, so dismissing it for one workflow
 * does not hide it for another built later in the same thread.
 */
export function gatewayActionsOfferKey(workflowId: string): string {
	return `gateway-actions:${workflowId}`;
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
			iconUrl: server.icons[0]?.src,
		}));
}

/**
 * The offer after a build, or `null`. It shows only once the requested
 * automation works and the run is over, so it never delays or replaces the
 * answer, and only while Gateway credits can pay for the actions.
 */
export function getGatewayActionsOffer(
	input: GatewayActionsOfferInput,
): GatewayActionsOffer | null {
	const workflowId = input.latestBuildWorkflowId;
	if (!input.isRunSettled || !workflowId || !input.lastRunSucceeded) return null;
	if (!input.isAiGatewayEnabled || input.balance === undefined || input.balance <= 0) return null;
	if (!input.workflowNodeTypes) return null;
	if (input.dismissedKeys.includes(gatewayActionsOfferKey(workflowId))) return null;

	const inWorkflow = new Set(input.workflowNodeTypes);
	const missing = input.actions.filter((action) => !inWorkflow.has(action.nodeTypeName));
	if (missing.length === 0) return null;

	const attached = new Set(input.attachedSlugs);
	return { workflowId, chips: missing.filter((action) => !attached.has(action.slug)) };
}
