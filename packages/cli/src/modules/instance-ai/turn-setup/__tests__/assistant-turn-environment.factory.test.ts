import { getModelCallContext, runWithModelCallContext } from '@n8n/ai-utilities/model-usage';
import type { InstanceAiCredits } from '@n8n/api-types';
import { ModuleRegistry, type Logger } from '@n8n/backend-common';
import type { UrlService } from '@n8n/backend-services';
import type { GlobalConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import {
	isQuotaExhaustedError,
	WorkflowTaskCoordinator,
	type InstanceAiContext,
	type InstanceAiTraceContext,
	type SandboxConfig,
} from '@n8n/instance-ai';
import { mock } from 'vitest-mock-extended';

import type { InstanceAiAdapterService } from '../../instance-ai.adapter.service';
import { isAgentsAccessEnabled } from '../../agents-access';
import { AgentsBuilderService } from '@/modules/agents/builder/agents-builder.service';
import { QuotaExhaustedStreamError } from '../assistant-credits';
import { AssistantTurnEnvironmentFactory } from '../assistant-turn-environment.factory';
import { AssistantTurnOverrides } from '../assistant-turn-overrides';
import type { AssistantTurnRuntime } from '../assistant-turn-runtime';

const user = { id: 'user-1' } as User;

vi.mock('../../agents-access', () => ({ isAgentsAccessEnabled: vi.fn() }));

type FactoryFields = Record<string, unknown>;

function createFactory(fields: FactoryFields): AssistantTurnEnvironmentFactory {
	return Object.assign(
		Object.create(AssistantTurnEnvironmentFactory.prototype) as AssistantTurnEnvironmentFactory,
		fields,
	);
}

function createSetupFactory(promptVersion?: string) {
	// A plain object, so the test can see which optional hooks the factory sets.
	const createContext = vi.fn(
		(): InstanceAiContext => ({
			...mock<InstanceAiContext>({}),
			credentialService: mock<InstanceAiContext['credentialService']>(),
		}),
	);
	const fields = {
		logger: { warn: vi.fn(), debug: vi.fn() },
		instanceAiConfig: { promptVersion },
		aiConfig: {},
		oauth2CallbackUrl: 'http://localhost/rest/oauth2-credential/callback',
		defaultTimeZone: 'UTC',
		adapterService: {
			createContext,
			getNodeDefinitionDirs: vi.fn(() => []),
			resolveExperimentGates: vi.fn(async () => ({
				configEvalsEnabled: false,
				conversationHistoryEnabled: false,
				draftWorkflowPreviewEnabled: false,
				setupPanelEnabled: false,
				setupPanelVariant: 'control',
				folderExplorationEnabled: false,
				instanceContextEnabled: false,
				nodeUsageEnabled: false,
				preferencesNoteVariant: undefined as string | undefined,
				skillSourcesEnabled: undefined as boolean | undefined,
				workflowsInSkillsEnabled: undefined as boolean | undefined,
				nodeVersionChangesEnabled: undefined as boolean | undefined,
			})),
		},
		settingsService: {
			getAdminSettings: vi.fn(async () => ({
				browserUseEnabled: false,
				cloudBrowserEnabled: false,
			})),
			isNativeSearchEnabled: vi.fn(async () => false),
			getPermissions: vi.fn(() => ({})),
			getCloudBrowserSavedLoginPolicy: vi.fn(() => ({ mode: 'all', sites: [] as string[] })),
			getTrustedDomains: vi.fn((): ReadonlySet<string> => new Set(['docs.example.com'])),
			getSandboxStatus: vi.fn(() => ({ workflowBuilderAvailable: true })),
			isMcpAccessEnabled: vi.fn(() => false),
		},
		browserSessionService: { findMcpServer: vi.fn() },
		aiService: { isProxyEnabled: vi.fn(() => false) },
		instanceWriteAccess: { isReadOnly: vi.fn(() => false) },
		telemetry: { track: vi.fn() },
		// The real default, so that the tests see "no override" unless a test sets one.
		turnOverrides: new AssistantTurnOverrides(),
		modelService: {
			getCredits: vi.fn(async () => ({ creditsQuota: -1, creditsClaimed: 0 })),
			resolveAgentModelConfig: vi.fn(async () => 'anthropic/claude-sonnet'),
			resolveUtilityModelConfig: vi.fn(async () => undefined),
			resolveApprovalJudgeModelConfig: vi.fn(async () => 'anthropic/claude-haiku'),
			getModelFetch: vi.fn(() => undefined),
			getLabeledModelFetch: vi.fn(() => undefined),
		},
		creditService: { claimRunUsage: vi.fn(), helperUsageClaimer: vi.fn(() => vi.fn()) },
		instanceAiErrorReporter: {
			withBoundary: vi.fn(async (_c, _x, fn: () => unknown) => await fn()),
		},
		conversationHistoryService: {},
		aiUsageService: { isParameterValueSharingAllowed: vi.fn(async () => false) },
		skillsService: {
			loadSkills: vi.fn(async () => ({
				source: { registry: { skillsHash: 'hash', skills: [] }, loadSkill: vi.fn() },
				disabledTools: [],
			})),
		},
		approvalModeService: { resolveMode: vi.fn(() => 'manual') },
		approvalReviewerFactory: {
			create: vi.fn(() => ({ judge: vi.fn(), onReviewed: vi.fn() })),
		},
		areMcpConnectionsAvailable: () => false,
	};
	const agentsBuilder = { canUseBuilder: vi.fn(async () => true) };
	vi.mocked(isAgentsAccessEnabled).mockReturnValue(true);
	vi.spyOn(Container, 'get').mockImplementation((token: unknown) => {
		if (token === AgentsBuilderService) return agentsBuilder;
		throw new Error(`Unexpected Container.get call in test: ${String(token)}`);
	});
	return { factory: createFactory(fields), fields, agentsBuilder };
}

function createRuntime(overrides: Partial<AssistantTurnRuntime> = {}): AssistantTurnRuntime {
	return {
		memory: mock<AssistantTurnRuntime['memory']>({
			getThread: vi.fn(async () => null),
		}),
		resourceId: 'user-1',
		getProjectId: vi.fn(async () => 'project-1'),
		eventBus: mock<AssistantTurnRuntime['eventBus']>(),
		turnState: {
			getPromptVersion: vi.fn(() => undefined),
			setPromptConfiguration: vi.fn(),
			setSetupPanelEnabled: vi.fn(),
			getBrowserUseAvailable: vi.fn(() => undefined),
			getObserverThresholdTokens: vi.fn(() => undefined),
		},
		sessionGrants: {
			load: vi.fn(async () => new Set(['tool:run'])),
			grant: vi.fn(async () => {}),
			revoke: vi.fn(async () => {}),
		},
		onDomainAccessTracker: vi.fn(),
		readSetupItemsSnapshots: vi.fn(async () => []),
		syncWorkflowTasks: vi.fn(async () => {}),
		sandbox: {
			resolveConfig: vi.fn(async () => ({ enabled: false }) as SandboxConfig),
			getOrCreateWorkspace: vi.fn(async () => undefined),
		},
		...overrides,
	};
}

describe('AssistantTurnEnvironmentFactory', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('create', () => {
		const params = {
			user,
			threadId: 'thread-1',
			runId: 'run-1',
			abortSignal: new AbortController().signal,
		};

		it.each(['', '   ', undefined, ' default@1\n'])(
			'uses the default without fallback for %p',
			async (pin) => {
				const { factory } = createSetupFactory(pin);
				const environment = await factory.create(params, createRuntime());
				const configuration = environment.orchestrationContext.promptConfiguration;
				expect(configuration?.version).toBe('default@1');
				expect(configuration?.fallbackFrom).toBeUndefined();
			},
		);

		it('uses the current native search decision for each turn', async () => {
			const { factory, fields } = createSetupFactory();
			const settings = await fields.settingsService.getAdminSettings();
			const native = { ...settings, searchNative: true };
			fields.settingsService.getAdminSettings.mockResolvedValue(native);
			fields.settingsService.isNativeSearchEnabled.mockResolvedValueOnce(true);
			const first = await factory.create(params, createRuntime());
			const second = await factory.create({ ...params, runId: 'run-2' }, createRuntime());
			expect(first.context.nativeWebSearch).toBe(true);
			expect(second.context.nativeWebSearch).toBe(false);
		});

		it('falls back and warns on each turn for an unavailable operator pin', async () => {
			const { factory, fields } = createSetupFactory(' missing@1 ');

			for (const runId of ['run-1', 'run-2']) {
				const environment = await factory.create({ ...params, runId }, createRuntime());
				expect(environment.orchestrationContext.promptConfiguration).toMatchObject({
					version: 'default@1',
					fallbackFrom: 'missing@1',
				});
			}

			expect(fields.logger.warn).toHaveBeenCalledTimes(2);
			expect(fields.logger.warn).toHaveBeenCalledWith(
				expect.stringContaining('N8N_INSTANCE_AI_PROMPT_VERSION'),
				{ requestedVersion: 'missing@1', fallbackVersion: 'default@1' },
			);
		});

		it('reads and stores the turn settings through the runtime', async () => {
			const { factory } = createSetupFactory();
			const runtime = createRuntime();
			vi.mocked(runtime.turnState.getPromptVersion).mockReturnValue('retired@1');

			const environment = await factory.create(params, runtime);

			expect(runtime.turnState.setSetupPanelEnabled).toHaveBeenCalledWith(false);
			expect(runtime.turnState.setPromptConfiguration).toHaveBeenCalledWith(
				expect.objectContaining({ version: 'default@1' }),
			);
			expect(environment.orchestrationContext.promptConfiguration).toMatchObject({
				version: 'default@1',
				fallbackFrom: 'retired@1',
			});
		});

		it('adds the project of the thread to the model call context of the run', async () => {
			const { factory } = createSetupFactory();

			const context = await runWithModelCallContext(
				{ callerType: 'instance-ai', threadId: 'thread-1' },
				async () => {
					await factory.create(params, createRuntime());
					return getModelCallContext();
				},
			);

			expect(context).toEqual({
				callerType: 'instance-ai',
				threadId: 'thread-1',
				projectId: 'project-1',
			});
		});

		it('runs the node requests of the thread through the turn overrides', async () => {
			const { factory, fields } = createSetupFactory();
			const runNodeRequests = vi
				.spyOn(fields.turnOverrides, 'runNodeRequests')
				.mockImplementation(async (_threadId, work) => await work());

			await factory.create(params, createRuntime());

			const [, options] = fields.adapterService.createContext.mock
				.calls[0] as unknown as Parameters<InstanceAiAdapterService['createContext']>;
			expect(await options?.runNodeRequests?.(async () => 'looked up')).toBe('looked up');
			expect(runNodeRequests).toHaveBeenCalledExactlyOnceWith(
				params.threadId,
				expect.any(Function),
			);
		});

		it('reads the credential settings of the thread from the turn overrides on each call', async () => {
			const { factory, fields } = createSetupFactory();
			const { turnOverrides } = fields;
			const target = { credentialType: 'slackApi', baseUrl: 'http://stub', urlField: 'url' };
			const allowlist = vi.spyOn(turnOverrides, 'getCredentialIdAllowlist');
			vi.spyOn(turnOverrides, 'shouldBypassCredentialTest').mockReturnValue(true);
			vi.spyOn(turnOverrides, 'getCredentialTestTarget').mockReturnValue(target);

			await factory.create(params, createRuntime());

			const [, options] = fields.adapterService.createContext.mock
				.calls[0] as unknown as Parameters<InstanceAiAdapterService['createContext']>;
			expect(options?.getCredentialIdAllowlist?.()).toBeUndefined();
			// A change after the turn setup applies to the next call.
			allowlist.mockReturnValue(['cred-1']);
			expect(options?.getCredentialIdAllowlist?.()).toEqual(['cred-1']);
			expect(allowlist).toHaveBeenCalledWith(params.threadId);
			expect(options?.shouldBypassCredentialTest?.('cred-1')).toBe(true);
			expect(turnOverrides.shouldBypassCredentialTest).toHaveBeenCalledWith(
				params.threadId,
				'cred-1',
			);
			expect(options?.getCredentialTestTarget?.('slackApi')).toBe(target);
			expect(turnOverrides.getCredentialTestTarget).toHaveBeenCalledWith(
				params.threadId,
				'slackApi',
			);
		});

		it('wires the runtime hooks into the contexts', async () => {
			const { factory } = createSetupFactory();
			const touchRun = vi.fn(() => true);
			const runtime = createRuntime({ touchRun });

			const { context, orchestrationContext } = await factory.create(params, runtime);

			expect(orchestrationContext.eventBus).toBe(runtime.eventBus);
			expect(orchestrationContext.touchRun).toBe(touchRun);
			expect(context.threadMemory).toBe(runtime.memory);
			expect(runtime.sessionGrants.load).toHaveBeenCalledTimes(1);
			expect(context.sessionApprovedToolKeys).toEqual(new Set(['tool:run']));
			expect(runtime.onDomainAccessTracker).toHaveBeenCalledWith(context.domainAccessTracker);
		});

		it('trusts only the domains from the settings in the domain access tracker', async () => {
			const { factory } = createSetupFactory();

			const { context } = await factory.create(params, createRuntime());

			expect(context.domainAccessTracker?.isHostAllowed('api.docs.example.com')).toBe(true);
			// On the built-in list, but not in the settings.
			expect(context.domainAccessTracker?.isHostAllowed('docs.n8n.io')).toBe(false);
		});

		it('bills helper usage and gives its tokens to the runtime', async () => {
			const { factory, fields } = createSetupFactory();
			const claimer = vi.fn();
			fields.creditService.helperUsageClaimer.mockReturnValue(claimer);
			const recordModelUsage = vi.fn();

			await factory.create(params, createRuntime({ recordModelUsage }));
			const [, options] = fields.adapterService.createContext.mock
				.calls[0] as unknown as Parameters<InstanceAiAdapterService['createContext']>;
			const report = {
				helper: 'verification-simulation-fixtures',
				model: 'anthropic/claude-haiku-4-5',
				usage: { promptTokens: 30, completionTokens: 3, totalTokens: 33 },
				reportId: 'report-1',
			};
			await options?.onHelperUsage?.(report);

			expect(fields.creditService.helperUsageClaimer).toHaveBeenCalledWith(
				params.user,
				params.threadId,
				params.runId,
			);
			expect(claimer).toHaveBeenCalledWith(report);
			expect(recordModelUsage).toHaveBeenCalledWith([
				expect.objectContaining({
					model: 'anthropic/claude-haiku-4-5',
					uncachedInput: 30,
					output: 3,
				}),
			]);
		});

		it('gates the builder delegate on the user agent scopes in the thread project', async () => {
			const { factory, fields, agentsBuilder } = createSetupFactory();
			agentsBuilder.canUseBuilder.mockResolvedValue(false);

			await factory.create(params, createRuntime());

			expect(agentsBuilder.canUseBuilder).toHaveBeenCalledWith(user, 'project-1');
			const [, options] = fields.adapterService.createContext.mock
				.calls[0] as unknown as Parameters<InstanceAiAdapterService['createContext']>;
			expect(options?.agentBuilderEnabled).toBe(false);
		});

		it('disables agent building without resolving the builder service when Agents are off', async () => {
			const { factory, fields, agentsBuilder } = createSetupFactory();
			vi.mocked(isAgentsAccessEnabled).mockReturnValue(false);

			await factory.create(params, createRuntime());

			expect(agentsBuilder.canUseBuilder).not.toHaveBeenCalled();
			const [, options] = fields.adapterService.createContext.mock
				.calls[0] as unknown as Parameters<InstanceAiAdapterService['createContext']>;
			expect(options?.agentBuilderEnabled).toBe(false);
		});

		it('gives the trace of the turn to the error reports of the setup', async () => {
			const { factory, fields } = createSetupFactory();
			const report = vi.fn();
			Object.assign(fields.instanceAiErrorReporter, { report });
			fields.creditService.claimRunUsage.mockRejectedValue(new Error('negative quota'));
			const tracing = { rootRun: { traceId: 'ls-trace-1' } } as unknown as NonNullable<
				Parameters<AssistantTurnEnvironmentFactory['create']>[0]['tracing']
			>;

			const { orchestrationContext } = await factory.create(
				{ ...params, tracing },
				createRuntime(),
			);
			await orchestrationContext.claimSubAgentUsage?.('dedupe-1', [], 'completed');

			expect(orchestrationContext.tracing).toBe(tracing);
			expect(fields.instanceAiErrorReporter.withBoundary).toHaveBeenCalledWith(
				'instance-ai-sandbox-setup',
				expect.objectContaining({ runId: 'run-1', tracing }),
				expect.any(Function),
			);
			expect(report).toHaveBeenCalledWith(
				expect.any(Error),
				expect.objectContaining({ component: 'instance-ai-agent-builder-usage', tracing }),
			);
		});

		it.each([
			{ cloudBrowserEnabled: true, isAvailable: true, wired: true },
			{ cloudBrowserEnabled: true, isAvailable: false, wired: false },
			{ cloudBrowserEnabled: false, isAvailable: true, wired: false },
		])(
			'sets startCloudBrowserTask only when the cloud browser is enabled and available (%j)',
			async ({ cloudBrowserEnabled, isAvailable, wired }) => {
				const { factory, fields } = createSetupFactory();
				fields.settingsService.getAdminSettings.mockResolvedValue({
					browserUseEnabled: false,
					cloudBrowserEnabled,
				});
				const cloudBrowser = {
					isAvailable: vi.fn(async () => isAvailable),
					startTask: vi.fn(async () => ({ status: 'started' as const, taskId: 'task-1' })),
				};

				const { orchestrationContext } = await factory.create(
					params,
					createRuntime({ cloudBrowser }),
				);

				if (cloudBrowserEnabled) expect(cloudBrowser.isAvailable).toHaveBeenCalled();
				else expect(cloudBrowser.isAvailable).not.toHaveBeenCalled();
				if (!wired) {
					expect(orchestrationContext.startCloudBrowserTask).toBeUndefined();
					return;
				}
				const input = { title: 'Find the price', goal: 'Find the price of the Pro plan' };
				await expect(orchestrationContext.startCloudBrowserTask?.(input)).resolves.toEqual({
					status: 'started',
					taskId: 'task-1',
				});
				expect(cloudBrowser.startTask).toHaveBeenCalledWith(
					input,
					expect.objectContaining({ runId: 'run-1', user, threadId: 'thread-1' }),
				);
			},
		);

		it("passes the cloud browser task a way to read the admin's current saved login rules", async () => {
			const { factory, fields } = createSetupFactory();
			fields.settingsService.getAdminSettings.mockResolvedValue({
				browserUseEnabled: false,
				cloudBrowserEnabled: true,
			});
			const cloudBrowser = {
				isAvailable: vi.fn(async () => true),
				startTask: vi.fn(async () => ({ status: 'started' as const, taskId: 'task-1' })),
			};

			const { orchestrationContext } = await factory.create(
				params,
				createRuntime({ cloudBrowser }),
			);
			await orchestrationContext.startCloudBrowserTask?.({ title: 'Sign in', goal: 'Sign in' });
			const [, runOptions] = cloudBrowser.startTask.mock.calls[0] as unknown as [
				unknown,
				{ getSavedLoginPolicy: () => unknown },
			];
			// The admin changes the rules while the task runs.
			fields.settingsService.getCloudBrowserSavedLoginPolicy.mockReturnValue({
				mode: 'except',
				sites: ['github.com'],
			});

			expect(runOptions.getSavedLoginPolicy()).toEqual({ mode: 'except', sites: ['github.com'] });
		});

		it('creates no workflow draft publisher when the draft preview gate is off', async () => {
			const { factory } = createSetupFactory();

			const { context } = await factory.create(params, createRuntime());

			expect(context.workflowDraftPublisher).toBeUndefined();
		});

		it('creates a workflow draft publisher when the draft preview gate is on', async () => {
			const { factory, fields } = createSetupFactory();
			const gates = await fields.adapterService.resolveExperimentGates();
			fields.adapterService.resolveExperimentGates.mockResolvedValue({
				...gates,
				draftWorkflowPreviewEnabled: true,
			});

			const { context } = await factory.create(params, createRuntime());

			expect(context.workflowDraftPublisher).toEqual(
				expect.objectContaining({ publish: expect.any(Function) }),
			);
		});

		it('leaves out the optional hooks that a runtime does not supply', async () => {
			const { factory } = createSetupFactory();

			const { orchestrationContext } = await factory.create(params, createRuntime());

			expect(orchestrationContext.cancelBackgroundTask).toBeUndefined();
			expect(orchestrationContext.sendCorrectionToTask).toBeUndefined();
		});

		it.each([
			{ workflowBuilderAvailable: true, sandboxEnabled: true, expected: true },
			{ workflowBuilderAvailable: true, sandboxEnabled: false, expected: false },
			{ workflowBuilderAvailable: false, sandboxEnabled: true, expected: false },
		])(
			'keeps the app service, tool and skill only with a sandbox workspace (%o)',
			async ({ workflowBuilderAvailable, sandboxEnabled, expected }) => {
				const { factory, fields } = createSetupFactory();
				fields.adapterService.createContext.mockReturnValue(
					mock<InstanceAiContext>({ appService: mock() }),
				);
				fields.settingsService.getSandboxStatus.mockReturnValue({ workflowBuilderAvailable });
				const runtime = createRuntime();
				runtime.sandbox.resolveConfig = vi.fn(
					async () => ({ enabled: sandboxEnabled, provider: 'local' }) as unknown as SandboxConfig,
				);

				const { context, orchestrationContext } = await factory.create(params, runtime);

				expect(fields.skillsService.loadSkills).toHaveBeenCalledWith(
					expect.objectContaining({ appBuildingEnabled: expected }),
					expect.anything(),
				);
				expect(context.appService !== undefined).toBe(expected);
				expect(context.workspace !== undefined).toBe(expected);
				expect(orchestrationContext.sandboxNetworkAccessDisabled).toBe(false);
			},
		);

		it.each(['n8n-sandbox', 'daytona'])(
			'gives the prompt the same workspace root for the %s provider',
			async (provider) => {
				const { factory, fields } = createSetupFactory();
				fields.settingsService.getSandboxStatus.mockReturnValue({
					workflowBuilderAvailable: true,
				});
				const runtime = createRuntime();
				runtime.sandbox.resolveConfig = vi.fn(
					async () => ({ enabled: true, provider }) as unknown as SandboxConfig,
				);

				const { context, orchestrationContext } = await factory.create(params, runtime);

				expect(context.workspaceRoot).toBe('/home/user/workspace');
				expect(context.fallbackWorkspaceRoot).toBe('/home/daytona/workspace');
				expect(orchestrationContext.workspaceRoot).toBe('/home/user/workspace');
			},
		);

		it.each([
			{ egress: undefined, expected: false },
			{ egress: 'public', expected: false },
			{ egress: 'none', expected: true },
		])(
			'tells the prompt whether the sandbox has network access (egress: $egress)',
			async ({ egress, expected }) => {
				const { factory, fields } = createSetupFactory();
				fields.settingsService.getSandboxStatus.mockReturnValue({
					workflowBuilderAvailable: true,
				});
				const runtime = createRuntime();
				runtime.sandbox.resolveConfig = vi.fn(
					async () => ({ enabled: true, provider: 'daytona', egress }) as unknown as SandboxConfig,
				);

				const { orchestrationContext } = await factory.create(params, runtime);

				expect(orchestrationContext.sandboxNetworkAccessDisabled).toBe(expected);
			},
		);

		it('uses the workflow task coordinator directly when the runtime does not sync tasks', async () => {
			const { factory } = createSetupFactory();

			const { workflowTasks, orchestrationContext } = await factory.create(
				params,
				createRuntime({ syncWorkflowTasks: undefined }),
			);

			expect(workflowTasks).toBeInstanceOf(WorkflowTaskCoordinator);
			expect(orchestrationContext.workflowTaskService).toBe(workflowTasks);
		});

		it('syncs the workflow tasks after a workflow loop write', async () => {
			const { factory } = createSetupFactory();
			const runtime = createRuntime();

			const { workflowTasks } = await factory.create(params, runtime);
			await workflowTasks.updateBuildOutcome('work-item-1', {});

			expect(workflowTasks).not.toBeInstanceOf(WorkflowTaskCoordinator);
			expect(runtime.syncWorkflowTasks).toHaveBeenCalledTimes(1);
		});

		it.each(['control', 'variant'])(
			'passes the preferences note variant %s to the turn',
			async (variant) => {
				const { factory, fields } = createSetupFactory();
				fields.adapterService.resolveExperimentGates.mockResolvedValue({
					...(await fields.adapterService.resolveExperimentGates()),
					preferencesNoteVariant: variant,
				});

				const environment = await factory.create(params, createRuntime());

				expect(environment.preferencesNoteVariant).toBe(variant);
			},
		);

		it('passes the skill sources and workflows in skills gates of the turn to the tool context', async () => {
			const { factory, fields } = createSetupFactory();
			fields.adapterService.resolveExperimentGates.mockResolvedValue({
				...(await fields.adapterService.resolveExperimentGates()),
				skillSourcesEnabled: true,
				workflowsInSkillsEnabled: true,
			});

			await factory.create(params, createRuntime());

			expect(fields.adapterService.createContext).toHaveBeenCalledWith(
				user,
				expect.objectContaining({ skillSourcesEnabled: true, workflowsInSkillsEnabled: true }),
			);
		});

		it('passes the node version changes gate of the turn to the tool context', async () => {
			const { factory, fields } = createSetupFactory();
			fields.adapterService.resolveExperimentGates.mockResolvedValue({
				...(await fields.adapterService.resolveExperimentGates()),
				nodeVersionChangesEnabled: true,
			});

			await factory.create(params, createRuntime());

			expect(fields.adapterService.createContext).toHaveBeenCalledWith(
				user,
				expect.objectContaining({ nodeVersionChangesEnabled: true }),
			);
		});

		it('passes on whether the chat shows the node version change list', async () => {
			const { factory, fields } = createSetupFactory();

			await factory.create({ ...params, nodeVersionChangesShownInChat: true }, createRuntime());

			expect(fields.adapterService.createContext).toHaveBeenCalledWith(
				user,
				expect.objectContaining({ nodeVersionChangesShownInChat: true }),
			);
		});

		it('keeps the MCP settings of a user who picked Manual', async () => {
			const { factory, fields } = createSetupFactory();
			fields.approvalModeService.resolveMode.mockReturnValue('manual');

			const { context } = await factory.create(params, createRuntime());

			expect(fields.approvalModeService.resolveMode).toHaveBeenCalledWith(user);
			expect(context.approvalMode).toBe('manual');
			expect(context.enforceAdminMcpPermissions).toBe(false);
			expect(fields.approvalReviewerFactory.create).not.toHaveBeenCalled();
		});

		it('creates the Auto mode reviewer for a user in Auto mode', async () => {
			const { factory, fields } = createSetupFactory();
			fields.approvalModeService.resolveMode.mockReturnValue('auto');
			const runtime = createRuntime({ recordModelUsage: vi.fn(), recordAutoApproval: vi.fn() });

			const { context, orchestrationContext } = await factory.create(params, runtime);

			expect(context.approvalMode).toBe('auto');
			expect(context.enforceAdminMcpPermissions).toBe(true);
			expect(context.approvalReviewer).toBe(
				fields.approvalReviewerFactory.create.mock.results[0].value,
			);
			const [reviewerParams] = fields.approvalReviewerFactory.create.mock.calls[0] as unknown as [
				{ resolveJudgeModel: () => Promise<unknown>; getTracing: () => unknown } & Record<
					string,
					unknown
				>,
			];
			expect(reviewerParams).toMatchObject({
				user,
				threadId: 'thread-1',
				runId: 'run-1',
				resourceId: 'user-1',
				memory: runtime.memory,
				eventBus: runtime.eventBus,
				recordModelUsage: runtime.recordModelUsage,
				recordAutoApproval: runtime.recordAutoApproval,
			});
			// The judge model resolves on the first review, not at turn setup.
			expect(fields.modelService.resolveApprovalJudgeModelConfig).not.toHaveBeenCalled();
			await expect(reviewerParams.resolveJudgeModel()).resolves.toBe('anthropic/claude-haiku');
			expect(fields.modelService.resolveApprovalJudgeModelConfig).toHaveBeenCalledWith(
				user,
				'anthropic/claude-sonnet',
				expect.anything(),
			);
			// The judge reads the run's trace at review time, also one attached after setup.
			const tracing = mock<InstanceAiTraceContext>();
			orchestrationContext.tracing = tracing;
			expect(reviewerParams.getTracing()).toBe(tracing);
		});

		it('creates the Auto mode reviewer in a thread that builds an agent', async () => {
			const { factory, fields } = createSetupFactory();
			fields.approvalModeService.resolveMode.mockReturnValue('auto');
			const runtime = createRuntime({
				memory: mock<AssistantTurnRuntime['memory']>({
					getThread: vi.fn(
						async () =>
							({
								resourceId: 'user-1',
								metadata: {
									instanceAiAgentBuilderTarget: { agentId: 'agent-1', projectId: 'project-1' },
								},
							}) as never,
					),
				}),
			});

			const { context } = await factory.create(params, runtime);

			expect(context.approvalMode).toBe('auto');
			expect(context.approvalReviewer).toBeDefined();
		});

		it('refuses a thread that another user owns', async () => {
			const { factory, fields } = createSetupFactory();
			const runtime = createRuntime({
				memory: mock<AssistantTurnRuntime['memory']>({
					getThread: vi.fn(async () => ({ resourceId: 'user-2' }) as never),
				}),
			});

			await expect(factory.create(params, runtime)).rejects.toThrow(
				'Not authorized for this thread',
			);
			expect(
				(fields.adapterService as { createContext: unknown }).createContext,
			).not.toHaveBeenCalled();
		});
	});

	describe('createProxyRunConfig', () => {
		function createProxyFactory(isModelTrainingAllowed: () => Promise<boolean>) {
			return createFactory({
				aiService: {
					isProxyEnabled: vi.fn(() => true),
					getClient: vi.fn(async () => ({ getApiProxyBaseUrl: () => 'https://proxy.test' })),
				},
				aiUsageService: { isModelTrainingAllowed: vi.fn(isModelTrainingAllowed) },
			});
		}

		it('tags traces when the instance opted out of model training', async () => {
			const { tracingProxyConfig, searchProxyConfig } = await createProxyFactory(
				async () => false,
			).createProxyRunConfig(user);

			expect(tracingProxyConfig?.traceTags).toEqual(['model-training-opt-out']);
			expect(searchProxyConfig?.traceTags).toBeUndefined();
		});

		it('does not tag traces when the instance allows model training', async () => {
			const { tracingProxyConfig } = await createProxyFactory(
				async () => true,
			).createProxyRunConfig(user);

			expect(tracingProxyConfig?.apiUrl).toBe('https://proxy.test/langsmith');
			expect(tracingProxyConfig?.traceTags).toBeUndefined();
		});

		it('tags traces when the model training setting cannot be read', async () => {
			const { tracingProxyConfig } = await createProxyFactory(async () => {
				throw new Error('db down');
			}).createProxyRunConfig(user);

			expect(tracingProxyConfig?.traceTags).toEqual(['model-training-opt-out']);
		});
	});

	describe('areMcpConnectionsAvailable', () => {
		it.each([
			{ moduleActive: true, accessEnabled: true, expected: true },
			{ moduleActive: false, accessEnabled: true, expected: false },
			{ moduleActive: true, accessEnabled: false, expected: false },
		])(
			'returns $expected when moduleActive=$moduleActive and accessEnabled=$accessEnabled',
			({ moduleActive, accessEnabled, expected }) => {
				const factory = createFactory({
					settingsService: { isMcpAccessEnabled: vi.fn(() => accessEnabled) },
				});
				vi.spyOn(Container, 'get').mockImplementation((token: unknown) => {
					if (token === ModuleRegistry) return { isActive: () => moduleActive };
					throw new Error(`Unexpected Container.get call in test: ${String(token)}`);
				});

				expect(factory.areMcpConnectionsAvailable()).toBe(expected);
			},
		);
	});

	describe('assertAssistantCreditsAvailable', () => {
		function createCreditFactory(getCredits: () => Promise<InstanceAiCredits>) {
			const modelService = { getCredits: vi.fn(getCredits) };
			const factory = createFactory({ modelService, logger: { debug: vi.fn() } });
			return { factory, modelService };
		}

		it('fails the run with quota_exhausted before a model call when the balance is used up', async () => {
			const { factory, modelService } = createCreditFactory(async () => ({
				creditsQuota: 800,
				creditsClaimed: 800,
			}));

			const rejected = await factory.assertAssistantCreditsAvailable(user).then(
				() => undefined,
				(error: unknown) => error,
			);

			expect(rejected).toBeInstanceOf(QuotaExhaustedStreamError);
			expect(isQuotaExhaustedError(rejected)).toBe(true);
			expect(modelService.getCredits).toHaveBeenCalledTimes(1);
		});

		it('allows a run that still has credits', async () => {
			const { factory } = createCreditFactory(async () => ({
				creditsQuota: 800,
				creditsClaimed: 10,
			}));

			await expect(factory.assertAssistantCreditsAvailable(user)).resolves.toBeUndefined();
		});

		it('allows the unlimited-credits sentinel', async () => {
			const { factory } = createCreditFactory(async () => ({
				creditsQuota: -1,
				creditsClaimed: 0,
			}));

			await expect(factory.assertAssistantCreditsAvailable(user)).resolves.toBeUndefined();
		});

		it('allows the run when the balance cannot be read', async () => {
			const { factory } = createCreditFactory(async () => {
				throw new Error('service unavailable');
			});

			await expect(factory.assertAssistantCreditsAvailable(user)).resolves.toBeUndefined();
		});
	});

	describe('resolveSubAgentModel', () => {
		it('stops before it resolves a model when the balance is used up', async () => {
			const modelService = {
				getCredits: vi.fn(async () => ({ creditsQuota: 800, creditsClaimed: 800 })),
				resolveAgentModelConfig: vi.fn(),
			};
			const factory = createFactory({ modelService, logger: { debug: vi.fn() } });

			await expect(factory.resolveSubAgentModel(user, 'thread-1')).rejects.toBeInstanceOf(
				QuotaExhaustedStreamError,
			);
			expect(modelService.resolveAgentModelConfig).not.toHaveBeenCalled();
		});

		it('gives the main model, labeled with the thread, while credits are left', async () => {
			const modelService = {
				getCredits: vi.fn(async () => ({ creditsQuota: 800, creditsClaimed: 10 })),
				resolveAgentModelConfig: vi.fn(async () => 'anthropic/claude-sonnet'),
			};
			const factory = createFactory({ modelService, logger: { debug: vi.fn() } });

			await expect(factory.resolveSubAgentModel(user, 'thread-1')).resolves.toBe(
				'anthropic/claude-sonnet',
			);
			expect(modelService.resolveAgentModelConfig).toHaveBeenCalledWith(user, {
				threadId: 'thread-1',
			});
		});
	});

	describe('OAuth callback URL', () => {
		// Regression: the OAuth callback URL exposed to browser-assisted credential
		// setup must come from urlService.getInstanceBaseUrl() (which honors WEBHOOK_URL
		// on cloud), not from globalConfig.editorBaseUrl with a localhost fallback.
		it('builds the callback URL from urlService.getInstanceBaseUrl()', () => {
			const factory = new AssistantTurnEnvironmentFactory(
				mock<Logger>({ scoped: vi.fn() }),
				mock<GlobalConfig>({
					instanceAi: {},
					ai: {},
					generic: { timezone: 'UTC' },
					endpoints: { rest: 'rest' },
					editorBaseUrl: '',
				}),
				mock<UrlService>({ getInstanceBaseUrl: vi.fn(() => 'https://acme.example.com') }),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
			);

			expect(Reflect.get(factory, 'oauth2CallbackUrl')).toBe(
				'https://acme.example.com/rest/oauth2-credential/callback',
			);
		});
	});
});
