import { ChatOpenAI, type ClientOptions } from '@langchain/openai';
import {
	getProxyAgent,
	aiClientFetch,
	makeN8nLlmFailedAttemptHandler,
	N8nLlmTracing,
	getConnectionHintNoticeField,
} from '@n8n/ai-utilities';

import {
	NodeConnectionTypes,
	type INodeType,
	type INodeTypeDescription,
	type ISupplyDataFunctions,
	type SupplyData,
} from 'n8n-workflow';

import { getRequiredApiKey } from '@utils/helpers';
import {
	bearerAuthHeaders,
	getOpenAiClientIdentity,
	withoutHostEnvHeaders,
} from '@utils/host-env-guard';
import { MODEL_SELECTION_HINT } from '@utils/model-builder-hints';

import type { OpenAICompatibleCredential } from '../../../types/types';
import { openAiFailedAttemptHandler } from '../../vendors/OpenAi/helpers/error-handling';

interface OpenAIToolCall {
	function?: { arguments?: unknown };
}

interface OpenAIChoice {
	message?: { tool_calls?: OpenAIToolCall[] };
}

function isOpenAIResponseWithChoices(json: unknown): json is { choices: OpenAIChoice[] } {
	return (
		typeof json === 'object' &&
		json !== null &&
		'choices' in json &&
		Array.isArray((json as { choices: unknown }).choices)
	);
}

/**
 * Wraps fetch to fix empty tool call arguments in API responses.
 *
 * When Anthropic models are accessed through OpenRouter, tool calls for tools
 * with no parameters return empty string arguments ("") instead of "{}".
 * LangChain's parseToolCall does JSON.parse("") which throws, breaking the agent.
 * This wrapper normalizes empty arguments to "{}" before LangChain sees them.
 */
function createOpenRouterFetch(baseFetch: typeof globalThis.fetch): typeof globalThis.fetch {
	return async (input, init) => {
		const response = await baseFetch(input, init);

		const contentType = response.headers.get('content-type') ?? '';
		if (!contentType.includes('json')) return response;

		// Clone before reading, since .json() consumes the body. If no
		// modification is needed we return the clone with the original body intact.
		const clone = response.clone();
		const json: unknown = await response.json();

		if (!isOpenAIResponseWithChoices(json)) return clone;

		const isInvalidArgs = (args: unknown): boolean => typeof args !== 'string' || !args.trim();

		const toolCallsToFix = json.choices
			.flatMap((choice) => choice.message?.tool_calls ?? [])
			.filter((tc) => tc.function && isInvalidArgs(tc.function.arguments));

		if (toolCallsToFix.length === 0) return clone;

		for (const tc of toolCallsToFix) {
			if (!tc.function) continue;
			const { arguments: args } = tc.function;
			// Preserve already-parsed plain objects by stringifying them.
			// Arrays and other non-object types are not valid tool args, so default to '{}'.
			const isPlainObject = typeof args === 'object' && args !== null && !Array.isArray(args);
			tc.function.arguments = isPlainObject ? JSON.stringify(args) : '{}';
		}

		const body = JSON.stringify(json);
		return new Response(body, {
			status: response.status,
			statusText: response.statusText,
			headers: { 'content-type': contentType },
		});
	};
}

