import type { ValidationWarning } from '@n8n/ai-workflow-builder';
import type { NodeJSON } from '@n8n/workflow-sdk';
import { isDomainAllowed } from 'n8n-workflow';

import { HTTP_NODE_TYPES } from '@/services/ai-gateway-eligibility';

type Policy = { mode: unknown; allowedDomains?: unknown };
export type ReadCredential = (id: string) => Promise<Policy | null>;

function blocksDestination(url: unknown, allowedDomains: unknown) {
	// In specific-domains mode, the HTTP Request node rejects an empty list.
	if (typeof allowedDomains !== 'string' || !allowedDomains.trim()) return true;
	if (allowedDomains.startsWith('=')) return false;
	if (typeof url !== 'string') return false;
	const [destination, expression] = url.replace(/^=/, '').trim().split('{{', 2);
	// A path, query, or fragment delimiter must end the authority before the expression.
	if (expression !== undefined && !/^https?:\/\/[^/?#]+[/?#]/i.test(destination)) return false;
	if (!/^https?:\/\//i.test(destination) || !URL.canParse(destination)) return false;
	return !isDomainAllowed({ url: destination, allowedDomains });
}

function credentialId(node: NodeJSON) {
	if (node.disabled || !HTTP_NODE_TYPES.has(node.type)) return;
	const { authentication, nodeCredentialType, genericAuthType } = node.parameters ?? {};
	let type: unknown;
	if (authentication === 'predefinedCredentialType') type = nodeCredentialType;
	if (authentication === 'genericCredentialType') type = genericAuthType;
	return typeof type === 'string' ? node.credentials?.[type]?.id : undefined;
}

// Keep the cache local to one tool call.
export function createHttpCredentialCheck(readCredential?: ReadCredential) {
	const cache = new Map<string, Policy | null>();
	return async (nodes: NodeJSON[], previousNodes?: NodeJSON[]) => {
		const warnings: Array<ValidationWarning & { preExisting?: boolean }> = [];
		if (!readCredential) return warnings;
		const previous = new Map(previousNodes?.map((node) => [node.name, node]));

		for (const node of nodes) {
			const id = credentialId(node);
			const url = node.parameters?.url;
			if (typeof id !== 'string' || !id) continue;

			if (!cache.has(id)) cache.set(id, await readCredential(id));
			const policy = cache.get(id);
			const blocked = policy?.mode === 'none';
			const domainBlocked =
				policy?.mode === 'domains' && blocksDestination(url, policy.allowedDomains);
			if (!blocked && !domainBlocked) continue;

			const before = previous.get(node.name);
			const unchanged =
				before && credentialId(before) === id && (blocked || before.parameters?.url === url);
			const message = blocked
				? 'This credential does not permit HTTP Request nodes. Use a native integration node or select a compatible credential.'
				: 'This credential does not permit the configured destination. Select a compatible credential or ask the credential owner to review the domain restrictions.';
			warnings.push({
				code: blocked ? 'HTTP_REQUEST_CREDENTIAL_BLOCKED' : 'HTTP_REQUEST_DOMAIN_BLOCKED',
				nodeName: node.name,
				message: unchanged ? `[pre-existing] ${message}` : message,
				...(unchanged && { preExisting: true }),
			});
		}
		return warnings;
	};
}
