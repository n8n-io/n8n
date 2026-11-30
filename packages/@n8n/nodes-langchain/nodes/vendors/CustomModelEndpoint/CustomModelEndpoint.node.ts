import { redactSecrets } from '@n8n/ai-utilities';
import { isRecord } from '@n8n/utils/is-record';
import { OpenAI } from 'openai';
import type { ChatCompletion, ChatCompletionCreateParamsNonStreaming } from 'openai/resources';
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
	frequencyPenalty?: number;
	presencePenalty?: number;
	temperature?: number;
	topP?: number;
	seed?: number;
	stop?: string;
	timeout?: number;
	reasoningSummary?: 'auto' | 'concise' | 'detailed';
	storeResponse?: boolean;
	truncation?: 'auto' | 'disabled';
	previousResponseId?: string;
	metadata?: unknown;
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

function reportTokenUsage(
	ctx: IExecuteFunctions,
	usage: ChatCompletion['usage'] | OpenAiResponse['usage'],
): void {
	// Chat Completions counts prompt and completion, Responses counts input and output
	const counts = usage as Record<string, unknown> | undefined;
	const inputTokens = asTokenCount(counts?.prompt_tokens ?? counts?.input_tokens);
	const outputTokens = asTokenCount(counts?.completion_tokens ?? counts?.output_tokens);
	if (inputTokens === undefined && outputTokens === undefined) return;

	accumulateTokenUsage(ctx, inputTokens ?? 0, outputTokens ?? 0);
}

/** The text of a Responses answer, joined from the output parts the model wrote. */
function responseText(response: OpenAiResponse): string {
	if (typeof response.output_text === 'string') return response.output_text;

	return (response.output ?? [])
		.flatMap((item) => (item.type === 'message' ? (item.content ?? []) : []))
		.flatMap((part) => (part.type === 'output_text' ? [part.text] : []))
		.join('');
}

/** A Responses answer carries its calls as output items, not beside the message. */
function responseToolCalls(response: OpenAiResponse) {
	return (response.output ?? []).filter(
		(item) => item.type === 'function_call' || item.type === 'custom_tool_call',
	);
}

/** A refusal is not an answer, so it travels beside the text rather than inside it. */
function responseRefusal(response: OpenAiResponse): string | undefined {
	const refusals = (response.output ?? [])
		.flatMap((item) => (item.type === 'message' ? (item.content ?? []) : []))
		.flatMap((part) => (part.type === 'refusal' ? [part.refusal] : []));

	return refusals.length > 0 ? refusals.join('') : undefined;
}

/**
 * A gateway can answer 200 with an HTML error page, an empty body or anything else its
 * front end serves. `responses.create` used to fail on that shape; posting the route
 * directly means nothing checks it before the answer is read as an empty one.
 */
function assertAnswer(
	ctx: IExecuteFunctions,
	itemIndex: number,
	response: unknown,
): asserts response is OpenAiResponse {
	if (isRecord(response)) return;

	throw new NodeOperationError(ctx.getNode(), 'The gateway did not answer with a response', {
		itemIndex,
		description: 'Check that the Base URL of the credential serves /responses.',
	});
}

// The type promises an object with a message, but a gateway is free to send the reason as
// text or to leave it out. A 200 body takes the known-value filter alone, so the redaction
// heuristic runs here rather than let a credential the gateway echoed reach the user.
function statedReason(error: unknown): string | undefined {
	const stated = typeof error === 'string' ? error : isRecord(error) ? error.message : undefined;

	return typeof stated === 'string' && stated.trim() ? redactSecrets(stated.trim()) : undefined;
}

/** What the node treats as a filled-in `json` field, for Extra Body and for Metadata alike. */
function hasJsonValue(value: unknown): boolean {
	return typeof value === 'string' ? value.trim() !== '' : Boolean(value);
}

/**
 * A `json` field holds the text the user typed unless the whole value is an expression.
 * The Responses API stores every metadata value as text, so a number or a nested object
 * is refused here rather than by the gateway.
 */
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

