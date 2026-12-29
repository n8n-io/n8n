import type {
	AiGatewayModelPrice,
	AiGatewayModelPricesResponse,
	AiModelPriceProvider,
} from '@n8n/api-types';
import get from 'lodash/get';
import isEmpty from 'lodash/isEmpty';
import {
	applyAccessPatterns,
	type INodeCredentialsDetails,
	type INodeParameters,
} from 'n8n-workflow';

/**
 * Suggest a model only when it costs at least this much less than the current model.
 * A smaller saving is not worth the change of model for the user.
 */
export const MIN_SAVINGS = 0.2;

/** Absorbs floating-point error, so that exactly 20% counts as 20%. */
const EPSILON = 1e-9;

/**
 * A rough quality level: 4 is a frontier model, 3 a large model, 2 a mid-size model,
 * and 1 a small model. A model is suggested only when its tier is the same as or
 * higher than the tier of the current model.
 */
export type ModelTier = 1 | 2 | 3 | 4;

export interface SuggestedModelCandidate {
	/** The model parameter value on the suggested node. */
	model: string;
	/** Shown in the button label and the toast. */
	label: string;
	/** The Gateway credits price, in USD per million tokens. */
	price: AiGatewayModelPrice;
	tier: ModelTier;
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
			{ model: 'kimi-k3.1-pro', label: 'Kimi K3.1 Pro', price: { input: 2, output: 10 }, tier: 3 },
		],
	},
	{
		label: 'Qwen',
		nodeType: '@n8n/n8n-nodes-langchain.lmChatAlibabaCloud',
		credentialType: 'alibabaCloudApi',
		candidates: [
			{ model: 'qwen4-max', label: 'Qwen 4 Max', price: { input: 1.5, output: 4.5 }, tier: 3 },
			{
				model: 'qwen3.8-flash',
				label: 'Qwen 3.8 Flash',
				price: { input: 0.15, output: 0.47 },
				tier: 1,
			},
		],
	},
];

/** Chat model nodes that can get a suggestion, by their models.dev provider. */
const CATALOG_PROVIDER_BY_NODE_TYPE: Record<string, AiModelPriceProvider> = {
	'@n8n/n8n-nodes-langchain.lmChatOpenAi': 'openai',
	'@n8n/n8n-nodes-langchain.lmChatAnthropic': 'anthropic',
	'@n8n/n8n-nodes-langchain.lmChatGoogleGemini': 'google',
	'@n8n/n8n-nodes-langchain.lmChatXAiGrok': 'xai',
};

/** The tier of the current model, by its models.dev family. */
const TIER_BY_FAMILY: Record<string, ModelTier> = {
	'gpt-astra': 4,
	'gpt-pro': 4,
	gpt: 3,
	'gpt-sol': 2,
	'gpt-terra': 2,
	'gpt-luna': 1,
	'gpt-mini': 1,
	'gpt-nano': 1,
	'claude-fable': 4,
	'claude-opus': 3,
	'claude-sonnet': 2,
	'claude-haiku': 1,
	'gemini-pro': 3,
	'gemini-flash': 1,
	'gemini-flash-lite': 1,
	grok: 3,
};

/** The tier of a model whose family has models of more than one tier. */
const TIER_BY_MODEL: Record<string, ModelTier> = {
	'google/gemini-4-carbon': 3,
	'google/gemini-4-neon': 3,
	'google/gemini-4-hydrogen': 2,
	'xai/grok-4.3': 2,
	'xai/grok-4.20-0309-reasoning': 2,
	'xai/grok-4.20-0309-non-reasoning': 2,
};

/** The tier of the current model, or `undefined` when it is not known. */
export function getModelTier(catalogId: string, family: string | undefined): ModelTier | undefined {
	if (Object.hasOwn(TIER_BY_MODEL, catalogId)) return TIER_BY_MODEL[catalogId];
	return family && Object.hasOwn(TIER_BY_FAMILY, family) ? TIER_BY_FAMILY[family] : undefined;
}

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
 * Options for a saved prompt, a stored conversation, and a custom endpoint. Newer OpenAI
 * nodes set the endpoint on the credential, and the editor does not have that value.
 */
const PROVIDER_OPTIONS = ['promptConfig', 'conversationId', 'baseURL'];

/**
 * Whether the node uses features that the suggested nodes do not have: built-in tools,
 * such as web search, JSON output of the Responses API, or one of `PROVIDER_OPTIONS`.
 */
export function usesProviderFeatures(parameters: INodeParameters | undefined): boolean {
	const format = get(parameters, 'options.textFormat.textOptions.type', 'text');
	return (
		!isEmpty(parameters?.builtInTools) ||
		format !== 'text' ||
		PROVIDER_OPTIONS.some((name) => !isEmpty(get(parameters, ['options', name])))
	);
}

/**
 * Whether a parameter value, or a value in it, refers to a node by name, for example
 * `$('OpenAI Chat Model')`. The replacement has another name, so the reference would break.
 */
export function refersToNode(value: unknown, nodeName: string): boolean {
	if (typeof value === 'string') return applyAccessPatterns(value, nodeName, '') !== value;
	return (
		typeof value === 'object' &&
		value !== null &&
		Object.values(value).some((child) => refersToNode(child, nodeName))
	);
}

/** Options that mean the same for each model and exist on each chat model node here. */
const PORTABLE_OPTIONS = ['responseFormat', 'timeout', 'maxRetries'];

/**
 * The options to keep on the suggested node. Sampling options and token limits stay
 * behind: Kimi K3 does not accept a temperature, and a low token limit can cut off a
 * model that reasons before it answers.
 */
export function getPortableOptions(
	parameters: INodeParameters | undefined,
): { options: INodeParameters } | undefined {
	const kept = Object.entries(parameters?.options ?? {}).filter(([name]) =>
		PORTABLE_OPTIONS.includes(name),
	);
	return kept.length > 0 ? { options: Object.fromEntries(kept) } : undefined;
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
 * {@link MIN_SAVINGS} less than the current model and has the same or a higher tier.
 * The current price is the models.dev list price of the current model. Without a
 * known price and tier of the current model, nothing.
 */
export function getCheaperModelOffers(
	currentCatalogIds: string[],
	suggestions: SuggestedModel[],
	prices: AiGatewayModelPricesResponse,
): ModelOffer[] {
	const currentId = currentCatalogIds.find((id) => !!prices[id]);
	const currentPrice = currentId ? prices[currentId] : undefined;
	if (!currentId || !currentPrice) return [];
	const currentTier = getModelTier(currentId, currentPrice.family);
	const current = blendedPrice(currentPrice);
	if (!currentTier || current <= 0) return [];

	return suggestions.flatMap((suggestion) => {
		for (const candidate of suggestion.candidates) {
			if (candidate.tier < currentTier) continue;
			const savings = 1 - blendedPrice(candidate.price) / current;
			if (savings + EPSILON >= MIN_SAVINGS) {
				return [{ suggestion, candidate, savingsPercent: Math.floor(savings * 100 + EPSILON) }];
			}
		}
		return [];
	});
}
