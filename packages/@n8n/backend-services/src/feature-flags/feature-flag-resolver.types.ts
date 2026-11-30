import type { FeatureFlagPayloads, FeatureFlags } from 'n8n-workflow';

export type FlagResolutionSource =
	| 'env-override'
	| 'license'
	| 'posthog'
	| 'static-snapshot'
	| 'code-default';

export type FlagValue = boolean | string;

export interface FeatureFlagDefinition<T extends FlagValue = FlagValue> {
	readonly key: string;
	readonly defaultValue: T;
	readonly licenseFeature?: string;
	readonly scope: 'instance' | 'user';
}

export interface FlagEvaluationContext {
	readonly instanceId: string;
	readonly user?: {
		readonly id: string;
		readonly createdAt: Date;
	};
	readonly deploymentType: 'cloud' | 'default';
}

export interface ResolvedFlag<T extends FlagValue = FlagValue> {
	readonly value: T;
	readonly payload?: unknown;
	readonly source: FlagResolutionSource;
}

export interface FeatureFlagBundle {
	readonly featureFlags: FeatureFlags;
	readonly featureFlagPayloads: FeatureFlagPayloads;
}

export interface FeatureFlagProvider {
	readonly name: 'posthog' | 'static-snapshot';
	isEnabled(): boolean;
	getFlags(ctx: FlagEvaluationContext): Promise<FeatureFlagBundle>;
}

export interface LicenseEntitlementReader {
	isLicensed(feature: string): boolean;
}

export interface FeatureFlagResolver {
	resolve<T extends FlagValue = boolean>(
		key: string,
		ctx: FlagEvaluationContext,
	): Promise<ResolvedFlag<T>>;
	resolveAll(ctx: FlagEvaluationContext): Promise<FeatureFlagBundle>;
}
