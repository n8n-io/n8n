import type { PromotionEnvironmentRemote } from '@n8n/api-types';

import { PROMOTION_BRANCH_PREFIX } from './constants';
import type {
	PromotionCacheDescriptor,
	PromotionOperationInput,
	ResolvedPromotionConfig,
} from './promotions.types';

/** Build a valid Git branch name for one promotion. */
export function buildPromotionBranchName(now: Date): string {
	return `${PROMOTION_BRANCH_PREFIX}${now.toISOString().replace(/[:.]/g, '-')}`;
}

/**
 * Promotions only: trust the certificates in SSL_CERT_DIR, which the Docker image sets for
 * /opt/custom-certificates. Source Control uses `buildHttpsGitConfig` and does not get this.
 */
export function buildPromotionCaPathConfig(): string[] {
	const { GIT_SSL_CAPATH, SSL_CERT_DIR } = process.env;
	// A CA path adds to the default CA file of libcurl, so public hosts stay trusted.
	return !GIT_SSL_CAPATH && SSL_CERT_DIR ? [`http.sslCAPath=${SSL_CERT_DIR}`] : [];
}

/**
 * The branch a plain-Git config checks out. Apply reads the branch it imports
 * from; Promote reads the branch it starts from. This is the only place that
 * looks at direction to find a configured branch, so clone, cache identity, and
 * the transport all agree on one value.
 */
export function checkoutBranchName(config: ResolvedPromotionConfig): string {
	return config.direction === 'apply' ? config.settings.branchName : config.settings.baseBranchName;
}

/** Keep the repository URL consistent across Git operations and cache identity. */
export function repositoryUrl(input: PromotionOperationInput): string {
	return input.remote.remoteUrl;
}

/**
 * The cache descriptor written after a clone and compared on every later
 * operation: the identity a checkout must match to count as usable. One function
 * owns both the schema version and the field-derivation rule, so the writer, the
 * enforcer, and the UI reader agree on the shape by construction.
 */
export function buildCacheDescriptor(source: {
	environmentId: string;
	providerId: string;
	remote: PromotionEnvironmentRemote;
	config: ResolvedPromotionConfig;
}): PromotionCacheDescriptor {
	return {
		schemaVersion: 1,
		environmentId: source.environmentId,
		providerId: source.providerId,
		remoteUrl: source.remote.remoteUrl,
		checkoutBranchName: checkoutBranchName(source.config),
	};
}
