import { redactSecrets } from '@n8n/ai-utilities';
import { isRecord } from '@n8n/utils/is-record';
import { OpenAI } from 'openai';
import type { ChatCompletionCreateParamsNonStreaming } from 'openai/resources';
import type {
	Response as OpenAiResponse,
	ResponseCreateParamsNonStreaming,
} from 'openai/resources/responses/responses';
import {
	accumulateTokenUsage,
	NodeConnectionTypes,
	NodeOperationError,
	type IDataObject,
	type IExecuteFunctions,
	type INodeExecutionData,
	type INodeType,
	type INodeTypeDescription,
} from 'n8n-workflow';

import { actionNodeOptions, inputField, instructionsField, messagesField } from './descriptions';
import { parseExtraBody } from '../../llms/shared/extra-body';

import { n8nContextHeaders } from '@utils/custom-model-endpoint/context-headers';
import {
	apiFormatField,
	CHAT_COMPLETIONS_FORMAT,
	modelField,
	requestHeaderFields,
	responsesFormatNotice,
	RESPONSES_FORMAT,
	SEARCH_ALIASES,
} from '@utils/custom-model-endpoint/descriptions';
import {
	createCustomModelEndpointConfig,
	createRunTokenSource,
	CUSTOM_MODEL_ENDPOINT_CREDENTIAL,
	OPENAI_CREDENTIAL,
	pickCredentialType,
} from '@utils/custom-model-endpoint/gateway-config';
import { toHeaderRecord } from '@utils/custom-model-endpoint/headers';
import { searchModels } from '@utils/custom-model-endpoint/models';

