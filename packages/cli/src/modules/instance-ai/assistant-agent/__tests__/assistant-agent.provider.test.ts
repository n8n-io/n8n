import { ModelStreamStallError, type Workspace } from '@n8n/agents';
import {
	ASSISTANT_TRACE_EVENT,
	ASSISTANT_WORKFLOWS_ARCHIVED_EVENT,
	type InstanceAiEvent,
	type InstanceAiPermissions,
} from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { GlobalConfig } from '@n8n/config';
import type { Project, ProjectRepository, User, UserRepository } from '@n8n/db';
import { hasGlobalScope } from '@n8n/permissions';
import { UnexpectedError, UserError } from '@n8n/errors';

import { userHasScopes } from '@/permissions.ee/check-access';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import type { ModelConfig } from '@n8n/instance-ai';
import type { ErrorReporter } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import type {
	SystemAgentDelegatedRunUsageReport,
	SystemAgentDelegatedSideCallUsageReport,
	SystemAgentEndedBackgroundJob,
	SystemAgentResumeTurn,
	SystemAgentSandboxFiles,
	SystemAgentStartTurn,
	SystemAgentThread,
	SystemAgentThreadScope,
} from '@/modules/agents/system-agents/system-agent.types';
import type { SystemAgentTurnEventsService } from '@/modules/agents/system-agents/system-agent-turn-events.service';
import type { EventService, PostHogClient, TelemetryProxy } from '@n8n/backend-services';

import type { InstanceAiCreditService } from '../../instance-ai-credit.service';
import { InstanceAiErrorReporterService } from '../../instance-ai-error-reporter.service';
import { buildThreadArtifactsBlock, buildThreadContextBlock } from '../../internal-messages';
import type { InstanceAiSettingsService } from '../../instance-ai-settings.service';
import type {
	InstanceAiAdapterService,
	InstanceAiFeatureFlags,
} from '../../instance-ai.adapter.service';
import type { AssistantAgentFactory } from '../../turn-setup/assistant-agent.factory';
import type {
	AssistantTurnEnvironment,
	AssistantTurnEnvironmentFactory,
} from '../../turn-setup/assistant-turn-environment.factory';
import type {
	AssistantTurnInput,
	AssistantTurnInputBuilder,
} from '../../turn-setup/assistant-turn-input.builder';
import type { CloudBrowserRunOptions } from '../../browser/instance-ai-cloud-browser-task.service';
import type { AssistantTurnRuntime } from '../../turn-setup/assistant-turn-runtime';
import { QuotaExhaustedStreamError } from '../../turn-setup/assistant-credits';
import { AssistantTurnOverrides } from '../../turn-setup/assistant-turn-overrides';
import { QUOTA_EXHAUSTED_USER_MESSAGE } from '../../user-facing-errors';
import { AssistantAgentProvider, FILES_ONLY_MESSAGE } from '../assistant-agent.provider';
import type { AssistantCloudBrowserTelemetryService } from '../assistant-cloud-browser-telemetry.service';
import type { AssistantRunDebugService } from '../assistant-run-debug.service';
import type { AssistantThreadTabsService } from '../assistant-thread-tabs.service';
import type { AssistantUsageService } from '../../assistant-usage/assistant-usage.service';
import type { AssistantTurnTrace, AssistantTurnTracer } from '../assistant-turn-trace';
import type { AssistantClientRequest } from '../assistant-turn-options';
import type {
	AssistantSandboxLease,
	AssistantSandboxWorkspaceSource,
} from '../assistant-workspace-source';
import { createMemory, outcome, routedAt, saveBuild } from './workflow-loop-memory';

vi.mock('@n8n/permissions', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/permissions')>()),
	hasGlobalScope: vi.fn(),
}));

vi.mock('@/permissions.ee/check-access', () => ({ userHasScopes: vi.fn() }));

const user = { id: 'user-1' } as User;
const thread = { id: 'thread-1', projectId: 'project-1' } as SystemAgentStartTurn['thread'];

function setup() {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const workspace = mock<AssistantSandboxWorkspaceSource>();
	const settingsService = mock<InstanceAiSettingsService>();
	settingsService.isAgentEnabled.mockReturnValue(true);
	settingsService.getSandboxStatus.mockReturnValue({
		provider: 'n8n-sandbox',
	} as ReturnType<InstanceAiSettingsService['getSandboxStatus']>);
	const adapterService = mock<InstanceAiAdapterService>();
	adapterService.resolveExperimentGates.mockResolvedValue(
		{} as Awaited<ReturnType<InstanceAiAdapterService['resolveExperimentGates']>>,
	);
	const creditService = mock<InstanceAiCreditService>();
	const archiveIfAiTemporary = vi.fn(async () => true);
	const environment = {
		context: { workflowService: { archiveIfAiTemporary } },
		orchestrationContext: {},
		modelId: 'anthropic/claude-sonnet',
		skillScope: { profile: {} },
	} as unknown as AssistantTurnEnvironment;
	const turnEnvironment = mock<AssistantTurnEnvironmentFactory>();
	turnEnvironment.create.mockResolvedValue(environment);
	turnEnvironment.createProxyRunConfig.mockResolvedValue({});
	const turnInput = mock<AssistantTurnInputBuilder>();
	const input = {
		fullMessage: 'Build a digest',
		nonStructuredAttachments: [],
		turnHadFileAttachments: false,
	} as unknown as AssistantTurnInput;
	turnInput.buildInput.mockResolvedValue(input);
	turnInput.onInputAccepted.mockResolvedValue(undefined);
	const agent = {
		name: 'assistant',
		snapshot: {
			model: { provider: 'anthropic', name: 'claude-sonnet' },
		},
	};
	const agentFactory = mock<AssistantAgentFactory>();
	agentFactory.createAgent.mockResolvedValue(
		agent as unknown as Awaited<ReturnType<AssistantAgentFactory['createAgent']>>,
	);
	const tracer = mock<AssistantTurnTracer>();
	tracer.startForTurn.mockResolvedValue(undefined);
	const threadTabs = mock<AssistantThreadTabsService>();
	// The real reporter, so that the tests see its filters. Sentry is the mock.
	const sentry = mock<ErrorReporter>();
	const errorReporter = new InstanceAiErrorReporterService(logger, sentry);
	const userRepository = mock<UserRepository>();
	userRepository.findByIdWithRole.mockResolvedValue(user);
	adapterService.createContext.mockReturnValue(
		environment.context as ReturnType<InstanceAiAdapterService['createContext']>,
	);
	// The real default, so that the tests see "no override" unless a test sets one.
	const turnOverrides = new AssistantTurnOverrides();
	const telemetry = mock<TelemetryProxy>();
	const runDebug = mock<AssistantRunDebugService>();
	runDebug.stepHooksForTurn.mockReturnValue(undefined);
	const turnEvents = mock<SystemAgentTurnEventsService>();
	turnEvents.readRecentHostEvents.mockResolvedValue([]);
	const usageService = mock<AssistantUsageService>();
	const globalConfig = mock<GlobalConfig>({ ai: {}, agents: { tracingRecordAssistant: false } });
	const eventService = mock<EventService>();
	const postHogClient = mock<PostHogClient>();
	const cloudBrowserTelemetry = mock<AssistantCloudBrowserTelemetryService>();
	const projectRepository = mock<ProjectRepository>();
	projectRepository.findOneBy.mockResolvedValue(
		mock<Project>({ id: 'project-1', type: 'team', name: 'Marketing' }),
	);
	const provider = new AssistantAgentProvider(
		logger,
		globalConfig,
		workspace,
		settingsService,
		adapterService,
		creditService,
		turnEnvironment,
		turnInput,
		agentFactory,
		tracer,
		threadTabs,
		errorReporter,
		userRepository,
		turnOverrides,
		telemetry,
		runDebug,
		turnEvents,
		usageService,
		eventService,
		postHogClient,
		cloudBrowserTelemetry,
		projectRepository,
	);
	return {
		cloudBrowserTelemetry,
		projectRepository,
		postHogClient,
		globalConfig,
		eventService,
		turnEvents,
		userRepository,
		provider,
		telemetry,
		usageService,
		turnOverrides,
		runDebug,
		sentry,
		errorReporter,
		adapterService,
		logger,
		tracer,
		threadTabs,
		workspace,
		settingsService,
		creditService,
		turnEnvironment,
		turnInput,
		agentFactory,
		environment,
		input,
		agent,
		archiveIfAiTemporary,
	};
}

/** The sandbox files that a turn has when the sandbox files flag is on. */
function turnSandboxFiles(
	overrides: Partial<SystemAgentSandboxFiles> = {},
): SystemAgentSandboxFiles {
	return {
		maxImportBytes: 200 * 1024 * 1024,
		importFiles: vi.fn(),
		storeOutput: vi.fn(),
		listFiles: vi.fn(async () => []),
		...overrides,
	};
}

function startTurn(
	overrides: Partial<SystemAgentStartTurn<AssistantSandboxLease>> = {},
): SystemAgentStartTurn<AssistantSandboxLease> {
	return {
		type: 'start',
		user,
		thread,
		resourceId: 'system-chat:user-1',
		abortSignal: new AbortController().signal,
		cloudBrowserSupported: true,
		emitHostEvent: vi.fn(),
		emitTransientHostEvent: vi.fn(),
		memory: mock<SystemAgentStartTurn['memory']>(),
		checkpointStore: mock<SystemAgentStartTurn['checkpointStore']>(),
		sessionGrants: mock<SystemAgentStartTurn['sessionGrants']>(),
		readAttachment: vi.fn(async () => undefined),
		readFile: vi.fn(async () => undefined),
		readFileBinary: vi.fn(async () => undefined),
		storeWorkflowFile: vi.fn(async () => undefined),
		startBackgroundJob: vi.fn(),
		listRunningBackgroundJobs: vi.fn(async () => []),
		cancelBackgroundJob: vi.fn(),
		executionId: 'exec-1',
		message: 'Build a digest',
		attachments: [],
		options: {
			runId: 'run-1',
			messageGroupId: 'mg-1',
			request: {
				pushRef: 'push-1',
				timeZone: 'Europe/Helsinki',
				attachments: [...turnContextAttachments],
			},
		},
		...overrides,
	};
}

/** The resource attachments of the start turn. All of them reach the agent. */
const turnContextAttachments = [
	{ type: 'workflow' as const, id: 'wf-1', name: 'Digest' },
	{
		type: 'nodes' as const,
		workflowId: 'wf-1',
		sets: [{ nodes: [{ id: 'node-1', name: 'Slack' }] }],
	},
];

