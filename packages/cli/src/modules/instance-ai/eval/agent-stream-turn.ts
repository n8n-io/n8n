import {
	AgentEvent,
	type Agent as RuntimeAgent,
	type AgentMessage,
	type GenerateResult,
	type SerializableAgentState,
	type StreamChunk,
	type StreamResult,
	type TokenUsage,
} from '@n8n/agents';
import { unwrapToolCatalogCall } from '@n8n/api-types';

// ---------------------------------------------------------------------------
// Reads one streamed Agent run segment into the result `generate()` returns,
// so the eval can stream (and time the first token) and still report the same
// result. The tool outputs come from the Agent's tool events: the stream
// carries the output the model sees, `generate()` reports the raw output.
// ---------------------------------------------------------------------------

type ToolCallEntry = NonNullable<GenerateResult['toolCalls']>[number];
type PendingSuspend = NonNullable<GenerateResult['pendingSuspend']>[number];
type FinishChunk = Extract<StreamChunk, { type: 'finish' }>;
type ToolResultChunk = Extract<StreamChunk, { type: 'tool-result' }>;

/** The first sign of model output: text, reasoning or the start of a tool call. */
const TOKEN_CHUNK_TYPES = new Set<StreamChunk['type']>([
	'text-delta',
	'reasoning-delta',
	'tool-input-start',
	'tool-call',
]);

interface SegmentRead {
	text: string;
	/** Tool inputs by call id, kept over the turn: a resumed segment carries no `tool-call`. */
	inputs: Map<string, unknown>;
	/** Inside a model call: its tool results come from the model SDK or provider, not the runtime. */
	inModelStep: boolean;
	toolResults: ToolResultChunk[];
	/** The latest usage report, for a segment whose finish has none. */
	usage?: TokenUsage;
	pendingSuspend: PendingSuspend[];
	finish?: FinishChunk;
	error?: unknown;
	hasError: boolean;
}

export interface StreamTurnReader {
	/** Read the segment to its end. `onFirstToken` runs at the first model output chunk. */
	read(streamed: StreamResult, onFirstToken?: () => void): Promise<GenerateResult>;
}

/**
 * A reader for the segments of one Agent turn. It listens to the Agent's tool
 * events from now on, so create it before the turn starts.
 */
export function createStreamTurnReader(agent: Pick<RuntimeAgent, 'on'>): StreamTurnReader {
	const events = listenToToolEvents(agent);
	const inputs = new Map<string, unknown>();
	return {
		async read(streamed, onFirstToken) {
			const segment = await readSegment(streamed.stream, inputs, onFirstToken);
			return segmentResult(streamed, segment, events);
		},
	};
}

/** What the runtime reports of the calls it runs, by call id. */
interface ToolEvents {
	/** The input the tool ran with: validated, with schema defaults, after the guardrails. */
	startedWith: Map<string, unknown>;
	/** The raw tool output, as `generate()` reports it. */
	rawOutputs: Map<string, unknown>;
}

function listenToToolEvents(agent: Pick<RuntimeAgent, 'on'>): ToolEvents {
	const events: ToolEvents = { startedWith: new Map(), rawOutputs: new Map() };
	agent.on(AgentEvent.ToolExecutionStart, (data) => {
		if (data.type === AgentEvent.ToolExecutionStart)
			events.startedWith.set(data.toolCallId, data.args);
	});
	agent.on(AgentEvent.ToolExecutionEnd, (data) => {
		if (data.type === AgentEvent.ToolExecutionEnd)
			events.rawOutputs.set(data.toolCallId, data.result);
	});
	return events;
}

async function readSegment(
	stream: ReadableStream<StreamChunk>,
	inputs: Map<string, unknown>,
	onFirstToken?: () => void,
): Promise<SegmentRead> {
	const segment: SegmentRead = {
		text: '',
		inputs,
		inModelStep: false,
		toolResults: [],
		pendingSuspend: [],
		hasError: false,
	};
	let tokenSeen = false;
	const reader = stream.getReader();
	try {
		for (let next = await reader.read(); !next.done; next = await reader.read()) {
			if (!tokenSeen && TOKEN_CHUNK_TYPES.has(next.value.type)) {
				tokenSeen = true;
				onFirstToken?.();
			}
			addChunk(segment, next.value);
		}
	} finally {
		reader.releaseLock();
	}
	return segment;
}

