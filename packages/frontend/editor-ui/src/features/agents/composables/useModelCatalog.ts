import { computed, ref } from 'vue';
import { useRootStore } from '@n8n/stores/useRootStore';
import {
	AI_GATEWAY_MANAGED_TAG,
	pinPrioritizedModels,
	type AgentModelsUnavailableReason,
} from '@n8n/api-types';
import {
	getModelCatalog,
	getProviderModels,
	type ProviderCatalog,
	type ModelInfo,
} from './useAgentApi';
import {
	AGENT_MODEL_PROVIDERS,
	isAgentModelProvider,
	type AgentCredentialsByProvider,
	type AgentModelOption,
	type AgentModelProvider,
	type AgentModelsByProvider,
} from '../model-providers';

// The catalog is project-scoped (the API call is keyed by project), so cache,
// de-duplicate in-flight requests, and track loading state per project rather
// than globally. A single loading flag would be flipped off by whichever
// concurrent fetch finishes first, even if the active project is still loading.
const catalogByProject = ref<Record<string, ProviderCatalog>>({});
const fetchPromises = new Map<string, Promise<void>>();
const loadingProjects = ref(new Set<string>());

// Provider-verified model lists, keyed by project|provider|credential. The
// static catalog can offer models the provider has retired (which then fail at
// call time), so when a credential is selected the provider's own model API is
// asked which models actually work. `null` marks a failed or unverified
// lookup — the static catalog is used for that key.
const verifiedModelsByKey = ref<Record<string, ModelInfo[] | null>>({});
const verifiedDefaultModelsByKey = ref<Record<string, string | null>>({});
// Keys whose list could not be retrieved at all, so the picker can say
// "couldn't load" rather than "no models available".
const unavailableByKey = ref<Record<string, boolean>>({});
const unavailableReasonByKey = ref<Record<string, AgentModelsUnavailableReason | undefined>>({});
const verifiedFetchesInFlight = new Map<string, Promise<void>>();
const verificationStatusByKey = ref<Record<string, 'loading' | 'resolved' | 'failed'>>({});

/**
 * ponytail: prototype-only. The model picker prototype stands in for the AI
 * gateway on a local n8n, which cannot reach the real one. While it does, gateway
 * credentials list the catalog's models instead of asking the gateway.
 */
const gatewayUsesCatalog = ref(false);
export function setGatewayUsesCatalog(value: boolean) {
	gatewayUsesCatalog.value = value;
}

function createEmptyModelsResponse(): AgentModelsByProvider {
	const response: AgentModelsByProvider = {};
	for (const provider of AGENT_MODEL_PROVIDERS) {
		response[provider] = { models: [] };
	}
	return response;
}

function toAgentModel(provider: AgentModelProvider, model: ModelInfo): AgentModelOption {
	return {
		provider,
		model: model.id,
		name: model.name,
		description: null,
		createdAt: model.releaseDate ?? null,
		metadata: {
			functionCalling: model.toolCall,
			available: true,
		},
		details: model,
	};
}

