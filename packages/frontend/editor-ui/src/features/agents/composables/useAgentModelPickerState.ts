import { computed, watch, type Ref } from 'vue';
import { AI_GATEWAY_MANAGED_TAG } from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';
import { useTypeAvailability } from '@n8n/frontend-module-type-availability-policies';
import { getResourcePermissions } from '@n8n/permissions';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { sleep } from '@n8n/utils/sleep';

import { AGENT_CREDENTIAL_MODELS_WAIT_TIMEOUT } from '@/app/constants/durations';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { getAiGatewayBalancePill } from '@/app/utils/formatters/aiGatewayBalanceFormatter';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';

import {
	builtInProviderDisplay,
	installedProviderDisplay,
	toInstalledPickerModels,
	toPickerModels,
	type ModelPickerProvider,
	type ModelPickerSelection,
} from '@/features/agents/components/model-picker/modelPicker.utils';
import {
	AGENT_MODEL_PROVIDERS,
	INSTALLED_PROVIDER_PREFIX,
	type AgentCredentialsByProvider,
	type AgentModelOption,
	type AgentModelProvider,
	type AgentModelsByProvider,
	type InstalledChatModelGroup,
	type InstalledChatModelSelection,
} from '@/features/agents/model-providers';
import { sanitizeModelId } from '@/features/agents/utils/model-string';
import type { useAgentModelCredentials } from './useAgentModelCredentials';
import { useAgentModelPickerFlag } from './useAgentModelPickerFlag';
import type { useModelCatalog } from './useModelCatalog';

type ModelCredentials = ReturnType<typeof useAgentModelCredentials>;
type ModelCatalog = ReturnType<typeof useModelCatalog>;

/**
 * The state that only the new model picker reads: its rows, its providers and their
 * credentials, the warnings on the credential, and the new-credential flow.
 * The host keeps the state that the old selector shares.
 */
