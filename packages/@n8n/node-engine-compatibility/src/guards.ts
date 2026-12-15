import type { EngineRequest, INodeCredentials } from 'n8n-workflow';
import { isNodeConnectionType, NodeConnectionTypes } from 'n8n-workflow';

import type { SubNode, TriggerStepConfig, V1Action, V1NodeStepConfig } from './types';

export const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

export function isTriggerStepConfig(config: unknown): config is TriggerStepConfig {
	if (!isRecord(config)) return false;
	return (
		typeof config.nodeType === 'string' &&
		config.nodeType.length > 0 &&
		typeof config.typeVersion === 'number' &&
		isRecord(config.parameters)
	);
}

export function isV1NodeStepConfig(config: unknown): config is V1NodeStepConfig {
	if (!isRecord(config)) return false;
	return (
		typeof config.nodeType === 'string' &&
		config.nodeType.length > 0 &&
		typeof config.typeVersion === 'number' &&
		isRecord(config.parameters) &&
		typeof config.continueOnFail === 'boolean' &&
		(config.alwaysOutputData === undefined || config.alwaysOutputData === true) &&
		(config.executeOnce === undefined || config.executeOnce === true) &&
		(config.credentials === undefined || isNodeCredentials(config.credentials)) &&
		(config.subNodes === undefined ||
			(Array.isArray(config.subNodes) && config.subNodes.every(isSubNode)))
	);
}

function isSubNode(value: unknown): value is SubNode {
	if (!isRecord(value)) return false;
	return (
		typeof value.id === 'string' &&
		typeof value.name === 'string' &&
		value.name.length > 0 &&
		typeof value.connectionType === 'string' &&
		value.connectionType.length > 0 &&
		value.connectionType !== NodeConnectionTypes.Main &&
		typeof value.connectionIndex === 'number' &&
		Number.isInteger(value.connectionIndex) &&
		value.connectionIndex >= 0 &&
		isV1NodeStepConfig(value.config)
	);
}

/** Every entry must have the shape of `INodeCredentialsDetails`, not only the outer map. */
function isNodeCredentials(value: unknown): value is INodeCredentials {
	if (!isRecord(value)) return false;
	return Object.values(value).every(
		(details) =>
			isRecord(details) &&
			(typeof details.id === 'string' || details.id === null) &&
			typeof details.name === 'string',
	);
}

export function isEngineRequest(value: unknown): value is EngineRequest<unknown> {
	return isRecord(value) && Array.isArray(value.actions) && value.actions.every(isV1Action);
}

export function isV1Action(value: unknown): value is V1Action {
	return (
		isRecord(value) &&
		value.actionType === 'ExecutionNodeAction' &&
		typeof value.id === 'string' &&
		typeof value.nodeName === 'string' &&
		isNodeConnectionType(value.type) &&
		isRecord(value.input) &&
		actionItemIndex(value) !== undefined
	);
}

/** `metadata.itemIndex` of a v1 action, 0 when unset, `undefined` when it is not an index. */
export function actionItemIndex(action: { metadata?: unknown }): number | undefined {
	if (!isRecord(action.metadata) || action.metadata.itemIndex === undefined) return 0;
	return isIndex(action.metadata.itemIndex) ? action.metadata.itemIndex : undefined;
}

const isIndex = (value: unknown): value is number =>
	typeof value === 'number' && Number.isInteger(value) && value >= 0;
