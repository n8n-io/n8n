import type { AppShieldFinding } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { PostHogClient } from '@n8n/backend-services';
import { mock } from 'vitest-mock-extended';

import type { AppVersionService } from '../../versions/app-version.service';
import { AppShieldBlockedError } from '../app-shield-blocked.error';
import type { AppShieldConfig } from '../app-shield.config';
import {
	AppShieldProvider,
	type AppShieldScanInput,
	type AppShieldScanResult,
} from '../app-shield-provider';
import { AppShieldProviderRegistry } from '../app-shield-provider-registry';
import { AppShieldService } from '../app-shield.service';
import type { AppShieldWebhookProvider } from '../providers/app-shield-webhook.provider';

const projectId = 'project-1';
const appId = 'app-1';
const versionId = 'version-1';

class FakeProvider extends AppShieldProvider {
	readonly scan =
		vi.fn<(input: AppShieldScanInput, signal: AbortSignal) => Promise<AppShieldScanResult>>();

	constructor(readonly name: string) {
		super();
	}
}

function finding(overrides: Partial<AppShieldFinding> = {}): AppShieldFinding {
	return { severity: 'high', title: 'Known advisory', description: 'Update it.', ...overrides };
}

function setup({
	providers = ['scanner'],
	enabled = true,
	timeoutMs = 1000,
}: { providers?: string[]; enabled?: boolean; timeoutMs?: number } = {}) {
	const config = mock<AppShieldConfig>({ providers, blockSeverity: 'high', timeoutMs });
	const registry = new AppShieldProviderRegistry(mock<AppShieldWebhookProvider>());
	const scanner = new FakeProvider('scanner');
	const webhook = new FakeProvider('webhook');
	registry.register(scanner);
	registry.register(webhook);
	scanner.scan.mockResolvedValue({ findings: [] });
	webhook.scan.mockResolvedValue({ findings: [] });
	const versions = mock<AppVersionService>();
	versions.readSource.mockResolvedValue(
		new Map([
			['src/App.vue', Buffer.from('<template />')],
			[
				'package-lock.json',
				Buffer.from(
					JSON.stringify({
						packages: {
							'': { dependencies: { lodash: '4.17.20' } },
							'node_modules/lodash': { version: '4.17.20' },
						},
					}),
				),
			],
		]),
	);
	const postHog = mock<PostHogClient>();
	postHog.getFeatureFlagForInstance.mockResolvedValue(enabled);
	const service = new AppShieldService(config, registry, versions, postHog, mock<Logger>());
	return { service, scanner, webhook, versions };
}

