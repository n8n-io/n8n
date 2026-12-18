import { GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import type { Types } from 'n8n-core';
import { HTTP_REQUEST_AS_TOOL_NODE_TYPE, HTTP_REQUEST_NODE_TYPE } from 'n8n-workflow';
import type { INodeTypeDescription } from 'n8n-workflow';

const getManagedType = () => Container.get(GlobalConfig).credentials.managedType;

/** Makes every node ask for the managed credential type instead of its own types. */
export function applyManagedCredentialToTypes(types: Types): void {
	const managedType = getManagedType();
	if (!managedType) return;
	if (!types.credentials.some(({ name }) => name === managedType)) {
		throw new UserError(
			`N8N_MANAGED_CREDENTIAL_TYPE is "${managedType}", but no credential type with that name is loaded. Check N8N_CUSTOM_EXTENSIONS`,
		);
	}

	types.nodes = types.nodes.map((description) => withManagedCredential(description, managedType));
}

export function applyManagedCredentialToDescription(
	description: INodeTypeDescription,
	nodeTypeName = description.name,
): INodeTypeDescription {
	const managedType = getManagedType();
	return managedType ? withManagedCredential(description, managedType, nodeTypeName) : description;
}

const HTTP_REQUEST_NODE_TYPES = new Set([HTTP_REQUEST_NODE_TYPE, HTTP_REQUEST_AS_TOOL_NODE_TYPE]);

function withManagedCredential(
	description: INodeTypeDescription,
	managedType: string,
	nodeTypeName = description.name,
): INodeTypeDescription {
	if (!description.credentials?.length) return description;
	// HTTP Request picks its credential type in its own parameter, which lists the loaded types.
	if (HTTP_REQUEST_NODE_TYPES.has(nodeTypeName)) return description;

	// Keep each credential's displayOptions, so the managed type is required only where the
	// original one was, e.g. not on a Webhook with inbound authentication off.
	const conditional = description.credentials.filter((c) => c.displayOptions);
	const alwaysRequired = description.credentials.some((c) => !c.displayOptions && c.required);
	if (alwaysRequired || conditional.length === 0) {
		return { ...description, credentials: [{ name: managedType, required: alwaysRequired }] };
	}

	return {
		...description,
		credentials: conditional.map(({ required, displayOptions }) => ({
			name: managedType,
			required,
			displayOptions,
		})),
	};
}