/** An expression can resolve to an object, and `String` would send it as "[object Object]". */
function textFor(ctx: IExecuteFunctions, itemIndex: number, name: string, label: string): string {
	const value = ctx.getNodeParameter(name, itemIndex, '');
	if (value === undefined || value === null) return '';

	if (typeof value !== 'object') return String(value).trim();
	if (value instanceof Date) return value.toISOString();

	// An object is worth sending only when it renders itself. A Luxon DateTime does, and
	// so does a list of strings; a plain object, a list of them and a Map all come out as
	// "[object ...]", which would reach the gateway as a placeholder and bill for nothing.
	const text = String(value);
	if (text.includes('[object ')) {
		throw new NodeOperationError(ctx.getNode(), `The "${label}" field needs text`, {
			itemIndex,
			description: 'The value in this field is an object. Send text instead.',
		});
	}

	return text.trim();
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
			apiFormatField,
			responsesFormatNotice,
			modelField,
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

				const body: ChatCompletionCreateParamsNonStreaming | ResponseCreateParamsNonStreaming =
					usesResponses
						? {
								...responsesBodyFor(this, itemIndex, model, options),
								...(hasExtraBody ? parseExtraBody(this, extraBody, itemIndex) : {}),
							}
						: {
								model,
								messages: messagesFor(this, itemIndex),
								max_tokens: limitOrUnset(options.maxTokens),
								max_completion_tokens: limitOrUnset(options.maxCompletionTokens),
								frequency_penalty: options.frequencyPenalty,
								presence_penalty: options.presencePenalty,
								temperature: options.temperature,
								top_p: options.topP,
								seed: options.seed,
								stop: options.stop
									? options.stop.split(',').map((entry) => entry.trim())
									: undefined,
								...(hasExtraBody ? parseExtraBody(this, extraBody, itemIndex) : {}),
							};

				// `stream` makes the SDK return a Stream, so there is no body for the node to read
				if ('stream' in body && body.stream) {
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
					// `responses.create` joins the answer text itself, and that pass walks `output`
					// and `content` with no guard, so a trimmed answer fails inside the client
					// before the node sees it. Posting the route directly keeps the reading here.
					const response = await client.post<OpenAiResponse>('/responses', { body, signal });
					assertAnswer(this, itemIndex, response);

					reportTokenUsage(this, response.usage);

					// Responses reports a generation failure in the body of a 200, so the SDK
					// does not throw and the item would otherwise pass as a success.
					// `incomplete` still carries the text the model did write, so only a stated
					// failure counts, whether the gateway puts it in `error` or in `status` alone
					if (response.error || response.status === 'failed') {
						const status = redactSecrets(String(response.status ?? 'failed'));
						throw new NodeOperationError(
							this.getNode(),
							statedReason(response.error) ?? 'The gateway did not finish the answer',
							{ itemIndex, description: `The gateway answered with status "${status}".` },
						);
					}

					const toolCalls = responseToolCalls(response);
					const refusal = responseRefusal(response);

					returnData.push({
						json: {
							text: responseText(response),
							status: response.status ?? null,
							...(refusal ? { refusal } : {}),
							...(toolCalls.length ? { toolCalls } : {}),
							response: response as unknown as IDataObject,
						},
						pairedItem: { item: itemIndex },
					});
					continue;
				}

				const response = await client.chat.completions.create(
					body as ChatCompletionCreateParamsNonStreaming,
					{ signal },
				);

				reportTokenUsage(this, response.usage);

				// A gateway in front of several providers reports an upstream failure in the body
				// of a 200 on this route too, which would otherwise pass as an empty answer.
				const failed = (response as { error?: unknown }).error;
				if (failed) {
					throw new NodeOperationError(
						this.getNode(),
						statedReason(failed) ?? 'The gateway did not finish the answer',
						{ itemIndex },
					);
				}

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
