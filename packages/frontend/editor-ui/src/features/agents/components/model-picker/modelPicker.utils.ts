import { stripSnapshotSuffix, type CredentialTypeAvailability } from '@n8n/api-types';
import type { IconName } from '@n8n/design-system';
import type { BaseTextKey } from '@n8n/i18n';
import maxBy from 'lodash/maxBy';
import minBy from 'lodash/minBy';

import {
	AGENT_MODEL_PROVIDER_DEFINITIONS,
	AGENT_MODEL_PROVIDERS,
	getProviderCredentialTypes,
	INSTALLED_PROVIDER_PREFIX,
	type AgentModelProvider,
	type AgentModelsByProvider,
	type InstalledChatModelGroup,
} from '@/features/agents/model-providers';

/** A built-in provider, or an installed chat model node as `installed:<node type>`. */
export type ModelPickerProviderId =
	| AgentModelProvider
	| `${typeof INSTALLED_PROVIDER_PREFIX}${string}`;

/** The icon of a provider: the node icon of an installed node, else the credential icon. */
export type ModelPickerIcon = { credentialType?: string; nodeType?: string };

/** The name and the icon of a built-in provider. */
export function builtInProviderDisplay(provider: AgentModelProvider): {
	name: string;
	icon: ModelPickerIcon;
} {
	return {
		name: AGENT_MODEL_PROVIDER_DEFINITIONS[provider].displayName,
		icon: { credentialType: getProviderCredentialTypes(provider)[0] },
	};
}

/** The name and the icon of an installed chat model node. */
export function installedProviderDisplay(group: InstalledChatModelGroup): {
	name: string;
	icon: ModelPickerIcon;
} {
	return {
		name: group.displayName,
		icon: { credentialType: group.credentialTypes[0], nodeType: group.nodeType },
	};
}

/** The model of the agent, as the picker shows it. */
export type ModelPickerSelection = {
	provider: ModelPickerProviderId;
	model: string;
	name?: string;
};

/** One row of the picker: one model on one provider. The same model on two providers is two rows. */
export interface ModelPickerModel {
	/** `provider/model`. Unique across providers. */
	key: string;
	provider: ModelPickerProviderId;
	providerName: string;
	icon: ModelPickerIcon;
	id: string;
	name: string;
	releaseDate?: string;
	reasoning?: boolean;
	/** USD for each million tokens. */
	cost?: { input: number; output: number };
	contextTokens?: number;
	priority?: number;
	inputModalities?: string[];
	outputModalities?: string[];
	/** A dated snapshot of another model, for example `gpt-4o-2024-08-06`. */
	snapshot: boolean;
}

/** A way to pay for the calls to one provider: Gateway credits or one credential. */
export interface ModelPickerCredential {
	/** A credential ID, or `AI_GATEWAY_MANAGED_TAG` for Gateway credits. */
	id: string;
	name: string;
}

/** A provider that the user can call, and the credentials that can pay for it. */
export interface ModelPickerProvider {
	provider: ModelPickerProviderId;
	name: string;
	icon: ModelPickerIcon;
	credentials: ModelPickerCredential[];
	/** The credential whose models the picker lists. */
	selectedId: string | null;
	/** Set when the project restricts every credential type, so no credential can run the models. */
	restriction?: CredentialTypeAvailability;
}

export type ModelPickerPresetId = 'recommended' | 'cheaper' | 'largestContext';

export type ModelPickerFeature = 'image' | 'reasoning' | 'video' | 'audio';

function supports(model: ModelPickerModel, modality: string): boolean {
	return Boolean(
		model.inputModalities?.includes(modality) || model.outputModalities?.includes(modality),
	);
}

/**
 * The icon, the name and the test of each feature, in the order a row and the Features
 * filter show them: the two that most models have come first, then the rarer ones.
 */
export const MODEL_PICKER_FEATURES: Record<
	ModelPickerFeature,
	{ icon: IconName; labelKey: BaseTextKey; has: (model: ModelPickerModel) => boolean }
> = {
	image: {
		icon: 'image',
		labelKey: 'agents.modelPicker.feature.image',
		has: (model) => supports(model, 'image'),
	},
	reasoning: {
		icon: 'brain',
		labelKey: 'agents.modelPicker.feature.reasoning',
		has: (model) => model.reasoning === true,
	},
	video: {
		icon: 'video',
		labelKey: 'agents.modelPicker.feature.video',
		has: (model) => supports(model, 'video'),
	},
	audio: {
		icon: 'volume-2',
		labelKey: 'agents.modelPicker.feature.audio',
		has: (model) => supports(model, 'audio'),
	},
};

/**
 * The stops of the Cost slider: the highest input price in USD for each million
 * tokens. Most models cost under $1, so the stops are closer together at the low
 * end. The last stop lists every price.
 */
export const MODEL_PICKER_COST_STOPS = [0, 0.1, 0.25, 0.5, 1, 2, 3, 5, 10, 15, Infinity];

export interface ModelPickerFilters {
	search: string;
	features: ModelPickerFeature[];
	/** Highest input price in USD for each million tokens. `Infinity` lists every price. */
	maxInputCost: number;
}

// ponytail: the catalog has no model kind yet, so an ID rule finds embedding and
// rerank models. Replace it when the catalog reports the kind.
const NON_CHAT_MODEL_ID = /embed|rerank/i;

/** An agent needs a model that writes text. A missing modality list means unknown, so the model stays. */
function isAgentModel(model: ModelPickerModel): boolean {
	return (
		!NON_CHAT_MODEL_ID.test(model.id) &&
		(model.outputModalities === undefined || model.outputModalities.includes('text'))
	);
}

