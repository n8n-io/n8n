import { describe, expect, test, vi } from 'vitest';

import {
	buildHelmSetFlags,
	DEFAULT_LICENSE_TENANT_ID,
	deriveRunnersImage,
	escapeHelmSetValue,
	evaluatePodReplacement,
	LICENSE_SECRET_NAME,
	parseImageName,
	parsePodStatuses,
	resolveHelmStackOptions,
	resolveLicenseEnv,
} from '../helm-helpers';
import { startContainerWithDeadline } from '../helm-stack';
import { StartupDeadline } from '../startup-deadline';

describe('helm-helpers', () => {
	describe('parseImageName and deriveRunnersImage', () => {
		test('parses registry ports, missing tags, and derives sibling runners image', () => {
			expect(parseImageName('localhost:5000/org/n8n:dev')).toEqual({
				repository: 'localhost:5000/org/n8n',
				tag: 'dev',
			});
			expect(parseImageName('localhost:5000/org/n8n')).toEqual({
				repository: 'localhost:5000/org/n8n',
				tag: 'latest',
			});
			expect(deriveRunnersImage('ghcr.io/n8n-io/n8n:ci-999')).toEqual({
				repository: 'ghcr.io/n8n-io/n8n',
				tag: 'ci-999',
				runnersRepository: 'ghcr.io/n8n-io/runners',
				runnersImage: 'ghcr.io/n8n-io/runners:ci-999',
			});
		});
	});

	describe('resolveLicenseEnv and resolveHelmStackOptions', () => {
		test('applies license override precedence, empty-string clearing, and default tenantId', () => {
			expect(
				resolveLicenseEnv(
					{
						N8N_LICENSE_ACTIVATION_KEY: 'host-key',
						N8N_LICENSE_CERT: 'host-cert',
						N8N_LICENSE_TENANT_ID: '2000',
					},
					{ N8N_LICENSE_ACTIVATION_KEY: 'override-key', N8N_LICENSE_CERT: '' },
				),
			).toEqual({
				activationKey: 'override-key',
				cert: undefined,
				tenantId: '2000',
			});

			expect(
				resolveLicenseEnv(
					{ N8N_LICENSE_ACTIVATION_KEY: 'host-key' },
					{ N8N_LICENSE_ACTIVATION_KEY: '', N8N_LICENSE_TENANT_ID: '' },
				),
			).toEqual({ activationKey: undefined, cert: undefined, tenantId: undefined });

			expect(resolveLicenseEnv({}, { N8N_LICENSE_CERT: 'cli-cert' })).toEqual({
				activationKey: undefined,
				cert: 'cli-cert',
				tenantId: DEFAULT_LICENSE_TENANT_ID,
			});
		});

		test('enforces profile conflict, license requirement, and distinct upgrade image guardrails', () => {
			expect(() => resolveHelmStackOptions({ profile: 'multi-main' }, {})).toThrow(
				/requires N8N_LICENSE_ACTIVATION_KEY or N8N_LICENSE_CERT/,
			);
			expect(() =>
				resolveHelmStackOptions(
					{ profile: 'multi-main', example: 'standalone' },
					{ N8N_LICENSE_CERT: 'cert-value' },
				),
			).toThrow(/Cannot combine Helm profile "multi-main"/);
			expect(() =>
				resolveHelmStackOptions(
					{ n8nImage: 'n8nio/n8n', upgradeTargetImage: 'n8nio/n8n:latest' },
					{},
				),
			).toThrow(/upgradeTargetImage .* must differ from initial n8nImage/);
		});
	});

	describe('parsePodStatuses and evaluatePodReplacement', () => {
		test('parses sorted pod statuses with readiness, termination state, and container images', () => {
			const json = JSON.stringify({
				items: [
					{
						metadata: { name: 'n8n-worker-b', uid: 'uid-b' },
						spec: {
							containers: [
								{ name: 'n8n-worker', image: 'n8nio/n8n:local' },
								{ name: 'task-runner', image: 'n8nio/runners:local' },
							],
						},
						status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] },
					},
					{
						metadata: {
							name: 'n8n-worker-old',
							uid: 'uid-old',
							deletionTimestamp: '2026-12-01T10:00:00Z',
						},
						spec: { containers: [{ name: 'n8n-worker', image: 'n8nio/n8n:local' }] },
						status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] },
					},
					{
						metadata: { name: 'n8n-worker-a', uid: 'uid-a' },
						spec: { containers: [{ name: 'n8n-worker', image: 'n8nio/n8n:local' }] },
						status: { phase: 'Pending', conditions: [{ type: 'Ready', status: 'False' }] },
					},
					{
						metadata: { name: 'n8n-worker-no-uid' },
						status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] },
					},
				],
			});

			expect(parsePodStatuses(json)).toEqual([
				{
					name: 'n8n-worker-a',
					uid: 'uid-a',
					phase: 'Pending',
					ready: false,
					terminating: false,
					containers: { 'n8n-worker': 'n8nio/n8n:local' },
				},
				{
					name: 'n8n-worker-b',
					uid: 'uid-b',
					phase: 'Running',
					ready: true,
					terminating: false,
					containers: {
						'n8n-worker': 'n8nio/n8n:local',
						'task-runner': 'n8nio/runners:local',
					},
				},
				{
					name: 'n8n-worker-old',
					uid: 'uid-old',
					phase: 'Running',
					ready: false,
					terminating: true,
					containers: { 'n8n-worker': 'n8nio/n8n:local' },
				},
			]);
			expect(parsePodStatuses(JSON.stringify({}))).toEqual([]);
		});

		test('tracks replacement progress while ignoring initial sibling and terminating pods', () => {
			const makePod = (
				name: string,
				uid: string,
				overrides: { phase?: string; ready?: boolean; terminating?: boolean } = {},
			) => ({
				name,
				uid,
				phase: overrides.phase ?? 'Running',
				ready: overrides.ready ?? false,
				terminating: overrides.terminating ?? false,
				containers: { 'n8n-worker': 'n8nio/n8n:local' },
			});

			const oldTerminating = makePod('n8n-worker-old', 'uid-old', { terminating: true });
			const sibling = makePod('n8n-worker-sibling', 'uid-sibling', { ready: true });
			const staleTerminating = makePod('n8n-worker-stale', 'uid-stale', { terminating: true });
			const newPending = makePod('n8n-worker-new', 'uid-new', { phase: 'Pending' });
			const newReady = makePod('n8n-worker-new', 'uid-new', { ready: true });
			const initialUids = new Set(['uid-old', 'uid-sibling']);

			expect(
				evaluatePodReplacement([oldTerminating, sibling, staleTerminating], 'uid-old', initialUids),
			).toEqual({
				oldPodPresent: true,
				oldPodTerminating: true,
				replacementPod: undefined,
				readyReplacementPod: undefined,
			});

			expect(
				evaluatePodReplacement([oldTerminating, sibling, newPending], 'uid-old', initialUids),
			).toEqual({
				oldPodPresent: true,
				oldPodTerminating: true,
				replacementPod: newPending,
				readyReplacementPod: undefined,
			});

			expect(evaluatePodReplacement([sibling, newReady], 'uid-old', initialUids)).toEqual({
				oldPodPresent: false,
				oldPodTerminating: false,
				replacementPod: newReady,
				readyReplacementPod: newReady,
			});

			// Never treats the deleted pod as its own replacement even if omitted from initialPodUids.
			expect(
				evaluatePodReplacement(
					[makePod('n8n-worker-old', 'uid-old', { ready: true })],
					'uid-old',
					new Set(),
				),
			).toEqual({
				oldPodPresent: true,
				oldPodTerminating: false,
				replacementPod: undefined,
				readyReplacementPod: undefined,
			});
		});
	});

	describe('escapeHelmSetValue and buildHelmSetFlags', () => {
		const baseImage = {
			repository: 'n8nio/n8n',
			tag: 'local',
			runnersRepository: 'n8nio/runners',
		};

		test('escapes Helm strvals characters and applies profile flags with last-wins env overrides', () => {
			expect(escapeHelmSetValue('{"a":1,"b":"x\\y"}')).toBe('\\{"a":1\\,"b":"x\\\\y"\\}');

			const multiMain = resolveHelmStackOptions(
				{ profile: 'multi-main', env: { N8N_LOG_OUTPUT: 'console,file' } },
				{ N8N_LICENSE_CERT: 'cert-data' },
			);
			const flags = buildHelmSetFlags({
				image: baseImage,
				baseUrl: 'http://localhost:30080',
				license: { ...multiMain.license, chartManagesLicense: multiMain.usesChartLicenseSecret },
				profileSetFlags: multiMain.profileSetFlags,
				defaultEnv: multiMain.profileDefaultEnv,
				envOverrides: multiMain.envOverrides,
			});

			expect(flags).toContain('webhookProcessor.enabled=false');
			expect(flags).toContain('webhookProcessor.disableProductionWebhooksOnMainProcess=false');
			expect(flags).toContain('hpa.webhookProcessor.enabled=false');
			expect(flags).toContain('--set-json');
			expect(flags).toContain('networkPolicy.ingress=[]');
			expect(flags).toContain('env.shared.N8N_LOG_OUTPUT=console\\,file');
			expect(flags).not.toContain('env.shared.N8N_LOG_OUTPUT=console');
			expect(multiMain.extraValuesFiles).toEqual([]);
		});

		test('keeps license secrets out of CLI flags and rejects chart-managed license duplicates', () => {
			const flags = buildHelmSetFlags({
				image: baseImage,
				baseUrl: 'http://localhost:30080',
				license: {
					activationKey: 'act-key',
					cert: 'cert-data',
					tenantId: '1001',
					chartManagesLicense: true,
				},
			});

			expect(flags).toContain(
				`env.shared.N8N_LICENSE_CERT.secretKeyRef.name=${LICENSE_SECRET_NAME}`,
			);
			expect(flags.some((f) => f.includes('act-key') || f.includes('cert-data'))).toBe(false);
			expect(flags.some((f) => f.startsWith('env.shared.N8N_LICENSE_ACTIVATION_KEY'))).toBe(false);
			expect(flags.some((f) => f.startsWith('env.shared.N8N_LICENSE_TENANT_ID'))).toBe(false);

			expect(() =>
				buildHelmSetFlags({
					image: baseImage,
					baseUrl: 'http://localhost:30080',
					license: { activationKey: 'act-key', tenantId: '1001', chartManagesLicense: true },
					envOverrides: { N8N_LICENSE_ACTIVATION_KEY: 'duplicate-key' },
				}),
			).toThrow(/Cannot pass N8N_LICENSE_ACTIVATION_KEY in envOverrides/);
		});
	});

	describe('startContainerWithDeadline', () => {
		test('cancels pending start on abort, runs immediate cleanup, and stops late-resolving container', async () => {
			const parentController = new AbortController();
			const deadline = new StartupDeadline(60_000, parentController.signal);
			const stop = vi.fn().mockResolvedValue(undefined);
			const onCancelled = vi.fn().mockResolvedValue(undefined);
			let resolveStart!: (value: { stop: () => Promise<void> }) => void;

			const starting = startContainerWithDeadline(
				async () =>
					await new Promise<{ stop: () => Promise<void> }>((resolve) => {
						resolveStart = resolve;
					}),
				deadline,
				onCancelled,
			);

			parentController.abort(new Error('Startup interrupted by SIGINT'));
			await expect(starting).rejects.toThrow('Startup interrupted by SIGINT');
			expect(onCancelled).toHaveBeenCalledOnce();
			expect(stop).not.toHaveBeenCalled();

			resolveStart({ stop });
			await new Promise((resolve) => setImmediate(resolve));
			expect(stop).toHaveBeenCalledOnce();
			deadline.dispose();
		});

		test('skips start when already aborted and skips cancel cleanup on normal start error', async () => {
			const abortedController = new AbortController();
			abortedController.abort(new Error('Already cancelled'));
			const abortedDeadline = new StartupDeadline(60_000, abortedController.signal);
			const start = vi.fn();
			const onCancelled = vi.fn();

			await expect(startContainerWithDeadline(start, abortedDeadline, onCancelled)).rejects.toThrow(
				'Already cancelled',
			);
			expect(start).not.toHaveBeenCalled();
			expect(onCancelled).not.toHaveBeenCalled();
			abortedDeadline.dispose();

			const errorDeadline = new StartupDeadline(60_000);
			await expect(
				startContainerWithDeadline(
					async () => {
						throw new Error('Docker daemon unreachable');
					},
					errorDeadline,
					onCancelled,
				),
			).rejects.toThrow('Docker daemon unreachable');
			expect(onCancelled).not.toHaveBeenCalled();
			errorDeadline.dispose();
		});
	});
});
