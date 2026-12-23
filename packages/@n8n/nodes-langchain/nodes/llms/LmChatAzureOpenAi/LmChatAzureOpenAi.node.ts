import { AzureChatOpenAI, type ClientOptions } from '@langchain/openai';
import {
	NodeOperationError,
	NodeConnectionTypes,
	type INodeType,
	type INodeTypeDescription,
	type ISupplyDataFunctions,
	type SupplyData,
} from 'n8n-workflow';

import { createEntraAzureClient } from '@utils/azure-entra-client';
import { getProxyAgent } from '@utils/httpProxyAgent';
import { azureAuthHeaders, getOpenAiClientIdentity, guardedFetch } from '@utils/host-env-guard';

import { setupApiKeyAuthentication } from './credentials/api-key';
import { setupOAuth2Authentication } from './credentials/oauth2';
import { properties } from './properties';
import { AuthenticationType } from './types';
import type {
	AzureOpenAIApiKeyModelConfig,
	AzureOpenAIOAuth2ModelConfig,
	AzureOpenAIOptions,
} from './types';
import { makeN8nLlmFailedAttemptHandler } from '../n8nLlmFailedAttemptHandler';
import { N8nLlmTracing } from '../N8nLlmTracing';

export class LmChatAzureOpenAi implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Azure OpenAI Chat Model',

		name: 'lmChatAzureOpenAi',
		icon: 'file:azure.svg',
		group: ['transform'],
		version: 1,
		description: 'For advanced usage with an AI chain',
		defaults: {
			name: 'Azure OpenAI Chat Model',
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
						url: 'https://docs.n8n.io/integrations/builtin/cluster-nodes/sub-nodes/n8n-nodes-langchain.lmchatazureopenai/',
					},
				],
			},
		},

		inputs: [],

		outputs: [NodeConnectionTypes.AiLanguageModel],
		outputNames: ['Model'],
		credentials: [
			{
				name: 'azureOpenAiApi',
				required: true,
				displayOptions: {
					show: {
						authentication: [AuthenticationType.ApiKey],
					},
				},
			},
			{
				name: 'azureEntraCognitiveServicesOAuth2Api',
				required: true,
				displayOptions: {
					show: {
						authentication: [AuthenticationType.EntraOAuth2],
					},
				},
			},
		],
		properties,
	};

	async supplyData(this: ISupplyDataFunctions, itemIndex: number): Promise<SupplyData> {
		try {
			const authenticationMethod = this.getNodeParameter(
				'authentication',
				itemIndex,
			) as AuthenticationType;
			const modelName = this.getNodeParameter('model', itemIndex) as string;
			const options = this.getNodeParameter('options', itemIndex, {}) as AzureOpenAIOptions;

			// Set up Authentication based on selection and get configuration
			let modelConfig: AzureOpenAIApiKeyModelConfig | AzureOpenAIOAuth2ModelConfig;
			switch (authenticationMethod) {
				case AuthenticationType.ApiKey:
					modelConfig = await setupApiKeyAuthentication.call(this, 'azureOpenAiApi');
					break;
				case AuthenticationType.EntraOAuth2:
					modelConfig = await setupOAuth2Authentication.call(
						this,
						'azureEntraCognitiveServicesOAuth2Api',
					);
					break;
				default:
					throw new NodeOperationError(this.getNode(), 'Invalid authentication method');
			}

			this.logger.info(`Instantiating AzureChatOpenAI model with deployment: ${modelName}`);

			const timeout = options.timeout ?? 60000;

			// One resolved host for the client. Passing it explicitly also stops LangChain falling
			// back to AZURE_OPENAI_ENDPOINT. `||` not `??`: a cleared Endpoint field stores ''.
			const azureOpenAIEndpoint =
				modelConfig.azureOpenAIEndpoint ||
				`https://${modelConfig.azureOpenAIApiInstanceName}.openai.azure.com`;

			const configuration: ClientOptions = {
				fetch: guardedFetch(
					azureAuthHeaders({
						apiKey: modelConfig.azureOpenAIApiKey,
						tokenProvider: modelConfig.azureADTokenProvider,
					}),
				),
				...getOpenAiClientIdentity(),
				fetchOptions: {
					dispatcher: getProxyAgent(),
				},
			};

			// Create and return the model
			const model = new AzureChatOpenAI({
				// Model name is required so logs are correct
				// Also ensures internal logic (like mapping "maxTokens" to "maxCompletionTokens") is correct
				model: modelName,
				azureOpenAIApiDeploymentName: modelName,
				...modelConfig,
				...options,
				// Set after options so nothing can unset it. An explicit '' keeps LangChain from
				// reading AZURE_OPENAI_API_KEY when Entra ID is used
				azureOpenAIApiKey: modelConfig.azureOpenAIApiKey ?? '',
				azureOpenAIEndpoint,
				// Always derived from the endpoint above, so AZURE_OPENAI_BASE_PATH in the host
				// environment is never used. LangChain appends the deployment name to it.
				azureOpenAIBasePath: `${azureOpenAIEndpoint.replace(/\/+$/, '')}/openai/deployments`,
				timeout,
				maxRetries: options.maxRetries ?? 2,
				callbacks: [new N8nLlmTracing(this)],
				configuration,
				modelKwargs: options.responseFormat
					? {
							response_format: { type: options.responseFormat },
						}
					: undefined,
				onFailedAttempt: makeN8nLlmFailedAttemptHandler(this),
			});

			if (modelConfig.azureADTokenProvider) {
				// Built here so the client gets no API key, not the one in AZURE_OPENAI_API_KEY
				const client = createEntraAzureClient({
					endpoint: azureOpenAIEndpoint,
					deployment: modelName,
					apiVersion: modelConfig.azureOpenAIApiVersion,
					tokenProvider: modelConfig.azureADTokenProvider,
					timeout,
					configuration,
				});
				const delegates = model as unknown as {
					completions: { client: unknown };
					responses: { client: unknown };
				};
				delegates.completions.client = client;
				delegates.responses.client = client;
			}

			this.logger.info(`Azure OpenAI client initialized for deployment: ${modelName}`);

			return {
				response: model,
			};
		} catch (error) {
			this.logger.error(`Error in LmChatAzureOpenAi.supplyData: ${error.message}`, error);

			// Re-throw NodeOperationError directly, wrap others
			if (error instanceof NodeOperationError) {
				throw error;
			}

			throw new NodeOperationError(
				this.getNode(),
				`Failed to initialize Azure OpenAI client: ${error.message}`,
				error,
			);
		}
	}
}