/** The rows for the models that the selected credentials can call. */
export function toPickerModels(modelsByProvider: AgentModelsByProvider): ModelPickerModel[] {
	return AGENT_MODEL_PROVIDERS.flatMap((provider) => {
		const display = builtInProviderDisplay(provider);
		return (modelsByProvider[provider]?.models ?? []).map((option): ModelPickerModel => {
			const details = option.details;
			return {
				key: `${provider}/${option.model}`,
				provider,
				providerName: display.name,
				icon: display.icon,
				id: option.model,
				name: option.name,
				releaseDate: details?.releaseDate,
				reasoning: details?.reasoning,
				cost: details?.cost && { input: details.cost.input, output: details.cost.output },
				contextTokens: details?.limits?.context,
				priority: details?.priority,
				inputModalities: details?.modalities?.input,
				outputModalities: details?.modalities?.output,
				snapshot: stripSnapshotSuffix(option.model) !== option.model,
			};
		});
	}).filter(isAgentModel);
}

/** The rows for the models of installed chat model nodes. Their lists have no prices or limits. */
export function toInstalledPickerModels(
	groups: readonly InstalledChatModelGroup[],
): ModelPickerModel[] {
	return groups
		.flatMap((group) => {
			const provider: ModelPickerProviderId = `${INSTALLED_PROVIDER_PREFIX}${group.nodeType}`;
			const { name: providerName, icon } = installedProviderDisplay(group);
			return group.models.map(
				(model): ModelPickerModel => ({
					key: `${provider}/${model.id}`,
					provider,
					providerName,
					icon,
					id: model.id,
					name: model.name,
					snapshot: false,
				}),
			);
		})
		.filter(isAgentModel);
}

function totalCost(model: ModelPickerModel): number | undefined {
	return model.cost && model.cost.input + model.cost.output;
}

/**
 * Up to three suggestions. The recommended model is the default model of the backend
 * resolver, which a new agent gets, so the default and the recommendation are the same
 * row. Without it, the recommended model is the one with the highest priority, which
 * the gateway reports, else the first model. Snapshots are never suggested.
 */
export function getPresets(
	allModels: ModelPickerModel[],
	defaultModelKey?: string,
): Array<{ id: ModelPickerPresetId; model: ModelPickerModel }> {
	const models = allModels.filter((model) => !model.snapshot);
	const recommended =
		models.find((model) => model.key === defaultModelKey) ??
		maxBy(
			models.filter((model) => model.priority !== undefined),
			(model) => model.priority,
		) ??
		models[0];
	if (!recommended) return [];

	// Cheaper means at most half the price when a model from another provider
	// allows it, so the saving is real. Free models are left out: they are
	// mostly previews with rate limits. A model without a price is unknown, not free.
	const recommendedCost = totalCost(recommended) ?? 0;
	const cheaperModels = models.filter((model) => {
		const cost = totalCost(model);
		return cost !== undefined && cost > 0 && cost < recommendedCost;
	});
	// Of those, the most expensive one: the cheapest is often a weak nano-class model.
	const cheaper =
		maxBy(
			cheaperModels.filter(
				(model) =>
					model.provider !== recommended.provider && (totalCost(model) ?? 0) <= recommendedCost / 2,
			),
			totalCost,
		) ?? minBy(cheaperModels, totalCost);

	const usedProviders = new Set([recommended.provider, cheaper?.provider]);
	const others = models.filter(
		(model) => model !== recommended && model !== cheaper && model.contextTokens !== undefined,
	);
	const largestContext =
		maxBy(
			others.filter((model) => !usedProviders.has(model.provider)),
			(model) => model.contextTokens,
		) ?? maxBy(others, (model) => model.contextTokens);

	return [
		{ id: 'recommended' as const, model: recommended },
		...(cheaper ? [{ id: 'cheaper' as const, model: cheaper }] : []),
		...(largestContext ? [{ id: 'largestContext' as const, model: largestContext }] : []),
	];
}

export function filterModels(
	models: ModelPickerModel[],
	{ search, features, maxInputCost }: ModelPickerFilters,
): ModelPickerModel[] {
	const query = search.trim().toLowerCase();
	return models.filter(
		(model) =>
			(!query ||
				`${model.name} ${model.id} ${model.provider} ${model.providerName}`
					.toLowerCase()
					.includes(query)) &&
			features.every((feature) => MODEL_PICKER_FEATURES[feature].has(model)) &&
			(model.cost?.input ?? Infinity) <= maxInputCost &&
			(maxInputCost !== 0 || (model.cost?.output ?? Infinity) === 0),
	);
}

/** Newest first. Models without a release date go last. */
export function byReleaseDate(a: ModelPickerModel, b: ModelPickerModel): number {
	return (b.releaseDate ?? '').localeCompare(a.releaseDate ?? '');
}

const contextFormat = new Intl.NumberFormat('en-US', {
	notation: 'compact',
	maximumSignificantDigits: 2,
});
const costFormat = new Intl.NumberFormat('en-US', {
	style: 'currency',
	currency: 'USD',
	minimumFractionDigits: 0,
	maximumFractionDigits: 3,
});

export function formatContext(tokens: number): string {
	return contextFormat.format(tokens);
}

export function formatCost(usdPerMillionTokens: number): string {
	return costFormat.format(usdPerMillionTokens);
}

/** Bar length from 0 to 1. The square root keeps cheap models visible beside a few expensive ones. */
export function meterRatio(value: number, max: number): number {
	return max > 0 ? Math.sqrt(Math.min(value, max) / max) : 0;
}
