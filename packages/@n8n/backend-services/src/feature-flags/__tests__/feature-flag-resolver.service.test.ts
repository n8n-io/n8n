import { createHmac } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CREDENTIAL_DESCRIPTIONS_FLAG, CUSTOM_MCP_SERVERS_FLAG } from '@n8n/api-types';
import type { GlobalConfig } from '@n8n/config';
import { mock } from 'vitest-mock-extended';

import type { PostHogClient } from '../../services/posthog-client';
import { FeatureFlagRegistry } from '../feature-flag-registry';
import { FeatureFlagResolverService } from '../feature-flag-resolver.service';
import type { FlagEvaluationContext } from '../feature-flag-resolver.types';
import { PostHogFlagProvider } from '../posthog-flag.provider';
import {
	StaticSnapshotFlagProvider,
	defaultSnapshotFetcher,
	validateSnapshotUrl,
} from '../static-snapshot-flag.provider';

function makeGlobalConfig(overrides: {
	diagnosticsEnabled?: boolean;
	evalInstance?: boolean;
	flagOverrides?: Record<string, boolean | string | { value: boolean | string; payload?: unknown }>;
	snapshotPath?: string;
	snapshotUrl?: string;
	snapshotMaxBytes?: number;
	snapshotRefreshIntervalMs?: number;
}): GlobalConfig {
	return {
		diagnostics: {
			enabled: overrides.diagnosticsEnabled ?? false,
		},
		instanceAi: {
			evalInstance: overrides.evalInstance ?? false,
			nodeUsageEnabled: false,
		},
		evaluation: {
			collectionsEnabled: false,
			configEvalsEnabled: false,
			agentEvalsEnabled: false,
		},
		workflows: {
			groupsWithTriggersEnabled: false,
			groupsWithManyBoundariesEnabled: false,
		},
		featureFlags: {
			override: overrides.flagOverrides ?? {},
			snapshotPath: overrides.snapshotPath ?? '',
			snapshotUrl: overrides.snapshotUrl ?? '',
			snapshotMaxBytes: overrides.snapshotMaxBytes ?? 262_144,
			snapshotRefreshIntervalMs: overrides.snapshotRefreshIntervalMs ?? 1_800_000,
		},
	} as unknown as GlobalConfig;
}

const baseCtx: FlagEvaluationContext = {
	instanceId: 'inst-airgap-1',
	user: { id: 'user-1', createdAt: new Date('2026-01-01T00:00:00.000Z') },
	deploymentType: 'default',
};