function addChunk(segment: SegmentRead, chunk: StreamChunk): void {
	switch (chunk.type) {
		case 'input-boundary':
			// The run waits here for the consumer; the eval sends no extra input.
			chunk.acknowledge();
			break;
		case 'text-delta':
			segment.text += chunk.delta;
			break;
		case 'tool-call':
			segment.inputs.set(chunk.toolCallId, chunk.input);
			break;
		case 'start-step':
			segment.inModelStep = true;
			break;
		case 'finish-step':
			segment.inModelStep = false;
			break;
		case 'tool-result':
			// The runtime writes its results after the model call. Results inside the
			// call come from the model SDK (a call it rejected) or the provider (native
			// web search), and `generate()` reports neither.
			if (!segment.inModelStep) segment.toolResults.push(chunk);
			break;
		case 'tool-call-suspended':
			segment.inputs.set(chunk.toolCallId, chunk.input);
			segment.pendingSuspend.push(pendingSuspendOf(chunk));
			break;
		case 'usage':
			segment.usage = chunk.usage;
			break;
		case 'error':
			segment.error = chunk.error;
			segment.hasError = true;
			break;
		case 'finish':
			segment.finish = chunk;
			break;
		default:
			break;
	}
}

function pendingSuspendOf(chunk: Extract<StreamChunk, { type: 'tool-call-suspended' }>) {
	return {
		runId: chunk.runId,
		toolCallId: chunk.toolCallId,
		toolName: chunk.toolName,
		input: chunk.input,
		suspendPayload: chunk.suspendPayload,
		...(chunk.resumeSchema !== undefined ? { resumeSchema: chunk.resumeSchema } : {}),
	};
}

/**
 * The tool calls `generate()` reports: the runtime's errors, and the calls it
 * ran with their raw output from the tool event.
 */
function toolCallsOf(segment: SegmentRead, events: ToolEvents): ToolCallEntry[] {
	return segment.toolResults.flatMap((chunk): ToolCallEntry[] => {
		const sent = segment.inputs.get(chunk.toolCallId);
		if (chunk.isError) return [failedCall(chunk, sent)];
		if (!events.rawOutputs.has(chunk.toolCallId)) return [];
		return [ranCall(chunk, sent, events)];
	});
}

/** An error entry has the input the model sent, as `generate()` reports it. */
function failedCall(chunk: ToolResultChunk, sent: unknown): ToolCallEntry {
	return {
		tool: chunk.toolName,
		input: sent,
		output: undefined,
		error: errorMessage(chunk.output),
	};
}

function ranCall(chunk: ToolResultChunk, sent: unknown, events: ToolEvents): ToolCallEntry {
	const base = toolCallBase(chunk.toolName, sent);
	const { toolCallId } = chunk;
	const input = events.startedWith.has(toolCallId)
		? events.startedWith.get(toolCallId)
		: base.input;
	const output = events.rawOutputs.get(toolCallId);
	return { ...base, input, output, ...(chunk.canceled ? { canceled: true } : {}) };
}

/** A `call_tool` dispatch names the tool it ran and passes that tool's
 *  arguments, as `generate()` reports it. A call that started has the input
 *  it ran with instead; a denied call never starts. */
function toolCallBase(
	tool: string,
	input: unknown,
): Pick<ToolCallEntry, 'tool' | 'dispatchedTool' | 'input'> {
	const unwrapped = unwrapToolCatalogCall(tool, input);
	if (unwrapped.toolName === tool) return { tool, input };
	return { tool, dispatchedTool: unwrapped.toolName, input: unwrapped.args };
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** The run's new messages. The runtime stores them in its state on success and
 *  on suspend; an errored run falls back to the streamed text. */
function messagesOf(state: SerializableAgentState, text: string): AgentMessage[] {
	const responseIds = new Set(state.messageList.responseIds);
	const responses = state.messageList.messages.filter((message) => responseIds.has(message.id));
	if (responses.length > 0) return responses;
	return text.trim() ? [{ role: 'assistant', content: [{ type: 'text', text }] }] : [];
}

function segmentResult(
	streamed: StreamResult,
	segment: SegmentRead,
	events: ToolEvents,
): GenerateResult {
	const { finish, pendingSuspend } = segment;
	const toolCalls = toolCallsOf(segment, events);
	const usage = finish?.usage ?? segment.usage;
	return {
		runId: streamed.runId,
		messages: messagesOf(streamed.getState(), segment.text),
		...(finish?.finishReason !== undefined ? { finishReason: finish.finishReason } : {}),
		...(usage !== undefined ? { usage } : {}),
		...(finish?.model !== undefined ? { model: finish.model } : {}),
		...(finish?.structuredOutput !== undefined
			? { structuredOutput: finish.structuredOutput }
			: {}),
		...(finish?.guardrail !== undefined ? { guardrail: finish.guardrail } : {}),
		...(toolCalls.length > 0 ? { toolCalls } : {}),
		...(pendingSuspend.length > 0 ? { pendingSuspend } : {}),
		...(segment.hasError ? { error: segment.error } : {}),
		getState: () => streamed.getState(),
	};
}
