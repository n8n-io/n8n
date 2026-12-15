import type { ValidationWarning } from '@n8n/ai-workflow-builder';
import type { NodeJSON } from '@n8n/workflow-sdk';
import { HTTP_REQUEST_NODE_TYPE, isDomainAllowed } from 'n8n-workflow';

import type { readCredentialDataForEditor } from '../credential-utils';

export type ReadCredential = (id: string) => ReturnType<typeof readCredentialDataForEditor>;

function blocksDestination(url: unknown, allowedDomains: unknown) {
	if (
		typeof url !== 'string' ||
		!/^https?:\/\//i.test(url) ||
		!URL.canParse(url) ||
		url.includes('{{')
	)
		return false;
	// In specific-domains mode, the HTTP Request node rejects an empty list.
	if (typeof allowedDomains !== 'string' || !allowedDomains.trim()) return true;
	if (allowedDomains.startsWith('=')) return false;
	return !isDomainAllowed({ url, allowedDomains });
}

// Keep the cache local to one tool call, including both sides of an update.
export function createHttpCredentialCheck(readCredential?: ReadCredential) {
	const cache = new Map<string, { mode: unknown; allowedDomains: unknown }>();
	return async (nodes: NodeJSON[]): Promise<ValidationWarning[]> => {
		const warnings: ValidationWarning[] = [];
		if (!readCredential) return warnings;

		for (const node of nodes) {
			if (node.disabled || node.type !== HTTP_REQUEST_NODE_TYPE) continue;
			const { authentication, nodeCredentialType, genericAuthType, url } = node.parameters ?? {};
			let type;
			if (authentication === 'predefinedCredentialType') type = nodeCredentialType;
			if (authentication === 'genericCredentialType') type = genericAuthType;
			if (typeof type !== 'string') continue;
			const id = node.credentials?.[type]?.id;
			if (typeof id !== 'string' || !id) continue;

			let policy = cache.get(id);
			if (!policy) {
				const data = (await readCredential(id))?.data;
				policy = { mode: data?.allowedHttpRequestDomains, allowedDomains: data?.allowedDomains };
				cache.set(id, policy);
			}
			if (policy.mode === 'none') {
				warnings.push({
					code: 'HTTP_REQUEST_CREDENTIAL_BLOCKED',
					nodeName: node.name,
					message:
						'This credential does not permit HTTP Request nodes. Use a native integration node or select a compatible credential.',
				});
			} else if (policy.mode === 'domains' && blocksDestination(url, policy.allowedDomains)) {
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
