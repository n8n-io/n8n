import type { AiGatewayConfigDto } from '@n8n/api-types';
import type { INodePropertyOptions, INodeTypeDescription } from 'n8n-workflow';

import type { AssistantGatewayActionMentionItem } from '../assistantAtMentions.types';

/** The `supportedActions` key of a node that has operations but no resources. */
const OPERATION_ONLY = '__operation_only__';

type GatewayActionsConfig = Pick<
	AiGatewayConfigDto,
	'nodes' | 'supportedActions' | 'minNodeTypeVersion'
>;

export function buildGatewayActionMentionKey(
	nodeType: string,
	resource: string | undefined,
	operation: string,
): string {
	return `gatewayAction:${nodeType}:${resource ?? ''}:${operation}`;
}

function isPropertyOption(option: unknown): option is INodePropertyOptions {
	return (
		typeof option === 'object' &&
		option !== null &&
		'name' in option &&
		'value' in option &&
		typeof option.value === 'string'
	);
}

function optionsOf(description: INodeTypeDescription, propertyName: string, resource?: string) {
	const seen = new Set<string>();
	const options: INodePropertyOptions[] = [];
	for (const property of description.properties) {
		if (property.name !== propertyName || property.type !== 'options') continue;
		const shownResources = property.displayOptions?.show?.resource;
		if (resource === undefined ? shownResources !== undefined : !shownResources?.includes(resource))
			continue;
		for (const option of property.options ?? []) {
			if (!isPropertyOption(option) || seen.has(String(option.value))) continue;
			seen.add(String(option.value));
			options.push(option);
		}
	}
	return options;
}

/** Language models, embeddings and other sub-nodes are not actions that a user picks. */
function isSubNode(description: INodeTypeDescription): boolean {
	const { outputs } = description;
	if (!Array.isArray(outputs)) return false;
	return !outputs.some((output) =>
		typeof output === 'string' ? output === 'main' : output.type === 'main',
	);
}

/** The resources and operations of a node, as the gateway allows them. */
function actionsOf(
	description: INodeTypeDescription,
	supportedActions: Record<string, string[]> | undefined,
): Array<{ resource?: string; option: INodePropertyOptions }> {
	if (supportedActions) {
		return Object.entries(supportedActions).flatMap(([resourceKey, operations]) => {
			const resource = resourceKey === OPERATION_ONLY ? undefined : resourceKey;
			const options = optionsOf(description, 'operation', resource);
			// An operation that the node does not describe has no label to show.
			return operations.flatMap((operation) => {
				const option = options.find(({ value }) => value === operation);
				return option ? [{ resource, option }] : [];
			});
		});
	}

	const resources = optionsOf(description, 'resource').map(({ value }) => String(value));
	if (resources.length === 0) {
		return optionsOf(description, 'operation').map((option) => ({ option }));
	}
	return resources.flatMap((resource) =>
		optionsOf(description, 'operation', resource).map((option) => ({ resource, option })),
	);
}

/**
 * The node actions that Gateway credits cover, in the order of the gateway
 * config. Only installed nodes are listed, because the Assistant can only add
 * those.
 */
export function buildGatewayActionItems(
	config: GatewayActionsConfig | null,
	getNodeType: (nodeType: string) => INodeTypeDescription | null,
): AssistantGatewayActionMentionItem[] {
	if (!config) return [];

	const items: AssistantGatewayActionMentionItem[] = [];
	for (const nodeType of config.nodes) {
		const description = getNodeType(nodeType);
		if (!description || isSubNode(description)) continue;

		const nodeTypeVersion = Math.max(
			...(Array.isArray(description.version) ? description.version : [description.version]),
		);
		const minVersion = config.minNodeTypeVersion?.[nodeType];
		if (minVersion !== undefined && nodeTypeVersion < minVersion) continue;

		const serviceName = description.displayName;
		for (const { resource, option } of actionsOf(
			description,
			config.supportedActions?.[nodeType],
		)) {
			const operation = String(option.value);
			const label = option.action ?? option.name;
			const key = buildGatewayActionMentionKey(nodeType, resource, operation);
			items.push({
				key,
				kind: 'gatewayAction',
				source: 'gatewayActions',
				label,
				breadcrumbs: [serviceName, label],
				entityId: key,
				// Lets a search for the service find its actions.
				description: serviceName,
				nodeType,
				nodeTypeVersion,
				...(resource !== undefined ? { resource } : {}),
				operation,
				serviceName,
			});
		}
	}
	return items;
}
