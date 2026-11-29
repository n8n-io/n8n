import {
	CREDENTIAL_DESCRIPTIONS_FLAG,
	KNOWLEDGE_COLLECTIONS_FLAG,
	WORKFLOWS_IN_SKILLS_ENABLED_VARIANT,
	WORKFLOWS_IN_SKILLS_FLAG,
} from '@n8n/api-types';
import {
	FeatureFlagRegistry,
	FeatureFlagResolverService,
	PostHogFlagProvider,
	StaticSnapshotFlagProvider,
	type PostHogClient,
} from '@n8n/backend-services';
import type { GlobalConfig } from '@n8n/config';
import type { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import type { License } from '@/license';

import { CliFeatureFlagService } from '../feature-flag.service';

function createGlobalConfig(overrides: {
	diagnosticsEnabled?: boolean;
	deploymentType?: string;
	flagOverrides?: Record<string, boolean | string>;
}): GlobalConfig {
	return {
		diagnostics: { enabled: overrides.diagnosticsEnabled ?? false },
		deployment: { type: overrides.deploymentType ?? 'default' },
		instanceAi: { evalInstance: false, nodeUsageEnabled: false },
		evaluation: { collectionsEnabled: false, configEvalsEnabled: false, agentEvalsEnabled: false },
		workflows: { groupsWithTriggersEnabled: false, groupsWithManyBoundariesEnabled: false },
		featureFlags: {
			override: overrides.flagOverrides ?? {},
			snapshotPath: '',
			snapshotUrl: '',
			snapshotMaxBytes: 262_144,
			snapshotRefreshIntervalMs: 1_800_000,
		},
	} as unknown as GlobalConfig;
}

describe('CliFeatureFlagService', () => {
	it('resolves GA flags and operator overrides under N8N_DIAGNOSTICS_ENABLED=false without calling PostHog', async () => {
		const globalConfig = createGlobalConfig({
			diagnosticsEnabled: false,
			flagOverrides: {
				[KNOWLEDGE_COLLECTIONS_FLAG]: true,
				[WORKFLOWS_IN_SKILLS_FLAG]: WORKFLOWS_IN_SKILLS_ENABLED_VARIANT,
			},
		});
		const postHogClient = mock<PostHogClient>();
		const registry = new FeatureFlagRegistry();
		const resolver = new FeatureFlagResolverService(
			globalConfig,
			registry,
			new PostHogFlagProvider(postHogClient, globalConfig),
			new StaticSnapshotFlagProvider(globalConfig),
		);
		const instanceSettings = mock<InstanceSettings>({ instanceId: 'airgap-inst-1' });
		const license = mock<License>({ isLicensed: () => false });

		const service = new CliFeatureFlagService(resolver, globalConfig, instanceSettings, license);

		expect(await service.isEnabled(CREDENTIAL_DESCRIPTIONS_FLAG)).toBe(true);
		expect(await service.isEnabled(KNOWLEDGE_COLLECTIONS_FLAG)).toBe(true);
		expect(await service.getValue<string>(WORKFLOWS_IN_SKILLS_FLAG)).toBe(
			WORKFLOWS_IN_SKILLS_ENABLED_VARIANT,
		);

		const bundle = await service.resolveAll({
			id: 'user-1',
			createdAt: new Date('2026-01-01T00:00:00.000Z'),
		});
		expect(bundle.featureFlags[CREDENTIAL_DESCRIPTIONS_FLAG]).toBe(true);
		expect(bundle.featureFlags[KNOWLEDGE_COLLECTIONS_FLAG]).toBe(true);
		expect(postHogClient.getFeatureFlagsAndPayloads).not.toHaveBeenCalled();
		expect(postHogClient.getFeatureFlagForInstance).not.toHaveBeenCalled();
	});

	it('binds License entitlement reader for licensed feature flags', async () => {
		const globalConfig = createGlobalConfig({ diagnosticsEnabled: false });
		const postHogClient = mock<PostHogClient>();
		const registry = new FeatureFlagRegistry();
		registry.register({
			key: 'enterprise_audit_flag',
			defaultValue: false,
			licenseFeature: 'feat:logStreaming',
			scope: 'instance',
		});

		const resolver = new FeatureFlagResolverService(
			globalConfig,
			registry,
			new PostHogFlagProvider(postHogClient, globalConfig),
			new StaticSnapshotFlagProvider(globalConfig),
		);
		const instanceSettings = mock<InstanceSettings>({ instanceId: 'ent-inst-1' });
		const license = mock<License>({ isLicensed: (feat) => feat === 'feat:logStreaming' });

		const service = new CliFeatureFlagService(resolver, globalConfig, instanceSettings, license);

		const resolved = await service.resolve('enterprise_audit_flag');
		expect(resolved).toEqual({ value: true, source: 'license' });
	});
});
