import {
	AGENT_EVALS_FLAG,
	CONFIG_EVALUATIONS_ENABLED_VARIANT,
	CONFIG_EVALUATIONS_FLAG,
	EVAL_COLLECTIONS_FLAG,
	GROUPS_WITH_MANY_BOUNDARIES_FLAG,
	GROUPS_WITH_TRIGGERS_FLAG,
	INSTANCE_AI_NODE_USAGE_FLAG,
} from '@n8n/api-types';
import { GlobalConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import type { FeatureFlagPayloads, FeatureFlags } from 'n8n-workflow';

import { FeatureFlagRegistry } from './feature-flag-registry';
import type {
	FeatureFlagBundle,
	FeatureFlagResolver,
	FlagEvaluationContext,
	FlagValue,
	LicenseEntitlementReader,
	ResolvedFlag,
} from './feature-flag-resolver.types';
import { PostHogFlagProvider } from './posthog-flag.provider';
import { StaticSnapshotFlagProvider } from './static-snapshot-flag.provider';

const FAIL_CLOSED_LICENSE_READER: LicenseEntitlementReader = {
	isLicensed: () => false,
};

const FORBIDDEN_FLAG_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function hasOwnFlagKey(record: Record<string, unknown>, key: string): boolean {
	return !FORBIDDEN_FLAG_KEYS.has(key) && Object.prototype.hasOwnProperty.call(record, key);
}

function safeCopyEntries<T extends Record<string, unknown>>(
	target: T,
	source: Record<string, unknown>,
): void {
	for (const [key, value] of Object.entries(source)) {
		if (FORBIDDEN_FLAG_KEYS.has(key)) continue;
		(target as Record<string, unknown>)[key] = value;
	}
}

/**
 * Single topology-agnostic feature flag resolver.
 *
 * Deterministic 4-tier precedence:
 * 1. License entitlement ceiling (`LicenseEntitlementReader`, fail-closed if unbound — cannot be bypassed by env overrides)
 * 2. Env override (`N8N_FEATURE_FLAG_OVERRIDES` > typed GlobalConfig booleans)
 * 3. Remote / Snapshot provider (`PostHogFlagProvider` when diagnostics enabled,
 *    otherwise `StaticSnapshotFlagProvider` for self-hosted / air-gapped topologies)
 * 4. Code default (`FeatureFlagRegistry`)
 */
@Service()
export class FeatureFlagResolverService implements FeatureFlagResolver {
	private licenseReader: LicenseEntitlementReader = FAIL_CLOSED_LICENSE_READER;

	constructor(
		private readonly globalConfig: GlobalConfig,
		private readonly registry: FeatureFlagRegistry,
		private readonly postHogProvider: PostHogFlagProvider,
		private readonly staticSnapshotProvider: StaticSnapshotFlagProvider,
	) {}

	setLicenseEntitlementReader(reader: LicenseEntitlementReader): void {
		this.licenseReader = reader;
	}

	async resolve<T extends FlagValue = boolean>(
		key: string,
		ctx: FlagEvaluationContext,
	): Promise<ResolvedFlag<T>> {
		if (FORBIDDEN_FLAG_KEYS.has(key)) {
			return {
				value: false as T,
				source: 'code-default',
			};
		}

		const def = this.registry.get(key);
		if (def?.licenseFeature) {
			const licensed = this.licenseReader.isLicensed(def.licenseFeature);
			if (!licensed) {
				return {
					value: false as T,
					source: 'license',
				};
			}
		}

		const envOverride = this.getEnvOverrides().get(key);
		if (envOverride !== undefined) {
			return {
				value: envOverride.value as T,
				payload: envOverride.payload,
				source: 'env-override',
			};
		}

		if (def?.licenseFeature) {
			return {
				value: true as T,
				source: 'license',
			};
		}

		if (this.postHogProvider.isEnabled()) {
			if (!ctx.user || def?.scope === 'instance') {
				const instanceValue = await this.postHogProvider.getInstanceFlag(key);
				if (instanceValue !== undefined) {
					return { value: instanceValue as T, source: 'posthog' };
				}
			} else {
				const remote = await this.postHogProvider.getFlags(ctx);
				if (hasOwnFlagKey(remote.featureFlags, key) && remote.featureFlags[key] !== undefined) {
					return {
						value: remote.featureFlags[key] as T,
						payload: hasOwnFlagKey(remote.featureFlagPayloads, key)
							? remote.featureFlagPayloads[key]
							: undefined,
						source: 'posthog',
					};
				}
			}
		} else {
			const snapshot = await this.staticSnapshotProvider.getFlags(ctx);
			if (hasOwnFlagKey(snapshot.featureFlags, key) && snapshot.featureFlags[key] !== undefined) {
				return {
					value: snapshot.featureFlags[key] as T,
					payload: hasOwnFlagKey(snapshot.featureFlagPayloads, key)
						? snapshot.featureFlagPayloads[key]
						: undefined,
					source: 'static-snapshot',
				};
			}
		}

		return {
			value: (def?.defaultValue ?? false) as T,
			source: 'code-default',
		};
	}

	async resolveAll(ctx: FlagEvaluationContext): Promise<FeatureFlagBundle> {
		const featureFlags: FeatureFlags = {};
		const featureFlagPayloads: FeatureFlagPayloads = {};

		// Tier 4: code defaults
		for (const def of this.registry.getAll()) {
			featureFlags[def.key] = def.defaultValue;
		}

		// Tier 3: remote provider (PostHog if diagnostics enabled, else offline/static snapshot)
		if (this.postHogProvider.isEnabled()) {
			const remote = await this.postHogProvider.getFlags(ctx);
			safeCopyEntries(featureFlags, remote.featureFlags);
			safeCopyEntries(featureFlagPayloads, remote.featureFlagPayloads);

			// Keep resolveAll() consistent with resolve() for instance-scoped flags and userless contexts.
			const instanceDefs = this.registry
				.getAll()
				.filter(
					(def) =>
						!ctx.user || (def.scope === 'instance' && !hasOwnFlagKey(remote.featureFlags, def.key)),
				);
			if (instanceDefs.length > 0) {
				const resolvedInstance = await Promise.all(
					instanceDefs.map(
						async (def) => [def.key, await this.postHogProvider.getInstanceFlag(def.key)] as const,
					),
				);
				for (const [key, value] of resolvedInstance) {
					if (value !== undefined && !FORBIDDEN_FLAG_KEYS.has(key)) {
						featureFlags[key] = value;
					}
				}
			}
		} else {
			const snapshot = await this.staticSnapshotProvider.getFlags(ctx);
			safeCopyEntries(featureFlags, snapshot.featureFlags);
			safeCopyEntries(featureFlagPayloads, snapshot.featureFlagPayloads);
		}

		// Tier 2: license entitlements override remote/defaults (fail-closed)
		for (const def of this.registry.getAll()) {
			if (def.licenseFeature) {
				featureFlags[def.key] = this.licenseReader.isLicensed(def.licenseFeature);
			}
		}

		// Tier 1: env overrides win over remote/defaults and can disable licensed flags
		for (const [key, override] of this.getEnvOverrides().entries()) {
			if (FORBIDDEN_FLAG_KEYS.has(key)) continue;
			featureFlags[key] = override.value;
			if (override.payload === undefined || override.payload === null) {
				delete featureFlagPayloads[key];
			} else {
				featureFlagPayloads[key] = override.payload as FeatureFlagPayloads[string];
			}
		}

		// License hard ceiling: unlicensed features cannot be bypassed by env overrides
		for (const def of this.registry.getAll()) {
			if (def.licenseFeature && !this.licenseReader.isLicensed(def.licenseFeature)) {
				featureFlags[def.key] = false;
				delete featureFlagPayloads[def.key];
			}
		}

		return { featureFlags, featureFlagPayloads };
	}

	private getEnvOverrides(): Map<string, { value: FlagValue; payload?: unknown }> {
		const result = new Map<string, { value: FlagValue; payload?: unknown }>();

		// Typed GlobalConfig booleans first
		if (this.globalConfig.evaluation.collectionsEnabled) {
			result.set(EVAL_COLLECTIONS_FLAG, { value: true });
		}
		if (this.globalConfig.evaluation.configEvalsEnabled) {
			result.set(CONFIG_EVALUATIONS_FLAG, { value: CONFIG_EVALUATIONS_ENABLED_VARIANT });
		}
		if (this.globalConfig.evaluation.agentEvalsEnabled) {
			result.set(AGENT_EVALS_FLAG, { value: true });
		}
		if (this.globalConfig.instanceAi.nodeUsageEnabled) {
			result.set(INSTANCE_AI_NODE_USAGE_FLAG, { value: true });
		}
		if (this.globalConfig.workflows.groupsWithTriggersEnabled) {
			result.set(GROUPS_WITH_TRIGGERS_FLAG, { value: true });
		}
		if (this.globalConfig.workflows.groupsWithManyBoundariesEnabled) {
			result.set(GROUPS_WITH_MANY_BOUNDARIES_FLAG, { value: true });
		}

		// Explicit N8N_FEATURE_FLAG_OVERRIDES entries take precedence over typed booleans
		for (const [key, raw] of Object.entries(this.globalConfig.featureFlags.override)) {
			if (FORBIDDEN_FLAG_KEYS.has(key)) continue;
			if (typeof raw === 'object' && raw !== null) {
				result.set(key, { value: raw.value, payload: raw.payload });
			} else {
				result.set(key, { value: raw });
			}
		}

		return result;
	}
}
