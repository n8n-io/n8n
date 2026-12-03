import { scrubSecretsInText } from '@n8n/utils/scrub-secrets';

import {
	renderAssistantDraft,
	sanitizeDiagnosticText,
	type FixWithAssistantI18n,
} from './fix-with-assistant';

/** Bounded to what the hand-off would actually send, so a pasted log stays cheap. */
const MAX_CHANGE_REQUEST_LENGTH = 4_000;

/**
 * Prompt that hands a preview-chat request, which the agent could not do, to the
 * n8n Assistant. The user wrote this sentence themselves, so it goes across as
 * plain text — no fencing, no "treat this as data" preamble. It is still
 * scrubbed, because a pasted secret should not travel to another surface.
 */
export function buildAgentChangeRequestPrompt(
	changeRequest: string,
	i18n: FixWithAssistantI18n,
): string {
	// Scrub before the cut: slicing first can split a secret, leaving a prefix
	// the scrubber no longer recognises.
	const sanitized = scrubSecretsInText(sanitizeDiagnosticText(changeRequest.trim())).slice(
		0,
		MAX_CHANGE_REQUEST_LENGTH,
	);
	return renderAssistantDraft(
		i18n,
		'agents.builder.preview.editRequest.prompt.template',
		'request',
		sanitized,
	);
}
