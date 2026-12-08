import type { BuiltTool } from '@n8n/agents';
import type { AgentJsonConfig } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import type { CredentialsFinderService } from '@n8n/backend-services';
import { AgentsConfig } from '@n8n/config';
import type { User, WorkflowRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import type { INode, IWorkflowExecuteAdditionalData } from 'n8n-workflow';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock } from 'vitest-mock-extended';

import type { AgentSkillRefsService } from '../../agent-skill-refs.service';
import type { ProjectAgent } from '../../entities/agent.entity';
import type { ChatIntegrationRegistry } from '../../integrations/agent-chat-integration';
import type { AgentExecutionThreadRepository } from '../../repositories/agent-execution-thread.repository';
import type { AgentExecutionRepository } from '../../repositories/agent-execution.repository';
import type { AgentRepository } from '../../repositories/agent.repository';
import { GYM_LOAD_FAILED_MESSAGE } from '../gym/packaged-ai-gym';
import { registerGymSimulationBackend } from '../gym/register-gym-simulation-backend';
import type { SafeTestingFlagGate } from '../safe-testing-flag-gate';
import { SimulationBackendRegistry } from '../simulation-backend-registry';
import { FALLBACK_DETAIL } from '../simulation-session';
import { SimulationSessionService } from '../simulation-session.service';
import type {
	SimulatedAgent,
	SimulationBackend,
	SimulationWorld,
} from '../tool-simulation.contracts';

vi.mock('../../json-config/agent-document', () => ({
	toAgentDocument: (schema: AgentJsonConfig) => schema,
}));

const slackNode = {
	nodeType: 'n8n-nodes-base.slack',
	nodeTypeVersion: 2.3,
	nodeParameters: { resource: 'message', operation: 'post', text: 'The release is out' },
};
const agentConfig = {
	name: 'Release bot',
	instructions: 'Tell the team about each release',
	model: 'anthropic/claude-sonnet-4-5',
	tools: [{ type: 'node', name: 'Send_Slack', node: slackNode }],
} as unknown as AgentJsonConfig;

/**
 * The published `@n8n/ai-gym` package is real here, but its native addon is a file that Node
 * cannot load. An instance where the platform package is absent fails in the same place.
 */
