import { isDraftAgentConfig } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

import {
	isUnchangedCredentialReference,
	visitAgentCredentialReferences,
} from '../utils/visit-agent-credential-references';

/**
 * Clear inaccessible references without changing authored tool inputs.
 * Unchanged references from `previous` stay intact so a co-editor can save
 * unrelated edits without erasing another user's personal credentials.
 */
export function sanitizeUnknownAgentCredentials(
	raw: unknown,
	accessibleCredentialIds: ReadonlySet<string>,
	previous?: unknown,
	comparisonNext: unknown = raw,
): unknown {
	if (!isRecord(raw)) return raw;

	const sanitized = structuredClone(raw);
	visitAgentCredentialReferences(sanitized, ({ id, path, setId, managedToken }) => {
		if (id === managedToken || accessibleCredentialIds.has(id)) return;
		if (isUnchangedCredentialReference(comparisonNext, previous, path, id)) return;
		setId('');
	});

	// Legacy drafts can retain a credential after their model is removed.
	const model = typeof sanitized.model === 'string' ? sanitized.model : undefined;
	if (isDraftAgentConfig({ model }) && typeof sanitized.credential === 'string') {
		sanitized.credential = '';
	}

	return sanitized;
}
