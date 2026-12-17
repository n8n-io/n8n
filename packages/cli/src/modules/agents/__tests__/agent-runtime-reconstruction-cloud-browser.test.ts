import type * as agents from '@n8n/agents';
import type { CredentialProvider } from '@n8n/agents';
import type { AgentJsonConfig } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { CustomFetch, HttpTransport, OutboundHttp } from '@n8n/backend-network';
import { AgentsConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';
import { z } from 'zod';

import type { WorkflowsInSkillsFlagGate } from '@/modules/skills';
import type { ActiveExecutions } from '@/active-executions';
import type { CredentialsFinderService } from '@n8n/backend-services';
import type { EphemeralNodeExecutor } from '@/node-execution';
import type { OauthService } from '@/oauth/oauth.service';
import type { AiService } from '@/services/ai.service';
import type { CredentialsService } from '@/credentials/credentials.service';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { makeKnowledgeAvailabilityService } from '@/modules/knowledge/__tests__/test-utils/knowledge-availability.service';
import type { User, WorkflowRepository } from '@n8n/db';

import type { AgentChatAttachmentService } from '../agent-chat-attachment.service';
import type { KnowledgeRetrievalService } from '@/modules/knowledge/retrieval/knowledge-retrieval.service';
import {
	AgentRuntimeReconstructionService,
	type ReconstructAgentRuntimeParams,
} from '../agent-runtime-reconstruction.service';
import { AgentTraceCollectionService } from '../agent-trace-collection.service';
import { CloudBrowserAvailabilityService } from '../cloud-browser/cloud-browser-availability.service';
import { CloudBrowserSessionManager } from '../cloud-browser/cloud-browser-session-manager';
import { ChatIntegrationRegistry } from '../integrations/agent-chat-integration';
import { SubAgentRunner } from '../sub-agents/sub-agent-runner';
import { SystemAgentRegistry } from '../system-agents/system-agent-registry';
import type { SystemAgentProvider } from '../system-agents/system-agent.types';
import type { AgentKnowledgeUsageTracker } from '../agent-knowledge-usage-tracker';
import type { AgentSandboxRuntimeService } from '../agent-sandbox-runtime.service';
import type { AgentWorkspaceService } from '../agent-workspace.service';
import type { N8NCheckpointStorage } from '../integrations/n8n-checkpoint-storage';
import type { N8nMemory } from '../integrations/n8n-memory';
import type * as FromJsonConfig from '../json-config/from-json-config';
import type { ToolExecutor } from '../json-config/from-json-config';
import type { AgentRepository } from '../repositories/agent.repository';
import type { AgentSecureRuntime } from '../runtime/agent-secure-runtime';
import type { AgentSandboxFilesService } from '../agent-sandbox-files.service';

const builtAgent = mock<agents.Agent>();
builtAgent.hasCheckpointStorage.mockReturnValue(true);
const buildFromJsonMock = vi.fn().mockImplementation(async () => builtAgent);
vi.mock('../json-config/from-json-config', async () => {
	const actual = await vi.importActual<typeof FromJsonConfig>('../json-config/from-json-config');
	return {
		...actual,
		buildFromJson: (...args: unknown[]) => buildFromJsonMock(...args),
	};
});

const config: AgentJsonConfig = {
	name: 'Browser Agent',
	model: 'anthropic/claude-sonnet-5-5',
	instructions: 'Do the task in the browser.',
};

function makeService(sandboxFilesEnabled = false) {
	const secureRuntime = mock<AgentSecureRuntime>();
	secureRuntime.createToolExecutor.mockReturnValue(mock<ToolExecutor>());
	const transport = mock<HttpTransport>();
	transport.asCustomFetch.mockReturnValue(vi.fn() as unknown as CustomFetch);
	const outboundHttp = mock<OutboundHttp>();
	outboundHttp.transport.mockReturnValue(transport);

	const sandboxRuntimeService = mock<AgentSandboxRuntimeService>();
	sandboxRuntimeService.isEnabled.mockReturnValue(false);
	const workspaceService = mock<AgentWorkspaceService>();
	const knowledgeRetriever = mock<KnowledgeRetrievalService>();
	knowledgeRetriever.hasFiles.mockResolvedValue(false);

	const service = new AgentRuntimeReconstructionService(
		mock<Logger>(),
		mock<AgentRepository>(),
		mock<ActiveExecutions>(),
		mock<WorkflowRepository>(),
		mock<N8NCheckpointStorage>(),
		secureRuntime,
		mock<EphemeralNodeExecutor>(),
		mock<N8nMemory>(),
		mock<OauthService>(),
		mock(),
		sandboxRuntimeService,
		mock<AiService>(),
		outboundHttp,
		workspaceService,
		knowledgeRetriever,
		mock<CredentialsFinderService>(),
		mock<WorkflowFinderService>(),
		mock<AgentChatAttachmentService>(),
		mock<CredentialsService>(),
		mock<AgentKnowledgeUsageTracker>(),
		makeKnowledgeAvailabilityService(),
		mock<AgentSandboxFilesService>({
			isEnabled: vi.fn().mockResolvedValue(sandboxFilesEnabled),
		}),
		mock<WorkflowsInSkillsFlagGate>(),
	);

	return { service, workspaceService };
}

function setup({ available = true } = {}) {
	Container.set(AgentsConfig, mock<AgentsConfig>({ allowReportingTraces: false }));
	Container.set(ChatIntegrationRegistry, new ChatIntegrationRegistry());
	Container.set(SubAgentRunner, mock<SubAgentRunner>());
	Container.set(AgentTraceCollectionService, mock<AgentTraceCollectionService>());
	Container.set(CloudBrowserSessionManager, mock<CloudBrowserSessionManager>());
	const availability = mock<CloudBrowserAvailabilityService>();
	availability.isAvailableForAgent.mockResolvedValue(available);
	Container.set(CloudBrowserAvailabilityService, availability);
	const systemAgents = new SystemAgentRegistry();
	systemAgents.register(mock<SystemAgentProvider>({ agentId: 'assistant' }));
	Container.set(SystemAgentRegistry, systemAgents);
	return { availability, ...makeService() };
}

async function reconstruct(
	service: AgentRuntimeReconstructionService,
	{
		runtimeProfile = 'sub-agent',
		parentAgentId = 'assistant',
		run = {},
	}: {
		runtimeProfile?: 'top-level' | 'sub-agent' | 'inline';
		parentAgentId?: string;
		/** What the run knows about its user, its parent thread and its background job. */
		run?: Pick<ReconstructAgentRuntimeParams, 'user' | 'parentThreadId' | 'backgroundJobId'>;
	} = {},
) {
	return await service.reconstructFromResolvedSource({
		config,
		memoryOwnerAgentId: 'browser-agent',
		parentAgentIdForDelegation: parentAgentId,
		projectId: 'project-1',
		credentialProvider: mock<CredentialProvider>(),
		toolDescriptors: {},
		toolCodeByName: {},
		skills: {},
		runtimeProfile,
		runType: 'production',
		allowBackgroundTasks: false,
		allowPlanTools: false,
		...run,
	});
}

function attachedToolNames(): string[] {
	return builtAgent.tool.mock.calls.flatMap(([tool]) =>
		(Array.isArray(tool) ? tool : [tool]).map(
			(entry) => (entry as unknown as { name: string }).name,
		),
	);
}

function deferredToolNames(): string[] {
	return builtAgent.deferredTool.mock.calls.flatMap(([tool]) =>
		(Array.isArray(tool) ? tool : [tool]).map(
			(entry) => (entry as unknown as { name: string }).name,
		),
	);
}

describe('AgentRuntimeReconstructionService — cloud browser', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		builtAgent.hasCheckpointStorage.mockReturnValue(true);
	});

	afterEach(() => {
		Container.reset();
	});

	it('attaches the browser tools, with the start tool eager and the rest deferred, when the cloud browser is available for the run', async () => {
		const { service, availability } = setup();

		await reconstruct(service);

		expect(availability.isAvailableForAgent).toHaveBeenCalledWith({
			rootAgentId: 'assistant',
			agentId: 'browser-agent',
		});
		expect(attachedToolNames()).toContain('browser_start_session');
		expect(attachedToolNames()).not.toContain('browser_navigate');
		expect(deferredToolNames()).toEqual(
			expect.arrayContaining(['browser_navigate', 'browser_click']),
		);
		expect(builtAgent.toolDeferral).toHaveBeenCalledWith({ mode: 'tool-catalog' });
	});

	it('checks availability again when the run opens a session', async () => {
		const { service, availability } = setup();
		await reconstruct(service);
		const startTool = builtAgent.tool.mock.calls
			.flatMap(([tool]) => (Array.isArray(tool) ? tool : [tool]))
			.find((tool) => (tool as unknown as { name: string }).name === 'browser_start_session') as
			| agents.BuiltTool
			| undefined;
		availability.isAvailableForAgent.mockClear();
		availability.isAvailableForAgent.mockResolvedValue(false);

		const call = startTool?.handler?.(
			{ url: 'https://example.com' },
			{
				persistence: { threadId: 'thread-1', resourceId: 'resource-1' },
				hostContext: { requester: { id: 'user-1' } },
			},
		);

		await expect(call).rejects.toThrow('The cloud browser is no longer available');
		expect(availability.isAvailableForAgent).toHaveBeenCalledWith({
			rootAgentId: 'assistant',
			agentId: 'browser-agent',
		});
		expect(Container.get(CloudBrowserSessionManager).start).not.toHaveBeenCalled();
	});

	it('lets the system agent name who pays for a session, with the thread that delegated the run', async () => {
		const { service } = setup();
		const systemAgents = new SystemAgentRegistry();
		const cloudBrowserSessionAttribution = vi.fn(() => ({
			instanceAiThreadId: 'parent-thread-1',
			instanceAiTaskId: 'thread-1',
		}));
		systemAgents.register(
			mock<SystemAgentProvider>({ agentId: 'assistant', cloudBrowserSessionAttribution }),
		);
		Container.set(SystemAgentRegistry, systemAgents);
		const sessions = Container.get(CloudBrowserSessionManager);
		vi.mocked(sessions.start).mockRejectedValue(new Error('stop here'));
		await service.reconstructFromResolvedSource({
			config,
			memoryOwnerAgentId: 'browser-agent',
			parentAgentIdForDelegation: 'assistant',
			parentThreadId: 'parent-thread-1',
			projectId: 'project-1',
			credentialProvider: mock<CredentialProvider>(),
			toolDescriptors: {},
			toolCodeByName: {},
			skills: {},
			runtimeProfile: 'sub-agent',
			runType: 'production',
			allowBackgroundTasks: false,
			allowPlanTools: false,
		});
		const startTool = builtAgent.tool.mock.calls
			.flatMap(([tool]) => (Array.isArray(tool) ? tool : [tool]))
			.find((tool) => (tool as unknown as { name: string }).name === 'browser_start_session') as
			| agents.BuiltTool
			| undefined;

		await startTool
			?.handler?.(
				{ url: 'https://example.com' },
				{
					persistence: { threadId: 'thread-1', resourceId: 'resource-1' },
					hostContext: { requester: { id: 'user-1' } },
					approvalContext: {
						approvedKeys: new Set([JSON.stringify(['cloud-browser-hostname', 'example.com'])]),
						onDecision: vi.fn(),
					},
				},
			)
			.catch(() => {});

		expect(cloudBrowserSessionAttribution).toHaveBeenCalledWith({
			agentId: 'browser-agent',
			threadId: 'thread-1',
			parentThreadId: 'parent-thread-1',
		});
		expect(sessions.start).toHaveBeenCalledWith(
			expect.objectContaining({
				attribution: { instanceAiThreadId: 'parent-thread-1', instanceAiTaskId: 'thread-1' },
			}),
			expect.anything(),
			expect.anything(),
		);
	});

	it('gives the run no tool that captures secrets or creates credentials when the system agent has no credential policy', async () => {
		const { service } = setup();
		const systemAgents = new SystemAgentRegistry();
		// A provider without the hook. A deep mock would have every hook.
		systemAgents.register({ agentId: 'assistant' } as SystemAgentProvider);
		Container.set(SystemAgentRegistry, systemAgents);

		await reconstruct(service);

		expect(deferredToolNames()).toContain('browser_navigate');
		expect(deferredToolNames()).not.toContain('browser_capture_secret');
		expect(deferredToolNames()).not.toContain('browser_create_credential');
	});

	it('asks the system agent for the policy, and the sessions for the credentials of the run', async () => {
		const { service } = setup();
		const systemAgents = new SystemAgentRegistry();
		const cloudBrowserCredentialPolicy = vi.fn(() => 'require_approval' as const);
		systemAgents.register(
			mock<SystemAgentProvider>({ agentId: 'assistant', cloudBrowserCredentialPolicy }),
		);
		Container.set(SystemAgentRegistry, systemAgents);
		// A session whose toolkit has the create tool, so the call reaches the credential gate.
		const toolkit = {
			tools: [
				{
					name: 'browser_create_credential',
					inputSchema: z.object({}).passthrough(),
					execute: vi.fn(),
					getAffectedResources: vi.fn(),
				},
			],
			connection: {
				getConnection: () => ({ activePageId: 'page-1', adapter: { getPageUrl: () => undefined } }),
			},
		};
		const sessions = Container.get(CloudBrowserSessionManager);
		vi.mocked(sessions.use).mockImplementation(async (_threadId, fn) => await fn(toolkit as never));
		vi.mocked(sessions.getAllowedCredentialsOf).mockReturnValue(undefined);
		await service.reconstructFromResolvedSource({
			config,
			memoryOwnerAgentId: 'browser-agent',
			parentAgentIdForDelegation: 'assistant',
			parentThreadId: 'parent-thread-1',
			projectId: 'project-1',
			credentialProvider: mock<CredentialProvider>(),
			toolDescriptors: {},
			toolCodeByName: {},
			skills: {},
			runtimeProfile: 'sub-agent',
			runType: 'production',
			allowBackgroundTasks: false,
			allowPlanTools: false,
		});
		// The credential tools are deferred, like every browser tool but browser_start_session.
		const createTool = builtAgent.deferredTool.mock.calls
			.flatMap(([tool]) => (Array.isArray(tool) ? tool : [tool]))
			.find((tool) => (tool as unknown as { name: string }).name === 'browser_create_credential') as
			| agents.BuiltTool
			| undefined;

		const call = createTool?.handler?.(
			{ credentialsKey: 'openai', type: 'openAiApi', name: 'OpenAI' },
			{
				persistence: { threadId: 'thread-1', resourceId: 'resource-1' },
				hostContext: { requester: { id: 'user-1' } },
			},
		);

		await expect(call).rejects.toThrow('This task has no credentials to create.');
		expect(cloudBrowserCredentialPolicy).toHaveBeenCalledWith('browser-agent');
		expect(sessions.getAllowedCredentialsOf).toHaveBeenCalledWith('thread-1');
	});

	describe('saved login policy', () => {
		/** Opens a session in a run of the browser sub-agent, and returns the login hooks that it got. */
		async function loginHooksOfSession(
			provider: SystemAgentProvider,
			run?: Pick<ReconstructAgentRuntimeParams, 'user' | 'parentThreadId' | 'backgroundJobId'>,
		) {
			const { service } = setup();
			const systemAgents = new SystemAgentRegistry();
			systemAgents.register(provider);
			Container.set(SystemAgentRegistry, systemAgents);
			const sessions = Container.get(CloudBrowserSessionManager);
			vi.mocked(sessions.start).mockRejectedValue(new Error('stop here'));
			await reconstruct(service, { run });
			const startTool = builtAgent.tool.mock.calls
				.flatMap(([tool]) => (Array.isArray(tool) ? tool : [tool]))
				.find((tool) => (tool as unknown as { name: string }).name === 'browser_start_session') as
				| agents.BuiltTool
				| undefined;
			await startTool
				?.handler?.(
					{ url: 'https://example.com' },
					{
						persistence: { threadId: 'thread-1', resourceId: 'resource-1' },
						hostContext: { requester: { id: 'user-1' } },
						approvalContext: {
							approvedKeys: new Set([JSON.stringify(['cloud-browser-hostname', 'example.com'])]),
							onDecision: vi.fn(),
						},
					},
				)
				.catch(() => {});
			const hooks = vi.mocked(sessions.start).mock.calls[0]?.[2];
			if (!hooks) throw new Error('The session got no login hooks');
			return hooks;
		}

		async function savedLoginPolicyOfSession(provider: SystemAgentProvider) {
			const policy = (await loginHooksOfSession(provider)).isSavedLoginAllowed;
			if (!policy) throw new Error('The session got no saved login policy');
			return policy;
		}

		it('reports what happened to the logins to the system agent, for the agent that runs', async () => {
			const onCloudBrowserLoginsSettled = vi.fn();
			const { reportLoginResults } = await loginHooksOfSession(
				mock<SystemAgentProvider>({ agentId: 'assistant', onCloudBrowserLoginsSettled }),
			);

			await reportLoginResults?.('thread-1', [{ domain: 'github.com', status: 'saved' }]);

			expect(onCloudBrowserLoginsSettled).toHaveBeenCalledWith('browser-agent', 'thread-1', [
				{ domain: 'github.com', status: 'saved' },
			]);
		});

		describe('session events', () => {
			const backgroundRun = {
				backgroundJobId: 'job-1',
				user: mock<User>({ id: 'user-1' }),
				parentThreadId: 'parent-thread-1',
			};

			it('gives each session event to the system agent, with the background job of the run', async () => {
				const onCloudBrowserSessionEvent = vi.fn();
				const { onSessionEvent } = await loginHooksOfSession(
					mock<SystemAgentProvider>({ agentId: 'assistant', onCloudBrowserSessionEvent }),
					backgroundRun,
				);

				onSessionEvent?.({
					type: 'sessionStarted',
					openedWithSavedLogin: true,
					sessionId: 'session-1',
				});
				onSessionEvent?.({
					type: 'userReturnedControl',
					initiatedBy: 'agent',
					sessionId: 'session-1',
				});

				expect(onCloudBrowserSessionEvent.mock.calls).toEqual([
					[
						{
							agentId: 'browser-agent',
							userId: 'user-1',
							parentThreadId: 'parent-thread-1',
							jobId: 'job-1',
							type: 'sessionStarted',
							openedWithSavedLogin: true,
							sessionId: 'session-1',
						},
					],
					[
						{
							agentId: 'browser-agent',
							userId: 'user-1',
							parentThreadId: 'parent-thread-1',
							jobId: 'job-1',
							type: 'userReturnedControl',
							initiatedBy: 'agent',
							sessionId: 'session-1',
						},
					],
				]);
			});

			it.each([
				['no background job', { ...backgroundRun, backgroundJobId: undefined }],
				['no user', { ...backgroundRun, user: undefined }],
				['no parent thread', { ...backgroundRun, parentThreadId: undefined }],
			])('gives no session event to the system agent for a run with %s', async (_, run) => {
				const onCloudBrowserSessionEvent = vi.fn();
				const { onSessionEvent } = await loginHooksOfSession(
					mock<SystemAgentProvider>({ agentId: 'assistant', onCloudBrowserSessionEvent }),
					run,
				);

				onSessionEvent?.({ type: 'userTookControl', sessionId: 'session-1' });

				expect(onCloudBrowserSessionEvent).not.toHaveBeenCalled();
			});

			it('accepts a session event when the system agent does not listen for them', async () => {
				const provider = mock<SystemAgentProvider>({ agentId: 'assistant' });
				// A mock answers every method, so the hook must be removed to be absent.
				provider.onCloudBrowserSessionEvent = undefined;
				const { onSessionEvent } = await loginHooksOfSession(provider, backgroundRun);
				if (!onSessionEvent) throw new Error('The session got no event hook');

				expect(() =>
					onSessionEvent({ type: 'userTookControl', sessionId: 'session-1' }),
				).not.toThrow();
			});
		});

		it('asks the system agent about the site for the agent that runs', async () => {
			const canSaveCloudBrowserLogin = vi.fn(async () => true);
			const isSavedLoginAllowed = await savedLoginPolicyOfSession(
				mock<SystemAgentProvider>({ agentId: 'assistant', canSaveCloudBrowserLogin }),
			);

			await expect(isSavedLoginAllowed('github.com')).resolves.toBe(true);
			expect(canSaveCloudBrowserLogin).toHaveBeenCalledWith('browser-agent', 'github.com');
		});

		it.each([
			['says no', async () => false],
			['fails', async () => await Promise.reject(new Error('settings not loaded'))],
			['gives no clear yes', async () => 'yes' as unknown as boolean],
		])('keeps saved logins off when the system agent %s', async (_, canSaveCloudBrowserLogin) => {
			const isSavedLoginAllowed = await savedLoginPolicyOfSession(
				mock<SystemAgentProvider>({ agentId: 'assistant', canSaveCloudBrowserLogin }),
			);

			await expect(isSavedLoginAllowed('github.com')).resolves.toBe(false);
		});

		it('keeps saved logins off for a system agent without the hook', async () => {
			const provider = mock<SystemAgentProvider>({ agentId: 'assistant' });
			// A mock answers every method, so the hook must be removed to be absent.
			provider.canSaveCloudBrowserLogin = undefined;
			const isSavedLoginAllowed = await savedLoginPolicyOfSession(provider);

			await expect(isSavedLoginAllowed('github.com')).resolves.toBe(false);
		});
	});

	it('takes the agent itself as the root of a run that no agent delegated', async () => {
		const { service, availability } = setup();

		await service.reconstructFromResolvedSource({
			config,
			memoryOwnerAgentId: 'assistant',
			projectId: 'project-1',
			credentialProvider: mock<CredentialProvider>(),
			toolDescriptors: {},
			toolCodeByName: {},
			skills: {},
			runtimeProfile: 'top-level',
			runType: 'production',
			allowBackgroundTasks: false,
			allowPlanTools: false,
		});

		expect(availability.isAvailableForAgent).toHaveBeenCalledWith({
			rootAgentId: 'assistant',
			agentId: 'assistant',
		});
		expect(attachedToolNames()).toContain('browser_start_session');
	});

	it('attaches no browser tool to a run that no system agent started', async () => {
		const { service, availability } = setup();

		await reconstruct(service, { parentAgentId: 'project-agent' });

		expect(availability.isAvailableForAgent).not.toHaveBeenCalled();
		expect(attachedToolNames()).not.toContain('browser_start_session');
		expect(deferredToolNames()).not.toContain('browser_navigate');
	});

	it('attaches no browser tool when the cloud browser is not available for the run', async () => {
		const { service } = setup({ available: false });

		await reconstruct(service);

		expect(attachedToolNames()).not.toContain('browser_start_session');
		expect(deferredToolNames()).not.toContain('browser_navigate');
	});

	it('adds only the start tool to the eager tools of a run with the cloud browser', async () => {
		const { service, availability } = setup({ available: false });
		await reconstruct(service);
		const withoutBrowser = attachedToolNames();
		builtAgent.tool.mockClear();
		builtAgent.deferredTool.mockClear();
		availability.isAvailableForAgent.mockResolvedValue(true);

		await reconstruct(service);

		expect(attachedToolNames()).toEqual(
			expect.arrayContaining([...withoutBrowser, 'browser_start_session']),
		);
		expect(attachedToolNames()).toHaveLength(withoutBrowser.length + 1);
		expect(deferredToolNames()).toContain('browser_navigate');
	});

	it('attaches no browser tool to an agent that a workflow node defines', async () => {
		const { service, availability } = setup();

		await reconstruct(service, { runtimeProfile: 'inline' });

		expect(availability.isAvailableForAgent).not.toHaveBeenCalled();
		expect(attachedToolNames()).not.toContain('browser_start_session');
	});
});
