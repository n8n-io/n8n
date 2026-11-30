import { GlobalConfig } from '@n8n/config';
import { Service } from '@n8n/di';

import { PostHogClient } from '../services/posthog-client';
import type {
	FeatureFlagBundle,
	FeatureFlagProvider,
	FlagEvaluationContext,
} from './feature-flag-resolver.types';

const EMPTY_BUNDLE: FeatureFlagBundle = { featureFlags: {}, featureFlagPayloads: {} };

/**
 * PostHog flag provider adapter.
 * Active ONLY when `N8N_DIAGNOSTICS_ENABLED=true` and not running as an eval instance.
 * Preserves Growth's PostHog analytics identity and `distinct_id` rules untouched.
 */
@Service()
export class PostHogFlagProvider implements FeatureFlagProvider {
	readonly name = 'posthog' as const;

	constructor(
		private readonly postHogClient: PostHogClient,
		private readonly globalConfig: GlobalConfig,
	) {}

	isEnabled(): boolean {
		return this.globalConfig.diagnostics.enabled && !this.globalConfig.instanceAi.evalInstance;
	}

	async getFlags(ctx: FlagEvaluationContext): Promise<FeatureFlagBundle> {
		if (!this.isEnabled()) {
			return EMPTY_BUNDLE;
		}

		try {
			if (ctx.user) {
				return await this.postHogClient.getFeatureFlagsAndPayloads(ctx.user);
			}
			return EMPTY_BUNDLE;
		} catch {
			return EMPTY_BUNDLE;
		}
	}

	async getInstanceFlag(key: string): Promise<boolean | string | undefined> {
		if (!this.isEnabled()) {
			return undefined;
		}
		try {
			return await this.postHogClient.getFeatureFlagForInstance(key);
		} catch {
			return undefined;
		}
	}
}
