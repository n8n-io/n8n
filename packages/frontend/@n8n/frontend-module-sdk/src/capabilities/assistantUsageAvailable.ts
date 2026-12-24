import { declareCapability } from '../declareCapability';

/**
 * Whether the current user can see the n8n Assistant usage, which the insights Assistant tab
 * shows. The shell owns the Assistant, so it decides. Reads reactive state, so call it in a
 * `computed`.
 *
 * Optional: read it with `tryUse()`. No provider means no tab.
 * Provided by the shell in `capabilities.manifest.ts`.
 */
export const assistantUsageAvailable = declareCapability<() => boolean>(
	'assistant-usage-available',
);
