import type {
	AiGatewayModelPrice,
	AiGatewayModelPricesResponse,
	AiModelPriceProvider,
} from '@n8n/api-types';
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
	/** The Gateway credits price, in USD per million tokens. */
	price: AiGatewayModelPrice;
}

export interface SuggestedModel {
	/** The model family, for example "Kimi". */
	label: string;
	nodeType: string;
	credentialType: string;
	/** From the strongest to the cheapest model. The first one that saves enough is suggested. */
	candidates: SuggestedModelCandidate[];
}

/**
 * Lower-cost chat models that Gateway credits serve. The prices are the Gateway
 * prices (the fallback pricing of the AI Gateway), because the user pays these
 * prices on Gateway credits. They can be different from the models.dev list prices.
 */
export const SUGGESTED_MODELS: SuggestedModel[] = [
	{
		label: 'Kimi',
		nodeType: '@n8n/n8n-nodes-langchain.lmChatMoonshot',
		credentialType: 'moonshotApi',
		candidates: [
			{ model: 'kimi-k3.1-pro', label: 'Kimi K3.1 Pro', price: { input: 2, output: 10 } },
			{ model: 'kimi-k2.6', label: 'Kimi K2.6', price: { input: 0.95, output: 4 } },
		],
	},
	{
		label: 'Qwen',
		nodeType: '@n8n/n8n-nodes-langchain.lmChatAlibabaCloud',
		credentialType: 'alibabaCloudApi',
		candidates: [
			{ model: 'qwen4-max', label: 'Qwen 4 Max', price: { input: 1.5, output: 4.5 } },
			{ model: 'qwen3.8-flash', label: 'Qwen 3.8 Flash', price: { input: 0.15, output: 0.47 } },
		],
	},
];

/** Chat model nodes whose model has a list price in models.dev, by their catalog provider. */
const CATALOG_PROVIDER_BY_NODE_TYPE: Record<string, AiModelPriceProvider> = {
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
 * {@link MIN_SAVINGS} less than the current model. The current price is the models.dev
 * list price of the current model. Without a known current price, nothing.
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
			const savings = 1 - blendedPrice(candidate.price) / current;
			if (savings + EPSILON >= MIN_SAVINGS) {
				return [{ suggestion, candidate, savingsPercent: Math.floor(savings * 100 + EPSILON) }];
			}
		}
		return [];
	});
}
