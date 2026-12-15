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
	if (typeof url !== 'string' || url.includes('{{')) return false;
	const destination = url.trim();
	if (!/^https?:\/\//.test(destination) || !URL.canParse(destination)) return false;
	return !isDomainAllowed({ url: destination, allowedDomains });
}

// Keep the cache local to one tool call, including both sides of an update.
export function createHttpCredentialCheck(readCredential?: ReadCredential) {
	const cache = new Map<string, Policy | null>();
	return async (nodes: NodeJSON[]): Promise<ValidationWarning[]> => {
		const warnings: ValidationWarning[] = [];
		if (!readCredential) return warnings;

		for (const node of nodes) {
			if (node.disabled || !HTTP_NODE_TYPES.has(node.type)) continue;
			const { authentication, nodeCredentialType, genericAuthType, url } = node.parameters ?? {};
			let type: unknown;
			if (authentication === 'predefinedCredentialType') type = nodeCredentialType;
			if (authentication === 'genericCredentialType') type = genericAuthType;
			if (typeof type !== 'string') continue;
			const id = node.credentials?.[type]?.id;
			if (typeof id !== 'string' || !id) continue;

			if (!cache.has(id)) cache.set(id, await readCredential(id));
			const policy = cache.get(id);
			if (policy?.mode === 'none') {
				warnings.push({
					code: 'HTTP_REQUEST_CREDENTIAL_BLOCKED',
					nodeName: node.name,
					message:
						'This credential does not permit HTTP Request nodes. Use a native integration node or select a compatible credential.',
				});
			} else if (policy?.mode === 'domains' && blocksDestination(url, policy.allowedDomains)) {
				warnings.push({
					code: 'HTTP_REQUEST_DOMAIN_BLOCKED',
					nodeName: node.name,
					message:
						'This credential does not permit the configured destination. Select a compatible credential or ask the credential owner to review the domain restrictions.',
				});
			}
		}
		return warnings;
	};
}
