// Experiment cleanup (176_custom_mcp_server_naming)
import { declareCapability } from '../declareCapability';
import type { CustomMcpServerNamingVariant } from '../types/capability';

/**
 * Active variant of the `176_custom_mcp_server_naming` PostHog experiment. A module cannot import
 * the PostHog store, so the shell reads the flag. Reads reactive state, so call it in a `computed`
 * or getter.
 *
 * Optional: read it with `tryUse()`. No provider means `'control'`.
 * Provided by the shell in `capabilities.manifest.ts`.
 */
export const customMcpServerNamingVariant = declareCapability<() => CustomMcpServerNamingVariant>(
	'custom-mcp-server-naming-variant',
);
// EOF Experiment cleanup
