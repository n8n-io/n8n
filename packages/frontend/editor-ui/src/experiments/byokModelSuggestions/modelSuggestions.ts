import type { AiGatewayModelPrice, AiGatewayModelPricesResponse } from '@n8n/api-types';
import type { INodeCredentialsDetails, INodeParameters } from 'n8n-workflow';

/**
 * Suggest a model only when it costs at least this much less than the current model.
 * A smaller saving is not worth the change of model for the user.
 */
export const MIN_SAVINGS = 0.2;

/** Absorbs floating-point error, so that exactly 20% counts as 20%. */
const EPSILON = 1e-9;

export interface SuggestedModelCandidate {
	/** The model parameter value on the suggested node. */
	model: string;
	/** Shown in the button label and the toast. */
	label: string;
	/** The id of the model in the models.dev catalog, which has its list price. */
	catalogId: string;
}

export interface SuggestedModel {
	/** The model family, for example "Kimi". */
	label: string;
	nodeType: string;
	credentialType: string;
	/** From the strongest to the cheapest model. The first one that saves enough is suggested. */
	candidates: SuggestedModelCandidate[];
}

/** Lower-cost chat models that Gateway credits serve. */
export const SUGGESTED_MODELS: SuggestedModel[] = [
	{
		label: 'Kimi',
		nodeType: '@n8n/n8n-nodes-langchain.lmChatMoonshot',
		credentialType: 'moonshotApi',
		candidates: [{ model: 'kimi-k2.6', label: 'Kimi K2.6', catalogId: 'moonshotai/kimi-k2.6' }],
	},
	{
		label: 'Qwen',
		nodeType: '@n8n/n8n-nodes-langchain.lmChatAlibabaCloud',
		credentialType: 'alibabaCloudApi',
		candidates: [
			{ model: 'qwen-max', label: 'Qwen Max', catalogId: 'alibaba/qwen-max' },
			{ model: 'qwen-plus', label: 'Qwen Plus', catalogId: 'alibaba/qwen-plus' },
			{ model: 'qwen-flash', label: 'Qwen Flash', catalogId: 'alibaba/qwen-flash' },
		],
	},
];

/** Chat model nodes whose model has a list price in models.dev, by their catalog provider. */
const CATALOG_PROVIDER_BY_NODE_TYPE: Record<string, string> = {
	'@n8n/n8n-nodes-langchain.lmChatOpenAi': 'openai',
	'@n8n/n8n-nodes-langchain.lmChatAnthropic': 'anthropic',
	'@n8n/n8n-nodes-langchain.lmChatGoogleGemini': 'google',
	'@n8n/n8n-nodes-langchain.lmChatMistralCloud': 'mistral',
	'@n8n/n8n-nodes-langchain.lmChatDeepSeek': 'deepseek',
	'@n8n/n8n-nodes-langchain.lmChatXAiGrok': 'xai',
	'@n8n/n8n-nodes-langchain.lmChatGroq': 'groq',
	'@n8n/n8n-nodes-langchain.lmChatOpenRouter': 'openrouter',
};

export function isSuggestibleChatModel(nodeType: string): boolean {
	return nodeType in CATALOG_PROVIDER_BY_NODE_TYPE;
}

/** The first credential slot that holds the user's own credential. */
export function getOwnCredentialType(
	credentials: Record<string, INodeCredentialsDetails> | undefined,
): string | undefined {
	return Object.entries(credentials ?? {}).find(
		([, credential]) => !!credential.id && !credential.__aiGatewayManaged,
	)?.[0];
}

/** The model the node uses, or `undefined` when it is not a fixed value. */
export function getCurrentModel(parameters: INodeParameters | undefined): string | undefined {
	const raw = parameters?.model ?? parameters?.modelName;
	const value =
		raw && typeof raw === 'object' && !Array.isArray(raw) && 'value' in raw ? raw.value : raw;
	if (typeof value !== 'string' || value === '' || value.startsWith('=')) return undefined;
	return value.replace(/^models\//, '');
}

/**
 * The catalog ids to look up for the current model, best match first. A dated snapshot
 * (such as `claude-haiku-4-5-20251001`) also tries its alias.
 */
export function getCurrentCatalogIds(
	nodeType: string,
	parameters: INodeParameters | undefined,
): string[] {
	const provider = CATALOG_PROVIDER_BY_NODE_TYPE[nodeType];
	const model = getCurrentModel(parameters);
	if (!provider || !model) return [];
	const ids = [`${provider}/${model}`];
	const alias = model.replace(/-\d{8}$/, '');
	if (alias !== model) ids.push(`${provider}/${alias}`);
	return ids;
}

/**
 * One price for a model, from its input and output prices. Most workflows send
 * about three input tokens for each output token.
 */
export function blendedPrice(price: AiGatewayModelPrice): number {
	return (3 * price.input + price.output) / 4;
}

export interface ModelOffer {
	suggestion: SuggestedModel;
	candidate: SuggestedModelCandidate;
	/** How much less the candidate costs, in percent, rounded down. */
	savingsPercent: number;
}

/**
 * For each suggested model family, the strongest candidate that costs at least
 * {@link MIN_SAVINGS} less than the current model. Without a known current price, nothing.
 */
export function getCheaperModelOffers(
	currentCatalogIds: string[],
	suggestions: SuggestedModel[],
	prices: AiGatewayModelPricesResponse,
): ModelOffer[] {
	const currentPrice = currentCatalogIds.map((id) => prices[id]).find((price) => !!price);
	if (!currentPrice) return [];
	const current = blendedPrice(currentPrice);
	if (current <= 0) return [];

	return suggestions.flatMap((suggestion) => {
		for (const candidate of suggestion.candidates) {
			const price = prices[candidate.catalogId];
			if (!price) continue;
			const savings = 1 - blendedPrice(price) / current;
			if (savings + EPSILON >= MIN_SAVINGS) {
				return [{ suggestion, candidate, savingsPercent: Math.floor(savings * 100 + EPSILON) }];
			}
		}
		return [];
	});
}
