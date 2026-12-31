import type * as agents from '@n8n/agents';
import type { CredentialProvider } from '@n8n/agents';
import type { AgentJsonConfig } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { CustomFetch, HttpTransport, OutboundHttp } from '@n8n/backend-network';
import { AgentsConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import type { WorkflowsInSkillsFlagGate } from '@/modules/skills';
import type { ActiveExecutions } from '@/active-executions';
import type { CredentialsFinderService } from '@n8n/backend-services';
import type { EphemeralNodeExecutor } from '@/node-execution';
import type { OauthService } from '@/oauth/oauth.service';
import type { AiService } from '@/services/ai.service';
import type { CredentialsService } from '@/credentials/credentials.service';
import type { SharedPersonalCredentialsFlagGate } from '@/services/shared-personal-credentials-flag-gate';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { makeKnowledgeAvailabilityService } from '@/modules/knowledge/__tests__/test-utils/knowledge-availability.service';
import type { WorkflowRepository } from '@n8n/db';

import type { AgentChatAttachmentService } from '../agent-chat-attachment.service';
import type { KnowledgeStorageUsageService } from '@/modules/knowledge/files/knowledge-storage-usage.service';
import type { KnowledgeRetrievalService } from '@/modules/knowledge/retrieval/knowledge-retrieval.service';
import { AgentRuntimeReconstructionService } from '../agent-runtime-reconstruction.service';
import { AgentTraceCollectionService } from '../agent-trace-collection.service';
import { ChatIntegrationRegistry } from '../integrations/agent-chat-integration';
import { SubAgentRunner } from '../sub-agents/sub-agent-runner';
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
	name: 'Support Agent',
	model: 'anthropic/claude-sonnet-5-5',
	instructions: 'Help users.',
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
		mock<KnowledgeStorageUsageService>(),
		enabledSharedPersonalCredentialsFlagGate(),
	);

	return { service, workspaceService };
}

function enabledSharedPersonalCredentialsFlagGate(): SharedPersonalCredentialsFlagGate {
	const gate = mock<SharedPersonalCredentialsFlagGate>();
	gate.isEnabled.mockResolvedValue(true);
	return gate;
}

function setup({ allowed = true, canSendFeedback = true } = {}) {
	Container.set(AgentsConfig, mock<AgentsConfig>({ allowReportingTraces: allowed }));
	Container.set(ChatIntegrationRegistry, new ChatIntegrationRegistry());
	Container.set(SubAgentRunner, mock<SubAgentRunner>());
	const traceCollection = mock<AgentTraceCollectionService>();
	traceCollection.canSendFeedback.mockResolvedValue(canSendFeedback);
	Container.set(AgentTraceCollectionService, traceCollection);
	return { traceCollection, ...makeService() };
}

async function reconstruct(
	service: AgentRuntimeReconstructionService,
	runtimeProfile: 'top-level' | 'sub-agent' = 'top-level',
) {
	return await service.reconstructFromResolvedSource({
		config,
		memoryOwnerAgentId: 'agent-1',
		projectId: 'project-1',
		credentialProvider: mock<CredentialProvider>(),
		toolDescriptors: {},
		toolCodeByName: {},
		skills: {},
		runtimeProfile,
		runType: 'production',
		allowBackgroundTasks: false,
		allowPlanTools: false,
	});
}

function attachedTools(): Array<{ name: string }> {
	return builtAgent.tool.mock.calls.flatMap(([tool]) =>
		(Array.isArray(tool) ? tool : [tool]).map((entry) => entry as unknown as { name: string }),
	);
}

describe('AgentRuntimeReconstructionService — send_feedback', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		builtAgent.hasCheckpointStorage.mockReturnValue(true);
	});

	afterEach(() => {
		Container.reset();
	});

	it('attaches send_feedback as an eager tool when the agent collects traces', async () => {
		const { service, traceCollection } = setup();

		await reconstruct(service);

		expect(traceCollection.canSendFeedback).toHaveBeenCalledWith('agent-1');
		expect(attachedTools().map(({ name }) => name)).toContain('send_feedback');
		expect(builtAgent.toolDeferral).toHaveBeenCalledWith({ mode: 'tool-catalog' });
	});

	it('does not attach send_feedback when no feedback can be sent for the agent', async () => {
		const { service } = setup({ canSendFeedback: false });

		await reconstruct(service);

		expect(attachedTools().map(({ name }) => name)).not.toContain('send_feedback');
	});

	it('does not read the agent when the instance does not allow trace reporting', async () => {
		const { service, traceCollection } = setup({ allowed: false });

		await reconstruct(service);

		expect(traceCollection.canSendFeedback).not.toHaveBeenCalled();
		expect(attachedTools().map(({ name }) => name)).not.toContain('send_feedback');
	});

	it('does not attach send_feedback to a sub-agent run', async () => {
		const { service, traceCollection } = setup();

		await reconstruct(service, 'sub-agent');

		expect(traceCollection.canSendFeedback).not.toHaveBeenCalled();
		expect(attachedTools().map(({ name }) => name)).not.toContain('send_feedback');
	});

	it('reports feedback with the agent and project of the run', async () => {
		const { service, traceCollection } = setup();
		await reconstruct(service);
		const feedbackTool = attachedTools().find(
			({ name }) => name === 'send_feedback',
		) as unknown as {
			build(): agents.BuiltTool;
		};

		await feedbackTool.build().handler!(
			{ category: 'bug', severity: 'minor', summary: 'A tool returned a wrong total.' },
			{ runId: 'run-1', persistence: { threadId: 'thread-1', resourceId: 'resource-1' } },
		);

		expect(traceCollection.reportFeedback).toHaveBeenCalledWith(
			expect.objectContaining({
				agentId: 'agent-1',
				projectId: 'project-1',
				threadId: 'thread-1',
				runId: 'run-1',
				category: 'bug',
			}),
		);
	});
});
