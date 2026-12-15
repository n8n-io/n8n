import type { Mock } from 'vitest';
import { getN8nVersion } from '@n8n/backend-common';
import {
	SandboxAcquisitionError,
	SandboxNameConflictError,
	SandboxNotReadyError,
} from '@n8n/agents/sandbox';
import type { InstanceAiConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import type { ErrorReporter } from 'n8n-core';
import { OperationalError, UserError } from '@n8n/errors';

vi.mock('@n8n/instance-ai', () => ({
	createSandbox: vi.fn(),
	createWorkspace: vi.fn(),
	isSandboxWorkspaceInitialized: vi.fn(),
	setupSandboxWorkspace: vi.fn(),
	traceSandboxOperation: vi.fn(
		async <T>(_operation: string, _options: unknown, fn: () => Promise<T>) => await fn(),
	),
	withSandboxLifecycleTrace: vi.fn(
		async <T>(
			_threadId: string,
			_operation: string,
			_inputs: unknown,
			fn: () => Promise<T>,
			options?: { resolveConfig?: () => Promise<unknown> },
		) => {
			await options?.resolveConfig?.();
			return await fn();
		},
	),
}));

import {
	createSandbox,
	createWorkspace,
	isSandboxWorkspaceInitialized,
	setupSandboxWorkspace,
	traceSandboxOperation,
	withSandboxLifecycleTrace,
	type InstanceAiContext,
	type ManagedBackgroundTask,
} from '@n8n/instance-ai';

import {
	InstanceAiSandboxService,
	type InstanceAiSandboxBackgroundTasks,
	type InstanceAiSandboxProxy,
	type InstanceAiSandboxRunState,
	type InstanceAiSandboxServiceOptions,
	type InstanceAiSandboxSettings,
} from '../sandbox';

const fakeUser = { id: 'user-1' } as User;

type Overrides = {
	resolveTracingConfig?: InstanceAiSandboxServiceOptions['resolveTracingConfig'];
	identityScheme?: InstanceAiSandboxServiceOptions['identityScheme'];
	config?: Partial<InstanceAiConfig>;
	runState?: Partial<InstanceAiSandboxRunState>;
	backgroundTasks?: Partial<InstanceAiSandboxBackgroundTasks>;
	settingsService?: Partial<InstanceAiSandboxSettings>;
	aiService?: Partial<InstanceAiSandboxProxy>;
};

function createSandboxService(overrides: Overrides = {}) {
	const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
	const errorReporter = { error: vi.fn(), warn: vi.fn() } as unknown as ErrorReporter;
	const runState: InstanceAiSandboxRunState = {
		getActiveRunId: vi.fn(() => undefined),
		hasSuspendedRun: vi.fn(() => false),
		...overrides.runState,
	};
	const backgroundTasks: InstanceAiSandboxBackgroundTasks = {
		getRunningTasks: vi.fn(() => [] as ManagedBackgroundTask[]),
		...overrides.backgroundTasks,
	};
	const settingsService: InstanceAiSandboxSettings = {
		resolveDaytonaConfig: vi.fn(async () => ({ apiKey: 'test-daytona-key' })),
		resolveN8nSandboxConfig: vi.fn(async () => ({})),
		...overrides.settingsService,
	};
	const aiService: InstanceAiSandboxProxy = {
		isProxyEnabled: vi.fn(() => false),
		getClient: vi.fn(),
		...overrides.aiService,
	};
	const options: InstanceAiSandboxServiceOptions = {
		// Real config always sets the egress switch (default on).
		config: { sandboxEgressEnabled: true, ...overrides.config } as InstanceAiConfig,
		logger,
		errorReporter,
		runState,
		backgroundTasks,
		settingsService,
		aiService,
		resolveTracingConfig: overrides.resolveTracingConfig,
		identityScheme: overrides.identityScheme,
	};
	const service = new InstanceAiSandboxService(options);
	return { service, logger, errorReporter, runState, backgroundTasks, settingsService, aiService };
}

describe('InstanceAiSandboxService', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		(createSandbox as Mock).mockReset();
		(createWorkspace as Mock).mockReset();
		(setupSandboxWorkspace as Mock).mockReset();
		(isSandboxWorkspaceInitialized as Mock).mockReset();
	});

	describe('config resolution', () => {
		afterEach(() => {
			vi.unstubAllEnvs();
		});

		it.each(['daytona', 'n8n-sandbox'] as const)(
			'keeps %s network access independent of the Agent egress setting',
			async (sandboxProvider) => {
				const { service } = createSandboxService({
					config: {
						sandboxEnabled: true,
						sandboxProvider,
						n8nSandboxServiceUrl: 'https://sandbox.test',
					},
					settingsService: {
						resolveN8nSandboxConfig: vi.fn(async () => ({ serviceUrl: 'https://sandbox.test' })),
					},
				});

				for (const value of ['disabled', 'opt-in', 'opt-out']) {
					vi.stubEnv('N8N_AGENTS_AI_SANDBOX_EGRESS_POLICY', value);

					const config = await service.resolveSandboxConfig(fakeUser);

					expect(config).toMatchObject({ enabled: true, provider: sandboxProvider });
					expect(config).not.toHaveProperty('egress', 'none');
				}
			},
		);

		it('returns a disabled config when sandboxes are not enabled', async () => {
			const { service } = createSandboxService({
				config: { sandboxEnabled: false, sandboxProvider: 'daytona', sandboxTimeout: 42 },
			});

			const config = await service.resolveSandboxConfig(fakeUser);

			expect(config).toEqual({ enabled: false, provider: 'daytona', timeout: 42 });
		});

		it('merges admin Daytona credentials in direct mode', async () => {
			const resolveDaytonaConfig = vi.fn(async () => ({
				apiUrl: 'https://admin.daytona',
				apiKey: 'admin-key',
			}));
			const { service } = createSandboxService({
				config: { sandboxEnabled: true, sandboxProvider: 'daytona' },
				settingsService: { resolveDaytonaConfig },
				aiService: { isProxyEnabled: vi.fn(() => false) },
			});

			const config = await service.resolveSandboxConfig(fakeUser);

			expect(resolveDaytonaConfig).toHaveBeenCalledWith();
			expect(config).toMatchObject({
				enabled: true,
				provider: 'daytona',
				daytonaApiUrl: 'https://admin.daytona',
				daytonaApiKey: 'admin-key',
			});
		});

		it('fails with a setup error in direct mode when no Daytona API key is configured', async () => {
			const resolveDaytonaConfig = vi.fn(async () => ({}));
			const { service } = createSandboxService({
				config: { sandboxEnabled: true, sandboxProvider: 'daytona' },
				settingsService: { resolveDaytonaConfig },
				aiService: { isProxyEnabled: vi.fn(() => false) },
			});

			const resolution = service.resolveSandboxConfig(fakeUser);
			await expect(resolution).rejects.toBeInstanceOf(OperationalError);
			await expect(resolution).rejects.toMatchObject({
				message: expect.stringContaining('no API key is configured'),
				shouldReport: false,
			});
		});

		it('routes Daytona traffic through the assistant proxy when enabled', async () => {
			const getInstanceAiApiProxyToken = vi.fn(async () => ({ accessToken: 'token-1' }));
			const client = {
				getSandboxProxyConfig: vi.fn(async () => ({ image: 'proxy-image' })),
				getSandboxProxyBaseUrl: vi.fn(() => 'https://proxy.base'),
				getInstanceAiApiProxyToken,
			};
			const { service } = createSandboxService({
				config: { sandboxEnabled: true, sandboxProvider: 'daytona' },
				aiService: {
					isProxyEnabled: vi.fn(() => true),
					getClient: vi.fn(async () => client),
				},
			});

			const config = await service.resolveSandboxConfig(fakeUser);

			expect(config).toMatchObject({
				enabled: true,
				provider: 'daytona',
				daytonaApiUrl: 'https://proxy.base',
				image: 'proxy-image',
			});
			if (config.enabled && config.provider === 'daytona') {
				const token = await config.getAuthToken?.();
				expect(token).toBe('token-1');
				expect(getInstanceAiApiProxyToken).toHaveBeenCalledWith(
					{ id: fakeUser.id },
					expect.objectContaining({ userMessageId: expect.any(String) }),
				);
			}
		});

		it('keeps n8n Sandbox traffic direct when the assistant proxy is enabled', async () => {
			const getClient = vi.fn();
			const resolveN8nSandboxConfig = vi.fn(async () => ({
				serviceUrl: 'https://admin.sandbox',
				apiKey: 'admin-key',
			}));
			const { service } = createSandboxService({
				config: {
					sandboxEnabled: true,
					sandboxProvider: 'n8n-sandbox',
					n8nSandboxServiceUrl: 'https://env.sandbox',
				},
				settingsService: { resolveN8nSandboxConfig },
				aiService: { isProxyEnabled: vi.fn(() => true), getClient },
			});

			await expect(service.resolveSandboxConfig(fakeUser)).resolves.toMatchObject({
				enabled: true,
				provider: 'n8n-sandbox',
				serviceUrl: 'https://admin.sandbox',
				apiKey: 'admin-key',
			});
			expect(getClient).not.toHaveBeenCalled();
		});

		it('merges admin n8n-sandbox credentials', async () => {
			const resolveN8nSandboxConfig = vi.fn(async () => ({
				serviceUrl: 'https://admin.sandbox',
				apiKey: 'admin-key',
			}));
			const { service } = createSandboxService({
				config: {
					sandboxEnabled: true,
					sandboxProvider: 'n8n-sandbox',
					n8nSandboxServiceUrl: 'https://env.sandbox',
				},
				settingsService: { resolveN8nSandboxConfig },
			});

			const config = await service.resolveSandboxConfig(fakeUser);

			expect(config).toMatchObject({
				enabled: true,
				provider: 'n8n-sandbox',
				serviceUrl: 'https://admin.sandbox',
				apiKey: 'admin-key',
			});
		});
	});

	describe('AI service transient failures', () => {
		function createProxyService(client: {
			getSandboxProxyConfig: Mock;
			getInstanceAiApiProxyToken?: Mock;
		}) {
			return createSandboxService({
				config: { sandboxEnabled: true, sandboxProvider: 'daytona' },
				aiService: {
					isProxyEnabled: vi.fn(() => true),
					getClient: vi.fn(async () => ({
						getSandboxProxyBaseUrl: vi.fn(() => 'https://proxy.base'),
						getInstanceAiApiProxyToken:
							client.getInstanceAiApiProxyToken ?? vi.fn(async () => ({ accessToken: 'token-1' })),
						getSandboxProxyConfig: client.getSandboxProxyConfig,
					})),
				},
			});
		}

		afterEach(() => {
			vi.useRealTimers();
		});

		it('retries the proxy config fetch on transient 5xx errors', async () => {
			vi.useFakeTimers();
			const transient = Object.assign(new Error('Service Unavailable'), { statusCode: 503 });
			const getSandboxProxyConfig = vi
				.fn()
				.mockRejectedValueOnce(transient)
				.mockRejectedValueOnce(transient)
				.mockResolvedValue({ image: 'proxy-image' });
			const { service } = createProxyService({ getSandboxProxyConfig });

			const promise = service.resolveSandboxConfig(fakeUser);
			await vi.runAllTimersAsync();

			await expect(promise).resolves.toMatchObject({ image: 'proxy-image' });
			expect(getSandboxProxyConfig).toHaveBeenCalledTimes(3);
		});

		it('treats errors without a status code as transient', async () => {
			vi.useFakeTimers();
			const getSandboxProxyConfig = vi
				.fn()
				.mockRejectedValueOnce(new SyntaxError("Unexpected token '<'"))
				.mockResolvedValue({ image: 'proxy-image' });
			const { service } = createProxyService({ getSandboxProxyConfig });

			const promise = service.resolveSandboxConfig(fakeUser);
			await vi.runAllTimersAsync();

			await expect(promise).resolves.toMatchObject({ image: 'proxy-image' });
			expect(getSandboxProxyConfig).toHaveBeenCalledTimes(2);
		});

		it('surfaces an OperationalError after exhausting retries', async () => {
			vi.useFakeTimers();
			const transient = Object.assign(new Error('Bad Gateway'), { statusCode: 502 });
			const getSandboxProxyConfig = vi.fn().mockRejectedValue(transient);
			const { service, errorReporter } = createProxyService({ getSandboxProxyConfig });

			const promise = service.resolveSandboxConfig(fakeUser);
			const assertion = expect(promise).rejects.toThrow(
				'The AI assistant service is temporarily unavailable',
			);
			await vi.runAllTimersAsync();

			await assertion;
			expect(getSandboxProxyConfig).toHaveBeenCalledTimes(3);
			expect(errorReporter.warn).toHaveBeenCalledTimes(1);
			expect(errorReporter.warn).toHaveBeenCalledWith(
				expect.objectContaining({
					message: 'Sandbox proxy config fetch failed after 3 attempts',
					cause: transient,
				}),
			);
		});

		it('does not retry definite client errors', async () => {
			const unauthorized = Object.assign(new Error('Unauthorized'), { statusCode: 401 });
			const getSandboxProxyConfig = vi.fn().mockRejectedValue(unauthorized);
			const { service } = createProxyService({ getSandboxProxyConfig });

			await expect(service.resolveSandboxConfig(fakeUser)).rejects.toBe(unauthorized);
			expect(getSandboxProxyConfig).toHaveBeenCalledTimes(1);
		});

		it('retries transient failures when minting proxy auth tokens', async () => {
			vi.useFakeTimers();
			const transient = Object.assign(new Error('Service Unavailable'), { statusCode: 503 });
			const getInstanceAiApiProxyToken = vi
				.fn()
				.mockRejectedValueOnce(transient)
				.mockResolvedValue({ accessToken: 'token-2' });
			const { service } = createProxyService({
				getSandboxProxyConfig: vi.fn(async () => ({ image: 'proxy-image' })),
				getInstanceAiApiProxyToken,
			});

			const config = await service.resolveSandboxConfig(fakeUser);
			if (!config.enabled || config.provider !== 'daytona') throw new Error('unexpected config');

			const tokenPromise = config.getAuthToken?.();
			await vi.runAllTimersAsync();

			await expect(tokenPromise).resolves.toBe('token-2');
			expect(getInstanceAiApiProxyToken).toHaveBeenCalledTimes(2);
		});
	});

	describe('getSandboxConfigFromEnv', () => {
		const daytonaEnvConfig: Partial<InstanceAiConfig> = {
			sandboxEnabled: true,
			sandboxProvider: 'daytona',
			daytonaApiUrl: 'https://api.daytona.io',
			daytonaApiKey: 'key',
			sandboxImage: 'img',
			sandboxTimeout: 1000,
			sandboxNamePrefix: '',
			sandboxEphemeral: false,
			sandboxAutoStopMinutes: 15,
			sandboxAutoArchiveMinutes: 10_080,
			sandboxAutoDeleteMinutes: 43_200,
			daytonaTokenRefreshSkewMs: 1000,
		};

		it('marks daytona sandboxes ephemeral when the env flag is set', () => {
			const { service } = createSandboxService({
				config: { ...daytonaEnvConfig, sandboxEphemeral: true },
			});

			expect(service.getSandboxConfigFromEnv()).toMatchObject({
				enabled: true,
				provider: 'daytona',
				ephemeral: true,
			});
		});

		it('keeps daytona sandboxes non-ephemeral by default', () => {
			const { service } = createSandboxService({
				config: { ...daytonaEnvConfig, sandboxEphemeral: false },
			});

			expect(service.getSandboxConfigFromEnv()).toMatchObject({
				provider: 'daytona',
				ephemeral: false,
			});
		});

		it('forwards stop, archive and delete intervals for non-ephemeral sandboxes', () => {
			const { service } = createSandboxService({
				config: {
					...daytonaEnvConfig,
					sandboxEphemeral: false,
					sandboxAutoStopMinutes: 30,
					sandboxAutoArchiveMinutes: 1440,
					sandboxAutoDeleteMinutes: 43_200,
				},
			});

			expect(service.getSandboxConfigFromEnv()).toMatchObject({
				provider: 'daytona',
				autoStopInterval: 30,
				autoArchiveInterval: 1440,
				autoDeleteInterval: 43_200,
			});
		});

		it('omits the delete interval for ephemeral sandboxes so Daytona deletes on stop', () => {
			const { service } = createSandboxService({
				config: {
					...daytonaEnvConfig,
					sandboxEphemeral: true,
					sandboxAutoDeleteMinutes: 43_200,
				},
			});

			const config = service.getSandboxConfigFromEnv();

			expect(config).toMatchObject({ provider: 'daytona', ephemeral: true });
			expect((config as { autoDeleteInterval?: number }).autoDeleteInterval).toBeUndefined();
		});

		it('pins the full snapshot name when the override env var is set', () => {
			const { service } = createSandboxService({
				config: { ...daytonaEnvConfig, sandboxSnapshot: 'n8n/instance-ai:2.27.3' },
			});

			expect(service.getSandboxConfigFromEnv()).toMatchObject({
				provider: 'daytona',
				snapshot: 'n8n/instance-ai:2.27.3',
			});
		});

		it('marks n8n-sandbox sandboxes ephemeral when the env flag is set', () => {
			const { service } = createSandboxService({
				config: {
					sandboxEnabled: true,
					sandboxProvider: 'n8n-sandbox',
					n8nSandboxServiceUrl: 'https://env.sandbox',
					sandboxEphemeral: true,
				},
			});

			expect(service.getSandboxConfigFromEnv()).toMatchObject({
				enabled: true,
				provider: 'n8n-sandbox',
				ephemeral: true,
			});
		});

		it('omits the assistant shared volume when the flag is off', () => {
			const { service } = createSandboxService({
				config: {
					sandboxEnabled: true,
					sandboxProvider: 'n8n-sandbox',
					n8nSandboxServiceUrl: 'https://env.sandbox',
					sandboxSharedVolumeEnabled: false,
				},
			});

			expect(service.getSandboxConfigFromEnv()).not.toHaveProperty('volumes');
		});

		it('attaches the versioned assistant shared volume when the flag is on', () => {
			const { service } = createSandboxService({
				config: {
					sandboxEnabled: true,
					sandboxProvider: 'n8n-sandbox',
					n8nSandboxServiceUrl: 'https://env.sandbox',
					sandboxSharedVolumeEnabled: true,
				},
			});

			expect(service.getSandboxConfigFromEnv()).toMatchObject({
				enabled: true,
				provider: 'n8n-sandbox',
				volumes: [
					{
						name: `n8n-assistant-${getN8nVersion()}`,
						mountPath: '/mnt/assistant',
						optional: true,
					},
				],
			});
		});
	});

	describe('workspace lifecycle', () => {
		it('wraps sandbox acquisition failures in OperationalError after cleanup', async () => {
			const { service } = createSandboxService({
				config: { sandboxEnabled: true, sandboxProvider: 'daytona' },
			});

			const acquisitionError = new SandboxAcquisitionError(
				'Failed to acquire Daytona sandbox: Bad Gateway',
				'DaytonaError:502',
			);
			const workspace = {
				init: vi.fn(async () => {
					throw acquisitionError;
				}),
				destroy: vi.fn(async () => {}),
			};
			(createSandbox as Mock).mockResolvedValue({ id: 'sandbox-1' });
			(createWorkspace as Mock).mockReturnValue(workspace);

			await expect(
				service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext),
			).rejects.toSatisfy(
				(error: unknown) => error instanceof OperationalError && error.cause === acquisitionError,
			);
			expect(workspace.destroy).toHaveBeenCalledTimes(1);
		});

		it('rethrows classified acquisition errors unwrapped so they stay reportable', async () => {
			const { service } = createSandboxService({
				config: { sandboxEnabled: true, sandboxProvider: 'daytona' },
			});

			const notReady = new SandboxNotReadyError('sandbox did not become ready (state: restoring)');
			const workspace = {
				init: vi.fn(async () => {
					throw notReady;
				}),
				destroy: vi.fn(async () => {}),
			};
			(createSandbox as Mock).mockResolvedValue({ id: 'sandbox-1' });
			(createWorkspace as Mock).mockReturnValue(workspace);

			await expect(
				service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext),
			).rejects.toBe(notReady);
		});

		describe('start after a failed start', () => {
			const context = {} as InstanceAiContext;
			const notReady = new SandboxNotReadyError('sandbox did not become ready (state: restoring)');
			const quickStartArg = (call: number) =>
				((createSandbox as Mock).mock.calls[call][0] as { quickStart?: boolean }).quickStart;

			function setup(provider: 'daytona' | 'n8n-sandbox', runId: { current?: string }) {
				const { service } = createSandboxService({
					config: {
						sandboxEnabled: true,
						sandboxProvider: provider,
						n8nSandboxServiceUrl: 'https://env.sandbox',
					},
					runState: { getActiveRunId: vi.fn(() => runId.current) },
				});
				const workspace = {
					init: vi.fn(async (): Promise<void> => {
						throw notReady;
					}),
					destroy: vi.fn(async () => {}),
				};
				(createSandbox as Mock).mockResolvedValue({ id: 'sandbox-1' });
				(createWorkspace as Mock).mockReturnValue(workspace);
				(setupSandboxWorkspace as Mock).mockResolvedValue(undefined);
				return { service, workspace };
			}

			it('does a full start first, then only a quick check later in the same run', async () => {
				const runId = { current: 'run-1' };
				const { service } = setup('daytona', runId);

				await expect(service.getOrCreateWorkspace('thread-1', fakeUser, context)).rejects.toBe(
					notReady,
				);
				expect(quickStartArg(0)).toBeUndefined();

				await expect(service.getOrCreateWorkspace('thread-1', fakeUser, context)).rejects.toSatisfy(
					(error: unknown) =>
						error instanceof OperationalError &&
						error.message.includes('try again shortly') &&
						error.cause === notReady,
				);
				expect(quickStartArg(1)).toBe(true);

				runId.current = 'run-2';
				await expect(service.getOrCreateWorkspace('thread-1', fakeUser, context)).rejects.toBe(
					notReady,
				);
				expect(quickStartArg(2)).toBeUndefined();
			});

			it.each([
				['a name conflict', new SandboxNameConflictError('name conflict')],
				['an unknown error', new Error('unexpected')],
			])('keeps %s from a quick check unchanged', async (_name, quickError) => {
				const { service, workspace } = setup('daytona', { current: 'run-1' });

				await expect(service.getOrCreateWorkspace('thread-1', fakeUser, context)).rejects.toBe(
					notReady,
				);
				workspace.init.mockRejectedValueOnce(quickError);
				await expect(service.getOrCreateWorkspace('thread-1', fakeUser, context)).rejects.toBe(
					quickError,
				);
				expect(quickStartArg(1)).toBe(true);
			});

			it('does a full start again after the sandbox started', async () => {
				const { service, workspace } = setup('daytona', { current: 'run-1' });

				await expect(service.getOrCreateWorkspace('thread-1', fakeUser, context)).rejects.toBe(
					notReady,
				);
				workspace.init.mockResolvedValue(undefined);
				await service.getOrCreateWorkspace('thread-1', fakeUser, context);
				expect(quickStartArg(1)).toBe(true);

				service.invalidateCachedWorkspaces();
				await service.getOrCreateWorkspace('thread-1', fakeUser, context);
				expect(quickStartArg(2)).toBeUndefined();
			});

			it.each([
				['the n8n sandbox service', 'n8n-sandbox' as const, 'run-1'],
				['a start outside a run', 'daytona' as const, undefined],
			])('always does a full start for %s', async (_name, provider, current) => {
				const { service } = setup(provider, { current });

				for (const call of [0, 1]) {
					await expect(service.getOrCreateWorkspace('thread-1', fakeUser, context)).rejects.toBe(
						notReady,
					);
					expect(quickStartArg(call)).toBeUndefined();
				}
			});
		});

		it('serializes workspace creation for concurrent calls on the same thread', async () => {
			const { service } = createSandboxService({
				config: { sandboxEnabled: true, sandboxProvider: 'daytona' },
			});

			let resolveSandbox!: (sandbox: unknown) => void;
			const sandboxPromise = new Promise((resolve) => {
				resolveSandbox = resolve;
			});
			const sandbox = { id: 'sandbox-1' };
			const workspace = { init: vi.fn(async () => {}), destroy: vi.fn(async () => {}) };
			(createSandbox as Mock).mockReturnValue(sandboxPromise);
			(createWorkspace as Mock).mockReturnValue(workspace);
			(setupSandboxWorkspace as Mock).mockResolvedValue(undefined);

			const first = service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext);
			const second = service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext);
			resolveSandbox(sandbox);
			const [firstEntry, secondEntry] = await Promise.all([first, second]);

			expect(firstEntry).toBe(secondEntry);
			expect(createSandbox).toHaveBeenCalledTimes(1);
			expect(createSandbox).toHaveBeenCalledWith(
				expect.objectContaining({
					id: 'instance-ai-thread-thread-1',
					name: 'instance-ai-thread-thread-1',
					labels: expect.objectContaining({
						'n8n-builder': 'instance-ai-thread-thread-1',
						thread_id: 'thread-1',
					}),
				}),
				expect.objectContaining({ useSnapshotFallback: true }),
			);
			expect(createWorkspace).toHaveBeenCalledTimes(1);
			expect(createWorkspace).toHaveBeenCalledWith(sandbox);
			expect(workspace.init).toHaveBeenCalledTimes(1);
			expect(setupSandboxWorkspace).toHaveBeenCalledTimes(1);
		});

		it('reruns workspace setup when the n8n sandbox lost its setup marker', async () => {
			const { service } = createSandboxService({
				config: {
					sandboxEnabled: true,
					sandboxProvider: 'n8n-sandbox',
					n8nSandboxServiceUrl: 'https://env.sandbox',
				},
			});
			const sandbox = { id: 'sandbox-1', provider: 'n8n-sandbox' };
			const workspace = { init: vi.fn(async () => {}), destroy: vi.fn(async () => {}) };
			(createSandbox as Mock).mockResolvedValue(sandbox);
			(createWorkspace as Mock).mockReturnValue(workspace);
			(setupSandboxWorkspace as Mock).mockResolvedValue(undefined);
			(isSandboxWorkspaceInitialized as Mock).mockResolvedValue(true);

			const entry = await service.getOrCreateWorkspace(
				'thread-1',
				fakeUser,
				{} as InstanceAiContext,
			);
			expect(isSandboxWorkspaceInitialized).not.toHaveBeenCalled();
			await service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext);
			expect(isSandboxWorkspaceInitialized).toHaveBeenCalledWith(workspace);
			expect(setupSandboxWorkspace).toHaveBeenCalledTimes(1);

			entry?.verifiedBundles.set('skills', 'digest');
			(isSandboxWorkspaceInitialized as Mock).mockResolvedValueOnce(false);
			await service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext);

			expect(setupSandboxWorkspace).toHaveBeenCalledTimes(2);
			expect(entry?.verifiedBundles.size).toBe(0);
			await service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext);
			expect(setupSandboxWorkspace).toHaveBeenCalledTimes(2);
		});

		it('does not check the setup marker for other providers', async () => {
			const { service } = createSandboxService({
				config: { sandboxEnabled: true, sandboxProvider: 'daytona' },
			});
			const sandbox = { id: 'sandbox-1', provider: 'daytona' };
			const workspace = { init: vi.fn(async () => {}), destroy: vi.fn(async () => {}) };
			(createSandbox as Mock).mockResolvedValue(sandbox);
			(createWorkspace as Mock).mockReturnValue(workspace);
			(setupSandboxWorkspace as Mock).mockResolvedValue(undefined);

			await service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext);
			await service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext);

			expect(isSandboxWorkspaceInitialized).not.toHaveBeenCalled();
			expect(setupSandboxWorkspace).toHaveBeenCalledTimes(1);
		});

		it('passes the verified bundles of the sandbox to workspace setup', async () => {
			const { service } = createSandboxService({
				config: { sandboxEnabled: true, sandboxProvider: 'daytona' },
			});
			const workspace = { init: vi.fn(async () => {}), destroy: vi.fn(async () => {}) };
			(createSandbox as Mock).mockResolvedValue({ id: 'sandbox-1' });
			(createWorkspace as Mock).mockReturnValue(workspace);
			(setupSandboxWorkspace as Mock).mockResolvedValue(undefined);

			const entry = await service.getOrCreateWorkspace(
				'thread-1',
				fakeUser,
				{} as InstanceAiContext,
			);

			expect(entry?.verifiedBundles).toEqual(new Map());
			const setupOptions = (setupSandboxWorkspace as Mock).mock.calls[0]?.[2] as {
				verifiedBundles: unknown;
			};
			expect((setupSandboxWorkspace as Mock).mock.calls[0]?.[0]).toBe(workspace);
			expect(setupOptions.verifiedBundles).toBe(entry?.verifiedBundles);
		});

		it('assigns a deterministic thread-scoped UUID for the n8n-sandbox provider', async () => {
			const n8nSandboxConfig: Overrides['config'] = {
				sandboxEnabled: true,
				sandboxProvider: 'n8n-sandbox',
				n8nSandboxServiceUrl: 'https://env.sandbox',
			};
			const workspace = { init: vi.fn(async () => {}), destroy: vi.fn(async () => {}) };
			(createSandbox as Mock).mockResolvedValue({ id: 'sandbox-1' });
			(createWorkspace as Mock).mockReturnValue(workspace);
			(setupSandboxWorkspace as Mock).mockResolvedValue(undefined);

			const { service } = createSandboxService({ config: n8nSandboxConfig });
			await service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext);

			const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
			expect(createSandbox).toHaveBeenCalledWith(
				expect.objectContaining({
					provider: 'n8n-sandbox',
					id: expect.stringMatching(uuidPattern),
				}),
				expect.any(Object),
			);

			// A fresh service instance (e.g. after a restart or on another main)
			// derives the same id for the same thread, and a different one for
			// another thread.
			const { service: restartedService } = createSandboxService({ config: n8nSandboxConfig });
			await restartedService.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext);
			await restartedService.getOrCreateWorkspace('thread-2', fakeUser, {} as InstanceAiContext);

			const ids = (createSandbox as Mock).mock.calls.map((call) => (call[0] as { id?: string }).id);
			expect(ids).toHaveLength(3);
			expect(ids[1]).toBe(ids[0]);
			expect(ids[2]).not.toBe(ids[0]);
		});

		it('threads Daytona name prefixes and labels through sandbox creation', async () => {
			const { service } = createSandboxService({
				config: {
					sandboxEnabled: true,
					sandboxProvider: 'daytona',
					sandboxNamePrefix: 'Acme Eval',
				},
			});
			const sandbox = { id: 'sandbox-1' };
			const workspace = { init: vi.fn(async () => {}), destroy: vi.fn(async () => {}) };
			(createSandbox as Mock).mockResolvedValue(sandbox);
			(createWorkspace as Mock).mockReturnValue(workspace);
			(setupSandboxWorkspace as Mock).mockResolvedValue(undefined);

			await service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext);

			expect(createSandbox).toHaveBeenCalledWith(
				expect.objectContaining({
					id: 'acme-eval-instance-ai-thread-thread-1',
					name: 'acme-eval-instance-ai-thread-thread-1',
					labels: expect.objectContaining({
						'n8n-builder': 'instance-ai-thread-thread-1',
						name_prefix: 'Acme-Eval',
						thread_id: 'thread-1',
					}),
				}),
				expect.objectContaining({ useSnapshotFallback: true }),
			);
		});

		describe('assistant identity scheme', () => {
			const threadId = '5f3a1b2c-9d8e-4f70-8a6b-1c2d3e4f5a6b';
			const daytonaConfig: Overrides['config'] = {
				sandboxEnabled: true,
				sandboxProvider: 'daytona',
			};
			const n8nSandboxConfig: Overrides['config'] = {
				sandboxEnabled: true,
				sandboxProvider: 'n8n-sandbox',
				n8nSandboxServiceUrl: 'https://env.sandbox',
			};

			beforeEach(() => {
				(createSandbox as Mock).mockResolvedValue({ id: 'sandbox-1' });
				(createWorkspace as Mock).mockReturnValue({
					init: vi.fn(async () => {}),
					destroy: vi.fn(async () => {}),
				});
				(setupSandboxWorkspace as Mock).mockResolvedValue(undefined);
			});

			function createdConfigs() {
				return (createSandbox as Mock).mock.calls.map(
					(call) => call[0] as { id?: string; name?: string; labels?: Record<string, string> },
				);
			}

			it('gives a Daytona sandbox a name separate from the default scheme for the same thread id', async () => {
				const { service: defaultService } = createSandboxService({ config: daytonaConfig });
				const { service: assistantService } = createSandboxService({
					config: daytonaConfig,
					identityScheme: 'assistant',
				});

				await defaultService.getOrCreateWorkspace(threadId, fakeUser, {} as InstanceAiContext);
				await assistantService.getOrCreateWorkspace(threadId, fakeUser, {} as InstanceAiContext);

				const [defaultConfig, assistantConfig] = createdConfigs();
				expect(defaultConfig.name).toBe(`instance-ai-thread-${threadId}`);
				expect(assistantConfig).toMatchObject({
					id: `assistant-${threadId}`,
					name: `assistant-${threadId}`,
					labels: { 'n8n-builder': `assistant-${threadId}`, thread_id: threadId },
				});
			});

			it('gives an n8n sandbox a stable UUID separate from the default scheme for the same thread id', async () => {
				const { service: defaultService } = createSandboxService({ config: n8nSandboxConfig });
				const { service: assistantService } = createSandboxService({
					config: n8nSandboxConfig,
					identityScheme: 'assistant',
				});
				const { service: restartedAssistantService } = createSandboxService({
					config: n8nSandboxConfig,
					identityScheme: 'assistant',
				});

				await defaultService.getOrCreateWorkspace(threadId, fakeUser, {} as InstanceAiContext);
				await assistantService.getOrCreateWorkspace(threadId, fakeUser, {} as InstanceAiContext);
				await restartedAssistantService.getOrCreateWorkspace(
					threadId,
					fakeUser,
					{} as InstanceAiContext,
				);

				const [defaultId, assistantId, restartedId] = createdConfigs().map((config) => config.id);
				expect(assistantId).toMatch(
					/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
				);
				expect(assistantId).not.toBe(defaultId);
				expect(restartedId).toBe(assistantId);
			});

			it('deletes the n8n sandboxes of both egress settings when the thread has no cache entry', async () => {
				const { service } = createSandboxService({
					config: n8nSandboxConfig,
					identityScheme: 'assistant',
				});
				const { service: noEgressService } = createSandboxService({
					config: { ...n8nSandboxConfig, sandboxEgressEnabled: false },
					identityScheme: 'assistant',
				});
				await service.getOrCreateWorkspace(threadId, fakeUser, {} as InstanceAiContext);
				await noEgressService.getOrCreateWorkspace(threadId, fakeUser, {} as InstanceAiContext);
				const destroy = vi.fn(async () => {});
				(createSandbox as Mock).mockResolvedValue({ id: 'sandbox-1', destroy });

				const { service: restartedService } = createSandboxService({
					config: n8nSandboxConfig,
					identityScheme: 'assistant',
				});
				await restartedService.destroySandbox(threadId);

				const [createdId, createdNoEgressId, ...destroyedIds] = createdConfigs().map(
					(config) => config.id,
				);
				expect(createdNoEgressId).not.toBe(createdId);
				expect(destroyedIds).toEqual([createdId, createdNoEgressId]);
				expect(destroy).toHaveBeenCalledTimes(2);
			});

			it('deletes both uncached v1 identities of a UUID thread', async () => {
				const { service } = createSandboxService({ config: n8nSandboxConfig });
				(createSandbox as Mock).mockResolvedValue({ destroy: vi.fn(async () => {}) });

				await service.destroySandbox(threadId);

				const ids = (createSandbox as Mock).mock.calls.map(([config]) => config.id);
				expect(ids).toHaveLength(2);
				expect(new Set(ids).size).toBe(2);
			});

			it('deletes each uncached identity with the admin connection and traces each delete', async () => {
				const { service, logger } = createSandboxService({
					config: n8nSandboxConfig,
					identityScheme: 'assistant',
					settingsService: {
						resolveN8nSandboxConfig: vi.fn(async () => ({
							serviceUrl: 'https://admin.sandbox',
							apiKey: 'admin-key',
						})),
					},
				});
				// The provider adapter can be missing; the delete is then skipped without an error.
				(createSandbox as Mock).mockResolvedValue(undefined);

				await service.destroySandbox(threadId);

				const calls = (createSandbox as Mock).mock.calls;
				expect(calls).toHaveLength(2);
				for (const [config, options] of calls) {
					expect(config).toMatchObject({
						serviceUrl: 'https://admin.sandbox',
						apiKey: 'admin-key',
					});
					expect(options).toEqual({
						logger: expect.anything(),
						errorReporter: expect.anything(),
					});
				}
				expect(traceSandboxOperation).toHaveBeenCalledTimes(2);
				expect(traceSandboxOperation).toHaveBeenCalledWith(
					'destroy-remote',
					{ inputs: { sandboxId: undefined, provider: 'n8n-sandbox' } },
					expect.any(Function),
				);
				expect(logger.warn).not.toHaveBeenCalled();
			});

			it('also deletes the n8n sandbox of the other egress setting when the thread has a cache entry', async () => {
				const destroy = vi.fn(async () => {});
				(createSandbox as Mock).mockImplementation(async (config: { id: string }) => ({
					id: config.id,
					destroy,
				}));
				const workspace = { init: vi.fn(async () => {}), destroy: vi.fn(async () => {}) };
				(createWorkspace as Mock).mockReturnValue(workspace);
				const { service: egressService } = createSandboxService({
					config: n8nSandboxConfig,
					identityScheme: 'assistant',
				});
				const { service } = createSandboxService({
					config: { ...n8nSandboxConfig, sandboxEgressEnabled: false },
					identityScheme: 'assistant',
				});
				await egressService.getOrCreateWorkspace(threadId, fakeUser, {} as InstanceAiContext);
				await service.getOrCreateWorkspace(threadId, fakeUser, {} as InstanceAiContext);

				await service.destroySandbox(threadId);

				const [egressId, noEgressId, ...destroyedIds] = createdConfigs().map((config) => config.id);
				expect(workspace.destroy).toHaveBeenCalledTimes(1);
				// The cached sandbox is destroyed through its workspace, so only the other one is looked up.
				expect(destroyedIds).toEqual([egressId]);
				expect(destroyedIds).not.toContain(noEgressId);
				expect(destroy).toHaveBeenCalledTimes(1);
				egressService.stopSandboxExpiryTimers();
			});

			it('deletes both Daytona names by name for the thread user when the thread has no cache entry', async () => {
				const deleteRemote = vi.fn(async () => {});
				const destroy = vi.fn(async () => {});
				(createSandbox as Mock).mockImplementation(async (config: { id: string }) => ({
					id: config.id,
					deleteRemote,
					destroy,
				}));
				const { service, logger } = createSandboxService({
					config: daytonaConfig,
					identityScheme: 'assistant',
				});

				await service.destroySandbox(threadId, 'thread_cleanup', fakeUser.id);

				expect(createdConfigs().map((config) => config.name)).toEqual([
					`assistant-${threadId}`,
					`assistant-${threadId}-noegress`,
				]);
				expect(createdConfigs()[0]).toMatchObject({ daytonaApiKey: 'test-daytona-key' });
				// destroy() on Daytona skips a sandbox that this process never started.
				expect(deleteRemote).toHaveBeenCalledTimes(2);
				expect(destroy).not.toHaveBeenCalled();
				expect(logger.warn).not.toHaveBeenCalled();
			});

			it('deletes both Daytona names with direct credentials when the thread user is unknown', async () => {
				const deleteRemote = vi.fn(async () => {});
				(createSandbox as Mock).mockImplementation(async (config: { id: string }) => ({
					id: config.id,
					deleteRemote,
				}));
				const { service, logger } = createSandboxService({
					config: daytonaConfig,
					identityScheme: 'assistant',
				});

				await service.destroySandbox(threadId);

				expect(createdConfigs().map((config) => config.name)).toEqual([
					`assistant-${threadId}`,
					`assistant-${threadId}-noegress`,
				]);
				expect(createdConfigs()[0]).toMatchObject({ daytonaApiKey: 'test-daytona-key' });
				expect(deleteRemote).toHaveBeenCalledTimes(2);
				expect(logger.warn).not.toHaveBeenCalled();
			});

			it('authenticates the Daytona cleanup through the proxy as the thread user', async () => {
				const getInstanceAiApiProxyToken = vi.fn(async () => ({ accessToken: 'token-1' }));
				const client = {
					getSandboxProxyConfig: vi.fn(async () => ({ image: 'proxy-image' })),
					getSandboxProxyBaseUrl: vi.fn(() => 'https://proxy.base'),
					getInstanceAiApiProxyToken,
				};
				const { service } = createSandboxService({
					config: daytonaConfig,
					identityScheme: 'assistant',
					aiService: {
						isProxyEnabled: vi.fn(() => true),
						getClient: vi.fn(async () => client),
					},
				});
				(createSandbox as Mock).mockResolvedValue({ deleteRemote: vi.fn(async () => {}) });

				await service.destroySandbox(threadId, 'thread_cleanup', fakeUser.id);

				const [config] = (createSandbox as Mock).mock.calls[0] as [
					{ daytonaApiUrl: string; getAuthToken: () => Promise<string> },
				];
				expect(config.daytonaApiUrl).toBe('https://proxy.base');
				await expect(config.getAuthToken()).resolves.toBe('token-1');
				expect(getInstanceAiApiProxyToken).toHaveBeenCalledWith(
					{ id: fakeUser.id },
					expect.anything(),
				);
			});

			it('also deletes the Daytona sandbox of the other egress setting when the thread has a cache entry', async () => {
				const deleteRemote = vi.fn(async () => {});
				(createSandbox as Mock).mockImplementation(async (config: { id: string }) => ({
					id: config.id,
					deleteRemote,
				}));
				const workspace = { init: vi.fn(async () => {}), destroy: vi.fn(async () => {}) };
				(createWorkspace as Mock).mockReturnValue(workspace);
				const { service } = createSandboxService({
					config: { ...daytonaConfig, sandboxEgressEnabled: false },
					identityScheme: 'assistant',
				});
				await service.getOrCreateWorkspace(threadId, fakeUser, {} as InstanceAiContext);

				await service.destroySandbox(threadId, 'thread_cleanup', fakeUser.id);

				const [created, ...deleted] = createdConfigs().map((config) => config.name);
				expect(created).toBe(`assistant-${threadId}-noegress`);
				expect(workspace.destroy).toHaveBeenCalledTimes(1);
				// The cached sandbox is destroyed through its workspace, so only the other one is deleted.
				expect(deleted).toEqual([`assistant-${threadId}`]);
				expect(deleteRemote).toHaveBeenCalledTimes(1);
				service.stopSandboxExpiryTimers();
			});

			it('gives a Daytona sandbox without egress its own name, label and network policy', async () => {
				const { service: egressService } = createSandboxService({
					config: daytonaConfig,
					identityScheme: 'assistant',
				});
				const { service } = createSandboxService({
					config: { ...daytonaConfig, sandboxEgressEnabled: false },
					identityScheme: 'assistant',
				});

				await egressService.getOrCreateWorkspace(threadId, fakeUser, {} as InstanceAiContext);
				await service.getOrCreateWorkspace(threadId, fakeUser, {} as InstanceAiContext);

				const [egressConfig, noEgressConfig] = createdConfigs();
				expect(egressConfig).not.toHaveProperty('egress');
				expect(egressConfig.name).toBe(`assistant-${threadId}`);
				expect(egressConfig.labels).not.toHaveProperty('egress');
				expect(noEgressConfig).toMatchObject({
					egress: 'none',
					id: `assistant-${threadId}-noegress`,
					name: `assistant-${threadId}-noegress`,
					labels: {
						'n8n-builder': `assistant-${threadId}-noegress`,
						thread_id: threadId,
						egress: 'none',
					},
				});
				expect(setupSandboxWorkspace).toHaveBeenLastCalledWith(
					expect.anything(),
					expect.anything(),
					expect.objectContaining({ noEgress: true }),
				);
			});

			it('gives an n8n sandbox without egress a stable UUID of its own', async () => {
				const noEgressConfig = { ...n8nSandboxConfig, sandboxEgressEnabled: false };
				const { service: egressService } = createSandboxService({
					config: n8nSandboxConfig,
					identityScheme: 'assistant',
				});
				const { service } = createSandboxService({
					config: noEgressConfig,
					identityScheme: 'assistant',
				});
				const { service: restartedService } = createSandboxService({
					config: noEgressConfig,
					identityScheme: 'assistant',
				});

				await egressService.getOrCreateWorkspace(threadId, fakeUser, {} as InstanceAiContext);
				await service.getOrCreateWorkspace(threadId, fakeUser, {} as InstanceAiContext);
				await restartedService.getOrCreateWorkspace(threadId, fakeUser, {} as InstanceAiContext);

				const [egressConfig, created, restarted] = createdConfigs();
				expect(created).toMatchObject({ egress: 'none' });
				expect(created.id).toMatch(
					/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
				);
				expect(created.id).not.toBe(egressConfig.id);
				expect(restarted.id).toBe(created.id);
			});

			it('keeps a seven-character name prefix whole without egress', async () => {
				const { service } = createSandboxService({
					config: { ...daytonaConfig, sandboxEgressEnabled: false, sandboxNamePrefix: 'evalsci' },
					identityScheme: 'assistant',
				});

				await service.getOrCreateWorkspace(threadId, fakeUser, {} as InstanceAiContext);

				const [config] = createdConfigs();
				expect(config.name).toBe(`evalsci-assistant-${threadId}-noegress`);
				expect(config.name).toHaveLength(63);
			});

			it.each([
				{
					identityScheme: 'assistant' as const,
					sandboxNamePrefix: 'evals-ci',
					error:
						'N8N_INSTANCE_AI_SANDBOX_NAME_PREFIX can have at most 7 characters when outbound network access from Assistant sandboxes is off.',
				},
				{
					identityScheme: 'instance-ai' as const,
					sandboxNamePrefix: 'evalsc',
					error:
						'N8N_INSTANCE_AI_SANDBOX_NAME_PREFIX can have at most 5 characters when outbound network access from Assistant v1 sandboxes is off.',
				},
			])(
				'rejects a longer name prefix without egress instead of cutting it ($identityScheme)',
				async ({ identityScheme, sandboxNamePrefix, error }) => {
					const { service } = createSandboxService({
						config: { ...daytonaConfig, sandboxEgressEnabled: false, sandboxNamePrefix },
						identityScheme,
					});

					const result = service.getOrCreateWorkspace(threadId, fakeUser, {} as InstanceAiContext);
					await expect(result).rejects.toThrow(error);
					// An admin setting causes it, so it is not reported as an operational failure.
					await expect(result).rejects.toBeInstanceOf(UserError);
					expect(createSandbox).not.toHaveBeenCalled();
				},
			);

			it('gives a v1 Daytona sandbox without egress its own name that fits with a prefix', async () => {
				const { service } = createSandboxService({
					config: { ...daytonaConfig, sandboxEgressEnabled: false, sandboxNamePrefix: 'evals' },
				});

				await service.getOrCreateWorkspace(threadId, fakeUser, {} as InstanceAiContext);

				const [config] = createdConfigs();
				expect(config).toMatchObject({
					egress: 'none',
					id: `evals-instance-ai-${threadId}-noegress`,
					name: `evals-instance-ai-${threadId}-noegress`,
					labels: {
						'n8n-builder': `instance-ai-${threadId}-noegress`,
						thread_id: threadId,
						egress: 'none',
						name_prefix: 'evals',
					},
				});
				expect(config.name).toHaveLength(63);
				expect(setupSandboxWorkspace).toHaveBeenLastCalledWith(
					expect.anything(),
					expect.anything(),
					expect.objectContaining({ noEgress: true }),
				);
			});

			it('lowercases the thread id in a v1 name without egress', async () => {
				const { service } = createSandboxService({
					config: { ...daytonaConfig, sandboxEgressEnabled: false },
				});

				await service.getOrCreateWorkspace(
					threadId.toUpperCase(),
					fakeUser,
					{} as InstanceAiContext,
				);

				const [config] = createdConfigs();
				expect(config.name).toBe(`instance-ai-${threadId}-noegress`);
			});

			it('rejects a v1 thread id that is not a UUID without egress', async () => {
				const { service } = createSandboxService({
					config: { ...daytonaConfig, sandboxEgressEnabled: false },
				});

				await expect(
					service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext),
				).rejects.toThrow('A v1 sandbox without egress needs a UUID thread ID');
				expect(createSandbox).not.toHaveBeenCalled();
			});

			it('gives a v1 n8n sandbox without egress a stable UUID of its own', async () => {
				const noEgressConfig = { ...n8nSandboxConfig, sandboxEgressEnabled: false };
				const { service: egressService } = createSandboxService({ config: n8nSandboxConfig });
				const { service } = createSandboxService({ config: noEgressConfig });
				const { service: restartedService } = createSandboxService({ config: noEgressConfig });

				await egressService.getOrCreateWorkspace(threadId, fakeUser, {} as InstanceAiContext);
				await service.getOrCreateWorkspace(threadId, fakeUser, {} as InstanceAiContext);
				await restartedService.getOrCreateWorkspace(threadId, fakeUser, {} as InstanceAiContext);

				const [egressConfig, created, restarted] = createdConfigs();
				expect(egressConfig).not.toHaveProperty('egress');
				expect(created).toMatchObject({ egress: 'none' });
				expect(created.id).not.toBe(egressConfig.id);
				expect(restarted.id).toBe(created.id);
			});

			it('shortens a long Daytona name prefix and keeps the full thread id', async () => {
				const { service } = createSandboxService({
					config: { ...daytonaConfig, sandboxNamePrefix: 'Acme Production Europe West' },
					identityScheme: 'assistant',
				});

				await service.getOrCreateWorkspace(threadId, fakeUser, {} as InstanceAiContext);

				const [config] = createdConfigs();
				expect(config.name).toBe(`acme-production-assistant-${threadId}`);
				expect(config.name?.length).toBeLessThanOrEqual(63);
			});

			it.each([
				['an uppercase UUID', threadId.toUpperCase()],
				['a UUID with other separators', threadId.replaceAll('-', '_')],
				['a free-form id', 'thread-1'],
			])('does not create a sandbox for %s', async (_label, invalidThreadId) => {
				const { service } = createSandboxService({
					config: daytonaConfig,
					identityScheme: 'assistant',
				});

				await expect(
					service.getOrCreateWorkspace(invalidThreadId, fakeUser, {} as InstanceAiContext),
				).rejects.toThrow('lowercase UUID');
				expect(createSandbox).not.toHaveBeenCalled();
			});
		});

		describe('sandbox owner', () => {
			const otherUser = { id: 'user-2' } as User;

			it('does not give the cached sandbox of a thread to a different user', async () => {
				const { service } = createSandboxService({
					config: { sandboxEnabled: true, sandboxProvider: 'daytona' },
				});
				(createSandbox as Mock).mockResolvedValue({ id: 'sandbox-1' });
				(createWorkspace as Mock).mockReturnValue({
					init: vi.fn(async () => {}),
					destroy: vi.fn(async () => {}),
				});
				(setupSandboxWorkspace as Mock).mockResolvedValue(undefined);

				await service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext);

				await expect(
					service.getOrCreateWorkspace('thread-1', otherUser, {} as InstanceAiContext),
				).rejects.toThrow('belongs to a different user');
				expect(createSandbox).toHaveBeenCalledTimes(1);
			});

			it('does not share a sandbox creation in progress with a different user', async () => {
				const { service } = createSandboxService({
					config: { sandboxEnabled: true, sandboxProvider: 'daytona' },
				});
				let resolveSandbox!: (sandbox: unknown) => void;
				(createSandbox as Mock).mockReturnValue(
					new Promise((resolve) => {
						resolveSandbox = resolve;
					}),
				);
				(createWorkspace as Mock).mockReturnValue({
					init: vi.fn(async () => {}),
					destroy: vi.fn(async () => {}),
				});
				(setupSandboxWorkspace as Mock).mockResolvedValue(undefined);

				const first = service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext);
				await vi.waitFor(() => expect(createSandbox).toHaveBeenCalledTimes(1));
				const second = service.getOrCreateWorkspace('thread-1', otherUser, {} as InstanceAiContext);
				resolveSandbox({ id: 'sandbox-1' });

				await expect(second).rejects.toThrow('belongs to a different user');
				await expect(first).resolves.toBeDefined();
			});
		});

		it('returns undefined without creating a sandbox when the resolved config is disabled', async () => {
			const { service } = createSandboxService({
				config: { sandboxEnabled: false, sandboxProvider: 'daytona' },
			});

			const entry = await service.getOrCreateWorkspace(
				'thread-1',
				fakeUser,
				{} as InstanceAiContext,
			);

			expect(entry).toBeUndefined();
			expect(createSandbox).not.toHaveBeenCalled();
		});

		it('keeps the sandbox after setup failure and retries setup on the next use', async () => {
			const { service } = createSandboxService({
				config: { sandboxEnabled: true, sandboxProvider: 'daytona' },
			});
			const sandbox = { id: 'sandbox-1' };
			const workspace = { init: vi.fn(async () => {}), destroy: vi.fn(async () => {}) };
			(createSandbox as Mock).mockResolvedValue(sandbox);
			(createWorkspace as Mock).mockReturnValue(workspace);
			(setupSandboxWorkspace as Mock)
				.mockRejectedValueOnce(new Error('setup failed'))
				.mockResolvedValueOnce(undefined);

			await expect(
				service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext),
			).rejects.toThrow('setup failed');

			expect(workspace.destroy).not.toHaveBeenCalled();

			const entry = await service.getOrCreateWorkspace(
				'thread-1',
				fakeUser,
				{} as InstanceAiContext,
			);

			expect(entry).toBeDefined();
			expect(createSandbox).toHaveBeenCalledTimes(1);
			expect(setupSandboxWorkspace).toHaveBeenCalledTimes(2);
		});

		it('rebuilds a cached workspace when direct credentials change', async () => {
			let apiKey = 'old-key';
			const resolveDaytonaConfig = vi.fn(async () => ({
				apiUrl: 'https://daytona.example.com',
				apiKey,
			}));
			const { service } = createSandboxService({
				config: { sandboxEnabled: true, sandboxProvider: 'daytona' },
				settingsService: { resolveDaytonaConfig },
			});
			const firstWorkspace = { init: vi.fn(async () => {}), destroy: vi.fn(async () => {}) };
			const secondWorkspace = { init: vi.fn(async () => {}), destroy: vi.fn(async () => {}) };
			(createSandbox as Mock)
				.mockResolvedValueOnce({ id: 'sandbox-1' })
				.mockResolvedValueOnce({ id: 'sandbox-2' });
			(createWorkspace as Mock)
				.mockReturnValueOnce(firstWorkspace)
				.mockReturnValueOnce(secondWorkspace);
			(setupSandboxWorkspace as Mock).mockResolvedValue(undefined);

			const first = await service.getOrCreateWorkspace(
				'thread-1',
				fakeUser,
				{} as InstanceAiContext,
			);
			apiKey = 'new-key';
			const second = await service.getOrCreateWorkspace(
				'thread-1',
				fakeUser,
				{} as InstanceAiContext,
			);

			expect(second).not.toBe(first);
			expect(createSandbox).toHaveBeenCalledTimes(2);
		});

		it('reuses proxy workspaces without refetching proxy config', async () => {
			const client = {
				getSandboxProxyConfig: vi.fn(async () => ({ image: 'proxy-image' })),
				getSandboxProxyBaseUrl: vi.fn(() => 'https://proxy.base'),
				getInstanceAiApiProxyToken: vi.fn(async () => ({ accessToken: 'token-1' })),
			};
			const { service } = createSandboxService({
				config: { sandboxEnabled: true, sandboxProvider: 'daytona' },
				aiService: {
					isProxyEnabled: vi.fn(() => true),
					getClient: vi.fn(async () => client),
				},
			});
			const workspace = { init: vi.fn(async () => {}), destroy: vi.fn(async () => {}) };
			(createSandbox as Mock).mockResolvedValue({ id: 'sandbox-1' });
			(createWorkspace as Mock).mockReturnValue(workspace);
			(setupSandboxWorkspace as Mock).mockResolvedValue(undefined);

			const first = await service.getOrCreateWorkspace(
				'thread-1',
				fakeUser,
				{} as InstanceAiContext,
			);
			const second = await service.getOrCreateWorkspace(
				'thread-1',
				fakeUser,
				{} as InstanceAiContext,
			);

			expect(second).toBe(first);
			expect(client.getSandboxProxyConfig).toHaveBeenCalledTimes(1);
		});

		it('rebuilds a cached workspace after settings change', async () => {
			const { service } = createSandboxService({
				config: { sandboxEnabled: true, sandboxProvider: 'daytona' },
			});
			const firstWorkspace = { init: vi.fn(async () => {}), destroy: vi.fn(async () => {}) };
			const secondWorkspace = { init: vi.fn(async () => {}), destroy: vi.fn(async () => {}) };
			(createSandbox as Mock)
				.mockResolvedValueOnce({ id: 'sandbox-1' })
				.mockResolvedValueOnce({ id: 'sandbox-2' });
			(createWorkspace as Mock)
				.mockReturnValueOnce(firstWorkspace)
				.mockReturnValueOnce(secondWorkspace);
			(setupSandboxWorkspace as Mock).mockResolvedValue(undefined);

			const first = await service.getOrCreateWorkspace(
				'thread-1',
				fakeUser,
				{} as InstanceAiContext,
			);
			service.invalidateCachedWorkspaces();
			const second = await service.getOrCreateWorkspace(
				'thread-1',
				fakeUser,
				{} as InstanceAiContext,
			);

			expect(second).not.toBe(first);
			expect(createSandbox).toHaveBeenCalledTimes(2);
			expect(firstWorkspace.destroy).not.toHaveBeenCalled();
		});

		it('re-resolves config when settings change during config resolution', async () => {
			let resolveFirstConfig!: (config: { apiKey: string }) => void;
			const firstConfig = new Promise<{ apiKey: string }>((resolve) => {
				resolveFirstConfig = resolve;
			});
			const resolveDaytonaConfig = vi
				.fn()
				.mockReturnValueOnce(firstConfig)
				.mockResolvedValueOnce({ apiKey: 'new-key' });
			const { service } = createSandboxService({
				config: { sandboxEnabled: true, sandboxProvider: 'daytona' },
				settingsService: { resolveDaytonaConfig },
			});
			const workspace = { init: vi.fn(async () => {}), destroy: vi.fn(async () => {}) };
			(createSandbox as Mock).mockResolvedValue({ id: 'sandbox-1' });
			(createWorkspace as Mock).mockReturnValue(workspace);
			(setupSandboxWorkspace as Mock).mockResolvedValue(undefined);

			const creation = service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext);
			await vi.waitFor(() => expect(resolveDaytonaConfig).toHaveBeenCalledTimes(1));
			service.invalidateCachedWorkspaces();
			resolveFirstConfig({ apiKey: 'old-key' });
			await creation;

			expect(resolveDaytonaConfig).toHaveBeenCalledTimes(2);
			expect(createSandbox).toHaveBeenCalledTimes(1);
			expect(createSandbox).toHaveBeenCalledWith(
				expect.objectContaining({ daytonaApiKey: 'new-key' }),
				expect.any(Object),
			);
		});

		it('does not cache a workspace created across a settings change', async () => {
			const { service } = createSandboxService({
				config: { sandboxEnabled: true, sandboxProvider: 'daytona' },
			});
			let resolveFirst!: (sandbox: unknown) => void;
			const firstSandbox = new Promise((resolve) => {
				resolveFirst = resolve;
			});
			const firstWorkspace = { init: vi.fn(async () => {}), destroy: vi.fn(async () => {}) };
			const secondWorkspace = { init: vi.fn(async () => {}), destroy: vi.fn(async () => {}) };
			(createSandbox as Mock)
				.mockReturnValueOnce(firstSandbox)
				.mockResolvedValueOnce({ id: 'sandbox-2' });
			(createWorkspace as Mock).mockImplementation((sandbox: { id: string }) =>
				sandbox.id === 'sandbox-1' ? firstWorkspace : secondWorkspace,
			);
			(setupSandboxWorkspace as Mock).mockResolvedValue(undefined);

			const first = service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext);
			await vi.waitFor(() => expect(createSandbox).toHaveBeenCalledTimes(1));
			service.invalidateCachedWorkspaces();
			const second = await service.getOrCreateWorkspace(
				'thread-1',
				fakeUser,
				{} as InstanceAiContext,
			);
			resolveFirst({ id: 'sandbox-1' });
			await first;

			const reused = await service.getOrCreateWorkspace(
				'thread-1',
				fakeUser,
				{} as InstanceAiContext,
			);
			expect(reused).toBe(second);
			expect(createSandbox).toHaveBeenCalledTimes(2);
		});

		it('destroys the workspace when sandbox startup fails', async () => {
			const { service } = createSandboxService({
				config: { sandboxEnabled: true, sandboxProvider: 'daytona' },
			});
			const sandbox = { id: 'sandbox-1' };
			const workspace = {
				init: vi.fn(async () => {
					throw new Error('init failed');
				}),
				destroy: vi.fn(async () => {}),
			};
			(createSandbox as Mock).mockResolvedValue(sandbox);
			(createWorkspace as Mock).mockReturnValue(workspace);

			await expect(
				service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext),
			).rejects.toThrow('init failed');

			expect(workspace.destroy).toHaveBeenCalledTimes(1);
			expect(setupSandboxWorkspace).not.toHaveBeenCalled();
		});
	});

	describe('expiry timers', () => {
		it('evicts expired runtime sandbox entries without destroying the provider workspace', async () => {
			vi.useFakeTimers();
			try {
				const { service } = createSandboxService({
					config: { sandboxEnabled: true, sandboxProvider: 'daytona', builderSandboxTtlMs: 1000 },
				});
				const sandbox = { id: 'sandbox-1' };
				const workspace = { init: vi.fn(async () => {}), destroy: vi.fn(async () => {}) };
				(createSandbox as Mock).mockResolvedValue(sandbox);
				(createWorkspace as Mock).mockReturnValue(workspace);
				(setupSandboxWorkspace as Mock).mockResolvedValue(undefined);

				const entry = await service.getOrCreateWorkspace(
					'thread-1',
					fakeUser,
					{} as InstanceAiContext,
				);
				expect(entry).toBeDefined();

				vi.advanceTimersByTime(1000);
				expect(vi.mocked(withSandboxLifecycleTrace).mock.calls[0]?.[4]).toMatchObject({
					detached: true,
				});

				// Eviction drops the cache entry but never destroys the remote workspace.
				expect(workspace.destroy).not.toHaveBeenCalled();
				await service.destroySandbox('thread-1');
				// Already evicted, so destroy has nothing to tear down.
				expect(workspace.destroy).not.toHaveBeenCalled();
			} finally {
				vi.useRealTimers();
			}
		});

		it('keeps an in-use sandbox alive when the expiry timer fires', async () => {
			vi.useFakeTimers();
			try {
				const getRunningTasks = vi.fn(() => [{ taskId: 'task-1' }] as ManagedBackgroundTask[]);
				const { service } = createSandboxService({
					config: { sandboxEnabled: true, sandboxProvider: 'daytona', builderSandboxTtlMs: 1000 },
					backgroundTasks: { getRunningTasks },
				});
				const sandbox = { id: 'sandbox-1' };
				const workspace = { init: vi.fn(async () => {}), destroy: vi.fn(async () => {}) };
				(createSandbox as Mock).mockResolvedValue(sandbox);
				(createWorkspace as Mock).mockReturnValue(workspace);
				(setupSandboxWorkspace as Mock).mockResolvedValue(undefined);

				await service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext);

				vi.advanceTimersByTime(1000);

				// In-use sandboxes are touched (re-scheduled) rather than dropped.
				const reused = await service.getOrCreateWorkspace(
					'thread-1',
					fakeUser,
					{} as InstanceAiContext,
				);
				expect(reused).toBeDefined();
				expect(createSandbox).toHaveBeenCalledTimes(1);
			} finally {
				vi.useRealTimers();
			}
		});

		it('clears scheduled expiry timers on stopSandboxExpiryTimers', async () => {
			vi.useFakeTimers();
			const clearTimeoutSpy = vi.spyOn(global, 'clearTimeout');
			try {
				const { service } = createSandboxService({
					config: { sandboxEnabled: true, sandboxProvider: 'daytona', builderSandboxTtlMs: 1000 },
				});
				const sandbox = { id: 'sandbox-1' };
				const workspace = { init: vi.fn(async () => {}), destroy: vi.fn(async () => {}) };
				(createSandbox as Mock).mockResolvedValue(sandbox);
				(createWorkspace as Mock).mockReturnValue(workspace);
				(setupSandboxWorkspace as Mock).mockResolvedValue(undefined);

				await service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext);
				clearTimeoutSpy.mockClear();

				service.stopSandboxExpiryTimers();

				expect(clearTimeoutSpy).toHaveBeenCalled();
			} finally {
				clearTimeoutSpy.mockRestore();
				vi.useRealTimers();
			}
		});
	});

	describe('destroySandbox', () => {
		it.each([true, false])(
			'keeps the owner available for cleanup when cached=%s',
			async (cached) => {
				const resolveTracingConfig = vi.fn(async (_threadId: string, userId?: string) => {
					if (!userId) throw new Error('Thread row is no longer available');
					return { userId };
				});
				const { service } = createSandboxService({
					config: {
						sandboxEnabled: true,
						sandboxProvider: 'n8n-sandbox',
						n8nSandboxServiceUrl: 'http://sandbox.example',
					},
					resolveTracingConfig,
				});
				const destroy = vi.fn(async () => {});
				(createSandbox as Mock).mockResolvedValue({ id: 'sandbox-1', destroy });
				(createWorkspace as Mock).mockReturnValue({ init: vi.fn(async () => {}), destroy });
				if (cached) await service.getOrCreateWorkspaceEntry('thread-1', fakeUser);
				await service.destroySandbox(
					'thread-1',
					'thread_cleanup',
					cached ? undefined : fakeUser.id,
				);
				expect(destroy).toHaveBeenCalledTimes(1);
				expect(resolveTracingConfig).toHaveBeenCalledWith('thread-1', fakeUser.id);
				service.stopSandboxExpiryTimers();
			},
		);

		it('destroys and removes the workspace for a thread', async () => {
			const { service } = createSandboxService({
				config: { sandboxEnabled: true, sandboxProvider: 'daytona' },
			});
			const sandbox = { id: 'sandbox-1' };
			const workspace = { init: vi.fn(async () => {}), destroy: vi.fn(async () => {}) };
			(createSandbox as Mock).mockResolvedValue(sandbox);
			(createWorkspace as Mock).mockReturnValue(workspace);
			(setupSandboxWorkspace as Mock).mockResolvedValue(undefined);

			await service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext);
			await service.destroySandbox('thread-1');

			expect(workspace.destroy).toHaveBeenCalledTimes(1);

			// A second call is a no-op because the entry is already gone.
			await service.destroySandbox('thread-1');
			expect(workspace.destroy).toHaveBeenCalledTimes(1);
		});

		it('swallows workspace destroy errors and logs a warning', async () => {
			const { service, logger } = createSandboxService({
				config: { sandboxEnabled: true, sandboxProvider: 'daytona' },
			});
			const sandbox = { id: 'sandbox-1' };
			const workspace = {
				init: vi.fn(async () => {}),
				destroy: vi.fn(async () => {
					throw new Error('teardown failed');
				}),
			};
			(createSandbox as Mock).mockResolvedValue(sandbox);
			(createWorkspace as Mock).mockReturnValue(workspace);
			(setupSandboxWorkspace as Mock).mockResolvedValue(undefined);

			await service.getOrCreateWorkspace('thread-1', fakeUser, {} as InstanceAiContext);
			await expect(service.destroySandbox('thread-1', 'custom_reason')).resolves.toBeUndefined();

			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to destroy sandbox',
				expect.objectContaining({
					threadId: 'thread-1',
					reason: 'custom_reason',
					error: 'teardown failed',
				}),
			);
		});

		it('is a no-op for an unknown thread', async () => {
			const { service } = createSandboxService({
				config: { sandboxEnabled: true, sandboxProvider: 'daytona' },
			});

			await expect(service.destroySandbox('missing-thread')).resolves.toBeUndefined();
		});

		it('deletes the uncached remote sandbox for the n8n-sandbox provider', async () => {
			// No prior getOrCreateWorkspace call: simulates a thread deleted after
			// a restart or idle eviction, when the in-process cache has no entry.
			const { service, logger } = createSandboxService({
				config: {
					sandboxEnabled: true,
					sandboxProvider: 'n8n-sandbox',
					n8nSandboxServiceUrl: 'https://env.sandbox',
				},
			});
			const sandbox = { destroy: vi.fn(async () => {}) };
			(createSandbox as Mock).mockResolvedValue(sandbox);

			await service.destroySandbox('thread-1');

			// A thread id that is not a UUID can only have the sandbox with egress.
			expect(createSandbox).toHaveBeenCalledTimes(1);
			expect(logger.warn).not.toHaveBeenCalled();
			expect(createSandbox).toHaveBeenCalledWith(
				expect.objectContaining({
					provider: 'n8n-sandbox',
					id: expect.stringMatching(/^[0-9a-f-]{36}$/),
				}),
				expect.any(Object),
			);
			expect(sandbox.destroy).toHaveBeenCalledTimes(1);
			expect(withSandboxLifecycleTrace).toHaveBeenCalledTimes(1);
		});

		it.each([
			{ sandboxEnabled: false, sandboxProvider: 'n8n-sandbox' },
			{ sandboxEnabled: false, sandboxProvider: 'daytona' },
			// Without the thread user, the proxy cannot authenticate the Daytona delete.
			{ sandboxEnabled: true, sandboxProvider: 'daytona', proxy: true },
		])(
			'skips uncached cleanup and tracing without a user id for %j',
			async ({ proxy = false, ...config }) => {
				const resolveTracingConfig = vi.fn(async () => await Promise.resolve({ userId: 'owner' }));
				const { service } = createSandboxService({
					config,
					resolveTracingConfig,
					aiService: { isProxyEnabled: vi.fn(() => proxy) },
				});
				await service.destroySandbox('thread-1');
				expect(createSandbox).not.toHaveBeenCalled();
				expect(withSandboxLifecycleTrace).not.toHaveBeenCalled();
				expect(resolveTracingConfig).not.toHaveBeenCalled();
			},
		);

		it('traces uncached cleanup when required configuration is missing', async () => {
			const { service, logger } = createSandboxService({
				config: { sandboxEnabled: true, sandboxProvider: 'n8n-sandbox', n8nSandboxServiceUrl: '' },
			});
			await service.destroySandbox('thread-1');
			expect(withSandboxLifecycleTrace).toHaveBeenCalledTimes(1);
			expect(createSandbox).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledWith('Failed to destroy sandbox', {
				threadId: 'thread-1',
				reason: 'thread_cleanup',
				error:
					'N8N_SANDBOX_SERVICE_URL is required when Instance AI sandbox provider is n8n-sandbox.',
			});
		});

		it('swallows uncached destroy errors and logs a warning', async () => {
			const { service, logger } = createSandboxService({
				config: {
					sandboxEnabled: true,
					sandboxProvider: 'n8n-sandbox',
					n8nSandboxServiceUrl: 'https://env.sandbox',
				},
			});
			(createSandbox as Mock).mockResolvedValue({
				destroy: vi.fn(async () => {
					throw new Error('service unreachable');
				}),
			});

			await expect(service.destroySandbox('thread-1', 'custom_reason')).resolves.toBeUndefined();

			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to destroy sandbox',
				expect.objectContaining({
					threadId: 'thread-1',
					reason: 'custom_reason',
					error: 'service unreachable',
				}),
			);
		});
	});
});
