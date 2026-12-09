import { listAlibabaModels } from './providers/alibaba';
import { listAnthropicModels } from './providers/anthropic';
import { listCohereModels } from './providers/cohere';
import { listDeepSeekModels } from './providers/deepseek';
import { listGoogleModels } from './providers/google';
import { listGroqModels } from './providers/groq';
import { listMiniMaxModels } from './providers/minimax';
import { listMistralModels } from './providers/mistral';
import { listMoonshotAiModels } from './providers/moonshotai';
import { listNvidiaModels } from './providers/nvidia';
import { listOllamaModels } from './providers/ollama';
import { listOpenAiModels } from './providers/openai';
import { listOpenRouterModels } from './providers/openrouter';
import { listVercelModels } from './providers/vercel';
import { listXaiModels } from './providers/xai';
import type { ListModelsFn, ListModelsOptions, ProviderModel } from './types';

/**
 * Live chat-model discovery per provider: each function asks the provider's
 * own model-list API which models the given credential can call. Shared by the
 * chat sub-nodes' model dropdowns and the agents feature's model catalog, so
 * provider knowledge (endpoint, auth, chat-model filtering) lives in one place.
 *
 * Each provider implements {@link ListModelsFn} in its own file under
 * `providers/`, ported 1:1 from the corresponding chat node's `searchModels`
 * method or `loadOptions` routing config (see the source reference on each).
 * When changing behavior here, keep the node in sync.
 */
export const MODEL_DISCOVERY_PROVIDERS: Record<string, ListModelsFn> = {
	alibaba: listAlibabaModels,
	anthropic: listAnthropicModels,
	cohere: listCohereModels,
	deepseek: listDeepSeekModels,
	google: listGoogleModels,
	groq: listGroqModels,
	minimax: listMiniMaxModels,
	mistral: listMistralModels,
	moonshotai: listMoonshotAiModels,
	nvidia: listNvidiaModels,
	ollama: listOllamaModels,
	openai: listOpenAiModels,
	openrouter: listOpenRouterModels,
	vercel: listVercelModels,
	xai: listXaiModels,
};

export function isModelDiscoveryProvider(provider: string): boolean {
	return provider in MODEL_DISCOVERY_PROVIDERS;
}

export async function listModelsForProvider(
	provider: string,
	options: ListModelsOptions,
): Promise<ProviderModel[]> {
	const listModels = MODEL_DISCOVERY_PROVIDERS[provider];
	if (!listModels) {
		throw new Error(`Unknown model discovery provider: "${provider}"`);
	}
	return await listModels(options);
}

export {
	classifyChatModelFailure,
	type ChatModelFailureKind,
} from './chat-model-errors';
export { listAlibabaModels, shouldIncludeAlibabaModel } from './providers/alibaba';
export { listAnthropicModels } from './providers/anthropic';
export {
	AZURE_AI_FOUNDRY_AUDIENCE,
	AzureProjectNotFoundError,
	getAzureFoundryOrigin,
	listAzureOpenAiModels,
	shouldIncludeAzureModel,
	type AzureOpenAiListModelsOptions,
	type AzureDeploymentModel,
} from './providers/azure';
export { listCohereModels } from './providers/cohere';
export { listDeepSeekModels } from './providers/deepseek';
export {
	getGoogleModelLabel,
	listGoogleModels,
	parseGoogleModels,
	shouldIncludeGoogleModel,
	type GoogleModel,
} from './providers/google';
export { pinPrioritizedModels } from '@n8n/api-types';
export { listGroqModels } from './providers/groq';
export { listMiniMaxModels } from './providers/minimax';
export { listMistralModels } from './providers/mistral';
export { listMoonshotAiModels } from './providers/moonshotai';
export { listNvidiaModels } from './providers/nvidia';
export { listOllamaModels } from './providers/ollama';
export {
	listOpenAiModels,
	shouldIncludeOpenAiModel,
	OFFICIAL_OPENAI_HOSTNAMES,
	isOpenAiCustomEndpoint,
} from './providers/openai';
export { listOpenRouterModels } from './providers/openrouter';
export { listVercelModels } from './providers/vercel';
export { listXaiModels } from './providers/xai';
export { assertHeaderByteStrings, ensureUrlPathSuffix } from './request';
export type { ListModelsFn, ListModelsOptions, ProviderModel } from './types';
