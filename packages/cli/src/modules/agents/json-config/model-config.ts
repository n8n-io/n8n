import { type ModelConfig, type ResolvedCredential, mapCredentialForProvider } from '@n8n/agents';
import type { AgentCredentialProvider } from '../agent-credential-provider.contracts';
import { limitAiResponseBody } from '@n8n/ai-utilities';
import { splitModelId } from '@n8n/ai-utilities/agent-config';
import type { ModelUsageCredential } from '@n8n/ai-utilities/model-usage';
import { AI_GATEWAY_MANAGED_TAG, isAzureFoundryAnthropicModel } from '@n8n/api-types';
import { OutboundHttp } from '@n8n/backend-network';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';

import { createAiProxyFetch } from '@/utils/ai-proxy-fetch';
import { entraSsrfBridge } from '@/utils/entra-ssrf-bridge';
import { createAuthFetch, resolveAllowedDomains } from '@/utils/auth-fetch';
import { AzureFoundryDeploymentsService } from '../azure-foundry-deployments.service';
import { CHAT_MODEL_NODE_PROVIDER } from './chat-model-node';

export async function resolveCredentialAwareModelConfig(
	model: string,
	credential: string,
	credentialProvider: AgentCredentialProvider,
	options?: { responsesApiEnabled?: boolean },
): Promise<ModelConfig> {
	const usageCredential: ModelUsageCredential =
		credential === AI_GATEWAY_MANAGED_TAG ? { managedBy: 'aiGateway' } : { id: credential };
	const apply = (modelConfig: ModelConfig) =>
		withModelUsageCredential(
			applyResponsesApiStyle(modelConfig, options?.responsesApiEnabled),
			usageCredential,
		);
	const { provider, model: modelName } = splitModelId(model);
	if (provider === CHAT_MODEL_NODE_PROVIDER) {
		if (!credentialProvider.resolveChatModelNode) {
			throw new UserError('This agent cannot run a model from a chat model node here.');
		}
		return await credentialProvider.resolveChatModelNode(model, credential);
	}
	if (provider === 'google-vertex') {
		const selected = (await credentialProvider.list()).find((entry) => entry.id === credential);
		if (selected?.type !== 'googleVertexAiApi') {
			throw new UserError(
				'This model requires a Google Vertex AI credential. Select a compatible credential.',
			);
		}
	}

	if (credential === AI_GATEWAY_MANAGED_TAG) {
		if (!credentialProvider.resolveAiGatewayModelCredential) {
			throw new UserError(
				'This credential provider cannot resolve Gateway credits model credentials.',
			);
		}
		const raw = await credentialProvider.resolveAiGatewayModelCredential(provider);
		return apply({
			id: model,
			...mapCredentialForProvider(provider, raw),
			// The gateway serves OpenAI's Responses API, so pin the route here. The
			// model factory otherwise asks the endpoint which API it speaks, and this
			// one is known — /chat/completions rejects reasoning effort once tools are
			// attached.
			...(provider === 'openai' ? { apiStyle: 'responses' } : {}),
		});
	}

	const raw = await credentialProvider.resolve(credential);
	const mapped = mapCredentialForProvider(provider, raw);
	if (provider === 'ollama') {
		const allowedDomains = resolveAllowedDomains(raw);
		return withModelUsageCredential(
			{
				id: model,
				...mapped,
				wrapFetch: (baseFetch) => {
					const fetch = createAuthFetch({ baseFetch, initialHeaders: {}, allowedDomains });
					return async (input, init) => limitAiResponseBody(await fetch(input, init));
				},
			},
			usageCredential,
		);
	}
	if (provider === 'google-vertex') {
		const { getCachedCatalog } = await import('@n8n/agents/catalog');
		const catalog = await getCachedCatalog({
			fetch: createAiProxyFetch(Container.get(OutboundHttp)),
		});
		const sdk = catalog?.[provider]?.models[modelName]?.sdk;
		return apply({ id: model, ...mapped, ...(sdk !== undefined && { sdk }) });
	}
	if (provider === 'azure-openai') {
		const catalogModelId = await findFoundryCatalogModelId(credential, raw, modelName);
		return apply({
			id: model,
			...mapped,
			...entraSsrfBridge(raw),
			...(catalogModelId ? { catalogModelId } : {}),
		});
	}
	return apply({ id: model, ...mapped });
}

/**
 * Names the credential that pays for the model's calls, for model usage records. Set last, so a
 * field in the stored credential data can never override it.
 */
function withModelUsageCredential(
	modelConfig: ModelConfig,
	modelUsageCredential: ModelUsageCredential,
): ModelConfig {
	if (typeof modelConfig !== 'object' || modelConfig === null || 'doGenerate' in modelConfig) {
		return modelConfig;
	}
	return { ...modelConfig, modelUsageCredential };
}

/**
 * Sets `apiStyle` from the agent's `responsesApiEnabled` setting.
 * For OpenAI models, `false` selects Chat Completions and `true` selects the
 * Responses API; unset keeps the default route. For Foundry OpenAI deployments,
 * `true` selects the Responses API and unset stays on Chat Completions.
 * Claude on Foundry, classic Azure, and other providers are unchanged.
 */
function applyResponsesApiStyle(
	modelConfig: ModelConfig,
	enabled: boolean | undefined,
): ModelConfig {
	if (typeof modelConfig !== 'object' || modelConfig === null) return modelConfig;
	if (!('id' in modelConfig) || typeof modelConfig.id !== 'string') return modelConfig;
	if (modelConfig.id.startsWith('openai/')) {
		if (enabled === false) return { ...modelConfig, apiStyle: 'chat' };
		if (enabled === true) return { ...modelConfig, apiStyle: 'responses' };
		return modelConfig;
	}
	if (enabled === true && isFoundryOpenAiModelConfig(modelConfig)) {
		return { ...modelConfig, apiStyle: 'responses' };
	}
	return modelConfig;
}

function isFoundryOpenAiModelConfig(
	modelConfig: ModelConfig,
): modelConfig is { id: string; endpointType: 'foundry' } & Record<string, unknown> {
	if (typeof modelConfig !== 'object' || modelConfig === null) return false;
	if (!('id' in modelConfig) || typeof modelConfig.id !== 'string') return false;
	if (!modelConfig.id.startsWith('azure-openai/')) return false;
	if (isAzureFoundryAnthropicModel(modelConfig.id)) return false;
	return 'endpointType' in modelConfig && modelConfig.endpointType === 'foundry';
}

/**
 * A Foundry deployment name does not say which model it serves. Look the model
 * up, so cost and capabilities come from its catalog entry. Undefined when the
 * lookup fails or the credential is not a Foundry credential.
 */
async function findFoundryCatalogModelId(
	credentialId: string,
	credential: ResolvedCredential,
	modelName: string,
): Promise<string | undefined> {
	if (credential.endpointType !== 'foundry') return undefined;
	const underlying = await Container.get(AzureFoundryDeploymentsService).findUnderlyingModel(
		credentialId,
		credential,
		modelName,
	);
	return underlying ? `azure-openai/${underlying}` : undefined;
}