export function useAgentModelPickerState(options: {
	projectId: Ref<string | undefined>;
	/** The agent's model on a built-in provider, or null. */
	selected: Ref<AgentModelOption | null>;
	/** The chat model nodes from community packages and custom extensions. */
	installedGroups: Ref<InstalledChatModelGroup[]>;
	/** The agent's model when it runs an installed node, or null. */
	installedSelected: Ref<InstalledChatModelSelection | null>;
	/** The credential that the agent's config binds. */
	boundCredential: () => string | undefined;
	/** The credential of each provider, staged choices included. */
	credentials: Ref<AgentCredentialsByProvider | null>;
	models: Ref<AgentModelsByProvider>;
	modelCredentials: Pick<
		ModelCredentials,
		'credentialsByProvider' | 'isLoading' | 'getCredentialsForProvider' | 'supportsManagedCredits'
	>;
	/** The host's catalog: only its instance loads the project. */
	catalog: Pick<ModelCatalog, 'getCatalogForPicker' | 'getVerifiedModels' | 'loadVerifiedModels'>;
	/** Makes a new credential the one that its provider uses. */
	useCredential: (provider: AgentModelProvider, credentialId: string) => void;
}) {
	const { projectId, selected, installedGroups, installedSelected, credentials, models } = options;
	const { modelCredentials } = options;
	const i18n = useI18n();
	const { showError } = useToast();
	const credentialsStore = useCredentialsStore();
	const aiGatewayStore = useAiGatewayStore();
	const settingsStore = useSettingsStore();
	const projectsStore = useProjectsStore();
	const isModelPickerEnabled = useAgentModelPickerFlag();
	const { getCatalogForPicker, getVerifiedModels, loadVerifiedModels } = options.catalog;

	// The old selector loads these when it mounts. The new picker needs them for
	// the Gateway credits option and its balance.
	watch(
		isModelPickerEnabled,
		(enabled) => {
			if (!enabled || !settingsStore.isAiGatewayEnabled) return;
			void aiGatewayStore.fetchConfig();
			void aiGatewayStore.fetchWallet();
		},
		{ immediate: true },
	);

	const { credentialTypeRestriction } = useTypeAvailability(projectId);

	/** Set when the project restricts every credential type of the node, so no credential can run it. */
	function restrictionOf({ credentialTypes }: InstalledChatModelGroup) {
		const restrictions = credentialTypes.map((type) => credentialTypeRestriction(type));
		return restrictions.every((restriction) => restriction !== null) ? restrictions[0] : undefined;
	}

	const usableInstalledGroups = computed(() =>
		installedGroups.value.filter((group) => !restrictionOf(group)),
	);

	const rows = computed(() => [
		...toPickerModels(models.value),
		...toInstalledPickerModels(usableInstalledGroups.value),
	]);
	const catalog = computed(() => toPickerModels(getCatalogForPicker()));

	/** The model of the agent in the picker. A model of an installed node uses the node's id. */
	const selection = computed<ModelPickerSelection | null>(() => {
		const installed = installedSelected.value;
		if (!installed) return selected.value;
		const group = installedGroups.value.find(({ nodeType }) => nodeType === installed.nodeType);
		return {
			// Without its credential the node is unknown. The id then matches no row.
			provider: `${INSTALLED_PROVIDER_PREFIX}${installed.nodeType ?? ''}`,
			model: installed.model,
			name: group?.models.find(({ id }) => id === installed.model)?.name ?? installed.model,
		};
	});

	const gatewayCreditsName = computed(() =>
		i18n.baseText('aiGateway.credentialMode.n8nConnect.title'),
	);

	const selectedCredentialName = computed(() => {
		if (installedSelected.value) {
			return credentialsStore.getCredentialById(installedSelected.value.credentialId)?.name;
		}
		const provider = selected.value?.provider;
		const credentialId = provider ? credentials.value?.[provider] : undefined;
		if (!credentialId) return undefined;
		return credentialId === AI_GATEWAY_MANAGED_TAG
			? gatewayCreditsName.value
			: credentialsStore.getCredentialById(credentialId)?.name;
	});

	/** Each provider with a way to pay for it: Gateway credits first, then the credentials. */
	const builtInProviders = computed<ModelPickerProvider[]>(() =>
		AGENT_MODEL_PROVIDERS.flatMap((provider) => {
			const selectedId = credentials.value?.[provider] ?? null;
			const providerCredentials = [
				...(modelCredentials.supportsManagedCredits(provider) ||
				selectedId === AI_GATEWAY_MANAGED_TAG
					? [{ id: AI_GATEWAY_MANAGED_TAG, name: gatewayCreditsName.value }]
					: []),
				...modelCredentials
					.getCredentialsForProvider(provider)
					.map(({ id, name }) => ({ id, name })),
			];
			return providerCredentials.length > 0
				? [
						{
							provider,
							...builtInProviderDisplay(provider),
							credentials: providerCredentials,
							selectedId,
						},
					]
				: [];
		}),
	);

	/**
	 * The built-in providers, then the installed nodes. A restricted node goes last.
	 * It has no credentials or models, only the restriction.
	 */
	const providers = computed<ModelPickerProvider[]>(() => [
		...builtInProviders.value,
		...usableInstalledGroups.value
			.filter((group) => group.credentials.length > 0)
			.map((group) => ({
				provider: `${INSTALLED_PROVIDER_PREFIX}${group.nodeType}` as const,
				...installedProviderDisplay(group),
				credentials: group.credentials,
				selectedId: group.credentialId,
			})),
		...installedGroups.value.flatMap((group) => {
			const restriction = restrictionOf(group);
			return restriction
				? [
						{
							provider: `${INSTALLED_PROVIDER_PREFIX}${group.nodeType}` as const,
							...installedProviderDisplay(group),
							credentials: [],
							selectedId: null,
							restriction,
						},
					]
				: [];
		}),
	]);

	/**
	 * The credential cannot run the agent's model: the list that its provider confirmed
	 * for it lacks the model. A list that is loading, failed or unverified does not count.
	 */
	const isModelUnavailable = computed(() => {
		const model = selected.value;
		const credentialId = model ? credentials.value?.[model.provider] : undefined;
		if (!model || !credentialId) return false;
		const verified = getVerifiedModels(model.provider, credentialId);
		return verified
			? !verified.some((entry) => sanitizeModelId(model.provider, entry.id) === model.model)
			: false;
	});

	const gatewayBalance = computed(() => getAiGatewayBalancePill(aiGatewayStore.balance, i18n));

	/**
	 * The agent has no credential that it can run with: the bound credential is
	 * gone, Gateway credits no longer serve its provider, or the agent has none.
	 * An unbound Gateway credits default does not count.
	 */
	const isCredentialMissing = computed(() => {
		// The type of the credential selects the node, so an unknown node means a missing credential.
		if (installedSelected.value) return installedSelected.value.nodeType === null;
		const model = selected.value;
		if (!model || modelCredentials.credentialsByProvider.value === null) return false;
		const bound = options.boundCredential();
		if (bound === AI_GATEWAY_MANAGED_TAG) {
			if (!settingsStore.isAiGatewayEnabled) return true;
			// Before the gateway config loads, no provider looks served.
			return (
				aiGatewayStore.config !== null && !modelCredentials.supportsManagedCredits(model.provider)
			);
		}
		// The menus list the project's usable credentials, so the check reads the same map.
		return !(bound && credentialsStore.getUsableCredentialById(bound));
	});

	/** A failed fetch does not count, so the picker cannot wait forever. */
	const providersLoading = computed(
		() =>
			modelCredentials.isLoading.value ||
			(settingsStore.isAiGatewayEnabled &&
				aiGatewayStore.config === null &&
				aiGatewayStore.configError === null),
	);

	const canCreateCredential = computed(() => {
		const project = [
			projectsStore.currentProject,
			projectsStore.personalProject,
			...projectsStore.myProjects,
		].find((candidate) => candidate?.id === projectId.value);
		return !!getResourcePermissions(project?.scopes).credential.create;
	});

	/** The picker reads the usable credentials, which only a fetch writes. Fetch them before the selection. */
	async function onCredentialCreated(provider: AgentModelProvider, credentialId: string) {
		try {
			await (projectId.value
				? credentialsStore.fetchUsableCredentials({ projectId: projectId.value, forAgent: true })
				: credentialsStore.refreshUsableCredentials());
		} catch (error) {
			showError(error, i18n.baseText('agents.builder.credentials.refreshError'));
		}
		options.useCredential(provider, credentialId);
		// The picker waits for this, so it does not show the public list first and then swap it.
		// The user cannot close the dialog meanwhile, so a slow provider gets a time limit.
		// After it, the list updates when the provider answers.
		await Promise.race([
			loadVerifiedModels(provider, credentialId),
			sleep(AGENT_CREDENTIAL_MODELS_WAIT_TIMEOUT),
		]);
	}

	return {
		rows,
		catalog,
		selection,
		selectedCredentialName,
		providers,
		isModelUnavailable,
		gatewayBalance,
		isCredentialMissing,
		providersLoading,
		canCreateCredential,
		onCredentialCreated,
	};
}
