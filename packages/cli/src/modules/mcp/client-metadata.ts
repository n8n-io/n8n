import {
	CLIENT_CAPABILITIES_META_KEY,
	CLIENT_INFO_META_KEY,
	PROTOCOL_VERSION_META_KEY,
	SUPPORTED_PROTOCOL_VERSIONS,
} from '@modelcontextprotocol/server';
import {
	getMcpClientBrand,
	getMcpClientType,
	type McpClientBrandName,
	type McpClientType,
} from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

type InputAction = 'accept' | 'cancel' | 'decline';

export type ClientMetadata = {
	client_brand: McpClientBrandName | null;
	client_type: McpClientType | null;
	protocol_version?: string;
	client_capabilities?: string[];
	input_actions?: InputAction[];
};

// The SDK lists only the legacy initialize revisions in SUPPORTED_PROTOCOL_VERSIONS.
const protocolVersions = new Set([...SUPPORTED_PROTOCOL_VERSIONS, '2026-07-28']);

function capabilityLabels(capabilities: Record<string, unknown>, modern: boolean): string[] {
	const labels: string[] = [];
	const { elicitation, experimental, extensions, roots, sampling } = capabilities;
	if (isRecord(elicitation)) {
		labels.push('elicitation');
		if (isRecord(elicitation.form)) labels.push('elicitation.form');
		if (isRecord(elicitation.url)) labels.push('elicitation.url');
	}
	if (isRecord(experimental)) labels.push('experimental');
	if (isRecord(extensions)) labels.push('extensions');
	if (isRecord(roots)) {
		labels.push('roots');
		if (roots.listChanged === true) labels.push('roots.listChanged');
	}
	if (isRecord(sampling)) {
		labels.push('sampling');
		if (isRecord(sampling.context)) labels.push('sampling.context');
		if (isRecord(sampling.tools)) labels.push('sampling.tools');
	}
	if (!modern && isRecord(capabilities.tasks)) labels.push('tasks');
	return labels;
}

function inputActions(responses: Record<string, unknown>): InputAction[] {
	const actions: InputAction[] = [];
	for (const response of Object.values(responses)) {
		// As in the SDK, accept only bare results, not wrapped responses.
		if (!isRecord(response) || 'method' in response || 'result' in response) continue;
		const { action } = response;
		if (action === 'accept' || action === 'cancel' || action === 'decline') actions.push(action);
		// Omit oversized sets instead of sending partial counts or dropping the whole event.
		if (actions.length > 128) return [];
	}
	return actions.sort();
}

/** Read the wire params of this request only. Do not mix the modern envelope with initialize fields. */
export function clientMetadata(params: unknown): ClientMetadata {
	if (!isRecord(params)) return { client_brand: null, client_type: null };

	const meta = params._meta;
	const modern =
		isRecord(meta) &&
		(PROTOCOL_VERSION_META_KEY in meta ||
			CLIENT_INFO_META_KEY in meta ||
			CLIENT_CAPABILITIES_META_KEY in meta);
	const clientInfo = modern ? meta[CLIENT_INFO_META_KEY] : params.clientInfo;
	const protocolVersion = modern ? meta[PROTOCOL_VERSION_META_KEY] : params.protocolVersion;
	const capabilities = modern ? meta[CLIENT_CAPABILITIES_META_KEY] : params.capabilities;
	const name = isRecord(clientInfo) && typeof clientInfo.name === 'string' ? clientInfo.name : '';
	const metadata: ClientMetadata = {
		client_brand: getMcpClientBrand(name),
		client_type: getMcpClientType(name),
	};
	if (typeof protocolVersion === 'string' && protocolVersions.has(protocolVersion)) {
		metadata.protocol_version = protocolVersion;
	}
	if (isRecord(capabilities)) metadata.client_capabilities = capabilityLabels(capabilities, modern);
	if (isRecord(params.inputResponses)) {
		const actions = inputActions(params.inputResponses);
		if (actions.length > 0) metadata.input_actions = actions;
	}
	return metadata;
}
