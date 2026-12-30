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
import { minimaxTextModelOptions } from '../../vendors/MiniMax/helpers/modelOptions';
import { modelSearch } from '../../vendors/MiniMax/methods/listSearch';
import { openAiFailedAttemptHandler } from '../../vendors/OpenAi/helpers/error-handling';

export class LmChatMinimax implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'MiniMax Chat Model',

		name: 'lmChatMinimax',
		icon: 'file:minimax.svg',
		group: ['transform'],
		version: [1, 1.1, 1.2],
		defaultVersion: 1.2,
		description: 'Run MiniMax models, with options to hide or show reasoning',
		defaults: {
			name: 'MiniMax Chat Model',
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
						url: 'https://docs.n8n.io/integrations/builtin/cluster-nodes/sub-nodes/n8n-nodes-langchain.lmchatminimax/',
					},
				],
			},
			alias: ['minimax'],
		},

		inputs: [],

		outputs: [NodeConnectionTypes.AiLanguageModel],
		outputNames: ['Model'],
		credentials: [
			{
				name: 'minimaxApi',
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
				displayName: 'Model',
				name: 'model',
				type: 'options',
				description:
					'The model which will generate the completion. <a href="https://platform.minimax.io/docs/api-reference/text-openai-api">Learn more</a>.',
				options: minimaxTextModelOptions.v1,
				default: 'MiniMax-M2.7',
				displayOptions: {
					show: {
						'@version': [1],
					},
				},
			},
			{
				displayName: 'Model',
				name: 'model',
				type: 'options',
				description:
					'The model which will generate the completion. <a href="https://platform.minimax.io/docs/api-reference/text-openai-api">Learn more</a>.',
				options: minimaxTextModelOptions.v1_1,
				default: 'MiniMax-M3',
				builderHint: {
					propertyHint:
						"Choose a model from this node version's supported options. " + MODEL_SELECTION_HINT,
				},
				displayOptions: {
					show: {
						'@version': [1.1],
					},
				},
			},
			{
				displayName: 'Model',
				name: 'model',
				type: 'resourceLocator',
				default: { mode: 'list', value: 'MiniMax-M3' },
				builderHint: { propertyHint: MODEL_SELECTION_HINT },
				required: true,
				description:
					'The model which will generate the completion. <a href="https://platform.minimax.io/docs/api-reference/text-openai-api">Learn more</a>.',
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						typeOptions: {
							searchListMethod: 'modelSearch',
							searchable: true,
						},
					},
					{
						displayName: 'ID',
						name: 'id',
						type: 'string',
						placeholder: 'e.g. MiniMax-M3',
					},
				],
				displayOptions: {
					show: {
						'@version': [{ _cnd: { gte: 1.2 } }],
					},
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
						displayName: 'Hide Thinking',
						name: 'hideThinking',
						default: true,
						type: 'boolean',
						description:
							'Whether to strip chain-of-thought reasoning from the response, returning only the final answer',
					},
					{
						displayName: 'Maximum Number of Tokens',
						name: 'maxTokens',
						default: -1,
						description:
							'The maximum number of tokens to generate in the completion. The limit depends on the selected model.',
						type: 'number',
					},
					{
						displayName: 'Sampling Temperature',
						name: 'temperature',
						default: 0.7,
						typeOptions: { maxValue: 1, minValue: 0, numberPrecision: 1 },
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
				],
			},
		],
	};

	methods = {
		listSearch: { modelSearch },
	};

	async supplyData(this: ISupplyDataFunctions, itemIndex: number): Promise<SupplyData> {
		const credentials = await this.getCredentials<OpenAICompatibleCredential & { region?: string }>(
			'minimaxApi',
		);

		const modelName = this.getNodeParameter('model', itemIndex, '', {
			extractValue: true,
		}) as string;

		const options = this.getNodeParameter('options', itemIndex, {}) as {
			hideThinking?: boolean;
			maxTokens?: number;
			maxRetries: number;
			timeout: number;
			temperature?: number;
			topP?: number;
		};

		const hideThinking = options.hideThinking ?? true;

		const timeout = options.timeout;
		// Explicit, so the client does not read a base URL from the host environment. The default
		// follows the credential's region, as the credential's own URL field does.
		const baseURL =
			credentials.url ||
			(credentials.region === 'china'
				? 'https://api.minimaxi.com/v1'
				: 'https://api.minimax.io/v1');
		const configuration: ClientOptions = {
			baseURL,
			fetch: withoutHostEnvHeaders(
				this.helpers.withGatewayCreditsBackup('minimaxApi', aiClientFetch),
				bearerAuthHeaders(credentials.apiKey),
			),
			...getOpenAiClientIdentity(),
			fetchOptions: {
				dispatcher: getProxyAgent(
					baseURL,
					{
						headersTimeout: timeout,
						bodyTimeout: timeout,
					},
					this.helpers.getSecureEgressFilter(),
				),
			},
		};

		const model = new ChatOpenAI({
			apiKey: getRequiredApiKey(this.getNode(), credentials.apiKey),
			model: modelName,
			...options,
			timeout,
			maxRetries: options.maxRetries ?? 2,
			configuration,
			callbacks: [new N8nLlmTracing(this)],
			modelKwargs: hideThinking ? { reasoning_split: true } : undefined,
			onFailedAttempt: makeN8nLlmFailedAttemptHandler(this, openAiFailedAttemptHandler),
		});

		return {
			response: model,
		};
	}
}