async function blockedReport(promise: Promise<unknown>) {
	const error = await promise.then(
		() => null,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(AppShieldBlockedError);
	return (error as AppShieldBlockedError).report;
}

describe('AppShieldService', () => {
	it('does nothing when no provider is configured', async () => {
		const { service, versions } = setup({ providers: [] });

		await expect(service.assertVersionPasses(projectId, appId, versionId)).resolves.toBeUndefined();
		expect(versions.readSource).not.toHaveBeenCalled();
	});

	it('does nothing when the feature flag is off', async () => {
		const { service, versions } = setup({ enabled: false });

		await expect(service.assertVersionPasses(projectId, appId, versionId)).resolves.toBeUndefined();
		expect(versions.readSource).not.toHaveBeenCalled();
	});

	it('sends the source files and the locked dependencies to the provider', async () => {
		const { service, scanner } = setup();

		await service.assertVersionPasses(projectId, appId, versionId);

		const [input] = scanner.scan.mock.calls[0];
		expect([...input.files.keys()]).toEqual(['src/App.vue', 'package-lock.json']);
		expect(input.dependencies).toEqual([
			expect.objectContaining({ name: 'lodash', version: '4.17.20', direct: true }),
		]);
		expect(input).toMatchObject({ appId, versionId });
	});

	it('passes a version whose findings are below the threshold', async () => {
		const { service, scanner } = setup();
		scanner.scan.mockResolvedValue({ findings: [finding({ severity: 'medium' })] });

		await expect(service.assertVersionPasses(projectId, appId, versionId)).resolves.toBeUndefined();
		expect(await service.check(projectId, appId, versionId)).toMatchObject({
			findings: [{ severity: 'medium', blocking: false, provider: 'scanner' }],
		});
	});

	it('blocks a version with a finding at or above the threshold', async () => {
		const { service, scanner } = setup({ providers: ['scanner', 'webhook'] });
		scanner.scan.mockResolvedValue({
			findings: [finding({ severity: 'high' }), finding({ severity: 'low' })],
		});

		const report = await blockedReport(service.assertVersionPasses(projectId, appId, versionId));

		expect(report).toEqual({
			threshold: 'high',
			findings: [
				expect.objectContaining({ severity: 'high', blocking: true, provider: 'scanner' }),
				expect.objectContaining({ severity: 'low', blocking: false, provider: 'scanner' }),
			],
			failures: [],
		});
	});

	it('names the tools that checked the version, from the provider and its findings', async () => {
		const { service, scanner } = setup();
		scanner.scan.mockResolvedValue({
			findings: [finding({ severity: 'low', tool: 'npm audit' })],
			tools: ['Semgrep', 'npm audit'],
		});

		const report = await service.check(projectId, appId, versionId);

		expect(report?.tools).toEqual(['Semgrep', 'npm audit']);
	});

	it('blocks and names the provider when a check fails', async () => {
		const { service, webhook } = setup({ providers: ['scanner', 'webhook'] });
		webhook.scan.mockRejectedValue(new Error('Request failed with status 502'));

		const report = await blockedReport(service.assertVersionPasses(projectId, appId, versionId));

		expect(report.failures).toEqual([
			{ provider: 'webhook', reason: 'Request failed with status 502' },
		]);
	});

	it('blocks when a check does not answer before the timeout', async () => {
		const { service, scanner } = setup({ timeoutMs: 20 });
		scanner.scan.mockReturnValue(new Promise(() => {}));

		const report = await blockedReport(service.assertVersionPasses(projectId, appId, versionId));

		expect(report.failures).toEqual([{ provider: 'scanner', reason: 'No response after 20 ms.' }]);
	});

	it('blocks when a configured provider does not exist', async () => {
		const { service } = setup({ providers: ['unknown'] });

		const report = await blockedReport(service.assertVersionPasses(projectId, appId, versionId));

		expect(report.failures).toEqual([
			{ provider: 'unknown', reason: expect.stringContaining('not available') },
		]);
	});

	it('blocks when a provider returns a finding in an unknown format', async () => {
		const { service, scanner } = setup();
		scanner.scan.mockResolvedValue({
			findings: [{ severity: 'urgent', title: 'x' } as unknown as AppShieldFinding],
		});

		const report = await blockedReport(service.assertVersionPasses(projectId, appId, versionId));

		expect(report.failures).toEqual([
			{ provider: 'scanner', reason: expect.stringContaining('format') },
		]);
	});

	it('keeps a successful report, so the same version is checked once', async () => {
		const { service, scanner } = setup();

		await service.assertVersionPasses(projectId, appId, versionId);
		await service.assertVersionPasses(projectId, appId, versionId);

		expect(scanner.scan).toHaveBeenCalledOnce();
	});

	it('checks a blocked version again, so a change in the security tool takes effect', async () => {
		const { service, scanner } = setup();
		scanner.scan.mockResolvedValueOnce({ findings: [finding({ severity: 'high' })] });

		await expect(service.assertVersionPasses(projectId, appId, versionId)).rejects.toThrow();
		await service.assertVersionPasses(projectId, appId, versionId);

		expect(scanner.scan).toHaveBeenCalledTimes(2);
	});

	it('checks again after a failed check', async () => {
		const { service, scanner } = setup();
		scanner.scan.mockRejectedValueOnce(new Error('Network error'));

		await expect(service.assertVersionPasses(projectId, appId, versionId)).rejects.toThrow(
			AppShieldBlockedError,
		);
		await expect(service.assertVersionPasses(projectId, appId, versionId)).resolves.toBeUndefined();
		expect(scanner.scan).toHaveBeenCalledTimes(2);
	});
});
