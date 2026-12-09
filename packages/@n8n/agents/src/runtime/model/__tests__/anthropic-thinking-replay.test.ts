import type { AgentDbMessage, StreamChunk } from '../../../types';
import { AgentRuntime } from '../../loop/agent-runtime';
import { InMemoryMemory } from '../../memory/memory-store';

const MODEL_ID = 'claude-haiku-5-5';
const THREAD_ID = 'haiku-thread';
const RESOURCE_ID = 'user-1';
const PERSISTENCE = { threadId: THREAD_ID, resourceId: RESOURCE_ID };
// Past Anthropic's cache lifetime so observational memory compacts at turn start.
const COLD_AGE_MS = 2 * 60 * 60_000;

const PREFIX_MISMATCH_MESSAGE =
	'messages.1.content.0: Invalid signature in thinking block. The block is bound to a different conversation. Content that preceded this block when it was created is missing from this request, starting at messages.0.content.0.';

function anthropicSuccessResponse(stream: boolean, text: string, signature: string): Response {
	const message = {
		id: `msg_${signature}`,
		type: 'message',
		role: 'assistant',
		model: MODEL_ID,
		content: [
			{ type: 'thinking', thinking: 'Checking history.', signature },
			{ type: 'text', text },
		],
		stop_reason: 'end_turn',
		stop_sequence: null,
		usage: { input_tokens: 100, output_tokens: 20 },
	};

	if (!stream) return Response.json(message);

	const events = [
		{ type: 'message_start', message: { ...message, content: [], stop_reason: null } },
		{ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
		{
			type: 'content_block_delta',
			index: 0,
			delta: { type: 'thinking_delta', thinking: 'Checking history.' },
		},
		{
			type: 'content_block_delta',
			index: 0,
			delta: { type: 'signature_delta', signature },
		},
		{ type: 'content_block_stop', index: 0 },
		{ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
		{ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text } },
		{ type: 'content_block_stop', index: 1 },
		{
			type: 'message_delta',
			delta: { stop_reason: 'end_turn', stop_sequence: null },
			usage: { output_tokens: 20 },
		},
		{ type: 'message_stop' },
	];

	return new Response(
		events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
		{ headers: { 'content-type': 'text/event-stream' } },
	);
}

function anthropicInvalidSignatureResponse(message = PREFIX_MISMATCH_MESSAGE): Response {
	return Response.json(
		{
			type: 'error',
			error: {
				type: 'invalid_request_error',
				message,
			},
		},
		{ status: 400 },
	);
}

interface WireMessage {
	role: string;
	content: Array<Record<string, unknown>>;
}

function parseSentBody(call: Parameters<typeof globalThis.fetch>): { messages: WireMessage[] } {
	return JSON.parse(call[1]?.body as string) as { messages: WireMessage[] };
}

function buildRuntime(
	memory: InMemoryMemory,
	fetch: typeof globalThis.fetch,
	observationalMemory?: ConstructorParameters<typeof AgentRuntime>[0]['observationalMemory'],
) {
	return new AgentRuntime({
		name: 'haiku-standalone-agent',
		model: { id: `anthropic/${MODEL_ID}`, apiKey: 'test-key' },
		modelFetch: fetch,
		modelCost: { input: 1, output: 1 },
		instructions: 'You are a helpful standalone agent.',
		memory,
		checkpointStorage: 'memory',
		...(observationalMemory ? { observationalMemory } : {}),
	});
}

async function runTurn(
	runtime: AgentRuntime,
	mode: 'generate' | 'stream',
	text: string,
): Promise<{ error: unknown; finishReason?: string }> {
	if (mode === 'generate') {
		const result = await runtime.generate(text, { persistence: PERSISTENCE });
		return { error: result.error, finishReason: result.finishReason };
	}

	const result = await runtime.stream(text, { persistence: PERSISTENCE, smoothStream: false });
	const chunks: StreamChunk[] = [];
	for await (const chunk of result.stream) chunks.push(chunk);
	const errorChunk = chunks.find((chunk) => chunk.type === 'error');
	const finishChunk = chunks.find((chunk) => chunk.type === 'finish');
	return {
		error: errorChunk?.error,
		finishReason: finishChunk?.finishReason,
	};
}

describe('Anthropic signed thinking replay when earlier history changes', () => {
	it('avoids replaying stale signed thinking blocks when observational memory compacts at turn start', async () => {
		const memory = new InMemoryMemory();
		const last = Date.now() - COLD_AGE_MS;
		const m1: AgentDbMessage = {
			id: 'm1',
			createdAt: new Date(last - 4_000),
			role: 'user',
			content: [{ type: 'text', text: 'Look up the customer account.' }],
		};
		const m2: AgentDbMessage = {
			id: 'm2',
			createdAt: new Date(last - 3_000),
			role: 'assistant',
			content: [{ type: 'text', text: 'Found account #42.' }],
		};
		const m3: AgentDbMessage = {
			id: 'm3',
			createdAt: new Date(last - 2_000),
			role: 'user',
			content: [{ type: 'text', text: 'Check their latest invoice via MCP.' }],
		};
		const m4: AgentDbMessage = {
			id: 'm4',
			createdAt: new Date(last),
			role: 'assistant',
			content: [
				{
					type: 'reasoning',
					text: 'I should call the MCP billing tool.',
					providerMetadata: { anthropic: { signature: 'sig-before-compaction' } },
				},
				{
					type: 'tool-call',
					toolCallId: 'toolu_mcp_1',
					toolName: 'mcp_billing_lookup',
					input: { accountId: '42' },
					state: 'resolved',
					output: { invoiceId: 'inv-99', status: 'paid' },
				},
				{ type: 'text', text: 'Invoice inv-99 is paid.' },
			],
		};

		await memory.saveThread({ id: THREAD_ID, resourceId: RESOURCE_ID });
		await memory.saveMessages({
			...PERSISTENCE,
			messages: [m1, m2, m3, m4],
		});
		await memory.appendObservationLogEntries([
			{
				observationScopeId: THREAD_ID,
				marker: 'critical',
				text: 'Customer account #42 was retrieved in the first turn.',
				createdAt: m2.createdAt,
			},
		]);
		await memory.setCursor({
			observationScopeId: THREAD_ID,
			lastObservedMessageId: m2.id,
			lastObservedAt: m2.createdAt,
			updatedAt: m2.createdAt,
		});

		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValueOnce(anthropicSuccessResponse(false, 'All set.', 'sig-after-compaction'))
			.mockResolvedValueOnce(anthropicSuccessResponse(false, 'Done.', 'sig-turn-4'));

		const runtime = buildRuntime(memory, fetch, {
			windowShares: { contextWindowTokens: 20 },
			logPlacement: 'message',
		});

		// Turn 3 compacts m1..m2 into notes prepended at messages[0]: m4's pre-compaction signature must not be replayed.
		const turn3 = await runTurn(runtime, 'generate', 'Summarize the status.');
		expect(turn3.error).toBeUndefined();
		expect(turn3.finishReason).toBe('stop');
		expect(fetch).toHaveBeenCalledTimes(1);

		const turn3Body = parseSentBody(fetch.mock.calls[0]);
		expect(JSON.stringify(turn3Body.messages)).not.toContain('sig-before-compaction');
		expect(turn3Body.messages[1].role).toBe('assistant');
		expect(turn3Body.messages[1].content.some((block) => block.type === 'thinking')).toBe(false);
		expect(turn3Body.messages[1].content.some((block) => block.type === 'tool_use')).toBe(true);

		// Stored m4 keeps its reasoning text and tool call, with only the stale signature removed.
		const storedAfterCompaction = (
			await memory.getMessages(THREAD_ID, { resourceId: RESOURCE_ID })
		).find((message) => message.id === 'm4');
		expect(JSON.stringify(storedAfterCompaction)).not.toContain('sig-before-compaction');
		expect(JSON.stringify(storedAfterCompaction)).toContain('I should call the MCP billing tool.');
		expect(JSON.stringify(storedAfterCompaction)).toContain('toolu_mcp_1');

		// Turn 4 runs with the same frozen resume point (cache warm): Turn 3's fresh signature MUST still replay.
		const turn4 = await runTurn(runtime, 'generate', 'Any follow-up needed?');
		expect(turn4.error).toBeUndefined();
		expect(fetch).toHaveBeenCalledTimes(2);

		const turn4Body = parseSentBody(fetch.mock.calls[1]);
		expect(JSON.stringify(turn4Body.messages)).not.toContain('sig-before-compaction');
		expect(JSON.stringify(turn4Body.messages)).toContain('sig-after-compaction');
	});

	it.each(['generate', 'stream'] as const)(
		'%s retries once without rejected Anthropic signed thinking blocks and keeps them out of later turns',
		async (mode) => {
			const memory = new InMemoryMemory();
			// Clone on load to mirror a real database backend where only saveMessages mutates persisted history.
			const load = memory.getMessages.bind(memory);
			vi.spyOn(memory, 'getMessages').mockImplementation(async (...args) =>
				structuredClone(await load(...args)),
			);

			const baseTime = Date.now() - 10_000;
			await memory.saveThread({ id: THREAD_ID, resourceId: RESOURCE_ID });
			await memory.saveMessages({
				...PERSISTENCE,
				messages: [
					{
						id: 'u1',
						createdAt: new Date(baseTime),
						role: 'user',
						content: [{ type: 'text', text: 'Run MCP search.' }],
					},
					{
						id: 'a1',
						createdAt: new Date(baseTime + 1_000),
						role: 'assistant',
						content: [
							{
								type: 'reasoning',
								text: 'Planning the MCP call.',
								providerMetadata: { anthropic: { signature: 'sig-stale' } },
							},
							{
								type: 'tool-call',
								toolCallId: 'toolu_mcp_2',
								toolName: 'mcp_search',
								input: { q: 'n8n' },
								state: 'resolved',
								output: { hits: 3 },
							},
							{
								type: 'reasoning',
								text: '',
								providerMetadata: { anthropic: { redactedData: 'redacted-stale' } },
							},
							{ type: 'text', text: 'Found 3 hits.' },
						],
					},
				],
			});

			const isStream = mode === 'stream';
			const fetch = vi
				.fn<typeof globalThis.fetch>()
				.mockResolvedValueOnce(anthropicInvalidSignatureResponse())
				.mockResolvedValueOnce(
					anthropicSuccessResponse(isStream, 'Recovered cleanly.', 'sig-fresh'),
				)
				.mockResolvedValueOnce(anthropicSuccessResponse(isStream, 'Next turn ok.', 'sig-next'));

			const runtime = buildRuntime(memory, fetch);

			// First turn hits Anthropic's 400 prefix-binding rejection, strips stale blocks, and succeeds on retry.
			const first = await runTurn(runtime, mode, 'Continue.');
			expect(first.error).toBeUndefined();
			expect(first.finishReason).toBe('stop');
			expect(fetch).toHaveBeenCalledTimes(2);

			const attempt1 = parseSentBody(fetch.mock.calls[0]);
			const attempt2 = parseSentBody(fetch.mock.calls[1]);
			expect(JSON.stringify(attempt1.messages)).toContain('sig-stale');
			expect(JSON.stringify(attempt1.messages)).toContain('redacted-stale');
			expect(JSON.stringify(attempt2.messages)).not.toContain('sig-stale');
			expect(JSON.stringify(attempt2.messages)).not.toContain('redacted-stale');
			expect(attempt2.messages[1].content.some((block) => block.type === 'tool_use')).toBe(true);
			expect(
				attempt2.messages[1].content.some(
					(block) => block.type === 'text' && block.text === 'Found 3 hits.',
				),
			).toBe(true);

			// Next turn succeeds on the very first attempt: stale signatures stay stripped while sig-fresh replays.
			const second = await runTurn(runtime, mode, 'One more question.');
			expect(second.error).toBeUndefined();
			expect(second.finishReason).toBe('stop');
			expect(fetch).toHaveBeenCalledTimes(3);

			const nextBody = parseSentBody(fetch.mock.calls[2]);
			expect(JSON.stringify(nextBody.messages)).not.toContain('sig-stale');
			expect(JSON.stringify(nextBody.messages)).not.toContain('redacted-stale');
			expect(JSON.stringify(nextBody.messages)).toContain('sig-fresh');
		},
	);

	it('does not retry when Anthropic reports an invalid thinking signature but the request has no Anthropic thinking blocks', async () => {
		const memory = new InMemoryMemory();
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValueOnce(anthropicInvalidSignatureResponse());

		const runtime = buildRuntime(memory, fetch);
		const result = await runTurn(runtime, 'generate', 'Hello');

		expect(result.error).toBeDefined();
		expect(fetch).toHaveBeenCalledTimes(1);
	});
});
