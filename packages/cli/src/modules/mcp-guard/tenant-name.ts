import { createHash } from 'node:crypto';

// The gym accepts a tenant id of 1 to 63 characters.
const MAX_TENANT_LENGTH = 63;
const HASH_LENGTH = 8;

/**
 * Builds the gym tenant id of a run. The hash keeps two run ids that clean to the same name apart.
 * A long run id is cut before the hash, so the id still fits in the limit of the gym.
 */
export function tenantName(runId: string): string {
	const hash = createHash('sha256').update(runId).digest('hex').slice(0, HASH_LENGTH);
	const base = `guard-${runId}`
		.toLowerCase()
		.replace(/[^a-z0-9-]/g, '-')
		.slice(0, MAX_TENANT_LENGTH - HASH_LENGTH - 1);
	return `${base}-${hash}`;
}
