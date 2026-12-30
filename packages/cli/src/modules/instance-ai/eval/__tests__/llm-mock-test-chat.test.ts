import type { FetchFn } from '@n8n/agents';
import { Logger, type ModuleRegistry } from '@n8n/backend-common';
import { mockInstance, mockLogger } from '@n8n/backend-test-utils';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { mock } from 'vitest-mock-extended';

import type {
	OpenWorldInput,
	SimulationWorld,
} from '@/modules/agents/simulation/tool-simulation.contracts';

import { LlmMockSimulationBackend } from '../llm-mock-simulation-backend';
import { simulatorModel } from './simulator-model.fixture';

const loggerInstance = mockInstance(Logger);

/** The real mocks and the real agent loop. Only the provider is fake. */

const SEED = { openingMessage: 'hi', globalContext: 'Harbor', toolHints: {} };
const LIST = {
	tools: [{ name: 'create_page', description: 'Create', inputSchema: { type: 'object' } }],
};

type Submission = Record<string, unknown>;

function fakeProvider() {
	/** The prompt of each request for a made-up reply, with the tool results that it carries. */
	const http: string[] = [];
	const mcp: string[] = [];
	const seeds: string[] = [];
	/** One submission for each turn of the model, or a list of parallel ones. */
	const submissions: Array<Submission | Submission[]> = [];
	const mcpReplies: object[] = [];
	const refusal: { status?: number } = {};
	let gate: { opened: Promise<void>; onHeld: () => void } | undefined;
	/** Holds each later reply until `release`. `held` resolves when `count` replies wait. */
	const hold = (count: number) => {
		const opened = createDeferredPromise();
		const held = createDeferredPromise();
		let waiting = 0;
		gate = {
			opened: opened.promise,
			onHeld: () => {
				if (++waiting === count) held.resolve();
			},
		};
		return { held: held.promise, release: opened.resolve };
	};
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
		if (body.includes('test data planner')) {
			seeds.push(JSON.stringify(messages));
			return json(SEED);
		}
		if (body.includes('design the tool catalog')) return json(LIST);
		if (gate) {
			gate.onHeld();
			await gate.opened;
		}
		if (body.includes('simulate ONE tool')) {
			mcp.push(JSON.stringify(messages));
			return json(mcpReplies.shift() ?? { text: 'done' });
		}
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
	return { fetch, http, mcp, seeds, submissions, mcpReplies, refusal, hold };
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
			tools: [
				{ toolName: 'Tool', kind: 'node', nodeType: 'n8n-nodes-base.slack' },
				{ toolName: 'notes', kind: 'mcp', origin: 'https://mcp.notes.example' },
			],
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
const send = async (
	world: SimulationWorld,
	method: string,
	url: string,
	body?: unknown,
	signal?: AbortSignal,
) => await world.handleRequest({ protocol: 'http', method, url, body }, { ...call, signal });
const callTool = async (world: SimulationWorld, name: string, args: object, signal?: AbortSignal) =>
	await world.handleRequest(
		{
			protocol: 'mcp',
			server: 'notes',
			method: 'POST',
			body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
		},
		{ toolName: 'notes', signal },
	);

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

	describe('remembers what it made up', () => {
		afterEach(() => vi.useRealTimers());

		it('shows the ID of an accepted write to a later read, update and delete', async () => {
			const { backend, input, submissions, http } = setup();
			const world = await backend.openWorld(input);
			submissions.push(posted('1798369400.000100'));
			await send(world, 'POST', POST_MESSAGE, { channel: 'C042', text: 'v2 is out' });

			for (const [method, url] of [
				['GET', HISTORY],
				['POST', 'https://slack.com/api/chat.update'],
				['POST', 'https://slack.com/api/chat.delete'],
			]) {
				submissions.push({ type: 'json', body: { ok: true } });
				await send(world, method, url, method === 'GET' ? undefined : { channel: 'C042' });
				expect(http.at(-1)).toContain('1798369400.000100');
			}
		});

		it('keeps the IDs of a long reply, and hides its secrets', async () => {
			const { backend, input, submissions, http } = setup();
			const world = await backend.openWorld(input);
			submissions.push({
				type: 'json',
				body: {
					intro: 'long text '.repeat(200),
					access_token: 'made-up-secret-value',
					page: {
						blocks: Array.from({ length: 40 }, () => ({ text: 'filler '.repeat(40) })),
						id: '3f8a6c2e-9d14-4b7e-a0c5-6e2f1b8d4a93',
						url: 'https://notes.example/p/3f8a6c2e',
						created_time: '2026-12-27T10:00:00.000Z',
					},
				},
			});
			await send(world, 'POST', 'https://api.notes.example/pages', { title: 'v2' });
			submissions.push({ type: 'json', body: {} });
			await send(world, 'GET', 'https://api.notes.example/search');

			const prompt = http.at(-1) ?? '';
			expect(prompt).toContain('3f8a6c2e-9d14-4b7e-a0c5-6e2f1b8d4a93');
			expect(prompt).toContain('https://notes.example/p/3f8a6c2e');
			expect(prompt).toContain('2026-12-27T10:00:00.000Z');
			expect(prompt).not.toContain('made-up-secret-value');
			expect(prompt).not.toContain('filler '.repeat(15));
		});

		it('keeps the newest writes when there are too many', async () => {
			const { backend, input, submissions, http } = setup();
			const world = await backend.openWorld(input);
			for (let i = 100; i < 140; i++) {
				submissions.push(posted(`1798369400.000${i}`));
				await send(world, 'POST', POST_MESSAGE, { channel: 'C042', text: `note ${i}` });
			}
			submissions.push({ type: 'json', body: { ok: true } });
			await send(world, 'GET', HISTORY);

			const prompt = http.at(-1) ?? '';
			expect(prompt).toContain('note 139');
			expect(prompt).toContain('1798369400.000139');
			expect(prompt).not.toContain('note 100');
			expect(prompt.length).toBeLessThan(12_000);
			const saved = (await backend.saveWorld(world.worldId)) ?? '';
			expect(saved.length).toBeLessThan(8_000);
		});

		it('remembers one entry when parallel calls share a write, also when the first one stops', async () => {
			const { backend, input, submissions, mcpReplies, hold } = setup();
			const world = await backend.openWorld(input);
			await callTool(world, 'list_pages', {});
			// The clock stands still, so a duplicate call must join the first one without a delay.
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
			const { held, release } = hold(2);
			submissions.push(posted('1798369400.000100'));
			mcpReplies.push({ text: 'Created page-77a1' });
			const stop = new AbortController();
			const body = { channel: 'C042', text: 'v2 is out' };
			const calls = [
				async (signal?: AbortSignal) => await send(world, 'POST', POST_MESSAGE, body, signal),
				async (signal?: AbortSignal) =>
					await callTool(world, 'create_page', { title: 'v2' }, signal),
			].flatMap((run) => [run(stop.signal), run(), run()]);
			const ends = Promise.allSettled(calls);
			await held;
			stop.abort();
			release();
			await vi.runAllTimersAsync();

			expect(await ends).toEqual(
				Array(2)
					.fill([
						expect.objectContaining({ status: 'rejected' }),
						...Array(2).fill({
							status: 'fulfilled',
							value: expect.objectContaining({ outcome: 'served' }),
						}),
					])
					.flat(),
			);
			const saved = (await backend.saveWorld(world.worldId)) ?? '';
			expect(saved.match(/chat\.postMessage/g)).toHaveLength(1);
			expect(saved.match(/create_page/g)).toHaveLength(1);
		});

		it('gives each caller an error when a shared write fails while the second one still waits', async () => {
			const { backend, input, hold } = setup();
			const world = await backend.openWorld(input);
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
			// No submission, so the mock wants to log a retry. A log that throws rejects the generation.
			loggerInstance.warn.mockImplementationOnce(() => {
				throw new Error('no log');
			});
			const unhandled = vi.fn();
			process.on('unhandledRejection', unhandled);
			const { held, release } = hold(1);

			const first = send(world, 'POST', POST_MESSAGE, { text: 'Hi' });
			const second = send(world, 'POST', POST_MESSAGE, { text: 'Hi' });
			await held;
			release();
			await first;
			await new Promise((resolve) => setImmediate(resolve));
			await vi.advanceTimersByTimeAsync(1_000);

			await expect(second).resolves.toMatchObject({ outcome: 'unavailable' });
			process.off('unhandledRejection', unhandled);
			expect(unhandled).not.toHaveBeenCalled();
		});

		it('makes a second object for an identical second write, and shows the last write to a read', async () => {
			const { backend, input, submissions, http } = setup();
			const world = await backend.openWorld(input);
			const cell = 'https://sheets.example/values/A1';
			const values = ['A', 'B', 'A'];
			for (const [index, value] of values.entries()) {
				submissions.push(
					{ type: 'json', body: { value, revision: `rev-${index}` } },
					{ type: 'json', body: { value } },
				);
				await expect(send(world, 'PUT', cell, { value })).resolves.toMatchObject({
					body: { revision: `rev-${index}` },
				});
				await expect(send(world, 'GET', cell)).resolves.toMatchObject({ body: { value } });
			}

			const lastRead = http.at(-1) ?? '';
			expect(lastRead.indexOf('rev-1')).toBeLessThan(lastRead.indexOf('rev-2'));
			expect(http).toHaveLength(6);
		});

		it('shows two identical appends as two', async () => {
			const { backend, input, submissions, http, mcpReplies, mcp } = setup();
			const world = await backend.openWorld(input);
			for (let i = 0; i < 2; i++) {
				submissions.push({ type: 'json', body: { ok: true } });
				await send(world, 'POST', 'https://sheets.example/rows', { row: 'A' });
				mcpReplies.push({ text: 'ok' });
				await callTool(world, 'append_row', { row: 'A' });
			}
			submissions.push({ type: 'json', body: { rows: ['A', 'A'] } });
			await send(world, 'GET', 'https://sheets.example/rows');
			await callTool(world, 'get_rows', {});

			expect(http.at(-1)).toContain('[2 times] POST /rows');
			expect(mcp.at(-1)).toContain('[2 times] append_row');
		});

		it('shares an MCP call in progress also when another call started after it', async () => {
			const { backend, input, mcpReplies, mcp, hold } = setup();
			const world = await backend.openWorld(input);
			await callTool(world, 'list_pages', {});
			const { held, release } = hold(2);
			mcpReplies.push({ text: 'one' }, { text: 'two' }, { text: 'three' });
			const calls = ['A', 'B', 'A'].map(
				async (title) => await callTool(world, 'create_page', { title }),
			);
			await held;
			release();
			const [first, , duplicate] = await Promise.all(calls);

			expect(duplicate).toEqual(first);
			expect(mcp).toHaveLength(3);
		});

		it('marks a failed MCP call as failed', async () => {
			const { backend, input, mcpReplies, mcp } = setup();
			const world = await backend.openWorld(input);
			mcpReplies.push({ text: 'Page limit reached', isError: true });
			await callTool(world, 'create_page', { title: 'v2' });
			await callTool(world, 'list_pages', {});

			expect(mcp.at(-1)).toContain('-> error: Page limit reached');
		});

		it('hides a token that the end of a long text cuts', async () => {
			const { backend, input, submissions } = setup();
			const world = await backend.openWorld(input);
			const token = `eyJ${'a'.repeat(300)}.${'b'.repeat(300)}.${'c'.repeat(300)}`;
			submissions.push({ type: 'json', body: { ok: true } });
			await send(world, 'POST', `https://notes.example/pages?x=${'y'.repeat(400)}&next=${token}`, {
				text: `${'z '.repeat(200)}${token}`,
			});

			await expect(backend.saveWorld(world.worldId)).resolves.not.toContain('eyJ');
		});

		it('makes a second object for an identical second MCP call', async () => {
			const { backend, input, mcpReplies } = setup();
			const world = await backend.openWorld(input);
			mcpReplies.push({ text: 'Created page-1' }, { text: 'Created page-2' });

			for (const page of ['page-1', 'page-2']) {
				await expect(callTool(world, 'create_page', { title: 'v2' })).resolves.toMatchObject({
					body: expect.stringContaining(page),
				});
			}
		});

		it('gives the writes and the MCP calls to another main with the saved world', async () => {
			const onA = setup();
			const { backend, input, submissions, mcpReplies } = onA;
			const world = await backend.openWorld(input);
			submissions.push(posted('1798369400.000100'));
			await send(world, 'POST', POST_MESSAGE, { channel: 'C042', text: 'v2 is out' });
			mcpReplies.push({ text: JSON.stringify({ filler: 'x '.repeat(400), id: 'page-77a1' }) });
			await callTool(world, 'create_page', { title: 'v2' });
			const saved = (await backend.saveWorld(world.worldId)) ?? '';

			const onB = setup();
			const restored = await onB.backend.restoreWorld(world.worldId, JSON.parse(saved), onB.input);
			onB.submissions.push({ type: 'json', body: { ok: true } });
			await send(restored, 'GET', HISTORY);
			await callTool(restored, 'get_page', { title: 'v2' });

			expect(onB.http.at(-1)).toContain('1798369400.000100');
			expect(onB.mcp.at(-1)).toContain('page-77a1');
		});

		it('opens a world that was saved without writes, or with writes it cannot read', async () => {
			const { backend, input } = setup();
			const { worldId } = await backend.openWorld(input);
			const saved = JSON.parse((await backend.saveWorld(worldId)) ?? '') as object;
			const old = { ...saved, httpCalls: undefined, mcpCalls: undefined };

			for (const world of [old, { ...old, httpCalls: [[1]], mcpCalls: { notes: 'x' } }]) {
				await expect(backend.restoreWorld(worldId, world, input)).resolves.toMatchObject({
					worldId,
				});
			}
		});
	});

	describe('tells the model how to treat an identifier', () => {
		it('names the field of a placeholder and never shows its value', async () => {
			const { backend, input, submissions, http, mcp } = setup();
			const world = await backend.openWorld(input);
			const value = 'live-value-77a1 {{ $json.id }}';
			const encoded = encodeURIComponent(value);
			const url = `https://api.notes.example/${encoded}/x?session_id=${encoded}`;
			submissions.push({ type: 'json', body: { ok: true } });

			await send(world, 'POST', url, { session_id: value, nested: { auth_id: [value] } });
			await callTool(world, 'create_page', { session_id: value });

			const sectionOf = (prompt = '') =>
				prompt.split('## Identifiers of this request')[1].split('## Date anchors')[0];
			expect(sectionOf(http[0])).toContain('session_id, auth_id, the URL path');
			expect(sectionOf(mcp[0])).toContain('session_id');
			expect(sectionOf(http[0]) + sectionOf(mcp[0])).not.toContain('live-value');
		});

		it('does not read an uploaded file byte by byte', async () => {
			const { backend, input, submissions, http } = setup();
			const world = await backend.openWorld(input);
			submissions.push({ type: 'json', body: { ok: true } });
			const file = Buffer.from('made-up file');
			const entries = vi.spyOn(Object, 'entries');

			await send(world, 'POST', 'https://slack.com/api/files.upload', { channel: 'TODO', file });

			expect(entries).not.toHaveBeenCalledWith(file);
			entries.mockRestore();
			expect(http[0]).toContain('needs an identifier, in: channel.');
		});

		it('plans no failure that the user did not ask for', async () => {
			const { backend, input, seeds } = setup();
			await backend.openWorld(input);

			expect(seeds[0]).toContain('Plan no error');
			expect(seeds[0].indexOf('Plan no error')).toBeLessThan(seeds[0].indexOf('## Date anchors'));
		});

		it.each([
			['your-channel', 'needs an identifier, in: channel. The setup of the caller is not complete'],
			['C042ABCDEF', 'Any other identifier is VALID'],
		])(
			'gives the rule for the channel %s of an HTTP request and an MCP call',
			async (channel, rule) => {
				const { backend, input, submissions, http, mcp } = setup();
				const world = await backend.openWorld(input);
				submissions.push({ type: 'json', body: { ok: true } });

				await send(world, 'POST', POST_MESSAGE, { channel, text: 'hi' });
				await callTool(world, 'create_page', { channel });

				expect(http[0]).toContain(rule);
				expect(mcp[0]).toContain(rule);
			},
		);
	});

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