export function useModelCatalog() {
	const rootStore = useRootStore();
	const activeProjectId = ref<string | null>(null);

	const catalog = computed<ProviderCatalog>(() =>
		activeProjectId.value ? (catalogByProject.value[activeProjectId.value] ?? {}) : {},
	);

	// Loading reflects the project this instance last requested, so a concurrent
	// fetch for a different project can't clear it prematurely.
	const isLoading = computed(() =>
		activeProjectId.value ? loadingProjects.value.has(activeProjectId.value) : false,
	);

	async function ensureLoaded(projectId: string) {
		activeProjectId.value = projectId;
		if (catalogByProject.value[projectId]) return;

		let fetchPromise = fetchPromises.get(projectId);
		if (!fetchPromise) {
			loadingProjects.value.add(projectId);
			fetchPromise = getModelCatalog(rootStore.restApiContext, projectId)
				.then((result) => {
					catalogByProject.value = { ...catalogByProject.value, [projectId]: result };
				})
				.catch(() => {
					fetchPromises.delete(projectId);
				})
				.finally(() => {
					loadingProjects.value.delete(projectId);
				});
			fetchPromises.set(projectId, fetchPromise);
		}

		await fetchPromise;
	}

	function getModelsForProvider(provider: string): ModelInfo[] {
		const p = catalog.value[provider];
		if (!p) return [];
		return Object.values(p.models).sort((a, b) => a.name.localeCompare(b.name));
	}

	/** Prefer metadata from the selected server over the public catalog. */
	function getModelInfo(
		provider: string,
		modelId: string,
		credentialId?: string,
	): ModelInfo | undefined {
		const projectId = activeProjectId.value;
		const catalogModel =
			provider === 'ollama' ? undefined : catalog.value[provider]?.models[modelId];
		if (projectId && credentialId && isAgentModelProvider(provider)) {
			ensureVerifiedModels(projectId, provider, credentialId);
			const models = verifiedModelsByKey.value[`${projectId}|${provider}|${credentialId}`];
			const verifiedModel = models?.find((model) => model.id === modelId);
			if (verifiedModel) return { ...catalogModel, ...verifiedModel };
		}
		return catalogModel;
	}

	/**
	 * Kick off (once per project+provider+credential) the fetch of the
	 * provider-verified model list. Idempotent and guarded, so it is safe to
	 * trigger from `getModelsForPicker` — when the response lands, the reactive
	 * map updates and computeds re-evaluate with the verified list.
	 */
	function ensureVerifiedModels(
		projectId: string,
		provider: AgentModelProvider,
		providerCredentialId: string,
	): void {
		const key = `${projectId}|${provider}|${providerCredentialId}`;
		if (key in verifiedModelsByKey.value || verifiedFetchesInFlight.has(key)) return;

		verificationStatusByKey.value = { ...verificationStatusByKey.value, [key]: 'loading' };
		const request = getProviderModels(
			rootStore.restApiContext,
			projectId,
			provider,
			providerCredentialId,
		)
			.then((result) => {
				verifiedModelsByKey.value = {
					...verifiedModelsByKey.value,
					[key]: result.verified ? result.models : null,
				};
				verifiedDefaultModelsByKey.value = {
					...verifiedDefaultModelsByKey.value,
					[key]: result.defaultModelId ?? null,
				};
				unavailableByKey.value = { ...unavailableByKey.value, [key]: result.unavailable === true };
				unavailableReasonByKey.value = {
					...unavailableReasonByKey.value,
					[key]: result.unavailableReason,
				};
				verificationStatusByKey.value = {
					...verificationStatusByKey.value,
					[key]: 'resolved',
				};
			})
			.catch(() => {
				verifiedModelsByKey.value = { ...verifiedModelsByKey.value, [key]: null };
				verificationStatusByKey.value = {
					...verificationStatusByKey.value,
					[key]: 'failed',
				};
			})
			.finally(() => {
				verifiedFetchesInFlight.delete(key);
			});
		verifiedFetchesInFlight.set(key, request);
	}

	/** Loads the provider's list for the credential, and settles when it has arrived or failed. */
	async function loadVerifiedModels(provider: AgentModelProvider, credentialId: string) {
		const projectId = activeProjectId.value;
		if (!projectId) return;
		ensureVerifiedModels(projectId, provider, credentialId);
		await verifiedFetchesInFlight.get(`${projectId}|${provider}|${credentialId}`);
	}

	function getVerificationStatus(
		projectId: string,
		provider: AgentModelProvider,
		credentialId: string,
	): 'idle' | 'loading' | 'resolved' | 'failed' {
		return verificationStatusByKey.value[`${projectId}|${provider}|${credentialId}`] ?? 'idle';
	}

	/**
	 * The models that the provider confirmed for the credential. `undefined` while
	 * loading, after a failure, for an unverified list, or when the provider could
	 * not give a list.
	 */
	function getVerifiedModels(
		provider: AgentModelProvider,
		credentialId: string,
	): ModelInfo[] | undefined {
		const projectId = activeProjectId.value;
		if (!projectId) return undefined;
		const key = `${projectId}|${provider}|${credentialId}`;
		// An unavailable list arrives as verified and empty. It says nothing about the model.
		if (unavailableByKey.value[key] === true) return undefined;
		return verifiedModelsByKey.value[key] ?? undefined;
	}

	function getModelsForPicker(
		credentials: AgentCredentialsByProvider | null,
	): AgentModelsByProvider {
		const response = createEmptyModelsResponse();

		for (const provider of AGENT_MODEL_PROVIDERS) {
			const providerCredentialId = credentials?.[provider];
			if (!providerCredentialId) continue;

			let models: ModelInfo[] | undefined;
			let unavailable = false;
			let unavailableReason: AgentModelsUnavailableReason | undefined;
			const projectId = activeProjectId.value;
			const skipVerification =
				gatewayUsesCatalog.value && providerCredentialId === AI_GATEWAY_MANAGED_TAG;
			if (projectId && !skipVerification) {
				ensureVerifiedModels(projectId, provider, providerCredentialId);
				const key = `${projectId}|${provider}|${providerCredentialId}`;
				models = verifiedModelsByKey.value[key] ?? undefined;
				unavailable = unavailableByKey.value[key] === true;
				unavailableReason = unavailableReasonByKey.value[key];
			}

			if (!models) {
				const providerInfo = catalog.value[provider];
				if (!providerInfo) continue;
				models = Object.values(providerInfo.models);
			}

			response[provider] = {
				models: pinPrioritizedModels(
					[...models].sort((a, b) => a.name.localeCompare(b.name)),
					(model) => model.priority,
				).map((model) => toAgentModel(provider, model)),
				...(unavailable ? { unavailable: true } : {}),
				...(unavailableReason ? { unavailableReason } : {}),
			};
		}

		return response;
	}

	function getDefaultModelForPicker(
		credentials: AgentCredentialsByProvider | null,
		provider: AgentModelProvider,
	): AgentModelOption | null {
		const credentialId = credentials?.[provider];
		const projectId = activeProjectId.value;
		if (!credentialId || !projectId) return null;

		ensureVerifiedModels(projectId, provider, credentialId);
		const defaultModelId =
			verifiedDefaultModelsByKey.value[`${projectId}|${provider}|${credentialId}`];
		if (!defaultModelId) return null;

		return (
			getModelsForPicker(credentials)[provider]?.models.find(
				(model) => model.model === defaultModelId,
			) ?? null
		);
	}

	return {
		catalog,
		isLoading,
		ensureLoaded,
		getVerificationStatus,
		getModelsForProvider,
		getModelInfo,
		getModelsForPicker,
		getDefaultModelForPicker,
		getVerifiedModels,
		loadVerifiedModels,
	};
}
