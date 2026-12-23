import { Agent as RuntimeAgent, Tool } from '@n8n/agents';
import { testDb, testModules } from '@n8n/backend-test-utils';
import { ProjectRepository, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { convertArrayToReadableStream, MockLanguageModelV3 } from 'ai/test';
import { z } from 'zod/v3';

import { AgentExecutionOrchestratorService } from '@/modules/agents/agent-execution-orchestrator.service';
import { AgentMessageQueueConsumer } from '@/modules/agents/agent-message-queue-consumer.service';
import type { BackgroundJobReceipt } from '@/modules/agents/background/agent-background-job.service';
import { N8NCheckpointStorage } from '@/modules/agents/integrations/n8n-checkpoint-storage';
import { N8nMemory } from '@/modules/agents/integrations/n8n-memory';
import { AgentBackgroundJobRepository } from '@/modules/agents/repositories/agent-background-job.repository';
import { SystemAgentExecutionService } from '@/modules/agents/system-agents/system-agent-execution.service';
import { SystemAgentRegistrationService } from '@/modules/agents/system-agents/system-agent-registration.service';
import type {
	SystemAgentEndedBackgroundJob,
	SystemAgentProvider,
	SystemAgentTurn,
	SystemAgentTurnOutcome,
} from '@/modules/agents/system-agents/system-agent.types';

import { createOwner } from '../shared/db/users';

type ModelStreamPart = Awaited<
	ReturnType<MockLanguageModelV3['doStream']>
>['stream'] extends ReadableStream<infer Part>
	? Part
	: never;

const AGENT_ID = 'test-system-agent-with-jobs';
const SUB_AGENT_ID = 'test-instance-sub-agent';
const usage = {
	inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
	outputTokens: { total: 1, text: 1, reasoning: 0 },
};

/** A model that answers with `text`. With `toolName`, its first call asks for that tool. */
function scriptedModel(text: string, toolName?: string) {
	let calls = 0;
	return new MockLanguageModelV3({
		provider: 'mock',
		modelId: 'scripted',
		doStream: async () => {
			const callTool = toolName !== undefined && calls++ === 0;
			return {
				stream: convertArrayToReadableStream<ModelStreamPart>([
					{ type: 'stream-start', warnings: [] },
					...(callTool
						? [{ type: 'tool-call' as const, toolCallId: 'call-1', toolName, input: '{}' }]
						: [
								{ type: 'text-start' as const, id: 'answer' },
								{ type: 'text-delta' as const, id: 'answer', delta: text },
								{ type: 'text-end' as const, id: 'answer' },
							]),
					{
						type: 'finish',
						finishReason: { unified: callTool ? 'tool-calls' : 'stop', raw: undefined },
						usage,
					},
				]),
			};
		},
	});
}

interface Probe {
	/** The message of each turn, in the order the turns started. */
	turnMessages: string[];
	outcomes: SystemAgentTurnOutcome[];
	receipt?: BackgroundJobReceipt;
	modelRequests: Array<{ userId: string; threadId: string }>;
	endedJobs?: SystemAgentEndedBackgroundJob[];
}

describe('System agent background job', () => {
	let probe: Probe;
	let service: SystemAgentExecutionService;
	let owner: User;
	let projectId: string;

	const provider: SystemAgentProvider = {
		agentId: AGENT_ID,
		name: 'Test System Agent',
		subAgents: [
			{
				id: SUB_AGENT_ID,
				name: 'Test Sub-Agent',
				config: {
					name: 'Test Sub-Agent',
					model: '',
					instructions: 'Find what the goal asks for and report it.',
				},
			},
		],
		visibility: 'user',
		authorizeUser: async () => true,
		authorize: async () => true,
		async prepareTurn(turn: SystemAgentTurn) {
			if (turn.type !== 'start') throw new Error('expected a start turn');
			probe.turnMessages.push(turn.message);
			const startTask = new Tool('start_task')
				.description('Start a background task')
				.input(z.object({}))
				.handler(async () => {
					probe.receipt = await turn.startBackgroundJob({
						subAgentId: SUB_AGENT_ID,
						title: 'Find the price',
						goal: 'Find the price of the product.',
					});
					return probe.receipt;
				});
			// Only the turn of the user starts a task. The turn for the result only answers.
			const isUserTurn = probe.turnMessages.length === 1;
			const agent = new RuntimeAgent('Test System Agent')
				.instructions('Start a task when the user asks.')
				.model(scriptedModel('Done', isUserTurn ? 'start_task' : undefined))
				.tool(startTask)
				.memory(Container.get(N8nMemory).getImplementation(AGENT_ID))
				.checkpoint(Container.get(N8NCheckpointStorage).getStorage(AGENT_ID));
			return {
				agent,
				onSettled: async (outcome) => {
					probe.outcomes.push(outcome);
				},
			};
		},
		async resolveSubAgentModel({ user, threadId }) {
			probe.modelRequests.push({ userId: user.id, threadId });
			return { model: scriptedModel('The price is 5 EUR.'), modelId: 'mock/scripted' };
		},
		formatBackgroundJobsMessage({ jobs }) {
			probe.endedJobs = jobs;
			return `The task "${jobs[0].title}" ended: ${jobs[0].result}`;
		},
	};

	beforeAll(async () => {
		await testModules.loadModules(['agents']);
		await testDb.init();
		service = Container.get(SystemAgentExecutionService);
		const registration = Container.get(SystemAgentRegistrationService);
		await registration.register(provider);
		Container.get(AgentMessageQueueConsumer).start();
		owner = await createOwner();
		projectId = (await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(owner.id))
			.id;
	});

	afterAll(async () => {
		Container.get(AgentMessageQueueConsumer).stop();
		await testDb.terminate();
	});

	beforeEach(() => {
		probe = { turnMessages: [], outcomes: [], modelRequests: [] };
	});

	it('runs the sub-agent in the background and gives its result to the agent in a new turn', async () => {
		const thread = await service.createThread({ agentId: AGENT_ID, user: owner, projectId });
		await service.sendMessage({
			agentId: AGENT_ID,
			user: owner,
			threadId: thread.id,
			message: 'Find the price',
		});

		// The wake waits for its debounce delay before it delivers the result.
		await vi.waitFor(() => expect(probe.outcomes).toHaveLength(2), {
			timeout: 30_000,
			interval: 100,
		});

		// The first turn started the job and ended without its result.
		expect(probe.receipt).toEqual({
			status: 'started',
			jobId: expect.any(String),
			childThreadId: expect.any(String),
		});
		expect(probe.outcomes[0].status).toBe('completed');

		// The sub-agent ran on the model that the provider gave for this thread and user.
		expect(probe.modelRequests).toEqual([{ userId: owner.id, threadId: thread.id }]);
		expect(probe.endedJobs).toEqual([
			expect.objectContaining({
				title: 'Find the price',
				status: 'completed',
				subAgentId: SUB_AGENT_ID,
				result: expect.stringContaining('The price is 5 EUR.'),
			}),
		]);

		// The result started a second turn, with the message of the provider.
		expect(probe.turnMessages).toEqual([
			'Find the price',
			expect.stringMatching(/^The task "Find the price" ended: .*The price is 5 EUR\./s),
		]);
		expect(probe.outcomes[1].status).toBe('completed');

		// The result is marked as delivered, so no later wake repeats it.
		const [job] = await Container.get(AgentBackgroundJobRepository).findByParentThread(
			thread.id,
			undefined,
			{},
		);
		expect(job).toMatchObject({ status: 'completed', parentAgentId: AGENT_ID });
		expect(job.notifiedAt).not.toBeNull();

		const history = await Container.get(AgentExecutionOrchestratorService).getConversationHistory({
			threadId: thread.id,
			projectId,
			agentId: AGENT_ID,
			userId: owner.id,
		});
		// The chat shows the reply of the second turn, but not the message that started it.
		expect(history?.messages.map(({ role, content }) => ({ role, content }))).toEqual([
			{ role: 'user', content: [{ type: 'text', text: 'Find the price' }] },
			{
				role: 'assistant',
				content: [
					expect.objectContaining({ type: 'tool-call', toolName: 'start_task' }),
					{ type: 'text', text: 'Done' },
				],
			},
			{ role: 'assistant', content: [{ type: 'text', text: 'Done' }] },
		]);
	}, 40_000);
});