describe('AssistantAgentProvider', () => {
	describe('authorizeUser', () => {
		it('requires the Assistant message scope and an enabled Assistant', async () => {
			const { provider, settingsService } = setup();
			vi.mocked(hasGlobalScope).mockReturnValue(true);

			await expect(provider.authorizeUser(user)).resolves.toBe(true);
			expect(hasGlobalScope).toHaveBeenCalledWith(user, 'instanceAi:message');

			settingsService.isAgentEnabled.mockReturnValue(false);
			await expect(provider.authorizeUser(user)).resolves.toBe(false);
		});

		it('refuses a user without the Assistant message scope', async () => {
			const { provider } = setup();
			vi.mocked(hasGlobalScope).mockReturnValue(false);

			await expect(provider.authorizeUser(user)).resolves.toBe(false);
		});
	});

	it('stores the client context with new run ids as turn options', async () => {
		const { provider } = setup();

		const options = await provider.chatTurnOptions(user, thread, {
			timeZone: 'UTC',
			// The turn overrides supply these settings, so the client cannot set them.
			promptVersion: 'default@1',
			observerThresholdTokens: 5_000,
		});

		expect(options).toEqual({
			runId: expect.stringMatching(/^run_/),
			messageGroupId: expect.stringMatching(/^mg_/),
			request: { timeZone: 'UTC' },
		});
	});

	it('registers its browser sub-agent as an instance agent with its own instructions', () => {
		const { provider } = setup();

		expect(provider.subAgents).toEqual([
			{
				id: 'assistant-browser',
				name: 'Assistant browser',
				config: expect.objectContaining({ model: '', instructions: expect.any(String) }),
			},
		]);
	});

	describe('isCloudBrowserEnabled', () => {
		it.each([
			[
				'the browser sub-agent with the setting and the flag on',
				'assistant-browser',
				true,
				true,
				true,
			],
			['the browser sub-agent with the setting off', 'assistant-browser', false, true, false],
			['the browser sub-agent with the flag off', 'assistant-browser', true, false, false],
			['the Assistant itself', 'assistant', true, true, false],
			['any other agent', 'other-agent', true, true, false],
		])('decides the browser tools for %s', async (_, agentId, adminSetting, flag, expected) => {
			const { provider, settingsService, postHogClient } = setup();
			settingsService.isCloudBrowserEnabled.mockReturnValue(adminSetting);
			postHogClient.getFeatureFlagForInstance.mockResolvedValue(flag);

			await expect(provider.isCloudBrowserEnabled(agentId)).resolves.toBe(expected);
		});
	});

	describe('canSaveCloudBrowserLogin', () => {
		it.each([
			['the browser sub-agent on a listed site', 'assistant-browser', 'github.com', true],
			[
				'the browser sub-agent on a site that is not listed',
				'assistant-browser',
				'gitlab.com',
				false,
			],
			['the Assistant itself on a listed site', 'assistant', 'github.com', false],
		])('decides saved logins for %s', (_, agentId, domain, expected) => {
			const { provider, settingsService } = setup();
			settingsService.getCloudBrowserSavedLoginPolicy.mockReturnValue({
				mode: 'only',
				sites: ['github.com'],
			});

			expect(provider.canSaveCloudBrowserLogin(agentId, domain)).toBe(expected);
		});

		it('reads the admin rules at each call, so a change applies to a running job', () => {
			const { provider, settingsService } = setup();
			settingsService.getCloudBrowserSavedLoginPolicy.mockReturnValueOnce({
				mode: 'all',
				sites: [],
			});
			settingsService.getCloudBrowserSavedLoginPolicy.mockReturnValueOnce({
				mode: 'off',
				sites: [],
			});

			expect(provider.canSaveCloudBrowserLogin('assistant-browser', 'github.com')).toBe(true);
			expect(provider.canSaveCloudBrowserLogin('assistant-browser', 'github.com')).toBe(false);
		});
	});

	describe('cloudBrowserSessionAttribution', () => {
		it('bills a session of the browser sub-agent to the Assistant thread, with the job as the task', () => {
			const { provider } = setup();

			expect(
				provider.cloudBrowserSessionAttribution({
					agentId: 'assistant-browser',
					threadId: 'child-thread-1',
					parentThreadId: 'thread-1',
					backgroundJobId: 'job-1',
				}),
			).toEqual({ instanceAiThreadId: 'thread-1', instanceAiTaskId: 'job-1' });
		});

		it('leaves the session of any other agent to the default', () => {
			const { provider } = setup();

			expect(
				provider.cloudBrowserSessionAttribution({
					agentId: 'assistant',
					threadId: 'thread-1',
					parentThreadId: 'thread-0',
				}),
			).toBeUndefined();
		});

		it('fails a session of the browser sub-agent that has no Assistant thread', () => {
			const { provider } = setup();

			expect(() =>
				provider.cloudBrowserSessionAttribution({
					agentId: 'assistant-browser',
					threadId: 'child-thread-1',
					backgroundJobId: 'job-1',
				}),
			).toThrow(UnexpectedError);
		});

		it('fails a session of the browser sub-agent that has no background job', () => {
			const { provider } = setup();

			expect(() =>
				provider.cloudBrowserSessionAttribution({
					agentId: 'assistant-browser',
					threadId: 'child-thread-1',
					parentThreadId: 'thread-1',
				}),
			).toThrow(UnexpectedError);
		});
	});

	describe('cloud browser telemetry', () => {
		const scope = { userId: 'user-1', threadId: 'thread-1' };
		const endedJob = (subAgentId: string) =>
			({ id: 'job-1', subAgentId, status: 'completed' }) as SystemAgentEndedBackgroundJob;
		const job = { ...scope, agentId: 'assistant-browser', jobId: 'job-1' };
		const event = {
			type: 'sessionStarted' as const,
			sessionId: 'session-1',
			openedWithSavedLogin: false,
		};

		it('reports an ended browser job', () => {
			const { provider, cloudBrowserTelemetry } = setup();

			provider.onBackgroundJobEnded(scope, endedJob('assistant-browser'));
			provider.onBackgroundJobEnded(scope, endedJob('other-agent'));

			expect(cloudBrowserTelemetry.trackTaskEnded.mock.calls).toEqual([
				[scope, endedJob('assistant-browser')],
			]);
		});

		it('reports the session events of the browser agent only', () => {
			const { provider, cloudBrowserTelemetry } = setup();

			provider.onCloudBrowserSessionEvent(job, event);
			provider.onCloudBrowserSessionEvent({ ...job, agentId: 'other-agent' }, event);

			expect(cloudBrowserTelemetry.trackSessionEvent.mock.calls).toEqual([[job, event]]);
		});
	});

	describe('cloudBrowserCredentialPolicy', () => {
		it.each([
			{ createCredential: 'blocked' as const, policy: 'blocked' },
			{ createCredential: 'require_approval' as const, policy: 'require_approval' },
			{ createCredential: 'always_allow' as const, policy: 'require_approval' },
		])(
			'is $policy when "Create credentials" is $createCredential',
			({ createCredential, policy }) => {
				const { provider, settingsService } = setup();
				settingsService.getPermissions.mockReturnValue({
					createCredential,
				} as InstanceAiPermissions);

				expect(provider.cloudBrowserCredentialPolicy()).toBe(policy);
			},
		);
	});

	describe('onBackgroundJobCardAnswered', () => {
		const hostnameCard = {
			toolName: 'browser_start_session',
			suspendPayload: { type: 'approval', kind: 'host', hostname: 'github.com' },
		};

		it('records an answer to an approval card of a background job as an answer in the chat', () => {
			const { provider, eventService, usageService } = setup();

			provider.onBackgroundJobCardAnswered({
				user,
				thread,
				card: hostnameCard,
				resumeData: { approved: true, scope: 'session' },
			});

			expect(eventService.emit).toHaveBeenCalledWith('assistant-approval-decided', {
				user: expect.objectContaining({ id: 'user-1' }),
				threadId: 'thread-1',
				projectId: 'project-1',
				toolName: 'browser_start_session',
				approved: true,
				scope: 'session',
				decidedBy: 'user',
			});
			expect(usageService.recordAction).toHaveBeenCalledWith(
				{ userId: 'user-1', threadId: 'thread-1', projectId: 'project-1' },
				{ type: 'card-answered', data: { toolName: 'browser_start_session', approved: true } },
			);
		});

		it('records nothing for an answer that approves nothing, such as giving the browser back', () => {
			const { provider, eventService, usageService } = setup();

			provider.onBackgroundJobCardAnswered({
				user,
				thread,
				card: {
					toolName: 'browser_request_user_action',
					suspendPayload: { type: 'userAction', reason: 'Sign in' },
				},
				resumeData: { returned: true },
			});

			expect(eventService.emit).not.toHaveBeenCalledWith(
				'assistant-approval-decided',
				expect.anything(),
			);
			expect(usageService.recordAction).not.toHaveBeenCalled();
		});
	});

	describe('cloud browser logins of a job', () => {
		const browserJob = (id: string, childThreadId: string) =>
			({
				id,
				title: 'Sign in to GitHub',
				status: 'completed',
				subAgentId: 'assistant-browser',
				childThreadId,
				result: 'succeeded: signed in',
				error: null,
				files: null,
				skippedFiles: null,
				createdAt: new Date('2026-12-09T10:00:00Z'),
				settledAt: new Date('2026-12-09T10:01:00Z'),
			}) as SystemAgentEndedBackgroundJob;
		const format = (provider: AssistantAgentProvider, jobs: SystemAgentEndedBackgroundJob[]) =>
			provider.formatBackgroundJobsMessage({ user, thread: thread as SystemAgentThread, jobs });

		it('reports the logins of the browser job once, with the result of that job', () => {
			const { provider } = setup();
			provider.onCloudBrowserLoginsSettled('assistant-browser', 'job-thread-1', [
				{ domain: 'github.com', status: 'saved' },
			]);

			const message = format(provider, [
				browserJob('job-1', 'job-thread-1'),
				browserJob('job-2', 'job-thread-2'),
			]);

			expect(message).toContain(
				[
					'<task taskId="job-1" outcome="succeeded">',
					'Title: Sign in to GitHub',
					'<untrusted_data source="cloud-browser">',
					'succeeded: signed in',
					'</untrusted_data>',
					'Logins saved: github.com.',
					'</task>',
				].join('\n'),
			);
			expect(message.match(/Logins saved/g)).toHaveLength(1);
		});

		it('reports the logins again when a failed delivery formats the result again', () => {
			const { provider } = setup();
			provider.onCloudBrowserLoginsSettled('assistant-browser', 'job-thread-1', [
				{ domain: 'github.com', status: 'saved' },
			]);
			format(provider, [browserJob('job-1', 'job-thread-1')]);

			expect(format(provider, [browserJob('job-1', 'job-thread-1')])).toContain(
				'Logins saved: github.com.',
			);
		});

		it('forgets the logins of a job when its results are consumed', () => {
			const { provider } = setup();
			provider.onCloudBrowserLoginsSettled('assistant-browser', 'job-thread-1', [
				{ domain: 'github.com', status: 'saved' },
			]);
			provider.onCloudBrowserLoginsSettled('assistant-browser', 'job-thread-2', [
				{ domain: 'gitlab.com', status: 'saved' },
			]);

			provider.onBackgroundJobsConsumed({ jobs: [browserJob('job-1', 'job-thread-1')] });

			expect(format(provider, [browserJob('job-1', 'job-thread-1')])).not.toContain('Logins saved');
			expect(format(provider, [browserJob('job-2', 'job-thread-2')])).toContain(
				'Logins saved: gitlab.com.',
			);
		});

		it('ignores the logins of a thread of another agent', () => {
			const { provider } = setup();
			provider.onCloudBrowserLoginsSettled('other-agent', 'job-thread-1', [
				{ domain: 'github.com', status: 'saved' },
			]);

			expect(format(provider, [browserJob('job-1', 'job-thread-1')])).not.toContain('Logins saved');
		});
	});

	describe('resolveSubAgentModel', () => {
		it("gives a sub-agent the main model of the thread's owner", async () => {
			const { provider, turnEnvironment } = setup();
			turnEnvironment.resolveSubAgentModel.mockResolvedValue('anthropic/claude-sonnet');

			await expect(provider.resolveSubAgentModel({ user, threadId: 'thread-1' })).resolves.toEqual({
				model: 'anthropic/claude-sonnet',
				modelId: 'anthropic/claude-sonnet',
			});
			expect(turnEnvironment.resolveSubAgentModel).toHaveBeenCalledWith(user, 'thread-1');
		});

		it('fails a sub-agent run when the model has no id', async () => {
			const { provider, turnEnvironment } = setup();
			turnEnvironment.resolveSubAgentModel.mockResolvedValue({} as ModelConfig);

			await expect(
				provider.resolveSubAgentModel({ user, threadId: 'thread-1' }),
			).rejects.toBeInstanceOf(UnexpectedError);
		});
	});

	describe('delegated run usage', () => {
		const ownedThread = {
			id: 'thread-1',
			projectId: 'project-1',
			ownerId: 'user-1',
		} as SystemAgentThread;
		const usage = { promptTokens: 100, completionTokens: 20, totalTokens: 120 };
		const runReport = {
			executionId: 'child-exec-1',
			threadId: 'child-thread-1',
			backgroundJobId: 'job-1',
			parentExecutionId: 'exec-1',
			status: 'completed',
			model: 'anthropic/claude-sonnet',
			usage,
		} as SystemAgentDelegatedRunUsageReport;
		const sideCallReport = {
			executionId: 'child-exec-1',
			threadId: 'child-thread-1',
			backgroundJobId: 'job-1',
			parentExecutionId: 'exec-1',
			task: 'title',
			reportId: 'report-1',
			model: 'anthropic/claude-haiku',
			usage,
		} as SystemAgentDelegatedSideCallUsageReport;

		it('records the tokens of a run and claims them once on the Assistant thread', async () => {
			const { provider, userRepository, usageService, creditService } = setup();
			userRepository.findByIdWithRole.mockResolvedValue(user);

			await provider.onDelegatedRunUsage(runReport, { thread: ownedThread });

			const items = [
				{
					type: 'llmTokens',
					model: 'anthropic/claude-sonnet',
					uncachedInput: 100,
					cacheRead: 0,
					cacheWrite: 0,
					output: 20,
					maxPromptTokens: 100,
				},
			];
			expect(userRepository.findByIdWithRole).toHaveBeenCalledWith('user-1');
			expect(usageService.recordTokens).toHaveBeenCalledWith(
				{ userId: 'user-1', threadId: 'thread-1', projectId: 'project-1' },
				items,
			);
			expect(creditService.claimRunUsage).toHaveBeenCalledExactlyOnceWith(
				user,
				'thread-1',
				'child-exec-1',
				items,
				'completed',
				'chat',
				'job-1',
			);
		});

		it('claims a side call of a run with a key that is stable for the call', async () => {
			const { provider, userRepository, usageService, creditService } = setup();
			userRepository.findByIdWithRole.mockResolvedValue(user);

			await provider.onDelegatedSideCallUsage(sideCallReport, { thread: ownedThread });

			expect(usageService.recordTokens).toHaveBeenCalledWith(
				{ userId: 'user-1', threadId: 'thread-1', projectId: 'project-1' },
				[
					{
						type: 'llmTokens',
						model: 'anthropic/claude-haiku',
						uncachedInput: 100,
						cacheRead: 0,
						cacheWrite: 0,
						output: 20,
						maxPromptTokens: 100,
					},
				],
			);
			expect(creditService.claimSideCallUsage).toHaveBeenCalledExactlyOnceWith(
				user,
				'thread-1',
				'child-exec-1:title:report-1',
				sideCallReport,
				'chat',
				'job-1',
			);
		});

		it.each([
			['has no owner', { ...ownedThread, ownerId: null }],
			['has an owner that no longer exists', ownedThread],
		])('bills nothing when the thread %s', async (_, thread) => {
			const { provider, userRepository, usageService, creditService } = setup();
			userRepository.findByIdWithRole.mockResolvedValue(null);

			await provider.onDelegatedRunUsage(runReport, { thread });
			await provider.onDelegatedSideCallUsage(sideCallReport, { thread });

			expect(usageService.recordTokens).not.toHaveBeenCalled();
			expect(creditService.claimRunUsage).not.toHaveBeenCalled();
			expect(creditService.claimSideCallUsage).not.toHaveBeenCalled();
		});
	});

	describe('recordsTraceContent', () => {
		it('follows the Assistant record setting of agent tracing', () => {
			const { provider, globalConfig } = setup();
			expect(provider.recordsTraceContent()).toBe(false);

			globalConfig.agents.tracingRecordAssistant = true;

			expect(provider.recordsTraceContent()).toBe(true);
		});
	});

	describe('usesSandboxFiles', () => {
		it('follows the Assistant sandbox files flag, not the flag of project agents', async () => {
			const { provider, postHogClient } = setup();
			postHogClient.getFeatureFlagForInstance.mockImplementation(
				async (flag) => flag === '137_agent_sandbox_files',
			);
			await expect(provider.usesSandboxFiles()).resolves.toBe(false);

			postHogClient.getFeatureFlagForInstance.mockImplementation(
				async (flag) => flag === '170_assistant_sandbox_files',
			);
			await expect(provider.usesSandboxFiles()).resolves.toBe(true);
		});
	});

	describe('readMessageReferences', () => {
		it('reads the resources that the stored model input of a user turn attached', () => {
			const { provider } = setup();
			const attachments = [
				{ type: 'workflow' as const, id: 'wf-1', name: 'Uptime monitor' },
				{ type: 'agent' as const, id: 'agent-1', name: 'Support agent', projectId: 'project-1' },
			];
			const threadContext = buildThreadContextBlock([
				buildThreadArtifactsBlock(undefined, attachments),
			]);

			expect(
				provider.readMessageReferences({
					role: 'user',
					content: [{ type: 'text', text: `${threadContext}\n\nCompare them` }],
				}),
			).toEqual(attachments);
		});

		it('reads nothing from a message without attached resources', () => {
			const { provider } = setup();

			expect(
				provider.readMessageReferences({
					role: 'user',
					content: [{ type: 'text', text: 'Compare them' }],
				}),
			).toEqual([]);
		});
	});

	it('turns a card confirmation into the resume data of the tool', () => {
		const { provider } = setup();

		expect(provider.normalizeResumeData({ kind: 'approval', approved: true })).toEqual({
			approved: true,
		});
		expect(provider.normalizeResumeData({ other: 'shape' })).toEqual({ other: 'shape' });
	});

	it('tracks a user stop on the Agents runtime', () => {
		const { provider, telemetry } = setup();

		provider.onUserStoppedTurn({ agentId: 'assistant', threadId: 'thread-1', userId: 'user-1' });

		expect(telemetry.track).toHaveBeenCalledWith(TELEMETRY_EVENT.INSTANCE_AI.USER_STOPPED_RUN, {
			user_id: 'user-1',
			thread_id: 'thread-1',
			runtime: 'agents',
		});
	});

	it('sends the run end when a stop cancels a run that waits on a card', () => {
		const { provider, telemetry } = setup();

		void provider.onUserStoppedTurn({
			agentId: 'assistant',
			threadId: 'thread-1',
			userId: 'user-1',
			suspendedHostMetadata: { assistantTurn: { runId: 'run-1', messageGroupId: 'mg-1' } },
		});

		expect(telemetry.track).toHaveBeenLastCalledWith('instance_ai_run_finished', {
			thread_id: 'thread-1',
			run_id: 'run-1',
			runtime: 'agents',
			user_id: 'user-1',
			status: 'cancelled',
		});
	});

	describe('thread audit events', () => {
		const threadScope = (): SystemAgentThreadScope => ({
			user,
			thread: mock<SystemAgentThreadScope['thread']>({ id: 'thread-1', projectId: 'project-1' }),
		});

		it('emits an audit event when the user creates a thread', () => {
			const { provider, eventService } = setup();

			provider.onThreadCreated(threadScope());

			expect(eventService.emit).toHaveBeenCalledWith('assistant-thread-created', {
				user: expect.objectContaining({ id: 'user-1' }),
				threadId: 'thread-1',
				projectId: 'project-1',
			});
		});

		it('emits an audit event when the user deletes a thread', () => {
			const { provider, eventService } = setup();

			provider.onThreadDeleted(threadScope());

			expect(eventService.emit).toHaveBeenCalledWith('assistant-thread-deleted', {
				user: expect.objectContaining({ id: 'user-1' }),
				threadId: 'thread-1',
				projectId: 'project-1',
			});
		});
	});

	describe('onBeforeThreadDeletion', () => {
		function deletionScope(workflowIds?: string[]) {
			const memory = mock<SystemAgentStartTurn['memory']>({
				getThread: vi.fn(async () => ({
					id: 'thread-1',
					resourceId: 'system-chat:user-1',
					metadata: workflowIds ? { assistantTemporaryWorkflowIds: workflowIds } : {},
				})) as never,
			});
			return {
				agentId: 'assistant',
				threadId: 'thread-1',
				projectId: 'project-1',
				userId: 'user-1',
				memory,
			};
		}

		it('has no cleanup when the thread marks no temporary workflows', async () => {
			const { provider, adapterService } = setup();

			await expect(provider.onBeforeThreadDeletion(deletionScope())).resolves.toBeUndefined();
			expect(adapterService.createContext).not.toHaveBeenCalled();
		});

		it('archives the marked workflows only after the deletion', async () => {
			const { provider, adapterService, archiveIfAiTemporary, userRepository } = setup();
			const scope = deletionScope(['wf-1', 'wf-2']);

			const afterDeletion = await provider.onBeforeThreadDeletion(scope);
			expect(archiveIfAiTemporary).not.toHaveBeenCalled();

			await afterDeletion?.();

			expect(userRepository.findByIdWithRole).toHaveBeenCalledWith('user-1');
			expect(adapterService.createContext).toHaveBeenCalledWith(
				user,
				expect.objectContaining({ threadId: 'thread-1' }),
			);
			expect(archiveIfAiTemporary).toHaveBeenCalledWith('wf-1');
			expect(archiveIfAiTemporary).toHaveBeenCalledWith('wf-2');
		});

		it('gives the archive the markers it read before the deletion', async () => {
			const { provider, adapterService, archiveIfAiTemporary } = setup();
			archiveIfAiTemporary.mockResolvedValueOnce(false);
			const scope = deletionScope(['wf-1', 'wf-2']);

			const afterDeletion = await provider.onBeforeThreadDeletion(scope);
			await afterDeletion?.();

			const [, options] = adapterService.createContext.mock.calls[0];
			const markers = options?.temporaryWorkflowMarkers;
			await expect(markers?.has('wf-2')).resolves.toBe(true);
			// The archive drops the marker of a workflow that it cannot archive.
			await expect(markers?.list()).resolves.toEqual(['wf-2']);
			// The thread is gone, so the archive does not write to its metadata.
			const { patchThread } = scope.memory as unknown as { patchThread: ReturnType<typeof vi.fn> };
			expect(patchThread).not.toHaveBeenCalled();
		});

		it('archives nothing when the user no longer exists', async () => {
			const { provider, archiveIfAiTemporary, userRepository } = setup();
			userRepository.findByIdWithRole.mockResolvedValue(null);

			const afterDeletion = await provider.onBeforeThreadDeletion(deletionScope(['wf-1']));
			await afterDeletion?.();

			expect(archiveIfAiTemporary).not.toHaveBeenCalled();
		});
	});

	describe('cloud browser task', () => {
		const task = { title: 'Compare plan prices', goal: 'Find the plan prices on example.com' };
		const startedJob = {
			status: 'started' as const,
			jobId: 'job-1',
			childThreadId: 'job-thread-1',
		};

		async function setupCloudBrowser(
			turn: SystemAgentStartTurn<AssistantSandboxLease>,
			{
				enabled = true,
				fetchUrl = 'require_approval',
				createCredential = 'require_approval',
			}: {
				enabled?: boolean;
				fetchUrl?: InstanceAiPermissions['fetchUrl'];
				createCredential?: InstanceAiPermissions['createCredential'];
			} = {},
		) {
			const {
				provider,
				turnEnvironment,
				settingsService,
				postHogClient,
				cloudBrowserTelemetry,
				projectRepository,
			} = setup();
			settingsService.isCloudBrowserEnabled.mockReturnValue(enabled);
			settingsService.getPermissions.mockReturnValue({
				fetchUrl,
				createCredential,
			} as InstanceAiPermissions);
			postHogClient.getFeatureFlagForInstance.mockResolvedValue(true);
			vi.mocked(userHasScopes).mockResolvedValue(true);
			await provider.prepareTurn(turn);
			const runtime: AssistantTurnRuntime = turnEnvironment.create.mock.calls[0][1];
			if (!runtime.cloudBrowser) throw new Error('The turn runtime has no cloud browser');
			return {
				provider,
				cloudBrowserTelemetry,
				projectRepository,
				cloudBrowser: runtime.cloudBrowser,
			};
		}

		async function cloudBrowserOf(
			turn: SystemAgentStartTurn<AssistantSandboxLease>,
			options?: Parameters<typeof setupCloudBrowser>[1],
		) {
			return (await setupCloudBrowser(turn, options)).cloudBrowser;
		}

		it.each([
			{ supported: true, enabled: true, available: true },
			{ supported: false, enabled: true, available: false },
			{ supported: true, enabled: false, available: false },
		])(
			'is available: $available (supported on the instance $supported, enabled $enabled)',
			async ({ available, ...availability }) => {
				const turn = startTurn({ cloudBrowserSupported: availability.supported });
				const cloudBrowser = await cloudBrowserOf(turn, availability);

				await expect(cloudBrowser.isAvailable()).resolves.toBe(available);
			},
		);

		it('starts the browser sub-agent as a background job of the turn, and reports the start', async () => {
			const turn = startTurn({
				startBackgroundJob: vi.fn(async () => startedJob),
			});
			const { cloudBrowser, cloudBrowserTelemetry } = await setupCloudBrowser(turn);

			await expect(
				cloudBrowser.startTask(
					{
						...task,
						userRequest: 'what do their plans cost?',
						context: 'The user means the team plan.',
						startUrl: 'https://example.com/pricing',
					},
					mock(),
				),
			).resolves.toEqual({ status: 'started', taskId: 'job-1' });
			expect(turn.startBackgroundJob).toHaveBeenCalledWith({
				subAgentId: 'assistant-browser',
				title: 'Compare plan prices',
				goal: 'Find the plan prices on example.com',
				context: [
					"The user's request, in their own words: what do their plans cost?",
					'Context from the conversation: The user means the team plan.',
					'Start URL: https://example.com/pricing',
				].join('\n'),
			});
			expect(cloudBrowserTelemetry.trackTaskStarted).toHaveBeenCalledWith(
				{ userId: 'user-1', threadId: 'thread-1' },
				'job-1',
			);
		});

		it('removes secrets from every field it passes to the job', async () => {
			const turn = startTurn({
				startBackgroundJob: vi.fn(async () => startedJob),
			});
			const cloudBrowser = await cloudBrowserOf(turn);
			const secret = 'Zx8Qw2Lk9Rt4Yu7Pm3Nb6Vc1';

			await cloudBrowser.startTask(
				{
					...task,
					title: `password=${secret}`,
					goal: `password=${secret}`,
					startUrl: `https://example.com/?token=${secret}`,
					userRequest: `password=${secret}`,
					context: `api_key: ${secret}`,
				},
				mock(),
			);

			const { title, goal, context } = vi.mocked(turn.startBackgroundJob).mock.calls[0][0];
			expect(title).not.toContain(secret);
			expect(goal).not.toContain(secret);
			expect(context).toContain("The user's request, in their own words: [REDACTED]");
			expect(context).toContain('Context from the conversation: [REDACTED]');
			expect(context).not.toContain(secret);
		});

		it('starts a job without context when the task has none', async () => {
			const turn = startTurn({
				startBackgroundJob: vi.fn(async () => startedJob),
			});
			const cloudBrowser = await cloudBrowserOf(turn);

			await cloudBrowser.startTask(task, mock());

			expect(turn.startBackgroundJob).toHaveBeenCalledWith({
				subAgentId: 'assistant-browser',
				...task,
			});
		});

		it('tells the model to wait when the conversation runs too many jobs, and reports no start', async () => {
			const turn = startTurn({
				startBackgroundJob: vi.fn(async () => ({ status: 'limit-reached' as const })),
			});
			const { cloudBrowser, cloudBrowserTelemetry } = await setupCloudBrowser(turn);

			await expect(cloudBrowser.startTask(task, mock())).resolves.toEqual({
				status: 'rejected',
				message:
					'Too many background tasks are running in this conversation. Wait for one to finish.',
			});
			expect(cloudBrowserTelemetry.trackTaskStarted).not.toHaveBeenCalled();
		});

		describe('with credentials to create', () => {
			const credentialTask = {
				...task,
				credentialsToCreate: [{ type: 'openAiApi', name: 'OpenAI' }],
			};
			const runOptions = (
				getCredentialFields: CloudBrowserRunOptions['getCredentialFields'] = async () => [
					{
						name: 'apiKey',
						displayName: 'API Key',
						type: 'string',
						required: true,
						description: 'The secret key,\n  from the API keys page.',
						password: true,
					},
					{
						name: 'organizationId',
						displayName: 'Organization ID',
						type: 'string',
						required: false,
					},
					{
						name: 'hint',
						displayName: 'Find the key in Settings',
						type: 'notice',
						required: false,
					},
				],
			) => mock<CloudBrowserRunOptions>({ getCredentialFields });

			it('lists the credentials and their fields for the job, marks the secret fields, and lets the job create them in the project of the thread', async () => {
				const turn = startTurn({ startBackgroundJob: vi.fn(async () => startedJob) });
				const { cloudBrowser } = await setupCloudBrowser(turn);

				await expect(cloudBrowser.startTask(credentialTask, runOptions())).resolves.toEqual({
					status: 'started',
					taskId: 'job-1',
				});

				expect(vi.mocked(turn.startBackgroundJob).mock.calls[0][0].context).toBe(
					[
						'Credentials to create:',
						'- Name: "OpenAI", type: openAiApi',
						'  Fields:',
						'  - apiKey (API Key, string, required, secret): The secret key, from the API keys page.',
						'  - organizationId (Organization ID, string)',
					].join('\n'),
				);
				expect(
					vi.mocked(turn.startBackgroundJob).mock.calls[0][0].cloudBrowserAllowedCredentials,
				).toEqual({
					projectId: 'project-1',
					projectLabel: 'the "Marketing" project',
					credentials: [{ type: 'openAiApi', name: 'OpenAI', secretFields: ['apiKey'] }],
				});
			});

			it('marks a json field whose values n8n hides as a secret field', async () => {
				const turn = startTurn({ startBackgroundJob: vi.fn(async () => startedJob) });
				const { cloudBrowser } = await setupCloudBrowser(turn);

				await cloudBrowser.startTask(
					{ ...task, credentialsToCreate: [{ type: 'httpCustomAuth', name: 'Custom' }] },
					runOptions(async () => [
						{
							name: 'json',
							displayName: 'JSON',
							type: 'json',
							required: true,
							redactJsonLeaves: true,
						},
					]),
				);

				const job = vi.mocked(turn.startBackgroundJob).mock.calls[0][0];
				expect(job.context).toContain('  - json (JSON, json, required, secret)');
				expect(job.cloudBrowserAllowedCredentials).toEqual({
					projectId: 'project-1',
					projectLabel: 'the "Marketing" project',
					credentials: [{ type: 'httpCustomAuth', name: 'Custom', secretFields: ['json'] }],
				});
			});

			it('lets a job without credentials create none', async () => {
				const turn = startTurn({ startBackgroundJob: vi.fn(async () => startedJob) });
				const { cloudBrowser } = await setupCloudBrowser(turn);

				await cloudBrowser.startTask(task, runOptions());

				expect(vi.mocked(turn.startBackgroundJob).mock.calls[0][0]).not.toHaveProperty(
					'cloudBrowserAllowedCredentials',
				);
			});

			it.each([
				{
					owner: 'the user',
					personalProjectOfUser: 'project-1',
					projectLabel: 'your personal project',
				},
				{
					owner: 'another user',
					personalProjectOfUser: 'project-2',
					projectLabel: 'the "Jane Doe <jane@example.com>" project',
				},
			])(
				'names a personal project of $owner on the credential card as "$projectLabel"',
				async ({ personalProjectOfUser, projectLabel }) => {
					const turn = startTurn({ startBackgroundJob: vi.fn(async () => startedJob) });
					const { cloudBrowser, projectRepository } = await setupCloudBrowser(turn);
					projectRepository.findOneBy.mockResolvedValue(
						mock<Project>({
							id: 'project-1',
							type: 'personal',
							name: 'Jane Doe <jane@example.com>',
						}),
					);
					projectRepository.getPersonalProjectForUser.mockResolvedValue(
						mock<Project>({ id: personalProjectOfUser }),
					);

					await cloudBrowser.startTask(credentialTask, runOptions());

					expect(projectRepository.getPersonalProjectForUser).toHaveBeenCalledWith('user-1');
					expect(
						vi.mocked(turn.startBackgroundJob).mock.calls[0][0].cloudBrowserAllowedCredentials,
					).toMatchObject({ projectId: 'project-1', projectLabel });
				},
			);

			it('refuses the task, and starts no job, when the project of the thread does not exist', async () => {
				const turn = startTurn();
				const { cloudBrowser, projectRepository } = await setupCloudBrowser(turn);
				projectRepository.findOneBy.mockResolvedValue(null);

				await expect(cloudBrowser.startTask(credentialTask, runOptions())).resolves.toEqual({
					status: 'rejected',
					message: 'The project of this conversation does not exist.',
				});
				expect(turn.startBackgroundJob).not.toHaveBeenCalled();
			});

			it.each([
				{
					reason: 'the admin blocks "Create credentials"',
					createCredential: 'blocked' as const,
					options: runOptions(),
					message: 'Credential creation blocked by admin.',
				},
				{
					reason: 'the run cannot read credential types',
					createCredential: 'require_approval' as const,
					options: mock<CloudBrowserRunOptions>({ getCredentialFields: undefined }),
					message: 'Creating credentials from the virtual browser is not available.',
				},
				{
					reason: 'the credential type keeps values in a list',
					createCredential: 'require_approval' as const,
					options: runOptions(async () => [
						{ name: 'headers', displayName: 'Headers', type: 'fixedCollection', required: false },
					]),
					message:
						'The browser cannot create a credential of type "openAiApi", because it keeps values in a list. Use a type with one field for each secret, for example httpBearerAuth, httpHeaderAuth, httpQueryAuth or httpBasicAuth.',
				},
				{
					reason: 'the credential type has no secret field',
					createCredential: 'require_approval' as const,
					options: runOptions(async () => [
						{
							name: 'organizationId',
							displayName: 'Organization ID',
							type: 'string',
							required: false,
						},
					]),
					message:
						'The browser cannot create a credential of type "openAiApi", because it has no secret field. Use a type with a secret field, for example httpBearerAuth, httpHeaderAuth, httpQueryAuth or httpBasicAuth.',
				},
				{
					reason: 'the credential type does not exist',
					createCredential: 'require_approval' as const,
					options: runOptions(async () => []),
					message:
						'There is no credential type "openAiApi". Find the type with search_credential_types.',
				},
			])(
				'refuses the task, and starts no job, when $reason',
				async ({ createCredential, options, message }) => {
					const turn = startTurn();
					const cloudBrowser = await cloudBrowserOf(turn, { createCredential });

					await expect(cloudBrowser.startTask(credentialTask, options)).resolves.toEqual({
						status: 'rejected',
						message,
					});
					expect(turn.startBackgroundJob).not.toHaveBeenCalled();
				},
			);

			it('refuses the task, and starts no job, when the user cannot create credentials in the project of the thread', async () => {
				const turn = startTurn();
				const cloudBrowser = await cloudBrowserOf(turn);
				vi.mocked(userHasScopes).mockResolvedValue(false);

				await expect(cloudBrowser.startTask(credentialTask, runOptions())).resolves.toEqual({
					status: 'rejected',
					message: 'The user cannot create credentials in the project of this conversation.',
				});
				expect(userHasScopes).toHaveBeenCalledWith(user, ['credential:create'], false, {
					projectId: 'project-1',
				});
				expect(turn.startBackgroundJob).not.toHaveBeenCalled();
			});

			it('refuses a credential name over 128 characters, and starts no job', async () => {
				const turn = startTurn();
				const cloudBrowser = await cloudBrowserOf(turn);

				const result = await cloudBrowser.startTask(
					{ ...task, credentialsToCreate: [{ type: 'openAiApi', name: 'a'.repeat(129) }] },
					runOptions(),
				);

				expect(result).toEqual({
					status: 'rejected',
					message: 'A credential name can have at most 128 characters. Use a shorter name.',
				});
				expect(turn.startBackgroundJob).not.toHaveBeenCalled();
			});

			it('starts a task for a credential name of 128 characters', async () => {
				const turn = startTurn({ startBackgroundJob: vi.fn(async () => startedJob) });
				const cloudBrowser = await cloudBrowserOf(turn);

				const result = await cloudBrowser.startTask(
					{ ...task, credentialsToCreate: [{ type: 'openAiApi', name: 'a'.repeat(128) }] },
					runOptions(),
				);

				expect(result).toEqual({ status: 'started', taskId: 'job-1' });
			});

			it('refuses a credential name that contains what looks like a secret, and does not repeat it', async () => {
				const turn = startTurn();
				const cloudBrowser = await cloudBrowserOf(turn, { createCredential: 'require_approval' });
				const name = 'OpenAI sk-proj-abcdefghijklmnopqrstuvwx1234';

				const result = await cloudBrowser.startTask(
					{ ...task, credentialsToCreate: [{ type: 'openAiApi', name }] },
					runOptions(),
				);

				expect(result).toEqual({
					status: 'rejected',
					message: 'A credential name contains what looks like a secret. Use a name without it.',
				});
				expect(turn.startBackgroundJob).not.toHaveBeenCalled();
			});

			it.each(['Ledgerly API key (n8n)', 'Slack Bot Token', 'Stripe secret key'])(
				'starts a task for the credential name %s',
				async (name) => {
					const turn = startTurn({ startBackgroundJob: vi.fn(async () => startedJob) });
					const cloudBrowser = await cloudBrowserOf(turn, { createCredential: 'require_approval' });

					await cloudBrowser.startTask(
						{ ...task, credentialsToCreate: [{ type: 'openAiApi', name }] },
						runOptions(),
					);

					expect(turn.startBackgroundJob).toHaveBeenCalledOnce();
				},
			);
		});

		it('refuses a task when the browser was turned off after the turn started, and starts no job', async () => {
			const turn = startTurn();
			const cloudBrowser = await cloudBrowserOf(turn, { enabled: false });

			await expect(cloudBrowser.startTask(task, mock())).resolves.toEqual({
				status: 'rejected',
				message: 'The browser is no longer available.',
			});
			expect(turn.startBackgroundJob).not.toHaveBeenCalled();
		});

		it('refuses a task when the admin blocks "Fetch URLs", and starts no job', async () => {
			const turn = startTurn();
			const cloudBrowser = await cloudBrowserOf(turn, { fetchUrl: 'blocked' });

			await expect(cloudBrowser.startTask(task, mock())).resolves.toEqual({
				status: 'rejected',
				message: 'Browser access blocked by admin.',
			});
			expect(turn.startBackgroundJob).not.toHaveBeenCalled();
		});
	});

	describe('prepareTurn', () => {
		it('tells the turn that its chat shows the node version change list', async () => {
			const { provider, turnEnvironment } = setup();
			await provider.prepareTurn(startTurn());

			expect(turnEnvironment.create).toHaveBeenCalledWith(
				expect.objectContaining({ nodeVersionChangesShownInChat: true }),
				expect.anything(),
			);
		});

		it('stores the tab of an artifact that the turn changes', async () => {
			const { provider, turnEnvironment, threadTabs } = setup();
			const turn = startTurn();
			await provider.prepareTurn(turn);

			const runtime: AssistantTurnRuntime = turnEnvironment.create.mock.calls[0][1];
			await runtime.onArtifactChanged?.({ type: 'workflow', id: 'wf-1', name: 'Digest' });

			expect(threadTabs.showArtifactTab).toHaveBeenCalledWith(turn.memory, 'thread-1', {
				type: 'workflow',
				id: 'wf-1',
				name: 'Digest',
			});
		});

		it('reads back the setup checklists of earlier turns under the ones of this turn', async () => {
			const { provider, turnEnvironment, turnEvents } = setup();
			const slack = {
				id: 'wf-1:credential:slackApi',
				kind: 'credential',
				credentialType: 'slackApi',
			};
			turnEvents.readRecentHostEvents.mockResolvedValue([
				{ workflowId: 'wf-1', items: [] },
				{ workflowId: 'wf-2', items: [] },
			]);
			await provider.prepareTurn(startTurn());

			const runtime: AssistantTurnRuntime = turnEnvironment.create.mock.calls[0][1];
			runtime.eventBus.publish('thread-1', {
				type: 'setup-items',
				runId: 'run-1',
				agentId: 'agent-1',
				payload: { workflowId: 'wf-1', items: [slack] },
			} as InstanceAiEvent);

			await expect(runtime.readSetupItemsSnapshots()).resolves.toEqual([
				{ workflowId: 'wf-2', items: [] },
				{ workflowId: 'wf-1', items: [slack] },
			]);
			expect(turnEvents.readRecentHostEvents).toHaveBeenCalledWith(
				'assistant',
				user,
				'thread-1',
				'setup-items',
				20,
			);
		});

		it('reads back the checklists of this turn when earlier turns cannot be read', async () => {
			const { provider, turnEnvironment, turnEvents, logger } = setup();
			turnEvents.readRecentHostEvents.mockRejectedValue(new Error('db down'));
			await provider.prepareTurn(startTurn());

			const runtime: AssistantTurnRuntime = turnEnvironment.create.mock.calls[0][1];
			runtime.eventBus.publish('thread-1', {
				type: 'setup-items',
				runId: 'run-1',
				agentId: 'agent-1',
				payload: { workflowId: 'wf-1', items: [] },
			} as InstanceAiEvent);

			await expect(runtime.readSetupItemsSnapshots()).resolves.toEqual([
				{ workflowId: 'wf-1', items: [] },
			]);
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to read the setup checklists of earlier turns',
				{ threadId: 'thread-1', error: 'db down' },
			);
		});

		it('records an artifact that the turn changes as Assistant usage', async () => {
			const { provider, turnEnvironment, usageService } = setup();
			await provider.prepareTurn(startTurn());

			const runtime: AssistantTurnRuntime = turnEnvironment.create.mock.calls[0][1];
			const artifact = { type: 'workflow' as const, id: 'wf-1', change: 'created' as const };
			await runtime.onArtifactChanged?.(artifact);

			expect(usageService.recordArtifact).toHaveBeenCalledWith(
				{ userId: 'user-1', threadId: 'thread-1', projectId: 'project-1' },
				artifact,
			);
		});

		it('records the message of a start turn as Assistant usage when the turn starts', async () => {
			const { provider, usageService, eventService } = setup();

			const handle = await provider.prepareTurn(startTurn());

			expect(usageService.recordAction).toHaveBeenCalledWith(
				{ userId: 'user-1', threadId: 'thread-1', projectId: 'project-1' },
				{ type: 'message-sent' },
			);
			expect(eventService.emit).toHaveBeenCalledWith('assistant-message-sent', {
				user: expect.objectContaining({ id: 'user-1' }),
				threadId: 'thread-1',
				runId: expect.any(String),
				projectId: 'project-1',
			});
			// The runtime admission does not record the message a second time.
			eventService.emit.mockClear();
			handle.onExecutionStarted?.('exec-1');
			expect(eventService.emit).not.toHaveBeenCalledWith(
				'assistant-message-sent',
				expect.anything(),
			);
		});

		it('records the message of a start turn when the turn setup fails', async () => {
			const { provider, turnEnvironment, eventService } = setup();
			turnEnvironment.create.mockRejectedValue(new Error('No sandbox'));

			await expect(provider.prepareTurn(startTurn())).rejects.toThrow('No sandbox');

			expect(eventService.emit).toHaveBeenCalledWith(
				'assistant-message-sent',
				expect.objectContaining({ threadId: 'thread-1' }),
			);
		});

		it('records a message that the user steers into the running turn', async () => {
			const { provider, usageService, eventService } = setup();
			const handle = await provider.prepareTurn(startTurn());
			usageService.recordAction.mockClear();
			eventService.emit.mockClear();

			handle.onChunk?.({ type: 'message-steered', queueId: 'queue-1' } as never);

			expect(usageService.recordAction).toHaveBeenCalledWith(
				{ userId: 'user-1', threadId: 'thread-1', projectId: 'project-1' },
				{ type: 'message-sent' },
			);
			expect(eventService.emit).toHaveBeenCalledWith(
				'assistant-message-sent',
				expect.objectContaining({ threadId: 'thread-1' }),
			);
		});

		it('records the tokens that the helper and judge calls report as Assistant usage', async () => {
			const { provider, turnEnvironment, usageService } = setup();
			await provider.prepareTurn(startTurn());

			const runtime: AssistantTurnRuntime = turnEnvironment.create.mock.calls[0][1];
			const usage = [
				{
					type: 'llmTokens' as const,
					model: 'anthropic/claude-haiku-4-5',
					uncachedInput: 10,
					cacheRead: 0,
					cacheWrite: 0,
					output: 2,
				},
			];
			runtime.recordModelUsage?.(usage);

			expect(usageService.recordTokens).toHaveBeenCalledWith(
				{ userId: 'user-1', threadId: 'thread-1', projectId: 'project-1' },
				usage,
			);
		});

		it('records an action that Auto mode approves as Assistant usage', async () => {
			const { provider, turnEnvironment, usageService, eventService } = setup();
			await provider.prepareTurn(startTurn());

			const runtime: AssistantTurnRuntime = turnEnvironment.create.mock.calls[0][1];
			runtime.recordAutoApproval?.({ toolName: 'workflows', decidedBy: 'rule' });

			expect(usageService.recordAutoApproval).toHaveBeenCalledWith(
				{ userId: 'user-1', threadId: 'thread-1', projectId: 'project-1' },
				{ toolName: 'workflows', decidedBy: 'rule' },
			);
			expect(eventService.emit).toHaveBeenCalledWith('assistant-approval-decided', {
				user: expect.objectContaining({ id: 'user-1' }),
				threadId: 'thread-1',
				runId: expect.any(String),
				projectId: 'project-1',
				toolName: 'workflows',
				approved: true,
				scope: 'once',
				decidedBy: 'rule',
			});
		});

		it('logs and continues when the artifact tab cannot be stored', async () => {
			const { provider, turnEnvironment, threadTabs, logger } = setup();
			threadTabs.showArtifactTab.mockRejectedValue(new Error('db down'));
			await provider.prepareTurn(startTurn());

			const runtime: AssistantTurnRuntime = turnEnvironment.create.mock.calls[0][1];
			await expect(
				runtime.onArtifactChanged?.({ type: 'workflow', id: 'wf-1' }),
			).resolves.toBeUndefined();
			expect(logger.warn).toHaveBeenCalledWith('Failed to show an Assistant artifact tab', {
				threadId: 'thread-1',
				error: 'db down',
			});
		});

		it('gives the turn input the background jobs that still run, named by their title', async () => {
			const { provider, turnEnvironment } = setup();
			const turn = startTurn();
			const cloudBrowserState = {
				status: 'waitingForSignIn' as const,
				statusChangedAt: new Date('2026-09-01T10:00:00Z'),
				hostname: 'example.com',
			};
			vi.mocked(turn.listRunningBackgroundJobs).mockResolvedValue([
				{ id: 'job-1', title: 'Check flight prices', cloudBrowserState },
			]);

			await provider.prepareTurn(turn);

			const runtime = turnEnvironment.create.mock.calls[0][1];
			await expect(runtime.getRunningBackgroundTasks?.()).resolves.toEqual([
				{ role: 'Check flight prices', taskId: 'job-1', cloudBrowserState },
			]);
		});

		it('cancels a background job for the task control tool and gives it the outcome', async () => {
			const { provider, turnEnvironment } = setup();
			const turn = startTurn({
				cancelBackgroundJob: vi.fn(async () => ({ outcome: 'not-found' as const })),
			});

			await provider.prepareTurn(turn);

			const runtime = turnEnvironment.create.mock.calls[0][1];
			await expect(runtime.cancelBackgroundTask?.('job-1')).resolves.toEqual({
				outcome: 'not-found',
			});
			expect(turn.cancelBackgroundJob).toHaveBeenCalledWith('job-1');
		});

		it('gives the login results of a cancelled browser job once', async () => {
			const { provider, turnEnvironment } = setup();
			const turn = startTurn({
				// The browser reports the logins while the cancel waits for its release.
				cancelBackgroundJob: vi.fn(async () => {
					provider.onCloudBrowserLoginsSettled('assistant-browser', 'job-thread-1', [
						{ domain: 'github.com', status: 'saved' },
					]);
					return { outcome: 'cancelled' as const, jobThreadId: 'job-thread-1' };
				}),
			});
			await provider.prepareTurn(turn);
			const runtime = turnEnvironment.create.mock.calls[0][1];

			await expect(runtime.cancelBackgroundTask?.('job-1')).resolves.toEqual({
				outcome: 'cancelled',
				loginMessages: ['Logins saved: github.com.'],
			});

			vi.mocked(turn.cancelBackgroundJob).mockResolvedValue({
				outcome: 'cancelled',
				jobThreadId: 'job-thread-1',
			});
			await expect(runtime.cancelBackgroundTask?.('job-1')).resolves.toEqual({
				outcome: 'cancelled',
				loginMessages: [],
			});
		});

		it('builds a start turn with the runtime state of the Agents turn', async () => {
			const { provider, turnEnvironment, turnInput, agentFactory, agent } = setup();
			const turn = startTurn();

			const handle = await provider.prepareTurn(turn);

			expect(turnEnvironment.create).toHaveBeenCalledWith(
				expect.objectContaining({
					user,
					threadId: 'thread-1',
					runId: 'run-1',
					messageGroupId: 'mg-1',
					pushRef: 'push-1',
				}),
				expect.anything(),
			);
			const runtime = turnEnvironment.create.mock.calls[0][1];
			expect(runtime.memory).toBe(turn.memory);
			expect(runtime.checkpointStore).toBe(turn.checkpointStore);
			expect(runtime.resourceId).toBe('system-chat:user-1');
			await expect(runtime.getProjectId()).resolves.toBe('project-1');
			expect(runtime.sessionGrants).toBe(turn.sessionGrants);

			expect(turnInput.buildInput).toHaveBeenCalledWith(
				expect.anything(),
				runtime,
				expect.objectContaining({
					message: 'Build a digest',
					timeZone: 'Europe/Helsinki',
					contextAttachments: turnContextAttachments,
					// The agents runtime titles the thread after the turn.
					titledByRuntime: true,
				}),
			);
			expect(agentFactory.createAgent).toHaveBeenCalledWith(expect.anything(), runtime, {
				user,
				threadId: 'thread-1',
				runId: 'run-1',
				generateTitle: true,
			});
			expect(handle.agent).toBe(agent);
			expect(handle.input).toBe('Build a digest');
			// The title describes the user's words, not the context blocks of the input.
			expect(handle.runOptions?.titleText).toBe('Build a digest');
			expect(handle.hostMetadata).toMatchObject({
				assistantTurn: { runId: 'run-1', messageGroupId: 'mg-1' },
			});
		});

		it('reads no thread settings from the turn overrides by default', async () => {
			const { provider, turnEnvironment } = setup();
			const turn = startTurn({
				options: {
					...startTurn().options,
					// Stored options of an older turn can still carry these fields.
					request: {
						mode: 'progressive',
						promptVersion: 'default@1',
						observerThresholdTokens: 5_000,
					},
				},
			});

			const handle = await provider.prepareTurn(turn);

			const { turnState } = turnEnvironment.create.mock.calls[0][1];
			expect(turnState.getPromptVersion()).toBeUndefined();
			expect(turnState.getObserverThresholdTokens()).toBeUndefined();
			expect(handle.hostMetadata).toMatchObject({ promptVersion: null });
		});

		it('reads the thread settings of the turn from the turn overrides', async () => {
			const { provider, turnEnvironment, turnOverrides } = setup();
			vi.spyOn(turnOverrides, 'getPromptVersion').mockReturnValue('default@1');

			const handle = await provider.prepareTurn(startTurn());

			const { turnState } = turnEnvironment.create.mock.calls[0][1];
			expect(turnState.getPromptVersion()).toBe('default@1');
			// The Assistant agent has no threshold override.
			expect(turnState.getObserverThresholdTokens()).toBeUndefined();
			expect(turnOverrides.getPromptVersion).toHaveBeenCalledWith('thread-1');
			expect(handle.hostMetadata).toMatchObject({ promptVersion: 'default@1' });
		});

		it('keeps the element a user picked in an app preview, whatever the node gate says', async () => {
			const { provider, turnInput } = setup();
			const element = { type: 'element', appId: 'app-1', tagName: 'button', text: 'Save' };
			const turn = startTurn({
				options: { ...startTurn().options, request: { attachments: [element] } },
			});

			await provider.prepareTurn(turn);

			expect(turnInput.buildInput).toHaveBeenCalledWith(
				expect.anything(),
				expect.anything(),
				expect.objectContaining({ contextAttachments: [element] }),
			);
		});

		// The model reads the chosen actions in the context block.
		it.each([true, false])(
			'passes selected actions only with gatewayActionsEnabled=%s',
			async (gatewayActionsEnabled) => {
				const { provider, turnInput, adapterService } = setup();
				adapterService.resolveExperimentGates.mockResolvedValue(
					mock<InstanceAiFeatureFlags>({ gatewayActionsEnabled }),
				);
				const action = {
					type: 'gateway-action',
					slug: 'n8n-connect-read-web-page',
					nodeTypeName: '@n8n/mcp-registry.n8nConnectReadWebPage',
					title: 'Read web page',
				};
				const turn = startTurn({
					options: { ...startTurn().options, request: { attachments: [action] } },
				});

				await provider.prepareTurn(turn);

				expect(turnInput.buildInput).toHaveBeenCalledWith(
					expect.anything(),
					expect.anything(),
					expect.objectContaining({ contextAttachments: gatewayActionsEnabled ? [action] : [] }),
				);
			},
		);

		it('gives parse-file the stored files of the thread, and keeps the input as text', async () => {
			const { provider, turnInput, environment } = setup();
			const ref = { id: 'att-1', fileName: 'notes.csv', mimeType: 'text/csv', sizeBytes: 3 };
			const stored = {
				fileName: 'notes.csv',
				mimeType: 'text/csv',
				sizeBytes: 3,
				hasContent: vi.fn(async () => true),
				readContent: vi.fn(async () => Buffer.from('a,b')),
			};
			const turn = startTurn({
				attachments: [ref],
				readFile: vi.fn(async (fileId: string) => (fileId === 'att-1' ? stored : undefined)),
			});

			const handle = await provider.prepareTurn(turn);

			// No file content is loaded up front, so parse-file is not tied to this message.
			expect(turn.readAttachment).not.toHaveBeenCalled();
			expect(turnInput.applyTurnScope).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ fileAttachments: [] }),
			);
			expect(turnInput.buildInput).toHaveBeenCalledWith(
				expect.anything(),
				expect.anything(),
				expect.objectContaining({ fileAttachments: [] }),
			);
			await expect(environment.context.storedFiles?.read('att-1')).resolves.toBe(stored);
			await expect(environment.context.storedFiles?.read('other')).resolves.toBeUndefined();
			expect(handle.input).toBe('Build a digest');
		});

		it('lets the Assistant import files into its sandbox only when the turn has sandbox files', async () => {
			const off = setup();
			await off.provider.prepareTurn(startTurn());
			expect(off.environment.context.sandboxFiles).toBeUndefined();

			const on = setup();
			const sandboxWorkspace = { id: 'workspace-1' };
			on.environment.context.workspace = sandboxWorkspace as never;
			const imported = [
				{
					fileId: 'f1',
					fileName: 'a.csv',
					mimeType: 'text/csv',
					sizeBytes: 1,
					path: 'inputs/a.csv',
				},
			];
			const importFiles = vi.fn(async () => imported);
			await on.provider.prepareTurn(startTurn({ sandboxFiles: turnSandboxFiles({ importFiles }) }));
			const { sandboxFiles } = on.environment.context;
			expect(sandboxFiles?.maxImportBytes).toBe(200 * 1024 * 1024);
			// The Assistant gives the files only. The host adds the sandbox of the turn.
			const abortSignal = new AbortController().signal;
			await expect(sandboxFiles?.importFiles({ 'a.csv': 'f1' }, abortSignal)).resolves.toEqual(
				imported,
			);
			expect(importFiles).toHaveBeenCalledWith(sandboxWorkspace, { 'a.csv': 'f1' }, abortSignal);
		});

		it('tells the model that a conversation without a sandbox cannot import files', async () => {
			const { provider, environment } = setup();
			const importFiles = vi.fn();
			await provider.prepareTurn(startTurn({ sandboxFiles: turnSandboxFiles({ importFiles }) }));

			await expect(
				environment.context.sandboxFiles?.importFiles({ 'a.csv': 'f1' }),
			).rejects.toThrow('This conversation has no sandbox');
			expect(importFiles).not.toHaveBeenCalled();
		});

		it('lists the files of the thread for the model only when the sandbox files flag is on', async () => {
			const off = setup();
			await off.provider.prepareTurn(startTurn());
			expect(off.environment.context.storedFiles?.list).toBeUndefined();

			const on = setup();
			const files = [
				{
					fileId: 'out-1',
					fileName: 'report.csv',
					mimeType: 'text/csv',
					sizeBytes: 3,
					origin: 'sandbox' as const,
					createdAt: '2026-11-18T10:00:00.000Z',
				},
			];
			await on.provider.prepareTurn(
				startTurn({ sandboxFiles: turnSandboxFiles({ listFiles: vi.fn(async () => files) }) }),
			);

			await expect(on.environment.context.storedFiles?.list?.()).resolves.toEqual(files);
		});

		it.each([
			['anthropic', 'claude-sonnet', 'image/png', true],
			['anthropic', 'claude-sonnet', 'application/pdf', true],
			['anthropic', 'claude-sonnet', 'image/svg+xml', false],
			['google-vertex', 'gemini-4-neon', 'image/png', true],
			['google-vertex', 'gemini-4-neon', 'application/pdf', true],
			['google-vertex', 'claude-opus-5-5', 'image/png', true],
			['google-vertex', 'claude-opus-5-5', 'application/pdf', true],
			['google-vertex', 'unknown-model', 'image/png', false],
			['xai', 'grok-4', 'image/png', false],
			['xai', 'grok-4', 'application/pdf', false],
		])(
			'with a %s/%s model, lets the model view %s: %s',
			async (modelProvider, modelName, mimeType, viewable) => {
				const { provider, environment, agent } = setup();
				// The model capabilities of the built agent decide, as for the file store of the runtime.
				agent.snapshot.model.provider = modelProvider;
				agent.snapshot.model.name = modelName;

				await provider.prepareTurn(startTurn());

				expect(environment.context.storedFiles?.canView?.(mimeType)).toBe(viewable);
			},
		);

		it('lets workflow runs take and return the files of the thread through the turn', async () => {
			const { provider, environment } = setup();
			const binary = { id: 'filesystem-v2:a', data: 'filesystem-v2', mimeType: 'image/png' };
			const stored = { fileId: 'out-1', fileName: 'a.png', mimeType: 'image/png', sizeBytes: 3 };
			const turn = startTurn({
				readFileBinary: vi.fn(async () => binary),
				storeWorkflowFile: vi.fn(async () => stored),
			});

			await provider.prepareTurn(turn);

			const { storedFiles } = environment.context;
			await expect(storedFiles?.readBinary?.('att-1')).resolves.toBe(binary);
			const source = { workflowId: 'wf-1' };
			await expect(storedFiles?.storeWorkflowFile?.(binary, source)).resolves.toBe(stored);
			expect(turn.readFileBinary).toHaveBeenCalledWith('att-1');
			expect(turn.storeWorkflowFile).toHaveBeenCalledWith(binary, source, undefined);
			// At the file cap, the store only looks up a file that the run passed on.
			await storedFiles?.storeWorkflowFile?.(binary, source, { passedOnOnly: true });
			expect(turn.storeWorkflowFile).toHaveBeenLastCalledWith(binary, source, {
				passedOnOnly: true,
			});
		});

		describe('storing a file of outputs/', () => {
			async function prepareWithSandbox(workspace?: Workspace) {
				const context = setup();
				context.environment.context.workspace = workspace;
				const turnStoreOutput = vi.fn(async () => ({
					fileId: 'file-1',
					fileName: 'report.csv',
					mimeType: 'text/csv',
					sizeBytes: 3,
				}));
				await context.provider.prepareTurn(
					startTurn({ sandboxFiles: turnSandboxFiles({ storeOutput: turnStoreOutput }) }),
				);
				const sandboxFiles = context.environment.context.sandboxFiles;
				if (!sandboxFiles) throw new Error('expected the sandbox files of the turn');
				return { turnStoreOutput, storeOutput: sandboxFiles.storeOutput };
			}

			it('stores the file of the turn sandbox through the turn', async () => {
				const workspace = mock<Workspace>();
				const { turnStoreOutput, storeOutput } = await prepareWithSandbox(workspace);
				const abortSignal = new AbortController().signal;

				await expect(storeOutput('report.csv', abortSignal)).resolves.toEqual({
					fileId: 'file-1',
					fileName: 'report.csv',
					mimeType: 'text/csv',
					sizeBytes: 3,
				});
				expect(turnStoreOutput).toHaveBeenCalledWith(workspace, 'report.csv', abortSignal);
			});

			it('refuses to store a file when the conversation has no sandbox', async () => {
				const { turnStoreOutput, storeOutput } = await prepareWithSandbox();

				await expect(storeOutput('report.csv')).rejects.toThrow(UserError);
				expect(turnStoreOutput).not.toHaveBeenCalled();
			});
		});

		it('asks the model to inspect the files of a message without text', async () => {
			const { provider, turnInput } = setup();
			const ref = { id: 'att-1', fileName: 'notes.csv', mimeType: 'text/csv', sizeBytes: 3 };

			await provider.prepareTurn(startTurn({ message: '', attachments: [ref] }));

			expect(turnInput.buildInput).toHaveBeenCalledWith(
				expect.anything(),
				expect.anything(),
				expect.objectContaining({ message: FILES_ONLY_MESSAGE }),
			);
		});

		it('gives parse-file the stored files on a resumed turn', async () => {
			const { provider, environment } = setup();
			const start = startTurn();
			const stored = {
				fileName: 'notes.csv',
				mimeType: 'text/csv',
				sizeBytes: 3,
				hasContent: vi.fn(async () => true),
				readContent: vi.fn(async () => Buffer.from('a,b')),
			};
			const turn: SystemAgentResumeTurn<AssistantSandboxLease> = {
				type: 'resume',
				user,
				thread,
				resourceId: start.resourceId,
				abortSignal: start.abortSignal,
				cloudBrowserSupported: true,
				emitHostEvent: start.emitHostEvent,
				emitTransientHostEvent: start.emitTransientHostEvent,
				memory: start.memory,
				checkpointStore: start.checkpointStore,
				sessionGrants: start.sessionGrants,
				readFile: vi.fn(async () => stored),
				readFileBinary: vi.fn(async () => undefined),
				storeWorkflowFile: vi.fn(async () => undefined),
				startBackgroundJob: vi.fn(),
				listRunningBackgroundJobs: vi.fn(async () => []),
				cancelBackgroundJob: vi.fn(),
				runId: 'agent-run-1',
				toolCallId: 'tool-call-1',
				checkpointHostMetadata: { assistantTurn: { runId: 'run-1', messageGroupId: 'mg-1' } },
				openSuspensions: [],
				resumeData: { approved: true },
			};

			await provider.prepareTurn(turn);

			await expect(environment.context.storedFiles?.read('att-1')).resolves.toBe(stored);
			expect(turn.readFile).toHaveBeenCalledWith('att-1');
		});

		type ThreadPatchArgs = {
			threadId: string;
			update: (current: {
				id: string;
				metadata?: Record<string, unknown>;
			}) => { metadata?: Record<string, unknown> } | null | undefined;
		};

		/** A turn whose memory behaves like `N8nMemory`: a patch replaces the metadata,
		 *  and it returns `null` when the thread row does not exist yet. */
		function turnWithMetadata(
			request: AssistantClientRequest,
			metadata: Record<string, unknown> | undefined,
		) {
			const memory = mock<SystemAgentStartTurn['memory']>();
			const written: { metadata?: Record<string, unknown> } = {};
			const patchThread = vi.fn(async ({ threadId, update }: ThreadPatchArgs) => {
				if (!metadata) return null;
				const patch = update({ id: threadId, metadata: { ...metadata } });
				if (patch?.metadata) written.metadata = patch.metadata;
				return { id: threadId, metadata: written.metadata ?? metadata };
			});
			Object.assign(memory, { patchThread });
			const base = startTurn();
			const turn = startTurn({ memory, options: { ...base.options, request } });
			return { turn, written };
		}

		describe('agent subject', () => {
			function agentTurn(
				agent: Record<string, unknown>,
				metadata: Record<string, unknown> | undefined = undefined,
			) {
				return turnWithMetadata(
					{ subject: { type: 'agent', projectId: 'project-1', ...agent } as never },
					metadata,
				);
			}

			it('does not bind an agent that is only attached to the message', async () => {
				const { provider } = setup();
				const { turn, written } = turnWithMetadata(
					{ attachments: [{ type: 'agent', id: 'agent-1', projectId: 'project-1' }] },
					{ emoji: '🤖' },
				);

				await provider.prepareTurn(turn);

				expect(written.metadata).toBeUndefined();
				expect(turn.memory.saveThread).not.toHaveBeenCalled();
			});

			it('binds a saved agent to a new thread', async () => {
				const { provider } = setup();
				const { turn } = agentTurn({ id: 'agent-1', name: 'Triage' });

				await provider.prepareTurn(turn);

				expect(turn.memory.saveThread).toHaveBeenCalledWith({
					id: 'thread-1',
					resourceId: 'system-chat:user-1',
					metadata: {
						instanceAiAgentBuilderTarget: {
							agentId: 'agent-1',
							projectId: 'project-1',
							name: 'Triage',
						},
						instanceAiAgentBuilderTargets: {},
					},
				});
			});

			it('marks a pending agent, so the build reuses its id', async () => {
				const { provider } = setup();
				const { turn, written } = agentTurn({ id: 'agent-new', pending: true }, { emoji: '🤖' });

				await provider.prepareTurn(turn);

				expect(written.metadata).toEqual({
					emoji: '🤖',
					instanceAiPendingAgentTarget: { projectId: 'project-1', agentId: 'agent-new' },
				});
				expect(turn.memory.saveThread).not.toHaveBeenCalled();
			});

			it('replaces the pending marker with the binding once the editor saved the agent', async () => {
				const { provider } = setup();
				const { turn, written } = agentTurn(
					{ id: 'agent-new' },
					{
						emoji: '🤖',
						instanceAiPendingAgentTarget: { projectId: 'project-1', agentId: 'agent-new' },
					},
				);

				await provider.prepareTurn(turn);

				// The whole metadata is written, so the pending marker is gone.
				expect(written.metadata).toEqual({
					emoji: '🤖',
					instanceAiAgentBuilderTarget: { agentId: 'agent-new', projectId: 'project-1' },
					instanceAiAgentBuilderTargets: {},
				});
				expect(turn.memory.saveThread).not.toHaveBeenCalled();
			});

			it.each([
				[
					'the thread already targets an agent',
					{ id: 'agent-2' },
					{ instanceAiAgentBuilderTarget: { agentId: 'agent-1', projectId: 'project-1' } },
				],
				[
					'the thread already has another pending agent',
					{ id: 'agent-2' },
					{ instanceAiPendingAgentTarget: { agentId: 'agent-1', projectId: 'project-1' } },
				],
				[
					'the pending agent is still unsaved',
					{ id: 'agent-1', pending: true },
					{ instanceAiPendingAgentTarget: { agentId: 'agent-1', projectId: 'project-1' } },
				],
				['the agent is in another project', { id: 'agent-2', projectId: 'project-2' }, undefined],
			])('keeps the thread metadata when %s', async (_case, agent, metadata) => {
				const { provider } = setup();
				const { turn, written } = agentTurn(agent, metadata);

				await provider.prepareTurn(turn);

				expect(written.metadata).toBeUndefined();
				expect(turn.memory.saveThread).not.toHaveBeenCalled();
			});
		});

		describe('thread subject', () => {
			const APP_ID = '0190a5d2-6f4b-7c3e-8a1d-2b3c4d5e6f70';

			function appTurn(
				app: Record<string, unknown>,
				metadata: Record<string, unknown> | undefined = undefined,
			) {
				return turnWithMetadata(
					{ subject: { type: 'app', id: APP_ID, projectId: 'project-1', ...app } as never },
					metadata,
				);
			}

			it('binds a saved app to a new thread', async () => {
				const { provider } = setup();
				const { turn } = appTurn({ name: 'Inventory' });

				await provider.prepareTurn(turn);

				expect(turn.memory.saveThread).toHaveBeenCalledWith({
					id: 'thread-1',
					resourceId: 'system-chat:user-1',
					metadata: {
						instanceAiAppTargets: [{ appId: APP_ID, projectId: 'project-1', name: 'Inventory' }],
					},
				});
			});

			it('marks a pending app, so the first build creates it under its id', async () => {
				const { provider } = setup();
				const { turn, written } = appTurn({ pending: true }, { emoji: '🧩' });

				await provider.prepareTurn(turn);

				expect(written.metadata).toEqual({
					emoji: '🧩',
					instanceAiPendingAppTarget: { appId: APP_ID, projectId: 'project-1' },
				});
				expect(turn.memory.saveThread).not.toHaveBeenCalled();
			});

			it('binds an app next to the agent of the thread', async () => {
				const { provider } = setup();
				const agentTarget = { agentId: 'agent-1', projectId: 'project-1' };
				const { turn, written } = appTurn({}, { instanceAiAgentBuilderTarget: agentTarget });

				await provider.prepareTurn(turn);

				expect(written.metadata).toEqual({
					instanceAiAgentBuilderTarget: agentTarget,
					instanceAiAppTargets: [{ appId: APP_ID, projectId: 'project-1' }],
				});
			});

			it.each([
				[
					'the thread already has the app',
					{},
					{ instanceAiAppTargets: [{ appId: APP_ID, projectId: 'project-1' }] },
				],
				['the app is in another project', { projectId: 'project-2' }, undefined],
			])('keeps the thread metadata when %s', async (_case, app, metadata) => {
				const { provider } = setup();
				const { turn, written } = appTurn(app, metadata);

				await provider.prepareTurn(turn);

				expect(written.metadata).toBeUndefined();
				expect(turn.memory.saveThread).not.toHaveBeenCalled();
			});
		});

		it('records the accepted input once, on the first chunk', async () => {
			const { provider, turnInput, input } = setup();

			const handle = await provider.prepareTurn(startTurn());
			handle.onChunk?.({ type: 'text-delta', delta: 'Hi' } as never);
			handle.onChunk?.({ type: 'text-delta', delta: '!' } as never);

			expect(turnInput.onInputAccepted).toHaveBeenCalledTimes(1);
			expect(turnInput.onInputAccepted).toHaveBeenCalledWith(
				expect.anything(),
				expect.anything(),
				input,
				{ user, threadId: 'thread-1', runId: 'run-1' },
			);
		});

		it('finishes recording the accepted input before the turn settles', async () => {
			const { provider, turnInput } = setup();
			let finishRecording = () => {};
			turnInput.onInputAccepted.mockReturnValue(
				new Promise<void>((resolve) => {
					finishRecording = resolve;
				}),
			);

			const handle = await provider.prepareTurn(startTurn());
			handle.onChunk?.({ type: 'text-delta', delta: 'Hi' } as never);
			let settled = false;
			const settling = handle
				.onSettled?.({ executionId: 'exec-1', status: 'completed' })
				.then(() => {
					settled = true;
				});
			await new Promise((resolve) => setImmediate(resolve));
			expect(settled).toBe(false);

			finishRecording();
			await settling;
			expect(settled).toBe(true);
		});

		it('settles the turn when recording the accepted input fails', async () => {
			const { provider, turnInput, creditService } = setup();
			turnInput.onInputAccepted.mockRejectedValue(new Error('metadata write failed'));

			const handle = await provider.prepareTurn(startTurn());
			handle.onChunk?.({
				type: 'finish',
				finishReason: 'stop',
				model: 'anthropic/claude-sonnet',
				usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
			} as never);
			await handle.onSettled?.({ executionId: 'exec-1', status: 'completed' });

			expect(creditService.claimRunUsage).toHaveBeenCalled();
		});

		it('claims the model usage of the turn when it settles', async () => {
			const { provider, creditService } = setup();

			const handle = await provider.prepareTurn(startTurn());
			handle.onChunk?.({
				type: 'finish',
				finishReason: 'stop',
				model: 'anthropic/claude-sonnet',
				usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
			} as never);
			await handle.onSettled?.({ executionId: 'exec-1', status: 'completed' });

			expect(creditService.claimRunUsage).toHaveBeenCalledWith(
				user,
				'thread-1',
				'exec-1',
				expect.any(Array),
				'completed',
			);
		});

		it('leaves source handling off for the existing research tool', async () => {
			const { provider } = setup();
			const handle = await provider.prepareTurn(startTurn());
			expect(handle.runOptions?.onWebSources).toBeUndefined();
		});

		it('stores one list of web sources for the reply across model calls', async () => {
			const { provider, environment } = setup();
			environment.context.nativeWebSearch = true;
			const turn = startTurn();
			const handle = await provider.prepareTurn(turn);
			handle.runOptions?.onWebSources?.([{ url: 'https://example.org/docs' }]);
			handle.runOptions?.onWebSources?.([
				{ url: 'https://example.org/docs', title: 'Guide' },
				{ url: 'http://example.net/help' },
			]);
			await handle.onSettled?.({ executionId: 'exec-1', status: 'completed' });
			expect(turn.emitHostEvent).toHaveBeenCalledWith('web-sources', {
				sources: [
					{ url: 'https://example.org/docs', title: 'Guide' },
					{ url: 'http://example.net/help' },
				],
			});
		});

		describe('settled turn telemetry', () => {
			const scope = { thread_id: 'thread-1', runtime: 'agents' };
			const text = (delta: string) => ({ type: 'text-delta', delta }) as never;

			it('sends the run events of a completed turn, without the reply text', async () => {
				const { provider, telemetry } = setup();

				const handle = await provider.prepareTurn(startTurn());
				handle.onChunk?.(text('Your digest '));
				handle.onChunk?.(text('is ready.'));
				await handle.onSettled?.({ executionId: 'exec-1', status: 'completed' });

				expect(telemetry.track.mock.calls).toStrictEqual([
					['Builder sent message', scope],
					['Builder satisfied user intent', scope],
					[
						'instance_ai_run_finished',
						{
							...scope,
							run_id: 'run-1',
							model_id: 'anthropic/claude-sonnet',
							status: 'completed',
							user_id: user.id,
						},
					],
				]);
			});

			it('sends an intermediate message event for a suspended turn that wrote text', async () => {
				const { provider, telemetry } = setup();

				const handle = await provider.prepareTurn(startTurn());
				handle.onChunk?.(text('One question first.'));
				await handle.onSettled?.({ executionId: 'exec-1', status: 'suspended' });

				expect(telemetry.track.mock.calls).toEqual([
					['Builder sent message', { ...scope, is_intermediate: true }],
				]);
			});

			it('sends only the run end of a cancelled turn, with the prompt version of the turn', async () => {
				const { provider, telemetry, environment } = setup();
				Object.assign(environment.orchestrationContext, {
					promptConfiguration: { version: 'default@1' },
				});

				const handle = await provider.prepareTurn(startTurn());
				await handle.onSettled?.({ executionId: 'exec-1', status: 'cancelled' });

				expect(telemetry.track.mock.calls).toEqual([
					[
						'instance_ai_run_finished',
						expect.objectContaining({ ...scope, status: 'cancelled', prompt_version: 'default@1' }),
					],
				]);
			});

			it('sends the run end of a turn that fails before it starts', async () => {
				const { provider, telemetry, turnEnvironment } = setup();
				turnEnvironment.create.mockRejectedValue(new Error('No sandbox'));
				const run = { ...scope, run_id: 'run-1', user_id: user.id };

				await expect(provider.prepareTurn(startTurn())).rejects.toThrow('No sandbox');

				expect(telemetry.track.mock.calls).toEqual([
					['instance_ai_run_finished', { ...run, status: 'error' }],
					['Builder generation errored', { ...run, error_source: 'exception' }],
				]);
			});

			it.each([
				['stream', true],
				['exception', false],
			] as const)('sends no error text for a turn that errored (%s)', async (source, inStream) => {
				const { provider, telemetry } = setup();
				const error = new Error('Model overloaded');
				const run = {
					...scope,
					run_id: 'run-1',
					model_id: 'anthropic/claude-sonnet',
					user_id: user.id,
				};

				const handle = await provider.prepareTurn(startTurn());
				if (inStream) handle.onChunk?.({ type: 'error', error } as never);
				await handle.onSettled?.({ executionId: 'exec-1', status: 'errored', error });

				expect(telemetry.track.mock.calls).toStrictEqual([
					['instance_ai_run_finished', { ...run, status: 'error' }],
					['Builder generation errored', { ...run, error_source: source }],
				]);
			});

			it('sends the preferences that the turn put into the conversation', async () => {
				const { provider, telemetry, input } = setup();
				input.aiPreferencesTurn = {
					block: '<preferences />',
					payload: {
						preferences: [{ id: 'pref-1', scope: 'user' }],
						renderedLength: 15,
						injectedThisTurn: true,
					} as NonNullable<AssistantTurnInput['aiPreferencesTurn']>['payload'],
				};

				const handle = await provider.prepareTurn(startTurn());
				handle.onChunk?.({
					type: 'finish',
					finishReason: 'stop',
					usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
				} as never);
				await handle.onSettled?.({ executionId: 'exec-1', status: 'suspended' });

				expect(telemetry.track.mock.calls).toEqual([
					[
						TELEMETRY_EVENT.CONTEXT.PREFERENCES_APPLIED_TO_TURN,
						expect.objectContaining({
							...scope,
							user_id: user.id,
							run_id: 'run-1',
							count: 1,
							preference_ids: ['pref-1'],
							turn_latency_ms: expect.any(Number),
							turn_token_count: 100,
						}),
					],
				]);
			});
		});

		it('records the tokens of the turn as Assistant usage', async () => {
			const { provider, usageService } = setup();

			const handle = await provider.prepareTurn(startTurn());
			handle.onChunk?.({
				type: 'finish',
				finishReason: 'stop',
				model: 'anthropic/claude-sonnet',
				usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
			} as never);
			await handle.onSettled?.({ executionId: 'exec-1', status: 'completed' });

			expect(usageService.recordTokens).toHaveBeenCalledWith(
				{ userId: 'user-1', threadId: 'thread-1', projectId: 'project-1' },
				[
					expect.objectContaining({
						model: 'anthropic/claude-sonnet',
						uncachedInput: 100,
						output: 20,
					}),
				],
			);
		});

		describe('"Builder asked for input" telemetry', () => {
			function card(requestId: string, extra: Record<string, unknown> = {}) {
				return { requestId, message: 'Delete the workflow?', severity: 'destructive', ...extra };
			}

			function suspended(toolCallId: string, suspendPayload: unknown) {
				return {
					type: 'tool-call-suspended',
					runId: 'agent-run-1',
					toolCallId,
					toolName: 'workflows',
					suspendPayload,
				} as never;
			}

			function resumeTurn(
				openSuspensions: SystemAgentResumeTurn['openSuspensions'],
			): SystemAgentResumeTurn<AssistantSandboxLease> {
				const start = startTurn();
				const checkpointStore = mock<SystemAgentStartTurn['checkpointStore']>();
				return {
					type: 'resume',
					user,
					thread,
					resourceId: start.resourceId,
					abortSignal: start.abortSignal,
					cloudBrowserSupported: true,
					emitHostEvent: start.emitHostEvent,
					emitTransientHostEvent: start.emitTransientHostEvent,
					memory: start.memory,
					checkpointStore,
					sessionGrants: start.sessionGrants,
					readFile: vi.fn(async () => undefined),
					readFileBinary: vi.fn(async () => undefined),
					storeWorkflowFile: vi.fn(async () => undefined),
					startBackgroundJob: vi.fn(),
					listRunningBackgroundJobs: vi.fn(async () => []),
					cancelBackgroundJob: vi.fn(),
					runId: 'agent-run-1',
					toolCallId: 'tc-1',
					checkpointHostMetadata: { assistantTurn: { runId: 'run-1', messageGroupId: 'mg-1' } },
					openSuspensions,
					resumeData: { approved: true },
				};
			}

			function open(
				toolCallId: string,
				suspendPayload: unknown,
			): SystemAgentResumeTurn['openSuspensions'][number] {
				return { toolCallId, toolName: 'workflows', suspendPayload };
			}

			it('records a resumed turn as the answer to its card, not as a new message', async () => {
				const { provider, usageService, eventService } = setup();

				const handle = await provider.prepareTurn(resumeTurn([open('tc-1', card('req-1'))]));
				handle.onExecutionStarted?.('exec-1');
				await handle.onSettled?.({ executionId: 'exec-1', status: 'completed' });

				expect(usageService.recordAction).toHaveBeenCalledTimes(1);
				expect(usageService.recordAction).toHaveBeenCalledWith(
					{ userId: 'user-1', threadId: 'thread-1', projectId: 'project-1' },
					{ type: 'card-answered', data: { toolName: 'workflows', approved: true } },
				);
				expect(eventService.emit).toHaveBeenCalledWith('assistant-approval-decided', {
					user: expect.objectContaining({ id: 'user-1' }),
					threadId: 'thread-1',
					runId: 'run-1',
					projectId: 'project-1',
					toolName: 'workflows',
					approved: true,
					scope: 'once',
					decidedBy: 'user',
				});
				expect(eventService.emit).not.toHaveBeenCalledWith(
					'assistant-message-sent',
					expect.anything(),
				);
			});

			it('records an "always allow" answer as a session approval', async () => {
				const { provider, eventService } = setup();

				const handle = await provider.prepareTurn({
					...resumeTurn([open('tc-1', card('req-1'))]),
					resumeData: { approved: true, scope: 'session' },
				});
				handle.onExecutionStarted?.('exec-1');

				expect(eventService.emit).toHaveBeenCalledWith(
					'assistant-approval-decided',
					expect.objectContaining({ approved: true, scope: 'session', decidedBy: 'user' }),
				);
			});

			it('records no approval when the runtime does not admit the answer', async () => {
				const { provider, eventService } = setup();

				// The runtime rejects the turn, for example a second answer to the same card.
				await provider.prepareTurn(resumeTurn([open('tc-1', card('req-1'))]));

				expect(eventService.emit).not.toHaveBeenCalledWith(
					'assistant-approval-decided',
					expect.anything(),
				);
			});

			it('records no approval for the answer to a card that collects input', async () => {
				const { provider, eventService } = setup();

				const handle = await provider.prepareTurn({
					...resumeTurn([open('tc-1', { requestId: 'req-1', inputType: 'text' })]),
					resumeData: { approved: false },
				});
				handle.onExecutionStarted?.('exec-1');

				expect(eventService.emit).not.toHaveBeenCalledWith(
					'assistant-approval-decided',
					expect.anything(),
				);
			});

			it('records a message that the user types while a card waits', async () => {
				const { provider, usageService } = setup();

				await provider.prepareTurn({
					...resumeTurn([open('tc-1', card('req-1'))]),
					resumeData: { _type: 'agent.cancellation', message: 'Use Slack instead' },
				});

				expect(usageService.recordAction).toHaveBeenCalledWith(expect.anything(), {
					type: 'message-sent',
				});
			});

			it('records the tokens of a resumed turn', async () => {
				const { provider, usageService } = setup();

				const handle = await provider.prepareTurn(resumeTurn([]));
				handle.onChunk?.({
					type: 'finish',
					finishReason: 'stop',
					model: 'anthropic/claude-sonnet',
					usage: { promptTokens: 40, completionTokens: 4, totalTokens: 44 },
				} as never);
				await handle.onSettled?.({ executionId: 'exec-1', status: 'completed' });

				expect(usageService.recordTokens).toHaveBeenCalledWith(
					expect.objectContaining({ threadId: 'thread-1' }),
					[expect.objectContaining({ uncachedInput: 40, output: 4 })],
				);
			});

			it('sends one event for each new Assistant card, with the request id as input id', async () => {
				const { provider, telemetry } = setup();

				const handle = await provider.prepareTurn(startTurn());
				handle.onChunk?.(suspended('tc-1', card('req-1')));
				handle.onChunk?.(
					suspended('tc-2', card('req-2', { inputType: 'questions', questions: [{}, {}] })),
				);

				expect(telemetry.track).toHaveBeenCalledTimes(2);
				expect(telemetry.track).toHaveBeenNthCalledWith(
					1,
					TELEMETRY_EVENT.INSTANCE_AI.BUILDER_ASKED_FOR_INPUT,
					{
						user_id: 'user-1',
						thread_id: 'thread-1',
						input_thread_id: 'req-1',
						type: 'approval',
						num_steps: 1,
						contains_templated_cred: false,
						tool_call_id: 'tc-1',
						tool_name: 'workflows',
						severity: 'destructive',
						runtime: 'agents',
					},
				);
				expect(telemetry.track).toHaveBeenNthCalledWith(
					2,
					TELEMETRY_EVENT.INSTANCE_AI.BUILDER_ASKED_FOR_INPUT,
					expect.objectContaining({ input_thread_id: 'req-2', type: 'questions', num_steps: 2 }),
				);
			});

			it('sends no event for a suspension that is not an Assistant card', async () => {
				const { provider, telemetry } = setup();

				const handle = await provider.prepareTurn(startTurn());
				handle.onChunk?.(suspended('tc-1', { toolName: 'notion_search', args: {} }));

				expect(telemetry.track).not.toHaveBeenCalled();
			});

			it('does not count an open sibling card again when another card is answered', async () => {
				const { provider, telemetry } = setup();
				const turn = resumeTurn([open('tc-1', card('req-1')), open('tc-2', card('req-2'))]);

				const handle = await provider.prepareTurn(turn);
				// The runtime sends the open sibling again, with the same payload.
				handle.onChunk?.(suspended('tc-2', card('req-2')));

				expect(turn.checkpointStore.load).not.toHaveBeenCalled();
				expect(telemetry.track).not.toHaveBeenCalled();
			});

			it('does not count the open cards again when a resume sends all of them back', async () => {
				const { provider, telemetry } = setup();
				const turn = resumeTurn([open('tc-1', card('req-1')), open('tc-2', card('req-2'))]);

				const handle = await provider.prepareTurn(turn);
				// A failed cancellation cleanup keeps every pending card, the answered one too.
				handle.onChunk?.(suspended('tc-1', card('req-1')));
				handle.onChunk?.(suspended('tc-2', card('req-2')));

				expect(telemetry.track).not.toHaveBeenCalled();
			});

			it('counts a new card that the resumed tool shows', async () => {
				const { provider, telemetry } = setup();
				const turn = resumeTurn([open('tc-1', card('req-1'))]);

				const handle = await provider.prepareTurn(turn);
				handle.onChunk?.(suspended('tc-1', card('req-3')));

				expect(telemetry.track).toHaveBeenCalledWith(
					TELEMETRY_EVENT.INSTANCE_AI.BUILDER_ASKED_FOR_INPUT,
					expect.objectContaining({ input_thread_id: 'req-3', runtime: 'agents' }),
				);
			});

			it('sends the approval mode of the run', async () => {
				const { provider, telemetry, environment } = setup();
				environment.context.approvalMode = 'auto';

				const handle = await provider.prepareTurn(startTurn());
				handle.onChunk?.(suspended('tc-1', card('req-1')));

				expect(telemetry.track).toHaveBeenCalledWith(
					TELEMETRY_EVENT.INSTANCE_AI.BUILDER_ASKED_FOR_INPUT,
					expect.objectContaining({ approval_mode: 'auto' }),
				);
			});
		});

		describe('instance context turn telemetry', () => {
			const injection = { state: 'absent', reason: 'disabled' } as const;

			function contextRows(telemetry: ReturnType<typeof setup>['telemetry']) {
				return telemetry.track.mock.calls
					.filter(
						([event]) => (event as unknown) === TELEMETRY_EVENT.INSTANCE_AI.INSTANCE_CONTEXT_TURN,
					)
					.map(([, properties]) => properties);
			}

			function resumeOf(
				start: SystemAgentStartTurn<AssistantSandboxLease>,
			): SystemAgentResumeTurn<AssistantSandboxLease> {
				return {
					type: 'resume',
					user,
					thread,
					resourceId: start.resourceId,
					abortSignal: start.abortSignal,
					cloudBrowserSupported: true,
					emitHostEvent: start.emitHostEvent,
					emitTransientHostEvent: start.emitTransientHostEvent,
					memory: start.memory,
					checkpointStore: start.checkpointStore,
					sessionGrants: start.sessionGrants,
					readFile: vi.fn(async () => undefined),
					readFileBinary: vi.fn(async () => undefined),
					storeWorkflowFile: vi.fn(async () => undefined),
					startBackgroundJob: vi.fn(),
					listRunningBackgroundJobs: vi.fn(async () => []),
					cancelBackgroundJob: vi.fn(),
					runId: 'agent-run-1',
					toolCallId: 'tc-1',
					checkpointHostMetadata: { assistantTurn: { runId: 'run-1', messageGroupId: 'mg-1' } },
					openSuspensions: [{ toolCallId: 'tc-1', toolName: 'ask-user', suspendPayload: {} }],
					resumeData: { approved: true },
				};
			}

			it('reports each segment of a suspended turn with the Agents runtime', async () => {
				const { provider, telemetry, turnInput, input, environment } = setup();
				environment.instanceContextEnabled = false;
				environment.nodeUsageEnabled = true;
				turnInput.buildInput.mockImplementation(async (_environment, _runtime, params) => {
					params.onInstanceContextInjection?.(injection);
					return input;
				});
				const start = startTurn({ memory: createMemory() });

				const startHandle = await provider.prepareTurn(start);
				startHandle.onChunk?.({
					type: 'tool-call',
					toolCallId: 'tc-1',
					toolName: 'ask-user',
					input: {},
				});
				startHandle.onChunk?.({
					type: 'finish',
					finishReason: 'tool-calls',
					model: 'anthropic/claude-sonnet',
					usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 },
				});
				await startHandle.onSettled?.({ executionId: 'exec-1', status: 'suspended' });

				const resumeHandle = await provider.prepareTurn(resumeOf(start));
				await resumeHandle.onSettled?.({ executionId: 'exec-2', status: 'completed' });

				const rows = contextRows(telemetry);
				for (const row of rows) {
					expect(
						TELEMETRY_EVENT.INSTANCE_AI.INSTANCE_CONTEXT_TURN.getValidationError(row),
					).toBeNull();
				}
				expect(rows).toEqual([
					expect.objectContaining({
						runtime: 'agents',
						run_id: 'run-1',
						segment: 'suspended',
						status: 'suspended',
						instance_context_enabled: false,
						node_usage_enabled: true,
						block_state: 'absent',
						tool_calls: 1,
						turn_total_tokens: 12,
						hub_skill_snapshot_sequence: 1,
					}),
					expect.objectContaining({
						runtime: 'agents',
						run_id: 'run-1',
						segment: 'resumed',
						status: 'completed',
						instance_context_enabled: false,
						node_usage_enabled: true,
						block_state: 'absent',
						tool_calls: 0,
						hub_skill_snapshot_sequence: 2,
					}),
				]);
				const stored = await start.memory.getThread('thread-1');
				expect(stored?.metadata).not.toHaveProperty('assistantSuspendedContextTurn');
			});
		});

		describe('side-call usage', () => {
			const usage = { promptTokens: 50, completionTokens: 5, totalTokens: 55 };

			it.each(['title', 'episodic'] as const)(
				'claims the %s call against the credits',
				async (task) => {
					const { provider, creditService } = setup();

					const handle = await provider.prepareTurn(startTurn());
					await handle.onSideCallUsage?.({
						task,
						model: 'anthropic/claude-haiku-4-5',
						usage,
						reportId: 'report-1',
					});

					expect(creditService.claimSideCallUsage).toHaveBeenCalledWith(
						user,
						'thread-1',
						`run-1:${task}:report-1`,
						expect.objectContaining({ model: 'anthropic/claude-haiku-4-5', usage }),
						'chat',
						undefined,
					);
				},
			);

			it.each(['title', 'episodic'] as const)(
				'records the tokens of the %s call as Assistant usage',
				async (task) => {
					const { provider, usageService } = setup();

					const handle = await provider.prepareTurn(startTurn());
					await handle.onSideCallUsage?.({
						task,
						model: 'anthropic/claude-haiku-4-5',
						usage,
						reportId: 'report-1',
					});

					expect(usageService.recordTokens).toHaveBeenCalledWith(
						{ userId: 'user-1', threadId: 'thread-1', projectId: 'project-1' },
						[expect.objectContaining({ model: 'anthropic/claude-haiku-4-5', output: 5 })],
					);
				},
			);

			it.each(['observer', 'reflector'] as const)(
				'does not record or claim the %s call, which the memory options record and claim',
				async (task) => {
					const { provider, creditService, usageService } = setup();

					const handle = await provider.prepareTurn(startTurn());
					await handle.onSideCallUsage?.({
						task,
						model: 'anthropic/claude-haiku-4-5',
						usage,
						reportId: 'report-1',
					});

					expect(usageService.recordTokens).not.toHaveBeenCalled();
					expect(creditService.claimSideCallUsage).not.toHaveBeenCalled();
				},
			);
		});

		describe('workflow setup route', () => {
			async function turnWithBuild() {
				const memory = createMemory();
				await saveBuild(memory, outcome());
				return { memory, turn: startTurn({ memory }) };
			}

			it('adds a setup instruction when the agent stops before setup', async () => {
				const { provider } = setup();
				const { memory, turn } = await turnWithBuild();

				const handle = await provider.prepareTurn(turn);
				const instruction = await handle.onCompletingBoundary?.();

				expect(instruction).toMatchObject({ reason: 'workflow_setup' });
				expect(instruction?.content).toContain('"workflowId": "wf-1"');
				expect(await routedAt(memory)).toEqual(expect.any(String));
			});

			it('marks the build when its setup card suspends the turn', async () => {
				const { provider } = setup();
				const { memory, turn } = await turnWithBuild();

				const handle = await provider.prepareTurn(turn);
				handle.onChunk?.({
					type: 'tool-call-suspended',
					runId: 'run-1',
					toolCallId: 'call-1',
					toolName: 'setup_workflow',
					suspendPayload: { workflowId: 'wf-1', setupRequests: [] },
				});
				await handle.onSettled?.({ executionId: 'exec-1', status: 'suspended' });

				expect(await routedAt(memory)).toEqual(expect.any(String));
				const resumed = await provider.prepareTurn(startTurn({ memory }));
				expect(await resumed.onCompletingBoundary?.()).toBeUndefined();
			});

			it('marks the build when the setup panel announces its checklist', async () => {
				const { provider, turnEnvironment } = setup();
				const { memory, turn } = await turnWithBuild();

				await provider.prepareTurn(turn);
				const runtime: AssistantTurnRuntime = turnEnvironment.create.mock.calls[0][1];
				await runtime.markWorkflowSetupHandled?.('wf-1');

				expect(await routedAt(memory)).toEqual(expect.any(String));
			});
		});

		describe('temporary workflows', () => {
			function turnWithMarkedWorkflows() {
				return startTurn({
					memory: mock<SystemAgentStartTurn['memory']>({
						getThread: vi.fn(async () => ({
							id: 'thread-1',
							resourceId: 'system-chat:user-1',
							metadata: { assistantTemporaryWorkflowIds: ['wf-1', 'wf-2'] },
						})) as never,
					}),
				});
			}

			it('archives the workflows that the thread still marks when the turn ends', async () => {
				const { provider, archiveIfAiTemporary } = setup();

				const handle = await provider.prepareTurn(turnWithMarkedWorkflows());
				await handle.onSettled?.({ executionId: 'exec-1', status: 'completed' });

				expect(archiveIfAiTemporary).toHaveBeenCalledWith('wf-1');
				expect(archiveIfAiTemporary).toHaveBeenCalledWith('wf-2');
			});

			it('tells the chat which workflows it archived', async () => {
				const { provider, archiveIfAiTemporary } = setup();
				archiveIfAiTemporary.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
				const turn = turnWithMarkedWorkflows();

				const handle = await provider.prepareTurn(turn);
				await handle.onSettled?.({ executionId: 'exec-1', status: 'completed' });

				expect(turn.emitHostEvent).toHaveBeenCalledWith(
					ASSISTANT_WORKFLOWS_ARCHIVED_EVENT,
					{ workflowIds: ['wf-1'] },
					{ key: 'turn' },
				);
			});

			it('sends no archived event when it archived nothing', async () => {
				const { provider, archiveIfAiTemporary } = setup();
				archiveIfAiTemporary.mockResolvedValue(false);
				const turn = turnWithMarkedWorkflows();

				const handle = await provider.prepareTurn(turn);
				await handle.onSettled?.({ executionId: 'exec-1', status: 'completed' });

				expect(turn.emitHostEvent).not.toHaveBeenCalledWith(
					ASSISTANT_WORKFLOWS_ARCHIVED_EVENT,
					expect.anything(),
					expect.anything(),
				);
			});

			it('keeps them while the turn waits for the user', async () => {
				const { provider, archiveIfAiTemporary } = setup();
				const turn = turnWithMarkedWorkflows();

				const handle = await provider.prepareTurn(turn);
				await handle.onSettled?.({ executionId: 'exec-1', status: 'suspended' });

				expect(archiveIfAiTemporary).not.toHaveBeenCalled();
				expect(turn.emitHostEvent).not.toHaveBeenCalled();
			});

			it('drops the marker of a workflow that it cannot archive', async () => {
				const { provider, archiveIfAiTemporary } = setup();
				archiveIfAiTemporary.mockResolvedValueOnce(false);
				const turn = turnWithMarkedWorkflows();

				const handle = await provider.prepareTurn(turn);
				await handle.onSettled?.({ executionId: 'exec-1', status: 'completed' });

				// The store patches through the memory's own `patchThread`, which the type leaves out.
				const { patchThread } = turn.memory as unknown as {
					patchThread: ReturnType<typeof vi.fn>;
				};
				expect(patchThread).toHaveBeenCalledTimes(1);
				const [{ update }] = patchThread.mock.calls[0] as [
					{ update: (thread: unknown) => unknown },
				];
				expect(
					update({
						id: 'thread-1',
						resourceId: 'system-chat:user-1',
						metadata: { assistantTemporaryWorkflowIds: ['wf-1', 'wf-2'] },
					}),
				).toEqual({ metadata: { assistantTemporaryWorkflowIds: ['wf-2'] } });
			});

			it('continues with the next workflow when one archive fails', async () => {
				const { provider, archiveIfAiTemporary } = setup();
				archiveIfAiTemporary.mockRejectedValueOnce(new Error('gone'));

				const handle = await provider.prepareTurn(turnWithMarkedWorkflows());
				await handle.onSettled?.({ executionId: 'exec-1', status: 'errored' });

				expect(archiveIfAiTemporary).toHaveBeenCalledTimes(2);
			});
		});

		describe('formatError', () => {
			it('shows the user-facing text of an error', async () => {
				const { provider } = setup();
				const handle = await provider.prepareTurn(startTurn());

				await expect(handle.formatError?.(new UserError('Pick a project first.'))).resolves.toEqual(
					{
						message: 'Pick a project first.',
					},
				);
			});

			it('shows a credit error with its code', async () => {
				const { provider } = setup();
				const handle = await provider.prepareTurn(startTurn());

				await expect(
					handle.formatError?.(new QuotaExhaustedStreamError(new Error('402'))),
				).resolves.toEqual({
					message: QUOTA_EXHAUSTED_USER_MESSAGE,
					code: 'quota_exhausted',
				});
			});

			it('tells the user to start a new chat when the provider refuses a file', async () => {
				const { provider } = setup();
				const handle = await provider.prepareTurn(startTurn());

				const formatted = await handle.formatError?.(
					new Error('messages.0.content.1.image: image exceeds 10 MB maximum'),
				);

				expect(formatted?.message.toLowerCase()).toContain('new chat');
				expect(formatted?.message.toLowerCase()).not.toContain('left it out');
			});

			it('shows a masked stream failure as a credit error when the credits are used up', async () => {
				const { provider, turnEnvironment } = setup();
				turnEnvironment.assertAssistantCreditsAvailable.mockRejectedValue(
					new QuotaExhaustedStreamError(new Error('Assistant credits exhausted')),
				);
				const handle = await provider.prepareTurn(startTurn());
				const masked = Object.assign(new Error('No output generated'), {
					name: 'AI_NoOutputGeneratedError',
				});

				await expect(handle.formatError?.(masked)).resolves.toMatchObject({
					code: 'quota_exhausted',
				});

				// The turn checks the credits once for each error.
				turnEnvironment.assertAssistantCreditsAvailable.mockResolvedValue(undefined);
				const nextMasked = Object.assign(new Error('No output generated'), {
					name: 'AI_NoOutputGeneratedError',
				});
				await expect(handle.formatError?.(nextMasked)).resolves.not.toHaveProperty('code');
			});

			it('gives a credit error from the turn setup its text and code', async () => {
				const { provider } = setup();

				await expect(
					provider.formatSetupError(
						user,
						new QuotaExhaustedStreamError(new Error('Assistant credits exhausted')),
					),
				).resolves.toEqual({ message: QUOTA_EXHAUSTED_USER_MESSAGE, code: 'quota_exhausted' });
			});
		});

		it('builds a resume turn from the options in the checkpoint, without new input', async () => {
			const { provider, turnEnvironment, turnInput } = setup();
			const start = startTurn();
			const turn: SystemAgentResumeTurn<AssistantSandboxLease> = {
				type: 'resume',
				user,
				thread,
				resourceId: start.resourceId,
				abortSignal: start.abortSignal,
				cloudBrowserSupported: true,
				emitHostEvent: start.emitHostEvent,
				emitTransientHostEvent: start.emitTransientHostEvent,
				memory: start.memory,
				checkpointStore: start.checkpointStore,
				sessionGrants: start.sessionGrants,
				readFile: start.readFile,
				readFileBinary: start.readFileBinary,
				storeWorkflowFile: start.storeWorkflowFile,
				startBackgroundJob: start.startBackgroundJob,
				listRunningBackgroundJobs: start.listRunningBackgroundJobs,
				cancelBackgroundJob: start.cancelBackgroundJob,
				runId: 'agent-run-1',
				toolCallId: 'tool-call-1',
				checkpointHostMetadata: { assistantTurn: { runId: 'run-1', messageGroupId: 'mg-1' } },
				openSuspensions: [],
				resumeData: { approved: true },
			};

			const handle = await provider.prepareTurn(turn);

			expect(turnEnvironment.create).toHaveBeenCalledWith(
				expect.objectContaining({ runId: 'run-1', messageGroupId: 'mg-1' }),
				expect.anything(),
			);
			expect(turnInput.buildInput).not.toHaveBeenCalled();
			expect(handle.input).toBeUndefined();
			expect(handle.runOptions).not.toHaveProperty('titleText');
		});

		describe('tracing', () => {
			function traceMock() {
				const onMemoryTaskEvent = vi.fn();
				const context = { onMemoryTaskEvent } as unknown as AssistantTurnTrace['context'];
				const trace = mock<AssistantTurnTrace>({
					context,
					payload: {
						traceId: 'otel-1',
						langsmithTraceId: 'ls-trace-1',
						langsmithRunId: 'ls-run-1',
					},
				});
				trace.hostMetadata.mockReturnValue({
					assistantTrace: {
						langsmithTraceId: 'ls-trace-1',
						rootRunId: 'ls-run-1',
						actorRunId: 'actor-1',
					},
				});
				trace.tracePromptBuild.mockImplementation(async (_inputs, build) => await build());
				trace.withContext.mockImplementation(async (run) => await run());
				trace.finish.mockResolvedValue(undefined);
				return { trace, context, onMemoryTaskEvent };
			}

			it('runs the turn without a trace when tracing is off', async () => {
				const { provider, agentFactory } = setup();
				const turn = startTurn();

				const handle = await provider.prepareTurn(turn);

				expect(handle.withTurnContext).toBeUndefined();
				expect(handle.hostMetadata).not.toHaveProperty('assistantTrace');
				expect(agentFactory.createAgent.mock.calls[0][2]).not.toHaveProperty('tracing');
				expect(turn.emitHostEvent).not.toHaveBeenCalledWith(
					ASSISTANT_TRACE_EVENT,
					expect.anything(),
					expect.anything(),
				);
			});

			it('traces a start turn through the proxy', async () => {
				const { provider, tracer, turnEnvironment, agentFactory, environment } = setup();
				const proxyConfig = { apiUrl: 'https://proxy/langsmith', getAuthHeaders: vi.fn() };
				const proxyRunConfig = { tracingProxyConfig: proxyConfig };
				turnEnvironment.createProxyRunConfig.mockResolvedValue(proxyRunConfig);
				const { trace, context, onMemoryTaskEvent } = traceMock();
				tracer.startForTurn.mockResolvedValue(trace);
				const turn = startTurn();

				const handle = await provider.prepareTurn(turn);

				expect(tracer.startForTurn).toHaveBeenCalledWith(turn, {
					runId: 'run-1',
					messageGroupId: 'mg-1',
					proxyConfig,
					fileAttachments: [],
					contextAttachments: turnContextAttachments,
					threadArtifacts: undefined,
				});
				// The run and the trace share one proxy token manager.
				expect(turnEnvironment.create.mock.calls[0][0].proxyRunConfig).toBe(proxyRunConfig);
				expect(trace.tracePromptBuild).toHaveBeenCalled();
				expect(trace.startOrchestratorRun).toHaveBeenCalled();
				expect(agentFactory.createAgent.mock.calls[0][2]).toMatchObject({ tracing: context });
				const runtime = turnEnvironment.create.mock.calls[0][1];
				expect(runtime.onMemoryTaskEvent).toBe(onMemoryTaskEvent);
				expect(handle.hostMetadata).toMatchObject({
					assistantTrace: { langsmithTraceId: 'ls-trace-1', actorRunId: 'actor-1' },
				});

				const run = vi.fn(async () => 'done');
				await expect(handle.withTurnContext?.(run)).resolves.toBe('done');
				expect(trace.withContext).toHaveBeenCalledWith(run);

				const chunk = { type: 'text-delta', id: 't-1', delta: 'Hi' } as const;
				handle.onChunk?.(chunk);
				expect(trace.observeChunk).toHaveBeenCalledWith(chunk);

				const outcome = { status: 'completed', executionId: 'exec-1' } as const;
				await handle.onSettled?.(outcome);
				expect(trace.finish).toHaveBeenCalledWith(outcome, environment.modelId);
			});

			it('collects the visible events of the Assistant tools', async () => {
				const { provider, tracer, turnEnvironment } = setup();
				const { trace } = traceMock();
				tracer.startForTurn.mockResolvedValue(trace);

				await provider.prepareTurn(startTurn());
				const runtime = turnEnvironment.create.mock.calls[0][1];
				const event = {
					type: 'tasks-update',
					runId: 'run-1',
					agentId: 'agent-1',
					payload: { tasks: { tasks: [] } },
				} as unknown as Parameters<AssistantTurnTrace['observeEvent']>[0];
				runtime.eventBus.publish('thread-1', event);

				expect(trace.observeEvent).toHaveBeenCalledWith(event);
			});

			it('finishes the trace when the turn setup fails', async () => {
				const { provider, tracer, agentFactory } = setup();
				const { trace } = traceMock();
				tracer.startForTurn.mockResolvedValue(trace);
				const error = new Error('No model');
				agentFactory.createAgent.mockRejectedValue(error);

				await expect(provider.prepareTurn(startTurn())).rejects.toBe(error);

				expect(trace.finish).toHaveBeenCalledWith({ status: 'errored', error });
			});

			it('does not build the prompt of a resumed turn', async () => {
				const { provider, tracer } = setup();
				const { trace } = traceMock();
				tracer.startForTurn.mockResolvedValue(trace);
				const start = startTurn();
				const turn: SystemAgentResumeTurn<AssistantSandboxLease> = {
					type: 'resume',
					user,
					thread,
					resourceId: start.resourceId,
					abortSignal: start.abortSignal,
					cloudBrowserSupported: true,
					emitHostEvent: start.emitHostEvent,
					emitTransientHostEvent: start.emitTransientHostEvent,
					memory: start.memory,
					checkpointStore: start.checkpointStore,
					sessionGrants: start.sessionGrants,
					readFile: start.readFile,
					readFileBinary: start.readFileBinary,
					storeWorkflowFile: start.storeWorkflowFile,
					startBackgroundJob: start.startBackgroundJob,
					listRunningBackgroundJobs: start.listRunningBackgroundJobs,
					cancelBackgroundJob: start.cancelBackgroundJob,
					runId: 'agent-run-1',
					toolCallId: 'tool-call-1',
					checkpointHostMetadata: { assistantTurn: { runId: 'run-1', messageGroupId: 'mg-1' } },
					openSuspensions: [],
					resumeData: { approved: true },
				};

				await provider.prepareTurn(turn);

				expect(tracer.startForTurn).toHaveBeenCalledWith(
					turn,
					expect.objectContaining({ runId: 'run-1', messageGroupId: 'mg-1' }),
				);
				expect(trace.tracePromptBuild).not.toHaveBeenCalled();
				expect(trace.startOrchestratorRun).toHaveBeenCalled();
			});

			describe('attached agent snapshot', () => {
				const agentAttachment = {
					type: 'agent',
					id: 'agent-1',
					projectId: 'project-1',
					name: 'Triage',
				} as const;
				const config = { name: 'Triage', instructions: 'Sort the tickets' };

				function snapshotSetup() {
					const setupResult = setup();
					const { tracer, agentFactory, environment, agent } = setupResult;
					const { trace, context } = traceMock();
					tracer.startForTurn.mockResolvedValue(trace);
					const orchestratorRun = { id: 'orchestrator-run' };
					const snapshotRun = { id: 'snapshot-run' };
					Object.assign(context, {
						actorRun: { id: 'root-run' },
						startChildRun: vi.fn(async () => snapshotRun),
						finishRun: vi.fn(async () => {}),
					});
					trace.startOrchestratorRun.mockImplementation(async () => {
						context.actorRun = orchestratorRun as typeof context.actorRun;
					});
					// Like the real factory, which gives the turn's trace to the domain tools.
					agentFactory.createAgent.mockImplementation(async (env, _runtime, params) => {
						env.orchestrationContext.tracing = params.tracing;
						return agent as unknown as Awaited<ReturnType<AssistantAgentFactory['createAgent']>>;
					});
					const readAgentArtifact = vi.fn(async () => ({
						config,
						skills: {},
						configHash: 'hash-1',
					}));
					environment.orchestrationContext.domainContext = {
						builderDelegate: { readAgentArtifact },
					} as unknown as AssistantTurnEnvironment['orchestrationContext']['domainContext'];
					return { ...setupResult, context, orchestratorRun, snapshotRun, readAgentArtifact };
				}

				it('records the attached agent under the orchestrator span', async () => {
					const { provider, context, orchestratorRun, snapshotRun, readAgentArtifact } =
						snapshotSetup();
					const base = startTurn();

					await provider.prepareTurn(
						startTurn({
							options: {
								...base.options,
								request: {
									attachments: [agentAttachment, { type: 'workflow', id: 'wf-1', name: 'Digest' }],
								},
							},
						}),
					);

					expect(readAgentArtifact).toHaveBeenCalledTimes(1);
					expect(readAgentArtifact).toHaveBeenCalledWith('agent-1');
					expect(context.startChildRun).toHaveBeenCalledWith(
						orchestratorRun,
						expect.objectContaining({
							name: 'agent-snapshot',
							metadata: expect.objectContaining({
								agent_id: 'agent-1',
								snapshot_reason: 'attached',
							}),
						}),
					);
					expect(context.finishRun).toHaveBeenCalledWith(snapshotRun, {
						outputs: {
							agentId: 'agent-1',
							projectId: 'project-1',
							configHash: 'hash-1',
							reason: 'attached',
							config,
							skills: {},
						},
						rawOutputs: true,
					});
				});

				it('does not record the attached agent again when a turn resumes', async () => {
					const { provider, readAgentArtifact } = snapshotSetup();
					const start = startTurn();

					await provider.prepareTurn({
						type: 'resume',
						user,
						thread,
						resourceId: start.resourceId,
						abortSignal: start.abortSignal,
						cloudBrowserSupported: true,
						emitHostEvent: start.emitHostEvent,
						emitTransientHostEvent: start.emitTransientHostEvent,
						memory: start.memory,
						checkpointStore: start.checkpointStore,
						sessionGrants: start.sessionGrants,
						readFile: start.readFile,
						readFileBinary: start.readFileBinary,
						storeWorkflowFile: start.storeWorkflowFile,
						startBackgroundJob: start.startBackgroundJob,
						listRunningBackgroundJobs: start.listRunningBackgroundJobs,
						cancelBackgroundJob: start.cancelBackgroundJob,
						runId: 'agent-run-1',
						toolCallId: 'tool-call-1',
						checkpointHostMetadata: {
							assistantTurn: {
								runId: 'run-1',
								messageGroupId: 'mg-1',
								request: { attachments: [agentAttachment] },
							},
						},
						openSuspensions: [],
						resumeData: { approved: true },
					});

					expect(readAgentArtifact).not.toHaveBeenCalled();
				});
			});
		});

		it('gives the turn the sandbox of its workspace lease', async () => {
			const { provider, turnEnvironment, workspace } = setup();
			const lease: AssistantSandboxLease = {
				config: { enabled: true, provider: 'n8n-sandbox' } as AssistantSandboxLease['config'],
				threadId: 'thread-1',
				user,
			};
			const sandboxWorkspace = { id: 'workspace-1' };
			workspace.getWorkspace.mockResolvedValue(sandboxWorkspace as never);

			await provider.prepareTurn(startTurn({ workspace: lease }));
			const runtime: AssistantTurnRuntime = turnEnvironment.create.mock.calls[0][1];

			await expect(runtime.sandbox.resolveConfig()).resolves.toBe(lease.config);
			await expect(runtime.sandbox.getOrCreateWorkspace({} as never)).resolves.toBe(
				sandboxWorkspace,
			);
		});
	});

	describe('error reports', () => {
		function tracedSetup() {
			const ctx = setup();
			const context = {
				rootRun: { traceId: 'ls-trace-1', otelTraceId: 'otel-1' },
			} as unknown as AssistantTurnTrace['context'];
			const trace = mock<AssistantTurnTrace>({ context });
			trace.tracePromptBuild.mockImplementation(async (_inputs, build) => await build());
			trace.hostMetadata.mockReturnValue({});
			ctx.tracer.startForTurn.mockResolvedValue(trace);
			return { ...ctx, trace };
		}

		const reportedIds = {
			source: 'instance-ai',
			threadId: 'thread-1',
			runId: 'run-1',
			projectId: 'project-1',
			userId: 'user-1',
			agentId: 'orchestrator-run-1',
			messageGroupId: 'mg-1',
			traceId: 'otel-1',
			langsmithTraceId: 'ls-trace-1',
		};

		it('reports a turn that the model stream failed, with the trace ids', async () => {
			const { provider, sentry } = tracedSetup();
			const handle = await provider.prepareTurn(startTurn());
			const error = new Error('overloaded');

			handle.onChunk?.({ type: 'error', error });
			await handle.onSettled?.({ executionId: 'exec-1', status: 'errored', error });

			expect(sentry.error).toHaveBeenCalledTimes(1);
			expect(sentry.error).toHaveBeenCalledWith(error, {
				tags: { component: 'instance-ai-stream', ...reportedIds },
				extra: reportedIds,
				shouldIsolate: true,
			});
		});

		it('reports an error that the run threw as a run failure', async () => {
			const { provider, sentry } = tracedSetup();
			const handle = await provider.prepareTurn(startTurn());
			const error = new Error('tool crashed');

			await handle.onSettled?.({ executionId: 'exec-1', status: 'errored', error });

			expect(sentry.error).toHaveBeenCalledWith(
				error,
				expect.objectContaining({
					tags: expect.objectContaining({
						component: 'instance-ai-run',
						langsmithTraceId: 'ls-trace-1',
					}),
				}),
			);
		});

		it('claims the turn usage when the report fails', async () => {
			const { provider, sentry, creditService, trace } = tracedSetup();
			sentry.error.mockImplementation(() => {
				throw new Error('sentry down');
			});
			const handle = await provider.prepareTurn(startTurn());
			handle.onChunk?.({
				type: 'finish',
				finishReason: 'error',
				model: 'anthropic/claude-sonnet',
				usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
			} as never);
			const outcome = { executionId: 'exec-1', status: 'errored', error: new Error('x') } as const;

			await handle.onSettled?.(outcome);

			expect(sentry.error).toHaveBeenCalled();
			expect(creditService.claimRunUsage).toHaveBeenCalled();
			expect(trace.finish).toHaveBeenCalledWith(outcome, expect.anything());
		});

		it('reports the turn without trace ids when tracing is off', async () => {
			const { provider, sentry } = setup();
			const handle = await provider.prepareTurn(startTurn());
			const error = new Error('tool crashed');

			await handle.onSettled?.({ executionId: 'exec-1', status: 'errored', error });

			const [, context] = sentry.error.mock.calls[0];
			expect(context?.tags).toMatchObject({ component: 'instance-ai-run', runId: 'run-1' });
			expect(context?.tags).not.toHaveProperty('langsmithTraceId');
		});

		it.each(['completed', 'suspended', 'cancelled'] as const)(
			'does not report a %s turn',
			async (status) => {
				const { provider, sentry } = tracedSetup();
				const handle = await provider.prepareTurn(startTurn());

				await handle.onSettled?.({ executionId: 'exec-1', status });

				expect(sentry.error).not.toHaveBeenCalled();
			},
		);

		it('does not report a stream transport failure', async () => {
			const { provider, sentry } = tracedSetup();
			const handle = await provider.prepareTurn(startTurn());
			const error = new ModelStreamStallError(90_000);

			handle.onChunk?.({ type: 'error', error });
			await handle.onSettled?.({ executionId: 'exec-1', status: 'errored', error });

			expect(sentry.error).not.toHaveBeenCalled();
		});

		it('does not report a masked stream failure when the credits are used up', async () => {
			const { provider, sentry, turnEnvironment } = tracedSetup();
			turnEnvironment.assertAssistantCreditsAvailable.mockRejectedValue(
				new QuotaExhaustedStreamError(new Error('Assistant credits exhausted')),
			);
			const handle = await provider.prepareTurn(startTurn());
			const masked = Object.assign(new Error('No output generated'), {
				name: 'AI_NoOutputGeneratedError',
			});

			handle.onChunk?.({ type: 'error', error: masked });
			await expect(handle.formatError?.(masked)).resolves.toMatchObject({
				code: 'quota_exhausted',
			});
			await handle.onSettled?.({ executionId: 'exec-1', status: 'errored', error: masked });

			expect(sentry.error).not.toHaveBeenCalled();
			// The error text and the report share one credit check.
			expect(turnEnvironment.assertAssistantCreditsAvailable).toHaveBeenCalledTimes(1);
		});

		it('reports an error only once for each turn', async () => {
			const { provider, sentry, errorReporter } = tracedSetup();
			const handle = await provider.prepareTurn(startTurn());
			const error = new Error('overloaded');
			// A report from the turn setup that saw the same error first.
			errorReporter.report(error, {
				component: 'instance-ai-observer',
				threadId: 'thread-1',
				runId: 'run-1',
			});

			await handle.onSettled?.({ executionId: 'exec-1', status: 'errored', error });

			expect(sentry.error).toHaveBeenCalledTimes(1);

			// The turn ended, so the next turn of the run reports the error again.
			const next = await provider.prepareTurn(startTurn());
			await next.onSettled?.({ executionId: 'exec-2', status: 'errored', error });
			expect(sentry.error).toHaveBeenCalledTimes(2);
		});

		it('reports a failure of the turn setup, with the trace ids', async () => {
			const { provider, sentry, agentFactory } = tracedSetup();
			const error = new Error('No model');
			agentFactory.createAgent.mockRejectedValue(error);

			await expect(provider.prepareTurn(startTurn())).rejects.toBe(error);

			expect(sentry.error).toHaveBeenCalledWith(error, {
				tags: { component: 'instance-ai-run', ...reportedIds },
				extra: reportedIds,
				shouldIsolate: true,
			});
		});

		it('keeps the setup error and ends the turn when the report fails', async () => {
			const { provider, sentry, agentFactory, errorReporter, trace } = tracedSetup();
			sentry.error.mockImplementation(() => {
				throw new Error('sentry down');
			});
			const endRun = vi.spyOn(errorReporter, 'endRun');
			const error = new Error('No model');
			agentFactory.createAgent.mockRejectedValue(error);

			await expect(provider.prepareTurn(startTurn())).rejects.toBe(error);

			expect(endRun).toHaveBeenCalledWith('run-1', expect.any(Symbol));
			expect(trace.finish).toHaveBeenCalledWith({ status: 'errored', error });
		});

		it('reports a failure of the turn setup before the trace starts', async () => {
			const { provider, sentry, adapterService } = setup();
			const error = new Error('flags down');
			adapterService.resolveExperimentGates.mockRejectedValue(error);

			await expect(provider.prepareTurn(startTurn())).rejects.toBe(error);

			expect(sentry.error).toHaveBeenCalledWith(
				error,
				expect.objectContaining({
					tags: expect.objectContaining({ component: 'instance-ai-run', runId: 'run-1' }),
				}),
			);
		});

		it('does not report a turn setup that the user stopped', async () => {
			const { provider, sentry, agentFactory } = tracedSetup();
			const controller = new AbortController();
			agentFactory.createAgent.mockImplementation(async () => {
				controller.abort();
				throw new Error('aborted');
			});

			await expect(
				provider.prepareTurn(startTurn({ abortSignal: controller.signal })),
			).rejects.toThrow('aborted');

			expect(sentry.error).not.toHaveBeenCalled();
		});

		it('does not report a setup credit error', async () => {
			const { provider, sentry, turnEnvironment } = tracedSetup();
			turnEnvironment.create.mockRejectedValue(
				new QuotaExhaustedStreamError(new Error('Assistant credits exhausted')),
			);

			await expect(provider.prepareTurn(startTurn())).rejects.toThrow();

			expect(sentry.error).not.toHaveBeenCalled();
		});

		it('gives the trace of the turn to the turn setup', async () => {
			const { provider, turnEnvironment, trace } = tracedSetup();

			await provider.prepareTurn(startTurn());

			expect(turnEnvironment.create.mock.calls[0][0].tracing).toBe(trace.context);
		});
	});
});
