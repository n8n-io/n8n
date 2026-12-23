import {
	AgentEvent,
	type AgentDbMessage,
	type AgentEventData,
	type AgentEventHandler,
	type AgentMessage,
	type GenerateResult,
	type SerializableAgentState,
	type StreamChunk,
	type StreamResult,
} from '@n8n/agents';

// ---------------------------------------------------------------------------
// The eval runs the Agent over its stream. Most tests describe a turn by the
// result `generate()` would return; this fixture plays that result back as a
// stream, with the tool events the runtime emits, so those tests stay short.
// ---------------------------------------------------------------------------

type Handler = (data: AgentEventData) => void;
/** A mock method: a test's `vi.fn()` that resolves to a `GenerateResult`. */
type ResultCall = (...args: unknown[]) => unknown;

function methodOf(agent: object, name: string): ResultCall | undefined {
	const value: unknown = Reflect.get(agent, name);
	return typeof value === 'function' ? (value as ResultCall) : undefined;
}

/** The message with the id the runtime stores. The id does not enumerate, so a
 *  test that compares thread messages sees the message it wrote. */
function stored(message: AgentMessage, id: string): AgentDbMessage {
	const copy = { ...message };
	Object.defineProperty(copy, 'id', { value: id, enumerable: false });
	return copy as AgentDbMessage;
}

function stateOf(result: GenerateResult): SerializableAgentState {
	const messages = result.messages.map((message, index) =>
		stored(message, `${result.runId}-m${String(index)}`),
	);
	return {
		status: result.pendingSuspend?.length ? 'suspended' : 'success',
		pendingToolCalls: {},
		messageList: {
			messages,
			historyIds: [],
			inputIds: [],
			responseIds: messages.map((message) => message.id),
		},
	};
}

function toolChunks(result: GenerateResult, emit: Handler): StreamChunk[] {
	return (result.toolCalls ?? []).flatMap((call, index): StreamChunk[] => {
		const toolCallId = `${result.runId}-tc${String(index)}`;
		const input = call.dispatchedTool
			? { tool: call.dispatchedTool, arguments: call.input }
			: call.input;
		const isError = call.error !== undefined;
		emit({
			type: AgentEvent.ToolExecutionStart,
			toolCallId,
			toolName: call.tool,
			args: call.input,
		});
		emit({
			type: AgentEvent.ToolExecutionEnd,
			toolCallId,
			toolName: call.tool,
			result: isError ? new Error(call.error) : call.output,
			isError,
		});
		return [
			{ type: 'tool-call', toolCallId, toolName: call.tool, input },
			{ type: 'tool-execution-end', toolCallId, toolName: call.tool, isError, endTime: 0 },
			{
				type: 'tool-result',
				toolCallId,
				toolName: call.tool,
				output: call.error === undefined ? call.output : new Error(call.error),
				...(call.error !== undefined ? { isError: true } : {}),
				...(call.canceled ? { canceled: true } : {}),
			},
		];
	});
}

function suspendChunks(result: GenerateResult): StreamChunk[] {
	return (result.pendingSuspend ?? []).map((pending) => ({
		type: 'tool-call-suspended',
		runId: pending.runId,
		toolCallId: pending.toolCallId,
		toolName: pending.toolName,
		input: pending.input,
		suspendPayload: pending.suspendPayload,
		...(pending.resumeSchema !== undefined ? { resumeSchema: pending.resumeSchema } : {}),
	}));
}

/** An Agent stand-in that forwards emitted events to its `on` handlers. */
export function eventSource() {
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

/** A stream that ends with the same result `generate()` returned. */
export function streamOfResult(result: GenerateResult, emit: Handler = () => {}): StreamResult {
	const chunks: StreamChunk[] = [
		...toolChunks(result, emit),
		...suspendChunks(result),
		...(result.error !== undefined ? [{ type: 'error' as const, error: result.error }] : []),
		{
			type: 'finish',
			finishReason: result.finishReason ?? 'stop',
			...(result.usage ? { usage: result.usage } : {}),
			...(result.model ? { model: result.model } : {}),
			...(result.structuredOutput !== undefined
				? { structuredOutput: result.structuredOutput }
				: {}),
			...(result.guardrail !== undefined ? { guardrail: result.guardrail } : {}),
		},
	];
	const state = stateOf(result);
	return {
		runId: result.runId,
		stream: new ReadableStream<StreamChunk>({
			start(controller) {
				for (const chunk of chunks) controller.enqueue(chunk);
				controller.close();
			},
		}),
		getState: () => state,
	};
}

/**
 * The agent mock with `stream`, and with `approve`/`deny` that also take
 * 'stream'. Each plays back what the mock's `generate`, `approve` or `deny`
 * returns, so a test still reads and asserts those mocks. A mock without
 * `generate` streams by itself and keeps its methods.
 */
export function asStreamingAgent(agent: object) {
	const handlers: [AgentEvent, Handler][] = [];
	const ownOn = methodOf(agent, 'on');
	const on = (event: AgentEvent, handler: Handler) => {
		handlers.push([event, handler]);
		ownOn?.(event, handler);
	};
	const generate = methodOf(agent, 'generate');
	if (!generate) return { ...agent, on };
	const emit: Handler = (data) => {
		for (const [event, handler] of handlers) if (event === data.type) handler(data);
	};
	const replay = async (result: unknown) =>
		streamOfResult(await (result as Promise<GenerateResult>), emit);
	const viaStream = (call: ResultCall) => async (method: 'generate' | 'stream', options: unknown) =>
		method === 'stream' ? await replay(call('generate', options)) : await call(method, options);
	const approve = methodOf(agent, 'approve');
	const deny = methodOf(agent, 'deny');
	return {
		...agent,
		on,
		stream: async (input: unknown, options: unknown) => await replay(generate(input, options)),
		...(approve ? { approve: viaStream(approve) } : {}),
		...(deny ? { deny: viaStream(deny) } : {}),
	};
}
