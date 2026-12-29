import type { FetchFn } from '@n8n/agents';
import { Logger, type ModuleRegistry } from '@n8n/backend-common';
import { mockInstance, mockLogger } from '@n8n/backend-test-utils';
import { mock } from 'vitest-mock-extended';

import type {
	OpenWorldInput,
	SimulationWorld,
} from '@/modules/agents/simulation/tool-simulation.contracts';

import { LlmMockSimulationBackend } from '../llm-mock-simulation-backend';
import { simulatorModel } from './simulator-model.fixture';

mockInstance(Logger);

/** The real mocks and the real agent loop. Only the provider is fake. */

const SEED = { openingMessage: 'hi', globalContext: 'Harbor', toolHints: {} };

type Submission = Record<string, unknown>;

function fakeProvider() {
	/** The prompt of each request for a made-up reply, with the tool results that it carries. */
	const http: string[] = [];
	/** One submission for each turn of the model, or a list of parallel ones. */
	const submissions: Array<Submission | Submission[]> = [];
	const refusal: { status?: number } = {};
	const fetch: FetchFn = async (_input, init) => {
		const body = String(init?.body);
		const reply = (content: object[], stop = 'end_turn') =>
			Response.json({
				id: 'm',
				type: 'message',
				role: 'assistant',
				model: 'm',
				content,
				stop_reason: stop,
				stop_sequence: null,
				usage: { input_tokens: 1, output_tokens: 1 },
			});
		const json = (value: object) => reply([{ type: 'text', text: JSON.stringify(value) }]);
		const { messages } = JSON.parse(body) as { messages: unknown };
		if (body.includes('test data planner')) return json(SEED);
		http.push(JSON.stringify(messages));
		if (refusal.status) {
			return Response.json(
				{ type: 'error', error: { type: 'x', message: 'no' } },
				{ status: refusal.status },
			);
		}
		const next = submissions.shift();
		if (!next) return reply([{ type: 'text', text: 'done' }]);
		const calls = [next].flat().map((input, index) => ({
			type: 'tool_use',
			id: `t${http.length}-${index}`,
			name: 'submit_response',
			input,
		}));
		return reply(calls, 'tool_use');
	};
	return { fetch, http, submissions, refusal };
}

function setup() {
	const provider = fakeProvider();
	const registry = mock<ModuleRegistry>();
	registry.isActive.mockReturnValue(false);
	const input: OpenWorldInput = {
		ownerId: 'user-1',
		testChatId: 'chat-1',
		agent: {
			agentId: 'agent-1',
			projectId: 'project-1',
			name: 'Release bot',
			instructions: 'Post release notes.',
			tools: [{ toolName: 'Tool', kind: 'node', nodeType: 'n8n-nodes-base.slack' }],
		},
		firstMessage: 'Post it',
		model: simulatorModel({
			resolve: async () =>
				await Promise.resolve({
					id: 'anthropic/claude-sonnet-4-5' as const,
					url: 'https://llm.example/v1',
					apiKey: 'agent-key',
				}),
			fetch: provider.fetch,
		}),
	};
	return { ...provider, input, backend: new LlmMockSimulationBackend(mockLogger(), registry) };
}

const call = { toolName: 'Tool', nodeType: 'n8n-nodes-base.slack' };
const send = async (world: SimulationWorld, method: string, url: string, body?: unknown) =>
	await world.handleRequest({ protocol: 'http', method, url, body }, call);

const POST_MESSAGE = 'https://slack.com/api/chat.postMessage';
const HISTORY = 'https://slack.com/api/conversations.history?channel=C042';
const posted = (ts: string, text = 'v2 is out') => ({
	type: 'json',
	body: { ok: true, channel: 'C042', ts, message: { ts, text } },
});

describe('LLM mock of one test chat', () => {
	beforeAll(async () => {
		await import('../agent-execution.service.js');
	}, 60_000);

	describe('asks the model no more than it needs', () => {
		it('stops when the reply is accepted', async () => {
			const { backend, input, submissions, http } = setup();
			const world = await backend.openWorld(input);
			submissions.push(posted('1798369400.000100'));

			await expect(
				send(world, 'POST', POST_MESSAGE, { channel: 'C042', text: 'v2 is out' }),
			).resolves.toMatchObject({ outcome: 'served', body: { ts: '1798369400.000100' } });
			expect(http).toHaveLength(1);
		});

		it('lets the model correct a refused reply before it stops', async () => {
			const { backend, input, submissions, http } = setup();
			const world = await backend.openWorld(input);
			submissions.push({ type: 'text' }, posted('1798369400.000100'));

			await expect(send(world, 'GET', HISTORY)).resolves.toMatchObject({
				body: { ts: '1798369400.000100' },
			});
			expect(http).toHaveLength(2);
			expect(http[1]).toContain('Invalid:');
		});

		it('keeps the first accepted reply when the model submits twice in one turn', async () => {
			const { backend, input, submissions, http } = setup();
			const world = await backend.openWorld(input);
			submissions.push([posted('1798369400.000100'), { type: 'json', body: {} }]);

			await expect(send(world, 'GET', HISTORY)).resolves.toMatchObject({
				body: { ts: '1798369400.000100' },
			});
			expect(http).toHaveLength(1);
		});

		it('takes a corrected reply in the same turn as a refused one', async () => {
			const { backend, input, submissions } = setup();
			const world = await backend.openWorld(input);
			submissions.push([{ type: 'text' }, posted('1798369400.000100')]);

			await expect(send(world, 'GET', HISTORY)).resolves.toMatchObject({
				body: { ts: '1798369400.000100' },
			});
		});

		it('sends one request when the provider refuses the key', async () => {
			const { backend, input, refusal, http } = setup();
			const world = await backend.openWorld(input);
			refusal.status = 401;

			await expect(send(world, 'GET', HISTORY)).resolves.toMatchObject({ outcome: 'unavailable' });
			expect(http).toHaveLength(1);
		});
	});
});
