import type { BuiltTool } from '@n8n/agents';
import type { AgentJsonConfig } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import type { CredentialsFinderService } from '@n8n/backend-services';
import { AgentsConfig } from '@n8n/config';
import type { User, WorkflowRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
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
import { registerGymSimulationBackend } from '../gym/register-gym-simulation-backend';
import type { SafeTestingFlagGate } from '../safe-testing-flag-gate';
import { SimulationBackendRegistry } from '../simulation-backend-registry';
import { SimulationBlockedError } from '../simulation-session';
import { SimulationSessionService } from '../simulation-session.service';
import type { SimulationBackend } from '../tool-simulation.contracts';

vi.mock('../../json-config/agent-document', () => ({
	toAgentDocument: (schema: AgentJsonConfig) => schema,
}));

const NOT_LOADED = 'The test world did not load on this instance. The server log shows the cause.';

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
	const llmMock = mock<SimulationBackend>({ id: 'llm-mock' });
	const user = mock<User>({ id: 'user-1' });
	const previousAddonPath = process.env.AIGYM_ADDON_PATH;
	let addonDir: string;
	let logger: ReturnType<typeof mockInstance<Logger>>;
	let service: SimulationSessionService;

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
		// The instance has an LLM mock too. The Gym backend must not use it.
		registry.register(llmMock);

		// The instance starts: the module registers the backend and binds the Gym.
		registerGymSimulationBackend();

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

	it('starts the instance without loading the addon', () => {
		expect(logger.error).not.toHaveBeenCalled();
	});

	it('opens the test chat and blocks the tool call as simulator_unavailable', async () => {
		const session = await openTestChat('chat-1');
		const runTool = vi.fn();
		const tool: BuiltTool = {
			name: 'Send_Slack',
			description: 'Send_Slack',
			metadata: { kind: 'node', ...slackNode },
			handler: runTool,
		};

		await expect(
			session.interceptor({ tool, toolCallId: 'tc-1', input: {} }, runTool),
		).rejects.toThrow(SimulationBlockedError);

		expect(session.takeDecision('tc-1')).toEqual({
			route: 'blocked',
			reason: 'simulator_unavailable',
			detail: NOT_LOADED,
		});
		// The tool did not run, so nothing went to Slack.
		expect(runTool).not.toHaveBeenCalled();
		expect(session.worldId).toBeUndefined();
		expect(session.listHeldActions()).toEqual([]);
		// The server log has the cause, one time.
		expect(logger.error).toHaveBeenCalledTimes(1);
		expect(logger.error).toHaveBeenCalledWith(
			'The AI Gym did not load. Agent test chats cannot simulate tools.',
			{ error: expect.stringContaining('aigym.node') },
		);
	});

	it('lists the tool as blocked, with the cause', async () => {
		await openTestChat('chat-2');

		const tools = await service.describeTools('agent-1', 'project-1');

		expect(tools).toEqual([
			{
				toolName: 'Send_Slack',
				kind: 'node',
				testability: 'blocked',
				reason: 'simulator_unavailable',
				detail: NOT_LOADED,
			},
		]);
		// The failed load is final. A later test chat does not load the addon again.
		expect(logger.error).not.toHaveBeenCalled();
	});

	it('does not use the LLM mock in place of the Gym', async () => {
		await openTestChat('chat-3');

		expect(llmMock.openWorld).not.toHaveBeenCalled();
		expect(llmMock.describeTools).not.toHaveBeenCalled();
	});
});
