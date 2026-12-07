import { declareCapability } from '../declareCapability';

/**
 * Whether the PostHog flag `163_frontend_data_worker` is on. Then the shell's node types are the
 * only source of node types: read them through `typeDescriptions`, never from `types/nodes.json`.
 * A module cannot import the PostHog store, so the shell reads the flag.
 *
 * Optional: read it with `tryUse()`. No provider means the flag is off.
 * Provided by the shell in `capabilities.manifest.ts`.
 */
export const nodeTypesFromDataWorker = declareCapability<() => boolean>(
	'node-types-from-data-worker',
);
