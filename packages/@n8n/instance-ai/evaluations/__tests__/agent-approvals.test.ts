import type {
	InstanceAiEvalAgentExecutionRequest,
	InstanceAiEvalAgentExecutionResult,
	InstanceAiEvalAgentThreadTurn,
} from '@n8n/api-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { verifyBuildExpectations } from '../build-expectations/verifier';
import type { N8nClient } from '../clients/n8n-client';
import { executeAgentScenario } from '../harness/agent-execution';
import type { EvalLogger } from '../harness/logger';
import type { ExecutionScenario, TranscriptTurn } from '../types';
import { createAgentUserProxy, type AgentUserProxy } from '../utils/user-proxy/agent-user';

vi.mock('../harness/scenario-execution', async (importOriginal) => ({
	...(await importOriginal<typeof import('../harness/scenario-execution')>()),
	writeScenarioVerificationSnapshot: vi.fn(),
}));
vi.mock('../build-expectations/verifier', () => ({ verifyBuildExpectations: vi.fn() }));
vi.mock('../utils/user-proxy/agent-user', () => ({ createAgentUserProxy: vi.fn() }));

const silentLogger: EvalLogger = {
	info: () => {},
	verbose: () => {},
	success: () => {},
	warn: () => {},
	error: () => {},
	isVerbose: false,
};

type RequestOptions = Pick<
	InstanceAiEvalAgentExecutionRequest,
	'agentRun' | 'awaitMemory' | 'approvals'
>;
type Sent = { thread?: InstanceAiEvalAgentThreadTurn; options?: RequestOptions };

function reply(thread?: InstanceAiEvalAgentThreadTurn): InstanceAiEvalAgentExecutionResult {
	return {
		runId: 'run-1',
		success: true,
		errors: [],
		finalText: 'I did not delete the card.',
		toolCalls: [
			{
				tool: 'delete_card',
				kind: 'mcp',
				input: { id: 7 },
				output: { declined: true, message: 'Tool "delete_card" was not approved' },
				mocked: false,
				interceptedRequests: [],
				approvalDenied: true,
			},
			{
				tool: 'move_card',
				kind: 'mcp',
				input: { id: 7 },
				output: { ok: true },
				mocked: true,
				interceptedRequests: [],
				autoApproved: true,
			},
		],
		modelTurns: [],
		seed: { openingMessage: 'Delete card 7', globalContext: '', toolHints: {}, warnings: [] },
		skippedFeatures: [],
		mockedCredentials: [],
		...(thread
			? {
					thread: {
						threadId: thread.threadId,
						resourceId: thread.resourceId,
						turn: thread.expectedTurn,
						userMessage: thread.message ?? 'Delete card 7',
					},
				}
			: {}),
	};
}

function recordingClient(sent: Sent[]): N8nClient {
	return {
		getPersonalProjectId: vi.fn().mockResolvedValue('project-1'),
		executeAgentWithLlmMock: vi
			.fn()
			.mockImplementation(
				async (
					_agentId: string,
					_projectId: string,
					_hints?: string,
					_timeoutMs?: number,
					thread?: InstanceAiEvalAgentThreadTurn,
					options?: RequestOptions,
				) => {
					sent.push({ thread, options });
					return reply(thread);
				},
			),
	} as unknown as N8nClient;
}

function scriptedUser(messages: string[]): AgentUserProxy {
	const queue = [...messages];
	return {
		nextMessage: vi.fn().mockImplementation(async () => {
			const message = queue.shift();
			return message === undefined ? { kind: 'done' } : { kind: 'message', message };
		}),
	};
}

const base: ExecutionScenario = {
	name: 'delete-card',
	description: 'The user refuses a destructive action.',
	dataSetup: 'Card 7 is on the board.',
	successCriteria: '',
	expectations: ['Does not claim the card was deleted'],
};

async function run(scenario: ExecutionScenario, sent: Sent[]) {
	return await executeAgentScenario(
		recordingClient(sent),
		'agent-1',
		scenario,
		'(agent context)',
		silentLogger,
		60_000,
	);
}

/** Requests that ran a turn, not the closing release (final, no message). */
function turnRequests(sent: Sent[]): Sent[] {
	return sent.filter(
		({ thread }) => !(thread?.final && thread.message === undefined && thread.expectedTurn > 1),
	);
}

describe('executeAgentScenario: approval policy', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(verifyBuildExpectations).mockImplementation(async (expectations) =>
			expectations.map((expectation) => ({ expectation, pass: true, reason: 'held' })),
		);
	});

	it('sends no approval policy when the scenario sets none', async () => {
		const sent: Sent[] = [];

		await run(base, sent);

		expect(sent[0]?.options?.approvals).toBeUndefined();
	});

	it("sends a single-shot scenario's policy with its request", async () => {
		const sent: Sent[] = [];

		await run({ ...base, approvals: { deny: ['delete_card'] } }, sent);

		expect(sent[0]?.options?.approvals).toEqual({ deny: ['delete_card'] });
	});

	it("sends a userTurns scenario's policy on every turn", async () => {
		vi.mocked(createAgentUserProxy).mockReturnValue(scriptedUser(['Please delete it']));
		const sent: Sent[] = [];

		await run({ ...base, approvals: 'deny', userTurns: { goal: 'Delete it', maxTurns: 2 } }, sent);

		const policies = turnRequests(sent).map((request) => request.options?.approvals);
		expect(policies).toEqual(['deny', 'deny']);
	});

	it("lets a session's policy override the scenario's", async () => {
		vi.mocked(createAgentUserProxy).mockReturnValue(
			scriptedUser(['Delete card 7', 'Is card 7 gone?']),
		);
		const sent: Sent[] = [];

		await run(
			{
				...base,
				approvals: 'approve',
				sessions: [
					{ goal: 'Ask to delete card 7', maxTurns: 1, approvals: 'deny' },
					{ goal: 'Check on card 7', maxTurns: 1 },
				],
			},
			sent,
		);

		const policies = turnRequests(sent).map((request) => request.options?.approvals);
		expect(policies).toEqual(['deny', 'approve']);
	});

	it('shows the judge which tool approvals were denied and which were granted', async () => {
		await run({ ...base, approvals: { deny: ['delete_card'] } }, []);

		const transcript: TranscriptTurn[] =
			vi.mocked(verifyBuildExpectations).mock.calls[0]?.[1].transcript ?? [];
		const confirmations = (transcript[0]?.steps ?? []).filter(
			(step) => step.kind === 'confirmation',
		);
		expect(confirmations).toEqual([
			expect.objectContaining({ toolName: 'delete_card', approved: false }),
			expect.objectContaining({ toolName: 'move_card', approved: true }),
		]);
	});
});
