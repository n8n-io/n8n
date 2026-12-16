import {
	AgentEvent,
	type AgentDbMessage,
	type AgentEventData,
	type AgentEventHandler,
	type SerializableAgentState,
	type StreamChunk,
	type StreamResult,
} from '@n8n/agents';

import { createStreamTurnReader } from '../agent-stream-turn';

function eventSource() {
	const handlers = new Map<AgentEvent, AgentEventHandler[]>();
	return {
		on(event: AgentEvent, handler: AgentEventHandler) {
			handlers.set(event, [...(handlers.get(event) ?? []), handler]);
		},
		emit(data: AgentEventData) {
			for (const handler of handlers.get(data.type) ?? []) handler(data);
		},
	};
}

const userMessage: AgentDbMessage = {
	id: 'm-user',
	createdAt: new Date('2026-12-15T10:00:00.000Z'),
	role: 'user',
	content: [{ type: 'text', text: 'Post the update' }],
};
const replyMessage: AgentDbMessage = {
	id: 'm-reply',
	createdAt: new Date('2026-12-15T10:00:01.000Z'),
	role: 'assistant',
	content: [{ type: 'text', text: 'Posted.' }],
};

function stateWith(responses: AgentDbMessage[]): SerializableAgentState {
	return {
		status: 'success',
		pendingToolCalls: {},
		messageList: {
			messages: [userMessage, ...responses],
			historyIds: [],
			inputIds: [userMessage.id],
			responseIds: responses.map((message) => message.id),
		},
	};
}

function streamed(
	chunks: StreamChunk[],
	state = stateWith([replyMessage]),
	onPull?: (chunk: StreamChunk) => void,
): StreamResult {
	let index = 0;
	return {
		runId: 'run-1',
		stream: new ReadableStream<StreamChunk>({
			pull(controller) {
				const chunk = chunks[index++];
				if (!chunk) {
					controller.close();
					return;
				}
				onPull?.(chunk);
				controller.enqueue(chunk);
			},
		}),
		getState: () => state,
	};
}

function toolStart(toolCallId: string, toolName: string, args: unknown): AgentEventData {
	return { type: AgentEvent.ToolExecutionStart, toolCallId, toolName, args };
}

function toolEnd(
	toolCallId: string,
	toolName: string,
	result: unknown,
	isError = false,
): AgentEventData {
	return { type: AgentEvent.ToolExecutionEnd, toolCallId, toolName, result, isError };
}

/** The chunk the stream carries when a tool's execution ends. */
function executionEnd(toolCallId: string, toolName: string, isError = false): StreamChunk {
	return { type: 'tool-execution-end', toolCallId, toolName, isError, endTime: 0 };
}

const usage = { promptTokens: 100, completionTokens: 40, totalTokens: 140, cost: 0.01 };
const finish: StreamChunk = { type: 'finish', finishReason: 'stop', usage, model: 'openai/gpt-5' };