interface Options {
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

interface MessageRow {
	role?: string;
	content?: string;
}

/** The token fields default to -1, which a gateway would read as a real limit. */
function limitOrUnset(value: number | undefined): number | undefined {
	return value !== undefined && value > 0 ? value : undefined;
}

/**
 * A gateway can answer with a partial or malformed `usage` block. `accumulateTokenUsage`
 * adds with `??`, so a non-number would store `NaN` and poison every later total in the
 * same execution.
 */
const asTokenCount = (value: unknown): number | undefined =>
	typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

function reportTokenUsage(ctx: IExecuteFunctions, usage: unknown): void {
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
function failOnStatedFailure(ctx: IExecuteFunctions, itemIndex: number, answer: unknown): void {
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
function hasJsonValue(value: unknown): boolean {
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

function responsesBodyFor(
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

function messagesFor(
	ctx: IExecuteFunctions,
	itemIndex: number,
): ChatCompletionCreateParamsNonStreaming['messages'] {
	const rows = ctx.getNodeParameter('messages.message', itemIndex, []) as MessageRow[];
	const messages = rows.flatMap(({ role, content }) => {
		const text = content ?? '';
		return text
			? [{ role: (role ?? 'user') as 'system' | 'user' | 'assistant', content: text }]
			: [];
	});

	if (messages.length === 0) {
		throw new NodeOperationError(ctx.getNode(), 'This node has no message to send', {
			itemIndex,
			description: 'Add at least one message with content.',
		});
	}

	return messages;
}

export class CustomModelEndpoint implements INodeType {
	methods = {
		listSearch: {
			searchModels,
		},
	};

	description: INodeTypeDescription = {
		displayName: 'Custom Model Endpoint',
		name: 'customModelEndpoint',
		icon: {
			light: 'file:../../shared/icons/customModelEndpoint.svg',
			dark: 'file:../../shared/icons/customModelEndpoint.dark.svg',
		},
		group: ['transform'],
		version: [1],
		description: 'Message a model on any OpenAI-compatible endpoint, such as a gateway or a proxy',
		defaults: {
			name: 'Custom Model Endpoint',
		},
		codex: {
			categories: ['AI'],
			subcategories: {
				AI: ['Other AI Nodes'],
			},
			alias: SEARCH_ALIASES,
			resources: {
				primaryDocumentation: [
					{
						url: 'https://docs.n8n.io/integrations/builtin/app-nodes/n8n-nodes-langchain.custommodelendpoint/',
					},
				],
			},
		},

		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: CUSTOM_MODEL_ENDPOINT_CREDENTIAL,
				required: true,
				displayOptions: { show: { authentication: [CUSTOM_MODEL_ENDPOINT_CREDENTIAL] } },
			},
			{
				name: OPENAI_CREDENTIAL,
				required: true,
				displayOptions: { show: { authentication: [OPENAI_CREDENTIAL] } },
			},
		],
		properties: [
			{
				displayName: 'Authentication',
				name: 'authentication',
				type: 'options',
				// The credentials are gated on this, and a credential is attached before a run
				noDataExpression: true,
				options: [
					{ name: 'Custom Model Endpoint', value: CUSTOM_MODEL_ENDPOINT_CREDENTIAL },
					{ name: 'OpenAI', value: OPENAI_CREDENTIAL },
				],
				default: CUSTOM_MODEL_ENDPOINT_CREDENTIAL,
			},
			{
				displayName:
					'This node sends one prompt to the endpoint on your credential. Change gateway by editing that credential, not this node.',
				name: 'endpointNotice',
				type: 'notice',
				default: '',
				displayOptions: { show: { authentication: [CUSTOM_MODEL_ENDPOINT_CREDENTIAL] } },
			},
			{
				displayName:
					'An OpenAI credential reaches OpenAI itself, or whatever its Base URL overrides it to. Switch to a Custom Model Endpoint credential for a named login header, OAuth2, or gateway headers.',
				name: 'openAiNotice',
				type: 'notice',
				default: '',
				displayOptions: { show: { authentication: [OPENAI_CREDENTIAL] } },
			},
			modelField,
			apiFormatField,
			responsesFormatNotice,
			messagesField,
			instructionsField,
			inputField,
			...requestHeaderFields,
			actionNodeOptions,
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		const credentialType = pickCredentialType(this.getNode());
		const credential = await this.getCredentials(credentialType);

		const contextHeadersFor = (itemIndex: number) =>
			(this.getNodeParameter('sendContextHeaders', itemIndex, true) as boolean)
				? n8nContextHeaders(this)
				: {};

		/**
		 * The transport below is rebuilt for each item, and the OAuth2 token lives in the
		 * source, so one built per transport signs in once for every item: a run of 500
		 * items would make 500 token requests and can trip the login server's rate limit.
		 * Every transport takes this one instead.
		 *
		 * Built on first use rather than here, because it reads the credential and can
		 * reject the Base URL. Before the loop that throw would escape the per-item catch
		 * and end the run, where Continue On Fail asks for an error item.
		 */
		let signIn: { source: ReturnType<typeof createRunTokenSource> } | undefined;
		const tokenSource = () =>
			(signIn ??= { source: createRunTokenSource(this, credential, credentialType) }).source;

		/**
		 * One transport for each item, because the headers belong to the item. Sharing one
		 * and rewriting a record between items leaks: the refresh path keeps its own copy of
		 * the resolved headers and layers each refresh over it, so a header an earlier item
		 * set survives into a later item's retry after a 401. The headers also have to sit in
		 * this layer rather than on the request, because `mergeHeaders` lets it win over the
		 * credential's gateway headers, which is the precedence the sub-node has.
		 */
		const clientFor = (
			headers: { contextHeaders: Record<string, string>; userHeaders: Record<string, string> },
			timeout?: number,
		) => {
			const { configuration } = createCustomModelEndpointConfig(this, credential, {
				credentialType,
				timeout,
				...headers,
				tokenSource: tokenSource(),
			});

			return new OpenAI({
				...configuration,
				// The fetch strips this: a gateway reading its key elsewhere must not see it
				apiKey: 'custom-model-endpoint',
				// The client has a 10 minute default of its own, which would cut a longer Timeout short
				...(timeout !== undefined && { timeout }),
				// The node's own Retry On Fail setting owns retries, so the client adds none
				maxRetries: 0,
			});
		};

		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			try {
				const model = this.getNodeParameter('model', itemIndex, '', {
					extractValue: true,
				}) as string;
				const options = this.getNodeParameter('options', itemIndex, {}) as Options;
				const extraBody: unknown = this.getNodeParameter('extraBody', itemIndex, '');
				const headerRows = this.getNodeParameter('headers.header', itemIndex, []) as IDataObject[];

				const hasExtraBody = hasJsonValue(extraBody);
				const usesResponses =
					this.getNodeParameter('apiFormat', itemIndex, CHAT_COMPLETIONS_FORMAT) ===
					RESPONSES_FORMAT;
				const extra = hasExtraBody ? parseExtraBody(this, extraBody, itemIndex) : {};

				// A streamed answer arrives as events, and neither route here reads them
				if (extra.stream) {
					throw new NodeOperationError(this.getNode(), 'This node cannot stream the answer', {
						itemIndex,
						description:
							'Remove "stream" from Extra Body. The node reads the whole answer before it passes the item on.',
					});
				}

				// Kept apart from the context headers, because only what the user typed can
				// hold a key and so become something to filter out of an error.
				const userHeaders = toHeaderRecord(
					Object.fromEntries(
						headerRows.flatMap(({ name, value }) => {
							const headerName = String(name ?? '').trim();
							return headerName ? [[headerName, value]] : [];
						}),
					),
				);
				const client = clientFor(
					{ contextHeaders: contextHeadersFor(itemIndex), userHeaders },
					options.timeout,
				);

				const signal = this.getExecutionCancelSignal();

				if (usesResponses) {
					const body = { ...responsesBodyFor(this, itemIndex, model, options), ...extra };
					const response = await respond(
						this,
						itemIndex,
						async () => await client.post('/responses', { body, signal }),
					);

					// The calls ride as output items of their own, beside the message
					const toolCalls = response.output.filter(
						(item) => item.type === 'function_call' || item.type === 'custom_tool_call',
					);
					const refusal = response.output
						.flatMap((item) => (item.type === 'message' ? item.content : []))
						.flatMap((part) => (part.type === 'refusal' ? [part.refusal] : []))
						.join('');

					returnData.push({
						json: {
							text: joinOutputText(response.output),
							status: response.status ?? null,
							...(refusal ? { refusal } : {}),
							...(toolCalls.length ? { toolCalls } : {}),
							response: response as unknown as IDataObject,
						},
						pairedItem: { item: itemIndex },
					});
					continue;
				}

				const body: ChatCompletionCreateParamsNonStreaming = {
					model,
					messages: messagesFor(this, itemIndex),
					max_tokens: limitOrUnset(options.maxTokens),
					max_completion_tokens: limitOrUnset(options.maxCompletionTokens),
					frequency_penalty: options.frequencyPenalty,
					presence_penalty: options.presencePenalty,
					temperature: options.temperature,
					top_p: options.topP,
					seed: options.seed,
					stop: options.stop ? options.stop.split(',').map((entry) => entry.trim()) : undefined,
					...extra,
				};

				const response = await client.chat.completions.create(body, { signal });

				reportTokenUsage(this, response.usage);
				failOnStatedFailure(this, itemIndex, response);

				const choice = response.choices?.[0];
				const toolCalls = choice?.message?.tool_calls;
				const refusal = choice?.message?.refusal;

				returnData.push({
					json: {
						text: choice?.message?.content ?? '',
						finishReason: choice?.finish_reason ?? null,
						...(refusal ? { refusal } : {}),
						...(toolCalls?.length ? { toolCalls } : {}),
						response: response as unknown as IDataObject,
					},
					pairedItem: { item: itemIndex },
				});
			} catch (error) {
				// The SDK wraps anything the transport throws in `APIConnectionError`, whose
				// message is always "Connection error." and whose real reason is on `cause`.
				// Without unwrapping, a blocked domain, a refused login and a DNS failure read alike.
				// An error this node threw already names the failure and carries its own hint, and
				// its `cause` is the plain inner error, so unwrapping it would drop the hint.
				const reason =
					error instanceof NodeOperationError
						? error
						: isRecord(error) && error.cause instanceof Error
							? error.cause
							: error;

				if (!this.continueOnFail()) {
					throw new NodeOperationError(this.getNode(), reason as Error, {
						itemIndex,
						description: isRecord(reason) ? (reason.description as string | undefined) : undefined,
					});
				}

				returnData.push({
					json: { error: (reason as Error).message },
					pairedItem: { item: itemIndex },
				});
			}
		}

		return [returnData];
	}
}
