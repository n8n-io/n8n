import {
	AI_GATEWAY_MANAGED_TAG,
	getAgentModelProviderCredentialTypes,
	type AgentCatalogModel,
	type AgentModelsUnavailableReason,
	type AgentProviderModelsResponse,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { OutboundHttp } from '@n8n/backend-network';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';

import { isModelDiscoveryProvider } from '@n8n/ai-utilities/model-discovery';
import { createAiProxyFetch } from '@/utils/ai-proxy-fetch';

import {
	BuilderModelLiveLookupService,
	type LiveModelLookupResult,
	type ModelCatalogPolicy,
} from './builder/builder-model-live-lookup.service';
import type { ModelChoice } from './builder/model-lookup.types';
import { AgentDefaultModelResolverService } from './agent-default-model-resolver.service';
import { CHAT_MODEL_NODE_PROVIDER } from './json-config/chat-model-node';
import { stripSnapshotSuffix } from './utils/model-snapshot-alias';
import { normalizeProviderModelId } from './utils/provider-model-id';

function getProviderCredentialType(provider: string): string | undefined {
	if (!isModelDiscoveryProvider(provider)) return undefined;
	return getAgentModelProviderCredentialTypes(provider)[0];
}

/**
 * The ids a live model verifies. Providers list older models only as dated
 * snapshots (e.g. `claude-haiku-4-5-20251001`) while the catalog prefers the
 * versionless alias (`claude-haiku-4-5`, which providers resolve to the latest
 * snapshot) — so a listed snapshot also verifies its alias. A retired alias
 * still prunes: retired models have no live snapshot either.
 */
function liveModelIdVariants(id: string): string[] {
	const alias = stripSnapshotSuffix(id);
	return alias === id ? [id] : [id, alias];
}

/**
 * Builds the model list offered in the agent model picker for one provider.
 *
 * For curated providers, models.dev is the display list and live discovery
 * verifies/prunes it. Custom OpenAI-compatible endpoints are the exception:
 * their live `/models` response is authoritative and models.dev is never read.
 * The managed gateway also uses exact live ids, enriched from models.dev when
 * available. Azure OpenAI lists the deployments of the credential's Foundry
 * project, which are authoritative too. Without live discovery, curated
 * catalog models remain unverified.
 */
@Service()
export class AgentModelCatalogService {
	constructor(
		private readonly logger: Logger,
		private readonly builderModelLiveLookupService: BuilderModelLiveLookupService,
		private readonly agentDefaultModelResolverService: AgentDefaultModelResolverService,
		private readonly outboundHttp: OutboundHttp,
	) {}

	/** Returns the provider's models according to the live lookup's catalog policy. */
	async getProviderModels(
		user: User,
		projectId: string,
		provider: string,
		credentialId?: string,
	): Promise<AgentProviderModelsResponse> {
		if (!credentialId) return await this.unverifiedCatalog(provider);

		// The n8n Connect managed tag has no stored credential to list deployments from.
		if (provider === 'azure-openai' && credentialId !== AI_GATEWAY_MANAGED_TAG) {
			return await this.modelsFromLiveLookup(
				provider,
				credentialId,
				async () =>
					await this.builderModelLiveLookupService.lookupAzureFoundryDeployments(
						user,
						projectId,
						credentialId,
					),
				'endpoint-only',
			);
		}

		if (provider === CHAT_MODEL_NODE_PROVIDER) {
			return await this.modelsFromLiveLookup(
				provider,
				credentialId,
				async () =>
					await this.builderModelLiveLookupService.lookupChatModelNodeModels(
						user,
						projectId,
						credentialId,
					),
				'endpoint-only',
			);
		}

		const credentialType = getProviderCredentialType(provider);
		if (!credentialType) return await this.unverifiedCatalog(provider);

		return await this.modelsFromLiveLookup(
			provider,
			credentialId,
			async () =>
				await this.builderModelLiveLookupService.lookup(
					user,
					projectId,
					credentialId,
					credentialType,
					provider,
				),
		);
	}

	/** `failurePolicy` applies when the lookup throws before it can report its own policy. */
	private async modelsFromLiveLookup(
		provider: string,
		credentialId: string,
		runLookup: () => Promise<LiveModelLookupResult>,
		failurePolicy?: ModelCatalogPolicy,
	): Promise<AgentProviderModelsResponse> {
		let lookup: LiveModelLookupResult;
		try {
			lookup = await runLookup();
		} catch (error) {
			return await this.unavailableModels(provider, credentialId, error, failurePolicy);
		}
		return await this.modelsFromLookup(provider, credentialId, lookup);
	}

	private async unverifiedCatalog(provider: string): Promise<AgentProviderModelsResponse> {
		// These providers have no static catalog: only the credential can list their models.
		if (provider === 'ollama' || provider === CHAT_MODEL_NODE_PROVIDER) {
			return { provider, verified: false, models: [] };
		}
		const models = await this.getCatalogModels(provider);
		return { provider, verified: false, models: Object.values(models) };
	}

	private async unavailableModels(
		provider: string,
		credentialId: string,
		error: unknown,
		policy?: ModelCatalogPolicy,
		reason?: AgentModelsUnavailableReason,
	): Promise<AgentProviderModelsResponse> {
		// A reason without an error is a configuration gap, not a failed request.
		if (error !== undefined) this.logLiveLookupFailure(provider, error);
		// Managed and custom endpoint lists are authoritative. Do not use a static fallback.
		if (
			provider === 'ollama' ||
			policy === 'managed' ||
			policy === 'endpoint-only' ||
			credentialId === AI_GATEWAY_MANAGED_TAG
		) {
			return {
				provider,
				verified: true,
				unavailable: true,
				...(reason ? { unavailableReason: reason } : {}),
				models: [],
			};
		}
		return await this.unverifiedCatalog(provider);
	}

	private async modelsFromLookup(
		provider: string,
		credentialId: string,
		lookup: LiveModelLookupResult,
	): Promise<AgentProviderModelsResponse> {
		if (lookup.status === 'unavailable') {
			return await this.unavailableModels(
				provider,
				credentialId,
				lookup.error,
				lookup.policy,
				lookup.reason,
			);
		}
		if (lookup.policy === 'endpoint-only') {
			return this.withDefaultModel(provider, credentialId, {
				provider,
				verified: true,
				models: lookup.models.map((live) => ({
					id: live.value,
					name: live.name || live.value,
					...live.metadata,
					toolCall: live.metadata?.toolCall ?? provider !== 'ollama',
				})),
			});
		}

		const catalogModels = await this.getCatalogModels(provider);
		const models =
			lookup.policy === 'managed'
				? this.enrichManagedModels(provider, lookup.models, catalogModels)
				: this.verifyCuratedModels(provider, lookup.models, catalogModels);
		return this.withDefaultModel(provider, credentialId, { provider, verified: true, models });
	}

	private enrichManagedModels(
		provider: string,
		liveModels: ModelChoice[],
		catalogModels: Record<string, AgentCatalogModel>,
	): AgentCatalogModel[] {
		// Keep exact gateway IDs. Catalog aliases supply display metadata only.
		return liveModels.map((live) => {
			const id = normalizeProviderModelId(provider, live.value);
			const catalogMatch = catalogModels[id] ?? catalogModels[stripSnapshotSuffix(id)];
			// The gateway names the models it serves; a name that only repeats the id does not count.
			const liveName = normalizeProviderModelId(provider, live.name);
			const gatewayName = liveName && liveName !== id ? liveName : undefined;
			const priority = live.priority !== undefined ? { priority: live.priority } : {};
			return catalogMatch
				? { ...catalogMatch, id, ...(gatewayName ? { name: gatewayName } : {}), ...priority }
				: { id, name: gatewayName ?? id, toolCall: true, ...priority };
		});
	}

	private verifyCuratedModels(
		provider: string,
		liveModels: ModelChoice[],
		catalogModels: Record<string, AgentCatalogModel>,
	): AgentCatalogModel[] {
		const liveModelIds = new Set(
			liveModels.flatMap((live) =>
				liveModelIdVariants(normalizeProviderModelId(provider, live.value)),
			),
		);
		const catalogList = Object.values(catalogModels);

		// models.dev is the curated display list; the live lookup only verifies it.
		// Provider `/models` endpoints return every variant/snapshot, so we never
		// add live-only models — we only prune catalog entries the provider no
		// longer reports (retired ids that would 404 at call time).
		if (catalogList.length > 0) return catalogList.filter((model) => liveModelIds.has(model.id));

		// With no catalog, return the verified live list.
		return liveModels.map((live) => {
			const id = normalizeProviderModelId(provider, live.value);
			return {
				id,
				name: normalizeProviderModelId(provider, live.name) || id,
				toolCall: true,
			};
		});
	}

	private withDefaultModel(
		provider: string,
		credentialId: string,
		result: AgentProviderModelsResponse,
	): AgentProviderModelsResponse {
		const resolved = this.agentDefaultModelResolverService.resolveFromVerifiedModelIds(
			provider,
			credentialId,
			result.models.map((model) => model.id),
		);
		if (!resolved) return result;

		const modelId = resolved.model.slice(`${provider}/`.length);
		return result.models.some((model) => model.id === modelId)
			? { ...result, defaultModelId: modelId }
			: result;
	}

	private logLiveLookupFailure(provider: string, error: unknown): void {
		this.logger.warn('Live model list failed', {
			provider,
			error: error instanceof Error ? error.message : String(error),
		});
	}

	private async getCatalogModels(provider: string): Promise<Record<string, AgentCatalogModel>> {
		try {
			const { fetchProviderCatalog } = await import('@n8n/agents');
			const catalog = await fetchProviderCatalog({ fetch: createAiProxyFetch(this.outboundHttp) });
			return catalog[provider]?.models ?? {};
		} catch (error) {
			this.logger.warn('Model catalog fetch failed', {
				provider,
				error: error instanceof Error ? error.message : String(error),
			});
			return {};
		}
	}
}