describe('createStreamTurnReader', () => {
	it('reads a finished stream as the result generate() returns', async () => {
		const reader = createStreamTurnReader(eventSource());

		const result = await reader.read(
			streamed([
				{ type: 'text-start', id: 't1' },
				{ type: 'text-delta', id: 't1', delta: 'Posted.' },
				{ type: 'text-end', id: 't1' },
				finish,
			]),
		);

		expect(result).toMatchObject({
			runId: 'run-1',
			messages: [replyMessage],
			finishReason: 'stop',
			usage,
			model: 'openai/gpt-5',
		});
		expect(result.toolCalls).toBeUndefined();
		expect(result.getState()).toEqual(stateWith([replyMessage]));
	});

	it('records each tool call with its input and the raw output the tool returned', async () => {
		const agent = eventSource();
		const reader = createStreamTurnReader(agent);
		const raw = { ok: true, ts: '1.2' };

		const result = await reader.read(
			streamed(
				[
					{ type: 'tool-call', toolCallId: 'tc-1', toolName: 'Slack_Tool', input: { text: 'hi' } },
					{ type: 'tool-result', toolCallId: 'tc-1', toolName: 'Slack_Tool', output: 'posted' },
					finish,
				],
				undefined,
				(chunk) => {
					if (chunk.type !== 'tool-call') return;
					agent.emit({
						type: AgentEvent.ToolExecutionEnd,
						toolCallId: 'tc-1',
						toolName: 'Slack_Tool',
						result: raw,
						isError: false,
					});
				},
			),
		);

		expect(result.toolCalls).toEqual([{ tool: 'Slack_Tool', input: { text: 'hi' }, output: raw }]);
	});

	it('reports a call_tool dispatch with the tool it ran and that tool arguments', async () => {
		const agent = eventSource();
		const reader = createStreamTurnReader(agent);
		agent.emit({
			type: AgentEvent.ToolExecutionEnd,
			toolCallId: 'tc-1',
			toolName: 'call_tool',
			result: { ok: true },
			isError: false,
		});

		const result = await reader.read(
			streamed([
				{
					type: 'tool-call',
					toolCallId: 'tc-1',
					toolName: 'call_tool',
					input: { tool: 'log_shift', arguments: { shift_id: 'S-1' } },
				},
				{ type: 'tool-result', toolCallId: 'tc-1', toolName: 'call_tool', output: 'logged' },
				finish,
			]),
		);

		expect(result.toolCalls).toEqual([
			{
				tool: 'call_tool',
				dispatchedTool: 'log_shift',
				input: { shift_id: 'S-1' },
				output: { ok: true },
			},
		]);
	});

	it('records the input the tool ran with, after the guardrail redacted it', async () => {
		const agent = eventSource();
		const reader = createStreamTurnReader(agent);
		agent.emit(toolStart('tc-1', 'Pay_Tool', { card: '****' }));
		agent.emit(toolEnd('tc-1', 'Pay_Tool', { paid: true }));

		const result = await reader.read(
			streamed([
				{ type: 'start-step' },
				{ type: 'tool-call', toolCallId: 'tc-1', toolName: 'Pay_Tool', input: { card: '4111' } },
				{ type: 'finish-step' },
				{ type: 'tool-result', toolCallId: 'tc-1', toolName: 'Pay_Tool', output: 'paid' },
				finish,
			]),
		);

		expect(result.toolCalls).toEqual([
			{ tool: 'Pay_Tool', input: { card: '****' }, output: { paid: true } },
		]);
	});

	it('records a call_tool dispatch with the parsed input of the tool it ran', async () => {
		const agent = eventSource();
		const reader = createStreamTurnReader(agent);
		agent.emit(toolStart('tc-1', 'call_tool', { shift_id: 'S-1', notify: false }));
		agent.emit(toolEnd('tc-1', 'call_tool', { ok: true }));

		const result = await reader.read(
			streamed([
				{ type: 'start-step' },
				{
					type: 'tool-call',
					toolCallId: 'tc-1',
					toolName: 'call_tool',
					input: { tool: 'log_shift', arguments: { shift_id: 'S-1' } },
				},
				{ type: 'finish-step' },
				{ type: 'tool-result', toolCallId: 'tc-1', toolName: 'call_tool', output: 'logged' },
				finish,
			]),
		);

		expect(result.toolCalls).toEqual([
			{
				tool: 'call_tool',
				dispatchedTool: 'log_shift',
				input: { shift_id: 'S-1', notify: false },
				output: { ok: true },
			},
		]);
	});

	it('records a call that failed before it started with the input the model sent', async () => {
		const reader = createStreamTurnReader(eventSource());
		const input = { tool: 'log_shift', arguments: { shift_id: 7 } };

		const result = await reader.read(
			streamed([
				{ type: 'start-step' },
				{ type: 'tool-call', toolCallId: 'tc-1', toolName: 'call_tool', input },
				{ type: 'finish-step' },
				{
					type: 'tool-result',
					toolCallId: 'tc-1',
					toolName: 'call_tool',
					output: 'Invalid input: shift_id must be a string',
					isError: true,
				},
				finish,
			]),
		);

		expect(result.toolCalls).toEqual([
			{
				tool: 'call_tool',
				input,
				output: undefined,
				error: 'Invalid input: shift_id must be a string',
			},
		]);
	});

	it('records a tool call that failed when the runtime ran it, with its error message', async () => {
		const agent = eventSource();
		const reader = createStreamTurnReader(agent);
		agent.emit(toolEnd('tc-1', 'Slack_Tool', new Error('channel not found'), true));

		const result = await reader.read(
			streamed([
				{ type: 'start-step' },
				{ type: 'tool-call', toolCallId: 'tc-1', toolName: 'Slack_Tool', input: {} },
				{ type: 'finish-step' },
				executionEnd('tc-1', 'Slack_Tool', true),
				{
					type: 'tool-result',
					toolCallId: 'tc-1',
					toolName: 'Slack_Tool',
					output: 'channel not found',
					isError: true,
				},
				finish,
			]),
		);

		expect(result.toolCalls).toEqual([
			{ tool: 'Slack_Tool', input: {}, output: undefined, error: 'channel not found' },
		]);
	});

	it('leaves out a call the model SDK rejected before the runtime ran it', async () => {
		const agent = eventSource();
		const reader = createStreamTurnReader(agent);
		agent.emit(toolEnd('tc-1', 'Slack_Tool', new Error('invalid input'), true));

		const result = await reader.read(
			streamed([
				{ type: 'start-step' },
				{
					type: 'tool-result',
					toolCallId: 'tc-1',
					toolName: 'Slack_Tool',
					output: new Error('invalid input'),
					isError: true,
				},
				{ type: 'finish-step' },
				executionEnd('tc-1', 'Slack_Tool', true),
				finish,
			]),
		);

		expect(result.toolCalls).toBeUndefined();
	});

	it('records a call the runtime failed before running it, once', async () => {
		const reader = createStreamTurnReader(eventSource());

		const result = await reader.read(
			streamed([
				{ type: 'start-step' },
				{
					type: 'tool-result',
					toolCallId: 'tc-1',
					toolName: 'Slack_Tool',
					output: new Error('JSON parse failed'),
					isError: true,
				},
				{ type: 'finish-step' },
				{
					type: 'tool-result',
					toolCallId: 'tc-1',
					toolName: 'Slack_Tool',
					output: new Error('Tool input must be a valid JSON object string.'),
					isError: true,
				},
				finish,
			]),
		);

		expect(result.toolCalls).toEqual([
			{
				tool: 'Slack_Tool',
				input: undefined,
				output: undefined,
				error: 'Tool input must be a valid JSON object string.',
			},
		]);
	});

	it('records a call whose tool run threw, with its input', async () => {
		const reader = createStreamTurnReader(eventSource());

		const result = await reader.read(
			streamed([
				{ type: 'start-step' },
				{ type: 'tool-call', toolCallId: 'tc-1', toolName: 'Slack_Tool', input: { text: 'hi' } },
				{ type: 'finish-step' },
				{
					type: 'tool-result',
					toolCallId: 'tc-1',
					toolName: 'Slack_Tool',
					output: new Error('runner crashed'),
					isError: true,
				},
				finish,
			]),
		);

		expect(result.toolCalls).toEqual([
			{ tool: 'Slack_Tool', input: { text: 'hi' }, output: undefined, error: 'runner crashed' },
		]);
	});

	it('leaves out a failed call of a tool the model provider ran itself', async () => {
		const reader = createStreamTurnReader(eventSource());

		const result = await reader.read(
			streamed([
				{ type: 'start-step' },
				{ type: 'tool-call', toolCallId: 'ws-1', toolName: 'web_search', input: { query: 'ev' } },
				executionEnd('ws-1', 'web_search', true),
				{
					type: 'tool-result',
					toolCallId: 'ws-1',
					toolName: 'web_search',
					output: new Error('search failed'),
					isError: true,
				},
				{ type: 'finish-step' },
				finish,
			]),
		);

		expect(result.toolCalls).toBeUndefined();
	});

	it('records an approved call with the input it suspended with', async () => {
		const agent = eventSource();
		const reader = createStreamTurnReader(agent);
		await reader.read(
			streamed(
				[
					{
						type: 'tool-call-suspended',
						runId: 'run-1',
						toolCallId: 'tc-1',
						toolName: 'Danger_Tool',
						input: { id: 1 },
						suspendPayload: { type: 'approval' },
					},
					{ type: 'finish', finishReason: 'tool-calls', usage },
				],
				{ ...stateWith([]), status: 'suspended' },
			),
		);
		agent.emit(toolEnd('tc-1', 'Danger_Tool', { deleted: 1 }));

		const result = await reader.read(
			streamed([
				executionEnd('tc-1', 'Danger_Tool'),
				{ type: 'tool-result', toolCallId: 'tc-1', toolName: 'Danger_Tool', output: 'deleted' },
				finish,
			]),
		);

		expect(result.toolCalls).toEqual([
			{ tool: 'Danger_Tool', input: { id: 1 }, output: { deleted: 1 } },
		]);
	});

	it('leaves out the tools the model provider ran itself', async () => {
		const reader = createStreamTurnReader(eventSource());

		const result = await reader.read(
			streamed([
				{ type: 'tool-call', toolCallId: 'ws-1', toolName: 'web_search', input: { query: 'ev' } },
				{ type: 'tool-result', toolCallId: 'ws-1', toolName: 'web_search', output: [] },
				finish,
			]),
		);

		expect(result.toolCalls).toBeUndefined();
	});

	it('keeps a denied tool call as canceled', async () => {
		const agent = eventSource();
		const reader = createStreamTurnReader(agent);
		agent.emit({
			type: AgentEvent.ToolExecutionEnd,
			toolCallId: 'tc-1',
			toolName: 'Danger_Tool',
			result: 'not approved',
			isError: false,
		});

		const result = await reader.read(
			streamed([
				{
					type: 'tool-result',
					toolCallId: 'tc-1',
					toolName: 'Danger_Tool',
					output: 'not approved',
					canceled: true,
				},
				finish,
			]),
		);

		expect(result.toolCalls).toEqual([
			{ tool: 'Danger_Tool', input: undefined, output: 'not approved', canceled: true },
		]);
	});

	it('reports the calls that suspended for an approval', async () => {
		const reader = createStreamTurnReader(eventSource());

		const result = await reader.read(
			streamed(
				[
					{
						type: 'tool-call-suspended',
						runId: 'run-1',
						toolCallId: 'tc-1',
						toolName: 'Danger_Tool',
						input: { id: 1 },
						suspendPayload: { type: 'approval' },
					},
					{ type: 'finish', finishReason: 'tool-calls', usage },
				],
				{ ...stateWith([]), status: 'suspended' },
			),
		);

		expect(result.finishReason).toBe('tool-calls');
		expect(result.pendingSuspend).toEqual([
			{
				runId: 'run-1',
				toolCallId: 'tc-1',
				toolName: 'Danger_Tool',
				input: { id: 1 },
				suspendPayload: { type: 'approval' },
			},
		]);
	});

	it('reports an error chunk on the result and keeps the streamed text', async () => {
		const reader = createStreamTurnReader(eventSource());
		const error = new Error('provider down');

		const result = await reader.read(
			streamed(
				[
					{ type: 'text-delta', id: 't1', delta: 'Working on' },
					{ type: 'error', error },
					{ type: 'finish', finishReason: 'error' },
				],
				{ ...stateWith([]), status: 'failed' },
			),
		);

		expect(result.error).toBe(error);
		expect(result.finishReason).toBe('error');
		expect(result.messages).toEqual([
			{ role: 'assistant', content: [{ type: 'text', text: 'Working on' }] },
		]);
	});

	it('keeps the usage reported before a failure when the finish has none', async () => {
		const reader = createStreamTurnReader(eventSource());

		const result = await reader.read(
			streamed([
				{ type: 'usage', usage, model: 'openai/gpt-5' },
				{ type: 'error', error: new Error('provider down') },
				{ type: 'finish', finishReason: 'error' },
			]),
		);

		expect(result.usage).toEqual(usage);
	});

	it('takes the usage of the finish over an earlier usage report', async () => {
		const reader = createStreamTurnReader(eventSource());
		const early = { promptTokens: 1, completionTokens: 1, totalTokens: 2 };

		const result = await reader.read(
			streamed([{ type: 'usage', usage: early, model: 'openai/gpt-5' }, finish]),
		);

		expect(result.usage).toEqual(usage);
	});

	it('acknowledges an input boundary so the run goes on', async () => {
		const reader = createStreamTurnReader(eventSource());
		const acknowledge = vi.fn();

		await reader.read(streamed([{ type: 'input-boundary', acknowledge }, finish]));

		expect(acknowledge).toHaveBeenCalledTimes(1);
	});

	it('calls back once, on the first text, reasoning or tool-call chunk', async () => {
		const reader = createStreamTurnReader(eventSource());
		const onFirstToken = vi.fn();

		await reader.read(
			streamed([
				{ type: 'start-step' },
				{ type: 'reasoning-delta', id: 'r1', delta: 'Think' },
				{ type: 'text-delta', id: 't1', delta: 'Hi' },
				finish,
			]),
			onFirstToken,
		);

		expect(onFirstToken).toHaveBeenCalledTimes(1);
	});

	it('does not count the opening of an empty text or reasoning block as a token', async () => {
		const reader = createStreamTurnReader(eventSource());
		const onFirstToken = vi.fn();

		await reader.read(
			streamed([
				{ type: 'reasoning-start', id: 'r1' },
				{ type: 'reasoning-end', id: 'r1' },
				{ type: 'text-start', id: 't1' },
				finish,
			]),
			onFirstToken,
		);

		expect(onFirstToken).not.toHaveBeenCalled();
	});

	it('counts the start of a tool call as the first token', async () => {
		const reader = createStreamTurnReader(eventSource());
		const onFirstToken = vi.fn();

		await reader.read(
			streamed([
				{ type: 'start-step' },
				{ type: 'tool-input-start', toolCallId: 'tc-1', toolName: 'Slack_Tool' },
				finish,
			]),
			onFirstToken,
		);

		expect(onFirstToken).toHaveBeenCalledTimes(1);
	});

	it('does not call back for a stream with no token', async () => {
		const reader = createStreamTurnReader(eventSource());
		const onFirstToken = vi.fn();

		await reader.read(streamed([{ type: 'start-step' }, finish]), onFirstToken);

		expect(onFirstToken).not.toHaveBeenCalled();
	});
});
