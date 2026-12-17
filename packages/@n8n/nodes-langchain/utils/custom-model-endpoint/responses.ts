import { redactSecrets } from '@n8n/ai-utilities';
import { isRecord } from '@n8n/utils/is-record';
import type {
	Response as OpenAiResponse,
	ResponseCreateParamsNonStreaming,
} from 'openai/resources/responses/responses';
import {
	accumulateTokenUsage,
	NodeOperationError,
	type IDataObject,
	type IExecuteFunctions,
} from 'n8n-workflow';

import { parseExtraBody } from '../../nodes/llms/shared/extra-body';

/** Options the two routes read. The node owns the field definitions; this owns the reading. */
export interface Options {
	maxTokens?: number;
	maxCompletionTokens?: number;
	maxOutputTokens?: number;
	reasoningSummary?: 'auto' | 'concise' | 'detailed';
	storeResponse?: boolean;
	truncation?: 'auto' | 'disabled';
	previousResponseId?: string;
	metadata?: unknown;
	frequencyPenalty?: number;
	presencePenalty?: number;
	temperature?: number;
	topP?: number;
	seed?: number;
	stop?: string;
	timeout?: number;
}

/** The token fields default to -1, which a gateway would read as a real limit. */
export function limitOrUnset(value: number | undefined): number | undefined {
	return value !== undefined && value > 0 ? value : undefined;
}

/**
 * A gateway can answer with a partial or malformed `usage` block. `accumulateTokenUsage`
 * adds with `??`, so a non-number would store `NaN` and poison every later total in the
 * same execution.
 */
const asTokenCount = (value: unknown): number | undefined =>
	typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

export function reportTokenUsage(ctx: IExecuteFunctions, usage: unknown): void {
	const counts: Record<string, unknown> = isRecord(usage) ? usage : {};
	const inputTokens = asTokenCount(counts.prompt_tokens ?? counts.input_tokens);
	const outputTokens = asTokenCount(counts.completion_tokens ?? counts.output_tokens);
	if (inputTokens === undefined && outputTokens === undefined) return;

	accumulateTokenUsage(ctx, inputTokens ?? 0, outputTokens ?? 0);
}

/**
 * Both routes answer 200 with an `error` when the gateway in front of them could not
 * finish, and Responses can state it in the status alone. Either way it is not an answer.
 */
export function failOnStatedFailure(
	ctx: IExecuteFunctions,
	itemIndex: number,
	answer: unknown,
): void {
	if (!isRecord(answer)) return;
	if (!answer.error && answer.status !== 'failed') return;

	// Chat Completions carries no status at all, so quote one only when the body sent it
	const description =
		typeof answer.status === 'string'
			? `The gateway answered with status "${redactSecrets(answer.status)}".`
			: 'The gateway answered with an error in place of an answer.';

	throw new NodeOperationError(
		ctx.getNode(),
		statedReason(answer.error) ?? 'The gateway did not finish the answer',
		{ itemIndex, description },
	);
}

/** The node joins both leaves of a message as text, so both have to carry text. */
function isReadablePart(part: unknown): boolean {
	if (!isRecord(part)) return false;
	if (part.type === 'output_text') return typeof part.text === 'string';
	if (part.type === 'refusal') return typeof part.refusal === 'string';

	return true;
}

/** A call rides as an item of its own and is passed on whole; a message is read. */
function isReadableItem(item: unknown): boolean {
	if (!isRecord(item)) return false;
	if (item.type !== 'message') return true;

	return Array.isArray(item.content) && item.content.every(isReadablePart);
}

/** What the node can read: a list of output items, every one of them readable. */
function isResponse(value: unknown): value is OpenAiResponse {
	return isRecord(value) && Array.isArray(value.output) && value.output.every(isReadableItem);
}

/** The client joins this itself, but only for a body that states `object: "response"`. */
function joinOutputText(output: OpenAiResponse['output']): string {
	return output
		.flatMap((item) => (item.type === 'message' ? item.content : []))
		.flatMap((part) => (part.type === 'output_text' ? [part.text] : []))
		.join('');
}

/**
 * A gateway that serves something other than `/responses` answers 200 with whatever its
 * front end has: an HTML page, an empty body, a bare array, or a reason of its own. The
 * client is asked for the body alone, because the reader on `responses.create` joins the
 * text only for a body that states `object: "response"` and throws on one that states it
 * with no `output` list. Reading it here means a stated reason survives either shape.
 */
async function respond(
	ctx: IExecuteFunctions,
	itemIndex: number,
	send: () => Promise<unknown>,
): Promise<OpenAiResponse> {
	const notAnAnswer = () =>
		new NodeOperationError(ctx.getNode(), 'The gateway did not answer with a response', {
			itemIndex,
			description: 'Check that the Base URL of the credential serves /responses.',
		});

	let answer: unknown;
	try {
		answer = await send();
	} catch (error) {
		// A body the client could not read means the wrong endpoint. A transport failure
		// hangs a `cause` on the same error types, and keeps the reason it came with.
		const unreadable = error instanceof TypeError || error instanceof SyntaxError;
		if (unreadable && !(isRecord(error) && error.cause !== undefined)) throw notAnAnswer();
		throw error;
	}

	// The gateway billed for the attempt, and the reason it states beats a guess at the shape
	reportTokenUsage(ctx, isRecord(answer) ? answer.usage : undefined);
	failOnStatedFailure(ctx, itemIndex, answer);

	if (!isResponse(answer)) throw notAnAnswer();

	return answer;
}