describe('a test chat when the addon of the AI Gym does not load', () => {
	const llmMockWorld: SimulationWorld = {
		worldId: 'llm-mock-world',
		backend: 'llm-mock',
		handleRequest: vi.fn(async () => ({
			outcome: 'served' as const,
			source: 'made_up' as const,
			status: 200,
			body: { ok: true },
		})),
	};
	const llmMock: SimulationBackend = {
		id: 'llm-mock',
		describeTools: vi.fn(async (agent: SimulatedAgent) =>
			agent.tools.map((tool) => ({
				toolName: tool.toolName,
				kind: tool.kind,
				testability: 'simulated' as const,
			})),
		),
		openWorld: vi.fn(async () => llmMockWorld),
	};
	const user = mock<User>({ id: 'user-1' });
	const previousAddonPath = process.env.AIGYM_ADDON_PATH;
	let addonDir: string;
	let logger: ReturnType<typeof mockInstance<Logger>>;
	let service: SimulationSessionService;
	let startupErrors: unknown[][];

	beforeAll(() => {
		addonDir = mkdtempSync(path.join(tmpdir(), 'n8n-ai-gym-addon-'));
		const addonPath = path.join(addonDir, 'aigym.node');
		writeFileSync(addonPath, 'not a native addon');
		process.env.AIGYM_ADDON_PATH = addonPath;

		Container.set(AgentsConfig, { simulationBackend: 'gym' } as AgentsConfig);
		Container.set(InstanceSettings, mock<InstanceSettings>({ instanceType: 'main' }));
		logger = mockInstance(Logger);
		logger.scoped.mockReturnValue(logger);
		const registry = new SimulationBackendRegistry();
		Container.set(SimulationBackendRegistry, registry);
		// The instance AI module registers the LLM mock as the fallback of the Gym.
		registry.registerFallback(llmMock);

		// The instance starts: the module registers the backend and binds the Gym, but does not load it.
		registerGymSimulationBackend();
		// Each test restores the mocks, so the startup log is kept here.
		startupErrors = [...logger.error.mock.calls];

		const flagGate = mock<SafeTestingFlagGate>();
		flagGate.isEnabled.mockResolvedValue(true);
		const agentRepository = mock<AgentRepository>();
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: 'agent-1',
			schema: agentConfig,
			tools: {},
			integrations: [],
		} as unknown as ProjectAgent);
		const skillRefs = mock<AgentSkillRefsService>();
		skillRefs.refsForDraft.mockResolvedValue([] as never);
		const threadRepository = mock<AgentExecutionThreadRepository>();
		threadRepository.findTestChatState.mockResolvedValue(undefined);
		threadRepository.markTestChat.mockResolvedValue(true);
		const executionRepository = mock<AgentExecutionRepository>();
		executionRepository.hasFinishedByThread.mockResolvedValue(false);
		const workflowRepository = mock<WorkflowRepository>();
		workflowRepository.findManyByAgentToolReferences.mockResolvedValue([]);
		service = new SimulationSessionService(
			logger,
			flagGate,
			registry,
			agentRepository,
			skillRefs,
			threadRepository,
			executionRepository,
			workflowRepository,
			mock<ChatIntegrationRegistry>(),
			mock<CredentialsFinderService>(),
		);
	});

	afterAll(async () => {
		await service.shutdown();
		Container.reset();
		if (previousAddonPath === undefined) delete process.env.AIGYM_ADDON_PATH;
		else process.env.AIGYM_ADDON_PATH = previousAddonPath;
		rmSync(addonDir, { recursive: true, force: true });
	});

	async function openTestChat(testChatId: string) {
		const session = await service.openForDraftRun({
			user,
			agentId: 'agent-1',
			projectId: 'project-1',
			testChatId,
			message: 'Post the release note',
			testRunRequested: true,
		});
		if (!session) throw new Error('The chat did not open as a test run');
		return session;
	}

	it('does not load the Gym at startup', () => {
		expect(startupErrors).toEqual([]);
	});

	it('runs the test chat on the LLM mock and labels each reply as made up', async () => {
		const session = await openTestChat('chat-1');

		// The first test chat loads the Gym. The load fails, and the cause shows in the log one time.
		expect(logger.error).toHaveBeenCalledTimes(1);
		expect(logger.error).toHaveBeenCalledWith(GYM_LOAD_FAILED_MESSAGE, {
			error: expect.stringContaining('aigym.node'),
		});

		const additionalData = mock<IWorkflowExecuteAdditionalData>();
		session
			.instrumentation()
			.configureToolAdditionalData?.(additionalData, { toolName: 'Send_Slack', toolKind: 'node' });
		const sendToSlack = vi.fn(
			async () =>
				await additionalData.evalLlmMockHandler!(
					{ url: 'https://slack.com/api/chat.postMessage', method: 'POST', body: { text: 'hi' } },
					mock<INode>({ type: slackNode.nodeType, name: 'Send_Slack' }),
				),
		);
		const tool: BuiltTool = {
			name: 'Send_Slack',
			description: 'Send_Slack',
			metadata: { kind: 'node', ...slackNode },
			handler: sendToSlack,
		};

		await expect(
			session.interceptor({ tool, toolCallId: 'tc-1', input: {} }, sendToSlack),
		).resolves.toMatchObject({ statusCode: 200, body: { ok: true } });

		expect(session.takeDecision('tc-1')).toMatchObject({
			route: 'simulated_made_up',
			reason: 'invented_by_llm',
			fallbackReason: 'gym_not_loaded',
			detail: FALLBACK_DETAIL,
		});
		await expect(
			session.interceptor({ tool, toolCallId: 'tc-2', input: {} }, sendToSlack),
		).resolves.toMatchObject({ statusCode: 200 });
		expect(session.takeDecision('tc-2')).toMatchObject({ fallbackReason: 'gym_not_loaded' });

		// The LLM mock answered: nothing went to Slack.
		expect(llmMockWorld.handleRequest).toHaveBeenCalledTimes(2);
		expect(session.worldId).toBe('llm-mock-world');
		await expect(service.activeBackend()).resolves.toBe('llm-mock');
		// One info line for the test chat, and the repeat at debug level.
		const fallbackLog = (calls: unknown[][]) =>
			calls.filter(([message]) => message === 'The LLM mock made up the reply of a test chat call');
		expect(fallbackLog(logger.info.mock.calls)).toEqual([
			[expect.any(String), expect.objectContaining({ reason: 'gym_not_loaded' })],
		]);
		expect(fallbackLog(logger.debug.mock.calls)).toHaveLength(1);
		expect(logger.error).toHaveBeenCalledTimes(1);
	});

	it('does not load the Gym again when a later test chat opens', async () => {
		await openTestChat('chat-2');

		// The failed load is final. A later test chat does not load the addon again.
		expect(logger.error).not.toHaveBeenCalled();
	});
});
