import {
	type FeatureFlagBundle,
	FeatureFlagResolverService,
	type FlagEvaluationContext,
	type FlagValue,
	type ResolvedFlag,
} from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import type { PublicUser } from '@n8n/db';
import { Service } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';

import { License } from '@/license';

type FlagUser = Pick<PublicUser, 'id' | 'createdAt'>;

/**
 * CLI-layer facade over `FeatureFlagResolverService` that binds the instance ID,
 * deployment type, and License entitlement reader into a `FlagEvaluationContext`.
 *
 * Works identically across Cloud, Self-Hosted, and Air-Gapped deployments
 * (`N8N_DIAGNOSTICS_ENABLED=false`).
 */
@Service()
export class CliFeatureFlagService {
	constructor(
		private readonly resolver: FeatureFlagResolverService,
		private readonly globalConfig: GlobalConfig,
		private readonly instanceSettings: InstanceSettings,
		private readonly license: License,
	) {
		this.resolver.setLicenseEntitlementReader(this.license);
	}

	private buildContext(user?: FlagUser): FlagEvaluationContext {
		return {
			instanceId: this.instanceSettings.instanceId,
			deploymentType: this.globalConfig.deployment.type === 'cloud' ? 'cloud' : 'default',
			...(user
				? {
						user: {
							id: user.id,
							createdAt: user.createdAt instanceof Date ? user.createdAt : new Date(user.createdAt),
						},
					}
				: {}),
		};
	}

	async resolve<T extends FlagValue = boolean>(
		key: string,
		user?: FlagUser,
	): Promise<ResolvedFlag<T>> {
		return await this.resolver.resolve<T>(key, this.buildContext(user));
	}

	async getValue<T extends FlagValue = boolean>(key: string, user?: FlagUser): Promise<T> {
		const resolved = await this.resolve<T>(key, user);
		return resolved.value;
	}

	async isEnabled(key: string, user?: FlagUser): Promise<boolean> {
		const resolved = await this.resolve<FlagValue>(key, user);
		return resolved.value === true;
	}

	async resolveAll(user?: FlagUser): Promise<FeatureFlagBundle> {
		return await this.resolver.resolveAll(this.buildContext(user));
	}
}