export class LmChatOpenRouter implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'OpenRouter Chat Model',
		name: 'lmChatOpenRouter',
		icon: { light: 'file:openrouter.svg', dark: 'file:openrouter.dark.svg' },
		group: ['transform'],
		version: [1],
		description: 'For advanced usage with an AI chain',
		defaults: {
			name: 'OpenRouter Chat Model',
		},
		codex: {
			categories: ['AI'],
			subcategories: {
				AI: ['Language Models', 'Root Nodes'],
				'Language Models': ['Chat Models (Recommended)'],
			},
			resources: {
				primaryDocumentation: [
					{
						url: 'https://docs.n8n.io/integrations/builtin/cluster-nodes/sub-nodes/n8n-nodes-langchain.lmchatopenrouter/',
					},
				],
			},
		},

		inputs: [],

		outputs: [NodeConnectionTypes.AiLanguageModel],
		outputNames: ['Model'],
		credentials: [
			{
				name: 'openRouterApi',
				required: true,
			},
		],
		requestDefaults: {
			ignoreHttpStatusErrors: true,
			baseURL: '={{ $credentials?.url }}',
		},
		properties: [
			getConnectionHintNoticeField([NodeConnectionTypes.AiChain, NodeConnectionTypes.AiAgent]),
			{
				displayName:
					'If using JSON response format, you must include word "json" in the prompt in your chain or agent. Also, make sure to select latest models released post November 2023.',
				name: 'notice',
				type: 'notice',
				default: '',
				displayOptions: {
					show: {
						'/options.responseFormat': ['json_object'],
					},
				},
			},
			{
				displayName: 'Model',
				name: 'model',
				type: 'options',
				description:
					'The model which will generate the completion. <a href="https://openrouter.ai/docs/models">Learn more</a>.',
				typeOptions: {
					loadOptions: {
						routing: {
							request: {
								method: 'GET',
								url: '/models',
							},
							output: {
								postReceive: [
									{
										type: 'rootProperty',
										properties: {
											property: 'data',
										},
									},
									{
										type: 'setKeyValue',
										properties: {
											name: '={{$responseItem.id}}',
											value: '={{$responseItem.id}}',
										},
									},
									{
										type: 'sort',
										properties: {
											key: 'name',
										},
									},
								],
							},
						},
					},
				},
				routing: {
					send: {
						type: 'body',
						property: 'model',
					},
				},
				default: 'openai/gpt-4.1-mini',
				builderHint: {
					propertyHint:
						"Use the exact provider-prefixed ID returned by OpenRouter. Do not construct an OpenRouter ID from another provider's model name. " +
						MODEL_SELECTION_HINT,
				},
			},
			{
				displayName: 'Options',
				name: 'options',
				placeholder: 'Add Option',
				description: 'Additional options to add',
				type: 'collection',
				default: {},
				options: [
					{
						displayName: 'Reasoning Effort',
						name: 'reasoningEffort',
						type: 'options',
						default: 'medium',
						description:
							'Controls the amount of reasoning effort the model will use to generate a response. Higher values may result in more accurate and detailed responses, but may also take longer to generate.',
						options: [
							{
								name: 'Extra High',
								value: 'xhigh',
							},
							{
								name: 'High',
								value: 'high',
							},
							{
								name: 'Low',
								value: 'low',
							},
							{
								name: 'Medium',
								value: 'medium',
							},
							{
								name: 'Minimal',
								value: 'minimal',
							},
						],
					},
					{
						displayName: 'Frequency Penalty',
						name: 'frequencyPenalty',
						default: 0,
						typeOptions: { maxValue: 2, minValue: -2, numberPrecision: 1 },
						description:
							"Positive values penalize new tokens based on their existing frequency in the text so far, decreasing the model's likelihood to repeat the same line verbatim",
						type: 'number',
					},
					{
						displayName: 'Maximum Number of Tokens',
						name: 'maxTokens',
						default: -1,
						description:
							'The maximum number of tokens to generate in the completion. Most models have a context length of 2048 tokens (except for the newest models, which support 32,768).',
						type: 'number',
						typeOptions: {
							maxValue: 32768,
						},
					},
					{
						displayName: 'Response Format',
						name: 'responseFormat',
						default: 'text',
						type: 'options',
						options: [
							{
								name: 'Text',
								value: 'text',
								description: 'Regular text response',
							},
							{
								name: 'JSON',
								value: 'json_object',
								description:
									'Enables JSON mode, which should guarantee the message the model generates is valid JSON',
							},
						],
					},
					{
						displayName: 'Presence Penalty',
						name: 'presencePenalty',
						default: 0,
						typeOptions: { maxValue: 2, minValue: -2, numberPrecision: 1 },
						description:
							"Positive values penalize new tokens based on whether they appear in the text so far, increasing the model's likelihood to talk about new topics",
						type: 'number',
					},
					{
						displayName: 'Sampling Temperature',
						name: 'temperature',
						default: 0.7,
						typeOptions: { maxValue: 2, minValue: 0, numberPrecision: 1 },
						description:
							'Controls randomness: Lowering results in less random completions. As the temperature approaches zero, the model will become deterministic and repetitive.',
						type: 'number',
					},
					{
						displayName: 'Timeout',
						name: 'timeout',
						default: 360000,
						description: 'Maximum amount of time a request is allowed to take in milliseconds',
						type: 'number',
					},
					{
						displayName: 'Max Retries',
						name: 'maxRetries',
						default: 2,
						description: 'Maximum number of retries to attempt',
						type: 'number',
					},
					{
						displayName: 'Top P',
						name: 'topP',
						default: 1,
						typeOptions: { maxValue: 1, minValue: 0, numberPrecision: 1 },
						description:
							'Controls diversity via nucleus sampling: 0.5 means half of all likelihood-weighted options are considered. We generally recommend altering this or temperature but not both.',
						type: 'number',
					},
					{
						displayName: 'Provider Routing',
						name: 'providerRouting',
						type: 'collection',
						default: {},
						description:
							'Configure which sub-providers handle your requests. <a href="https://openrouter.ai/docs/provider-routing">Learn more</a>.',
						placeholder: 'Add Provider Routing Option',
						options: [
							{
								displayName: 'Order',
								name: 'order',
								type: 'string',
								default: '',
								placeholder: 'anthropic,openai,google',
								description:
									'Comma-separated list of provider slugs to try in order. <a href="https://openrouter.ai/docs/provider-routing#provider-sorting">Learn more</a>.',
							},
							{
								displayName: 'Allow Fallbacks',
								name: 'allowFallbacks',
								type: 'boolean',
								default: true,
								description: 'Whether to allow backup providers when the primary is unavailable',
							},
							{
								displayName: 'Require Parameters',
								name: 'requireParameters',
								type: 'boolean',
								default: false,
								description:
									'Whether to only use providers that support all parameters in your request',
							},
							{
								displayName: 'Data Collection',
								name: 'dataCollection',
								type: 'options',
								options: [
									{ name: 'Allow', value: 'allow' },
									{ name: 'Deny', value: 'deny' },
								],
								default: 'allow',
								description:
									"Select 'Deny' to route requests only through providers that don't collect your data",
							},
							{
								displayName: 'Zero Data Retention (ZDR)',
								name: 'zdr',
								type: 'boolean',
								default: false,
								description:
									'Whether to restrict routing to only providers with Zero Data Retention endpoints',
							},
							{
								displayName: 'Only',
								name: 'only',
								type: 'string',
								default: '',
								placeholder: 'azure,anthropic',
								description:
									'Comma-separated list of provider slugs to allow for this request. Only these providers will be used. <a href="https://openrouter.ai/docs/guides/routing/provider-selection#allowing-only-specific-providers">Learn more</a>.',
							},
							{
								displayName: 'Ignore',
								name: 'ignore',
								type: 'string',
								default: '',
								placeholder: 'anthropic,openai',
								description: 'Comma-separated list of provider slugs to skip for this request',
							},
							{
								displayName: 'Sort',
								name: 'sort',
								type: 'options',
								options: [
									{ name: 'Price', value: 'price' },
									{ name: 'Throughput', value: 'throughput' },
									{ name: 'Latency', value: 'latency' },
								],
								default: '',
								description:
									'Sort providers by a specific attribute. Disables load balancing and tries providers in order. <a href="https://openrouter.ai/docs/provider-routing#provider-sorting">Learn more</a>.',
							},
						],
					},
					{
						displayName: 'App Attribution',
						name: 'appAttribution',
						type: 'collection',
						default: {},
						description:
							'Attribute requests to an app in OpenRouter, for example one app for each workflow. OpenRouter identifies the app from the request headers, not from the API key.',
						placeholder: 'Add App Attribution Option',
						options: [
							{
								displayName: 'App URL',
								name: 'appUrl',
								type: 'string',
								default: '',
								placeholder: 'https://my-workflow.n8n.example.com',
								description:
									'URL that identifies the app, sent as the HTTP-Referer header. Use a different subdomain for each app. The URL does not need to load. Other headers are only sent when this is set.',
							},
							{
								displayName: 'App Title',
								name: 'appTitle',
								type: 'string',
								default: '',
								placeholder: 'n8n: My Workflow',
								description: 'Name of the app in OpenRouter, sent as the X-OpenRouter-Title header',
							},
							{
								displayName: 'Hide From Public Rankings',
								name: 'hideFromRankings',
								type: 'boolean',
								default: true,
								description:
									"Whether to keep the app out of OpenRouter's public rankings and app pages. OpenRouter only applies this on the first request that creates the app.",
							},
						],
					},
				],
			},
		],
	};

	async supplyData(this: ISupplyDataFunctions, itemIndex: number): Promise<SupplyData> {
		const credentials = await this.getCredentials<OpenAICompatibleCredential>('openRouterApi');

		const modelName = this.getNodeParameter('model', itemIndex) as string;

		const options = this.getNodeParameter('options', itemIndex, {}) as {
			reasoningEffort?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
			frequencyPenalty?: number;
			maxTokens?: number;
			maxRetries: number;
			timeout: number;
			presencePenalty?: number;
			temperature?: number;
			topP?: number;
			responseFormat?: 'text' | 'json_object';
			providerRouting?: {
				order?: string;
				allowFallbacks?: boolean;
				requireParameters?: boolean;
				dataCollection?: 'allow' | 'deny';
				zdr?: boolean;
				only?: string;
				ignore?: string;
				sort?: 'price' | 'throughput' | 'latency';
			};
			appAttribution?: {
				appUrl?: string;
				appTitle?: string;
				hideFromRankings?: boolean;
			};
		};

		const timeout = options.timeout;
		const configuration: ClientOptions = {
			baseURL: credentials.url || 'https://openrouter.ai/api/v1',
			fetch: createOpenRouterFetch(
				withoutHostEnvHeaders(aiClientFetch, bearerAuthHeaders(credentials.apiKey)),
			),
			...getOpenAiClientIdentity(),
			fetchOptions: {
				dispatcher: getProxyAgent(
					credentials.url || 'https://openrouter.ai/api/v1',
					{
						headersTimeout: timeout,
						bodyTimeout: timeout,
					},
					this.helpers.getSecureEgressFilter(),
				),
			},
		};

		const { reasoningEffort, providerRouting, responseFormat, appAttribution, ...modelOptions } =
			options;

		const { appUrl, appTitle, hideFromRankings = true } = appAttribution ?? {};
		// OpenRouter ignores the title and visibility headers without a referer
		if (appUrl) {
			configuration.defaultHeaders = {
				'HTTP-Referer': appUrl,
				...(appTitle && { 'X-OpenRouter-Title': appTitle }),
				...(hideFromRankings && { 'X-OpenRouter-App-Visibility': 'hidden' }),
			};
		}

		// Build provider routing object
		const provider: Record<string, unknown> = {};
		if (providerRouting) {
			if (providerRouting.order) {
				provider.order = providerRouting.order
					.split(',')
					.map((p) => p.trim())
					.filter((p) => p);
			}
			if (providerRouting.allowFallbacks !== undefined) {
				provider.allow_fallbacks = providerRouting.allowFallbacks;
			}
			if (providerRouting.requireParameters !== undefined) {
				provider.require_parameters = providerRouting.requireParameters;
			}
			if (providerRouting.dataCollection) {
				provider.data_collection = providerRouting.dataCollection;
			}
			if (providerRouting.zdr !== undefined) {
				provider.zdr = providerRouting.zdr;
			}
			if (providerRouting.only) {
				provider.only = providerRouting.only
					.split(',')
					.map((p) => p.trim())
					.filter((p) => p);
			}
			if (providerRouting.ignore) {
				provider.ignore = providerRouting.ignore
					.split(',')
					.map((p) => p.trim())
					.filter((p) => p);
			}
			if (providerRouting.sort) {
				provider.sort = providerRouting.sort;
			}
		}

		// Build modelKwargs
		const modelKwargs: Record<string, unknown> = {};
		if (reasoningEffort) {
			modelKwargs.reasoning = { effort: reasoningEffort };
		}
		if (responseFormat) {
			modelKwargs.response_format = { type: responseFormat };
		}
		if (Object.keys(provider).length > 0) {
			modelKwargs.provider = provider;
		}

		const model = new ChatOpenAI({
			apiKey: getRequiredApiKey(this.getNode(), credentials.apiKey),
			model: modelName,
			...modelOptions,
			timeout,
			maxRetries: options.maxRetries ?? 2,
			configuration,
			callbacks: [new N8nLlmTracing(this)],
			modelKwargs: Object.keys(modelKwargs).length > 0 ? modelKwargs : undefined,
			onFailedAttempt: makeN8nLlmFailedAttemptHandler(this, openAiFailedAttemptHandler),
		});

		return {
			response: model,
		};
	}
}
