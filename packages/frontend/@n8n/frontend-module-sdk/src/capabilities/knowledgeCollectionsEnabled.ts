import { declareCapability } from '../declareCapability';

/**
 * Whether knowledge collections are on: the knowledge module is active, and the operator
 * override or the PostHog flag is on. A module cannot read the flag, so the shell does. Reads
 * reactive state, so call it in a `computed`.
 *
 * Optional: read it with `tryUse()`. No provider means collections are off.
 * Provided by the shell in `capabilities.manifest.ts`.
 */
export const knowledgeCollectionsEnabled = declareCapability<() => boolean>(
	'knowledge-collections-enabled',
);