/**
 * A gateway is free to state a failure as text, or to leave the reason out. The reason
 * comes off a 200, which the transport filters for known credential values only, so the
 * heuristic runs here rather than let a key the gateway echoed reach the user.
 */
function statedReason(error: unknown): string | undefined {
	const stated = typeof error === 'string' ? error : isRecord(error) ? error.message : undefined;

	return typeof stated === 'string' && stated.trim() ? redactSecrets(stated.trim()) : undefined;
}

/** A `json` field holds the text the user typed unless the whole value is an expression. */
export function hasJsonValue(value: unknown): boolean {
	return typeof value === 'string' ? value.trim() !== '' : Boolean(value);
}

/** The endpoint stores metadata as text, so a number is refused here, not by the gateway. */
function asMetadata(
	ctx: IExecuteFunctions,
	value: unknown,
	itemIndex: number,
): Record<string, string> {
	const isText = (pair: [string, unknown]): pair is [string, string] => typeof pair[1] === 'string';

	const entries = Object.entries(parseExtraBody(ctx, value, itemIndex, 'Metadata'));
	const wrong = entries.find((pair) => !isText(pair));
	if (wrong) {
		throw new NodeOperationError(ctx.getNode(), 'The "Metadata" field needs text for every value', {
			itemIndex,
			description: `"${wrong[0]}" is not text. The endpoint stores metadata as strings.`,
		});
	}

	return Object.fromEntries(entries.filter(isText));
}

/**
 * Reads a text field. A `string` field holds a string only when the user typed one: a whole-value
 * expression hands back whatever it resolved to, so `={{ $json.updatedAt }}` arrives as a Date and
 * `={{ $json.lines }}` as an array. Both are worth sending, and a plain object is not.
 */
function textFor(ctx: IExecuteFunctions, itemIndex: number, name: string, label: string): string {
	const value = ctx.getNodeParameter(name, itemIndex, '');
	if (value === undefined || value === null) return '';
	if (typeof value !== 'object') return String(value).trim();
	if (value instanceof Date) return value.toISOString();

	// A value is worth sending only when it renders itself. A Luxon DateTime does, and so do
	// the strings in a list; a plain object comes out as "[object ...]", which would reach the
	// gateway as a placeholder and bill for nothing. Each part is read on its own, so a line
	// of text that mentions the placeholder still goes through.
	const parts: unknown[] = Array.isArray(value) ? value : [value];
	const isPlaceholder = (part: unknown) =>
		typeof part === 'object' && part !== null && String(part).includes('[object ');

	if (parts.some(isPlaceholder)) {
		throw new NodeOperationError(ctx.getNode(), `The "${label}" field needs text`, {
			itemIndex,
			description: 'The value in this field is an object. Send text instead.',
		});
	}

	return String(value).trim();
}

export function responsesBodyFor(
	ctx: IExecuteFunctions,
	itemIndex: number,
	model: string,
	options: Options,
): ResponseCreateParamsNonStreaming {
	const input = textFor(ctx, itemIndex, 'input', 'Input');
	if (!input) {
		throw new NodeOperationError(ctx.getNode(), 'This node has no input to send', {
			itemIndex,
			description: 'Fill in the Input field.',
		});
	}

	const instructions = textFor(ctx, itemIndex, 'instructions', 'Instructions');
	const metadata = hasJsonValue(options.metadata)
		? asMetadata(ctx, options.metadata, itemIndex)
		: undefined;

	return {
		model,
		input,
		...(instructions ? { instructions } : {}),
		max_output_tokens: limitOrUnset(options.maxOutputTokens),
		temperature: options.temperature,
		top_p: options.topP,
		...(options.reasoningSummary ? { reasoning: { summary: options.reasoningSummary } } : {}),
		...(options.storeResponse === undefined ? {} : { store: options.storeResponse }),
		...(options.truncation ? { truncation: options.truncation } : {}),
		...(options.previousResponseId ? { previous_response_id: options.previousResponseId } : {}),
		...(metadata ? { metadata } : {}),
	};
}

/**
 * Reads one Responses answer into the item the node passes on. The calls ride as output
 * items of their own, beside the message, and the client joins neither for us.
 */
export async function readResponse(
	ctx: IExecuteFunctions,
	itemIndex: number,
	send: () => Promise<unknown>,
): Promise<IDataObject> {
	const response = await respond(ctx, itemIndex, send);

	const toolCalls = response.output.filter(
		(item) => item.type === 'function_call' || item.type === 'custom_tool_call',
	);
	const refusal = response.output
		.flatMap((item) => (item.type === 'message' ? item.content : []))
		.flatMap((part) => (part.type === 'refusal' ? [part.refusal] : []))
		.join('');

	return {
		text: joinOutputText(response.output),
		status: response.status ?? null,
		...(refusal ? { refusal } : {}),
		...(toolCalls.length ? { toolCalls } : {}),
		response: response as unknown as IDataObject,
	};
}
