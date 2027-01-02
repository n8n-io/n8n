import { GoogleGenerativeAIEmbeddings } from '@langchain/google-genai';
import {
	NodeConnectionTypes,
	NodeOperationError,
	requestPath,
	type ILoadOptionsFunctions,
	type INodePropertyOptions,
	type INodeType,
	type INodeTypeDescription,
	type ISupplyDataFunctions,
	type SupplyData,
} from 'n8n-workflow';

import { logWrapper, getConnectionHintNoticeField, proxyFetch } from '@n8n/ai-utilities';

import { getRequiredApiKey } from '@utils/helpers';

import { apiRequest } from '../../vendors/GoogleGemini/transport';

type GoogleModelPage = {
	models?: Array<{ name: string; description?: string }>;
	nextPageToken?: string;
};

async function listModels(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const maxPages = 50;
	const options: INodePropertyOptions[] = [];
	let pageToken: string | undefined;

	for (let page = 0; page < maxPages; page++) {
		const response: GoogleModelPage = await apiRequest.call(
			this,
			'GET',
			requestPath`/v1beta/models`,
			{
				qs: pageToken ? { pageToken } : undefined,
			},
		);

		for (const model of response.models ?? []) {
			if (model.name.includes('embedding')) {
				options.push({ name: model.name, value: model.name, description: model.description });
			}
		}

		pageToken = response.nextPageToken;
		if (!pageToken) {
			return options.sort((a, b) => a.name.localeCompare(b.name));
		}
	}

	throw new NodeOperationError(
		this.getNode(),
		`Google Gemini model list exceeded ${maxPages} pages`,
	);
}

export class EmbeddingsGoogleGemini implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Embeddings Google Gemini',
		name: 'embeddingsGoogleGemini',
		icon: 'file:google.svg',
		group: ['transform'],
		version: 1,
		description: 'Use Google Gemini Embeddings',
		defaults: {
			name: 'Embeddings Google Gemini',
		},
		requestDefaults: {
			ignoreHttpStatusErrors: true,
			baseURL: '={{ $credentials.host }}',
		},
		credentials: [
			{
				name: 'googlePalmApi',
				required: true,
			},
		],
		codex: {
			categories: ['AI'],
			subcategories: {
				AI: ['Embeddings'],
			},
			resources: {
				primaryDocumentation: [
					{
						url: 'https://docs.n8n.io/integrations/builtin/cluster-nodes/sub-nodes/n8n-nodes-langchain.embeddingsgooglegemini/',
					},
				],
			},
		},

		inputs: [],

		outputs: [NodeConnectionTypes.AiEmbedding],
		outputNames: ['Embeddings'],
		properties: [
			getConnectionHintNoticeField([NodeConnectionTypes.AiVectorStore]),
			{
				displayName:
					'Each model is using different dimensional density for embeddings. Please make sure to use the same dimensionality for your vector store. The default model is using 768-dimensional embeddings.',
				name: 'notice',
				type: 'notice',
				default: '',
			},
			{
				// Keep the existing model label when changing how the options are loaded.
				// eslint-disable-next-line n8n-nodes-base/node-param-display-name-wrong-for-dynamic-options
				displayName: 'Model',
				name: 'modelName',
				type: 'options',
				// eslint-disable-next-line n8n-nodes-base/node-param-description-wrong-for-dynamic-options
				description:
					'The model which will generate the embeddings. <a href="https://developers.generativeai.google/api/rest/generativelanguage/models/list">Learn more</a>.',
				typeOptions: {
					loadOptionsMethod: 'listModels',
				},
				routing: {
					send: {
						type: 'body',
						property: 'model',
					},
				},
				default: 'models/gemini-embedding-001',
			},
		],
	};

	methods = {
		loadOptions: {
			listModels,
		},
	};

	async supplyData(this: ISupplyDataFunctions, itemIndex: number): Promise<SupplyData> {
		this.logger.debug('Supply data for embeddings Google Gemini');
		const modelName = this.getNodeParameter(
			'modelName',
			itemIndex,
			'models/gemini-embedding-001',
		) as string;
		const credentials = await this.getCredentials('googlePalmApi');
		const egressFilter = this.helpers.getSecureEgressFilter();
		const embeddings = new GoogleGenerativeAIEmbeddings({
			apiKey: getRequiredApiKey(this.getNode(), credentials.apiKey),
			baseUrl: credentials.host as string,
			fetch: this.helpers.withGatewayCreditsBackup(
				'googlePalmApi',
				async (input: RequestInfo | URL, init?: RequestInit) =>
					await proxyFetch({ input, init, egressFilter }),
			),
			model: modelName,
			// LangChain defaults to 6 retries, so a failing connection surfaced only after minutes
			maxRetries: 2,
		});

		return {
			response: logWrapper(embeddings, this),
		};
	}
}
