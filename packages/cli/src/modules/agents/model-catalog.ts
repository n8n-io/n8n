import { AGENT_MODEL_PROVIDERS, type AgentCatalogModel } from '@n8n/api-types';
import type { CatalogV1, ModelV1 } from '@n8n/backend-module-model-catalog';

export function filterOfferedAgentModelProviders<TProvider>(
	catalog: Record<string, TProvider>,
): Record<string, TProvider> {
	const filteredCatalog: Record<string, TProvider> = {};

	for (const provider of AGENT_MODEL_PROVIDERS) {
		// Only the connected Ollama server can say which models are installed.
		if (provider === 'ollama') continue;
		const providerInfo = catalog[provider];
		if (providerInfo) {
			filteredCatalog[provider] = providerInfo;
		}
	}

	return filteredCatalog;
}

export interface AgentProviderInfo {
	id: string;
	name: string;
	models: Record<string, AgentCatalogModel>;
}

type CatalogHost = CatalogV1['providers'][string];

/** The kinds that the catalog marks `true`. A missing record is unknown. */
function modalityList(
	modalities: Readonly<Record<string, boolean | undefined>> | undefined,
): string[] | undefined {
	return modalities && Object.keys(modalities).filter((kind) => modalities[kind]);
}

export function toAgentCatalogModel(id: string, model: ModelV1): AgentCatalogModel {
	const { capabilities, pricing } = model;
	const input = modalityList(capabilities?.inputModalities);
	const output = modalityList(capabilities?.outputModalities);
	return {
		id,
		name: model.name ?? id,
		...(model.releaseDate !== undefined && { releaseDate: model.releaseDate }),
		...(capabilities?.reasoning?.supported !== undefined && {
			reasoning: capabilities.reasoning.supported,
		}),
		toolCall: capabilities?.toolCalling?.supported ?? false,
		...(pricing?.input !== undefined &&
			pricing.output !== undefined && {
				cost: {
					input: pricing.input,
					output: pricing.output,
					...(pricing.cache?.read !== undefined && { cacheRead: pricing.cache.read }),
					...(pricing.cache?.write !== undefined && { cacheWrite: pricing.cache.write }),
				},
			}),
		...(model.contextWindowTokens !== undefined && {
			limits: { context: model.contextWindowTokens },
		}),
		...((input ?? output) && {
			modalities: { ...(input && { input }), ...(output && { output }) },
		}),
	};
}

/** The models that the picker offers for a host. Deprecated and retired models are left out. */
export function toAgentProviderInfo(id: string, host: CatalogHost): AgentProviderInfo {
	const models: Record<string, AgentCatalogModel> = {};
	for (const [modelId, model] of Object.entries(host.models)) {
		if (model.status === 'deprecated' || model.status === 'retired') continue;
		models[modelId] = toAgentCatalogModel(modelId, model);
	}
	return { id, name: host.name ?? id, models };
}

/** The picker providers that the catalog knows, in the shared provider order. */
export function toAgentProviderCatalog(
	catalog: CatalogV1 | undefined,
): Record<string, AgentProviderInfo> {
	if (!catalog) return {};
	return filterOfferedAgentModelProviders(
		Object.fromEntries(
			Object.entries(catalog.providers).map(([id, host]) => [id, toAgentProviderInfo(id, host)]),
		),
	);
}