describe('FeatureFlagResolverService', () => {
	it('resolves GA code defaults when N8N_DIAGNOSTICS_ENABLED=false with zero PostHog calls', async () => {
		const globalConfig = makeGlobalConfig({ diagnosticsEnabled: false });
		const postHogClient = mock<PostHogClient>();
		const registry = new FeatureFlagRegistry();
		const postHogProvider = new PostHogFlagProvider(postHogClient, globalConfig);
		const staticProvider = new StaticSnapshotFlagProvider(globalConfig);
		const resolver = new FeatureFlagResolverService(
			globalConfig,
			registry,
			postHogProvider,
			staticProvider,
		);

		const result = await resolver.resolve(CREDENTIAL_DESCRIPTIONS_FLAG, baseCtx);
		expect(result).toEqual({ value: true, source: 'code-default' });
		expect(postHogClient.getFeatureFlagsAndPayloads).not.toHaveBeenCalled();
		expect(postHogClient.getFeatureFlagForInstance).not.toHaveBeenCalled();
	});

	it('enforces deterministic 4-tier precedence: license ceiling > env override > remote/snapshot > default', async () => {
		const globalConfig = makeGlobalConfig({
			diagnosticsEnabled: false,
			flagOverrides: { env_wins_flag: true, unlicensed_override_flag: true },
		});
		const postHogClient = mock<PostHogClient>();
		const registry = new FeatureFlagRegistry();
		registry.register({
			key: 'env_wins_flag',
			defaultValue: false,
			scope: 'instance',
		});
		registry.register({
			key: 'unlicensed_override_flag',
			defaultValue: false,
			licenseFeature: 'feat:enterprise',
			scope: 'instance',
		});
		registry.register({
			key: 'license_gated_flag',
			defaultValue: false,
			licenseFeature: 'feat:enterprise',
			scope: 'instance',
		});

		const postHogProvider = new PostHogFlagProvider(postHogClient, globalConfig);
		const staticProvider = new StaticSnapshotFlagProvider(globalConfig);
		const resolver = new FeatureFlagResolverService(
			globalConfig,
			registry,
			postHogProvider,
			staticProvider,
		);

		// Unbound license reader fails closed
		expect(await resolver.resolve('license_gated_flag', baseCtx)).toEqual({
			value: false,
			source: 'license',
		});

		// Env override cannot bypass fail-closed license entitlement
		expect(await resolver.resolve('unlicensed_override_flag', baseCtx)).toEqual({
			value: false,
			source: 'license',
		});

		// Env override wins for non-licensed flags
		expect(await resolver.resolve('env_wins_flag', baseCtx)).toEqual({
			value: true,
			payload: undefined,
			source: 'env-override',
		});

		// Licensed entitlement turns on tier 2
		resolver.setLicenseEntitlementReader({ isLicensed: (f) => f === 'feat:enterprise' });
		expect(await resolver.resolve('license_gated_flag', baseCtx)).toEqual({
			value: true,
			source: 'license',
		});
	});

	it('loads air-gapped local JSON snapshot when N8N_DIAGNOSTICS_ENABLED=false', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'n8n-flags-'));
		const snapshotPath = join(dir, 'flags.json');
		try {
			await writeFile(
				snapshotPath,
				JSON.stringify({
					featureFlags: { [CUSTOM_MCP_SERVERS_FLAG]: 'enabled-airgap' },
					featureFlagPayloads: { [CUSTOM_MCP_SERVERS_FLAG]: { maxServers: 10 } },
				}),
				'utf8',
			);

			const globalConfig = makeGlobalConfig({
				diagnosticsEnabled: false,
				snapshotPath,
			});
			const postHogClient = mock<PostHogClient>();
			const registry = new FeatureFlagRegistry();
			const postHogProvider = new PostHogFlagProvider(postHogClient, globalConfig);
			const staticProvider = new StaticSnapshotFlagProvider(globalConfig);
			const resolver = new FeatureFlagResolverService(
				globalConfig,
				registry,
				postHogProvider,
				staticProvider,
			);

			const resolved = await resolver.resolve<string>(CUSTOM_MCP_SERVERS_FLAG, baseCtx);
			expect(resolved).toEqual({
				value: 'enabled-airgap',
				payload: { maxServers: 10 },
				source: 'static-snapshot',
			});

			const all = await resolver.resolveAll(baseCtx);
			expect(all.featureFlags[CUSTOM_MCP_SERVERS_FLAG]).toBe('enabled-airgap');
			expect(all.featureFlags[CREDENTIAL_DESCRIPTIONS_FLAG]).toBe(true);
			expect(postHogClient.getFeatureFlagsAndPayloads).not.toHaveBeenCalled();
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('uses ETag conditional fetch and enforces maxBytes cap on remote snapshot URL', async () => {
		const globalConfig = makeGlobalConfig({
			diagnosticsEnabled: false,
			snapshotUrl: 'https://flags.n8n.io/snapshot.json',
			snapshotMaxBytes: 128,
			snapshotRefreshIntervalMs: 1000,
		});
		const staticProvider = new StaticSnapshotFlagProvider(globalConfig);

		const calls: Array<Record<string, string>> = [];
		staticProvider.setFetcher(async (_url, headers) => {
			calls.push(headers);
			if (calls.length === 1) {
				return {
					status: 200,
					etag: '"v1-etag"',
					bodyText: JSON.stringify({ featureFlags: { remote_flag: true } }),
				};
			}
			if (calls.length === 2) {
				return { status: 304, etag: '"v1-etag"' };
			}
			// Oversized payload > 128 bytes must be rejected without clobbering cache
			return {
				status: 200,
				etag: '"v2-oversized"',
				bodyText: JSON.stringify({ featureFlags: { remote_flag: false, pad: 'x'.repeat(200) } }),
			};
		});

		const first = await staticProvider.getFlags(baseCtx);
		expect(first.featureFlags['remote_flag']).toBe(true);

		// Force refresh window expiration to test 304 and oversize rejection
		(staticProvider as unknown as { nextRefreshAt: number }).nextRefreshAt = 0;
		const second = await staticProvider.getFlags(baseCtx);
		expect(calls[1]['If-None-Match']).toBe('"v1-etag"');
		expect(second.featureFlags['remote_flag']).toBe(true);

		(staticProvider as unknown as { nextRefreshAt: number }).nextRefreshAt = 0;
		const third = await staticProvider.getFlags(baseCtx);
		expect(third.featureFlags['remote_flag']).toBe(true);
	});

	it('delegates to PostHogFlagProvider when N8N_DIAGNOSTICS_ENABLED=true', async () => {
		const globalConfig = makeGlobalConfig({ diagnosticsEnabled: true });
		const postHogClient = mock<PostHogClient>();
		postHogClient.getFeatureFlagsAndPayloads.mockResolvedValue({
			featureFlags: { '099_experiment': 'variant-a' },
			featureFlagPayloads: { '099_experiment': { weight: 50 } },
		});

		const registry = new FeatureFlagRegistry();
		const postHogProvider = new PostHogFlagProvider(postHogClient, globalConfig);
		const staticProvider = new StaticSnapshotFlagProvider(globalConfig);
		const resolver = new FeatureFlagResolverService(
			globalConfig,
			registry,
			postHogProvider,
			staticProvider,
		);

		const resolved = await resolver.resolve<string>('099_experiment', baseCtx);
		expect(resolved).toEqual({
			value: 'variant-a',
			payload: { weight: 50 },
			source: 'posthog',
		});
	});

	it('does not resolve Object.prototype keys or allow __proto__ pollution in resolveAll()', async () => {
		const override = JSON.parse('{"__proto__":{"value":true,"payload":{"admin":true}}}') as Record<
			string,
			boolean | string | { value: boolean | string; payload?: unknown }
		>;
		const globalConfig = makeGlobalConfig({ diagnosticsEnabled: false, override });
		const registry = new FeatureFlagRegistry();
		const postHogProvider = new PostHogFlagProvider(mock<PostHogClient>(), globalConfig);
		const staticProvider = new StaticSnapshotFlagProvider(globalConfig);
		const resolver = new FeatureFlagResolverService(
			globalConfig,
			registry,
			postHogProvider,
			staticProvider,
		);

		const toStringFlag = await resolver.resolve('toString', baseCtx);
		expect(typeof toStringFlag.value).not.toBe('function');
		expect(toStringFlag).toEqual({ value: false, source: 'code-default' });

		const constructorFlag = await resolver.resolve('constructor', baseCtx);
		expect(constructorFlag).toEqual({ value: false, source: 'code-default' });

		const bundle = await resolver.resolveAll(baseCtx);
		expect(Object.getPrototypeOf(bundle.featureFlagPayloads)).toBe(Object.prototype);
		expect((bundle.featureFlagPayloads as Record<string, unknown>).admin).toBeUndefined();
	});

	it('hardens remote snapshot transport: rejects http/SSRF URLs, aborts oversized streaming bodies, and enforces HMAC signatures', async () => {
		expect(() => validateSnapshotUrl('http://flags.example.com/snapshot.json')).toThrow(/https/i);
		expect(() => validateSnapshotUrl('file:///etc/passwd')).toThrow(/https/i);
		expect(() => validateSnapshotUrl('http://169.254.169.254/latest/meta-data')).toThrow(/https/i);
		expect(() => validateSnapshotUrl('https://169.254.169.254/latest/meta-data')).toThrow(
			/blocked host/i,
		);
		expect(() => validateSnapshotUrl('https://127.0.0.1/flags.json')).toThrow(/blocked host/i);
		expect(() => validateSnapshotUrl('https://localhost/flags.json')).toThrow(/blocked host/i);
		expect(() => validateSnapshotUrl('https://[::1]/flags.json')).toThrow(/blocked host/i);
		expect(() => validateSnapshotUrl('https://flags.n8n.io/snapshot.json')).not.toThrow();

		// Oversized streaming body MUST abort via reader.cancel() without buffering full stream
		let chunksPulled = 0;
		const cancelSpy = vi.fn().mockResolvedValue(undefined);
		const oversizedStream = new ReadableStream<Uint8Array>({
			pull(controller) {
				chunksPulled += 1;
				controller.enqueue(new Uint8Array(64).fill(65));
			},
			cancel: cancelSpy,
		});
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
			new Response(oversizedStream, {
				status: 200,
				headers: { 'content-type': 'application/json' },
			}),
		);
		try {
			await expect(
				defaultSnapshotFetcher('https://flags.n8n.io/snapshot.json', {}, 1500, 100),
			).rejects.toThrow(/exceeds maxBytes/i);
			expect(chunksPulled).toBeLessThanOrEqual(3);
			expect(cancelSpy).toHaveBeenCalledTimes(1);
			expect(fetchSpy).toHaveBeenCalledWith(
				'https://flags.n8n.io/snapshot.json',
				expect.objectContaining({ redirect: 'error' }),
			);
		} finally {
			fetchSpy.mockRestore();
		}

		// Optional HMAC-SHA256 signature verification fails closed when key is configured
		const globalConfig = makeGlobalConfig({
			diagnosticsEnabled: false,
			snapshotUrl: 'https://flags.n8n.io/snapshot.json',
		});
		const staticProvider = new StaticSnapshotFlagProvider(globalConfig);
		const secret = 'snapshot-signing-secret';
		staticProvider.setSignatureVerificationKey(secret);

		const bodyText = JSON.stringify({ featureFlags: { signed_flag: true } });
		// Missing signature -> rejected
		staticProvider.setFetcher(async () => ({ status: 200, bodyText, etag: '"v1"' }));
		expect((await staticProvider.getFlags(baseCtx)).featureFlags).toEqual({});

		// Invalid signature -> rejected
		staticProvider.clearCache();
		staticProvider.setFetcher(async () => ({
			status: 200,
			bodyText,
			etag: '"v1"',
			signature: `sha256=${'0'.repeat(64)}`,
		}));
		expect((await staticProvider.getFlags(baseCtx)).featureFlags).toEqual({});

		// Valid HMAC-SHA256 signature -> accepted
		staticProvider.clearCache();
		const validSig = `sha256=${createHmac('sha256', secret).update(bodyText, 'utf8').digest('hex')}`;
		staticProvider.setFetcher(async () => ({
			status: 200,
			bodyText,
			etag: '"v1"',
			signature: validSig,
		}));
		expect((await staticProvider.getFlags(baseCtx)).featureFlags).toEqual({ signed_flag: true });
	});
});
