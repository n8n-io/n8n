import { GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import type { Types } from 'n8n-core';
import { HTTP_REQUEST_AS_TOOL_NODE_TYPE, HTTP_REQUEST_NODE_TYPE } from 'n8n-workflow';
import type { INodeTypeDescription } from 'n8n-workflow';

const getOverrideType = () => Container.get(GlobalConfig).credentials.typeOverride;

/** Makes every node ask for the override credential type instead of its own types. */
export function applyCredentialTypeOverrideToTypes(types: Types): void {
	const overrideType = getOverrideType();
	if (!overrideType) return;
	if (!types.credentials.some(({ name }) => name === overrideType)) {
		throw new UserError(
			`N8N_CREDENTIAL_TYPE_OVERRIDE is "${overrideType}", but no credential type with that name is loaded. Check N8N_CUSTOM_EXTENSIONS`,
		);
	}

	types.nodes = types.nodes.map((description) =>
		withCredentialTypeOverride(description, overrideType),
	);
}

export function applyCredentialTypeOverrideToDescription(
	description: INodeTypeDescription,
	nodeTypeName = description.name,
): INodeTypeDescription {
	const overrideType = getOverrideType();
	return overrideType
		? withCredentialTypeOverride(description, overrideType, nodeTypeName)
		: description;
}

const HTTP_REQUEST_NODE_TYPES = new Set([HTTP_REQUEST_NODE_TYPE, HTTP_REQUEST_AS_TOOL_NODE_TYPE]);

function withCredentialTypeOverride(
	description: INodeTypeDescription,
	overrideType: string,
	nodeTypeName = description.name,
): INodeTypeDescription {
	if (!description.credentials?.length) return description;
	// HTTP Request picks its credential type in its own parameter, which lists the loaded types.
	if (HTTP_REQUEST_NODE_TYPES.has(nodeTypeName)) return description;

	// Keep each credential's displayOptions, so the override type is required only where the
	// original one was, e.g. not on a Webhook with inbound authentication off.
	const conditional = description.credentials.filter((c) => c.displayOptions);
	const alwaysRequired = description.credentials.some((c) => !c.displayOptions && c.required);
	if (alwaysRequired || conditional.length === 0) {
		return { ...description, credentials: [{ name: overrideType, required: alwaysRequired }] };
	}

	return {
		...description,
		credentials: conditional.map(({ required, displayOptions }) => ({
			name: overrideType,
			required,
			displayOptions,
		})),
	};
}
