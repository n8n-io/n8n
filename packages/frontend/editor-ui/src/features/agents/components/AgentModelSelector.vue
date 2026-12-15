<script setup lang="ts">
import { computed, onMounted, ref, useTemplateRef, watch } from 'vue';
import {
	N8nAiModelSelectorDropdown,
	useDropdownSearch,
	type AiModelSelectorMenuItem,
	type AiModelSelectorMenuItemData,
} from '@n8n/design-system';
import { useToast } from '@n8n/composables/useToast';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { truncateBeforeLast } from '@n8n/utils/string/truncate';
import { getResourcePermissions } from '@n8n/permissions';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useFreeAiCredits } from '@/app/composables/useFreeAiCredits';
import { useAiGateway } from '@/app/composables/useAiGateway';
import { getAiGatewayBalancePill } from '@/app/utils/formatters/aiGatewayBalanceFormatter';
import {
	AI_GATEWAY_MANAGED_TAG,
	type AgentModelsUnavailableReason,
	type CredentialTypeAvailability,
} from '@n8n/api-types';
import {
	ContactAdminModal,
	RestrictedMenuItemMarker,
	SCOPE_LABEL_KEY,
	type ContactAudience,
	useTypeAvailability,
} from '@n8n/frontend-module-type-availability-policies';
import ModelSelectorTriggerIcon from './model-selector/ModelSelectorTriggerIcon.vue';
import ModelSelectorItemLeadingIcon from './model-selector/ModelSelectorItemLeadingIcon.vue';
import {
	buildMenuItemId,
	parseMenuItemId,
	type ParsedMenuItemId,
} from './model-selector/menuItemId';
import { useModelCatalog } from '../composables/useModelCatalog';
import {
	AGENT_MODEL_PROVIDER_DEFINITIONS,
	AGENT_MODEL_PROVIDERS,
	getProviderCredentialTypes,
	isAgentModelProvider,
	type AgentCredentialsByProvider,
	type AgentModelOption,
	type AgentModelProvider,
	type AgentModelSelection,
	type AgentModelsByProvider,
	type AgentModelsForProvider,
	type InstalledChatModelGroup,
	type InstalledChatModelSelection,
} from '../model-providers';

const MAX_MODEL_NAME_CHARS = 45;
const MAX_SEARCH_RESULTS_PER_PROVIDER = 10;
const FREE_OPENAI_CREDITS_PROVIDER = 'openai';
const FREE_OPENAI_CREDITS_MODEL = 'gpt-5-mini';
/** Menu ids of an installed chat model node start with this prefix and the node type. */
const INSTALLED_GROUP_PREFIX = 'installed:';

interface EmptyModelsMessage {
	label: BaseTextKey;
	/** How to fix it. Shown in a tooltip, because the menu row truncates long text. */
	hint?: BaseTextKey;
}

const UNAVAILABLE_REASON_MESSAGES: Record<AgentModelsUnavailableReason, EmptyModelsMessage> = {
	endpoint_type_unsupported: {
		label: 'agents.modelSelector.unavailable.endpointTypeUnsupported',
		hint: 'agents.modelSelector.unavailable.endpointTypeUnsupportedHint',
	},
	project_missing: {
		label: 'agents.modelSelector.unavailable.projectMissing',
		hint: 'agents.modelSelector.unavailable.projectMissingHint',
	},
	project_not_found: {
		label: 'agents.modelSelector.unavailable.projectNotFound',
		hint: 'agents.modelSelector.unavailable.projectNotFoundHint',
	},
};

/** The row shown in place of an empty model list says how to fix it when it can. */
function emptyModelsMessage(models: AgentModelsForProvider | undefined): EmptyModelsMessage {
	if (models?.unavailableReason) return UNAVAILABLE_REASON_MESSAGES[models.unavailableReason];
	if (models?.unavailable) return { label: 'agents.modelSelector.modelsUnavailable' };
	return { label: 'agents.modelSelector.noModels' };
}

type MenuItemData = AiModelSelectorMenuItemData & {
	provider?: AgentModelProvider;
	/** The menu group of an installed chat model node, which has no provider. */
	groupId?: string;
	/** The installed chat model node, whose icon the item shows. */
	nodeType?: string;
	restriction?: CredentialTypeAvailability;
};

type MenuItem = AiModelSelectorMenuItem<MenuItemData>;

const {
	selectedModel,
	credentials,
	modelsByProvider,
	isLoading,
	projectId,
	warnMissingCredentials = false,
	boundCredentialId = null,
	requireBoundManagedCredential = false,
	disabled = false,
	credentialModalAppendToBody = false,
	installedChatModels = [],
	selectedInstalledModel = null,
} = defineProps<{
	selectedModel: AgentModelOption | null;
	credentials: AgentCredentialsByProvider | null;
	modelsByProvider: AgentModelsByProvider;
	isLoading: boolean;
	projectId: string;
	warnMissingCredentials?: boolean;
	/**
	 * The credential the host has actually persisted for this model. The picker
	 * falls back to any credential of the provider, so only this tells us
	 * whether the saved config can run.
	 */
	boundCredentialId?: string | null;
	/**
	 * Set for the agent's main model, where validation requires a saved credential:
	 * a managed (Gateway credits) default only counts once the config persists it.
	 * Memory and sub-agent pickers fall back to the main credential, so they leave it off.
	 */
	requireBoundManagedCredential?: boolean;
	disabled?: boolean;
	/** Render credential modals outside the current container. */
	credentialModalAppendToBody?: boolean;
	/** Chat model nodes from community packages and custom extensions. */
	installedChatModels?: InstalledChatModelGroup[];
	/** Set instead of `selectedModel` when the agent runs an installed chat model node. */
	selectedInstalledModel?: InstalledChatModelSelection | null;
}>();

const emit = defineEmits<{
	/**
	 * `source` distinguishes a picker default resolved for the user (e.g. after
	 * a credential selection) from a model the user picked directly, so the
	 * host can skip persisting a pending agent for the former — mirrors
	 * `AgentInfoPanel`'s own auto-applied default.
	 */
	change: [selection: AgentModelSelection, source?: 'user' | 'auto'];
	selectCredential: [provider: AgentModelProvider, credentialId: string | null];
	selectInstalledCredential: [nodeType: string, credentialId: string];
	changeInstalled: [selection: InstalledChatModelSelection];
	configureCredential: [provider: AgentModelProvider];
	close: [];
}>();

const i18n = useI18n();
const toast = useToast();
const dropdownRef = useTemplateRef('dropdownRef');
const credentialsStore = useCredentialsStore();
const projectsStore = useProjectsStore();
const uiStore = useUIStore();
const { credentialTypeRestriction } = useTypeAvailability(() => projectId);
const aiGateway = useAiGateway();
const { ensureLoaded, getDefaultModelForPicker, getVerificationStatus } = useModelCatalog();
const pendingDefaultCredential = ref<{
	provider: AgentModelProvider;
	credentialId: string;
} | null>(null);
const contactAdmin = ref<{ subject: string; audience: ContactAudience } | null>(null);
const forceModelOptionsDisabled = ref(false);
const isResolvingDefaultModel = computed(
	() => pendingDefaultCredential.value !== null || forceModelOptionsDisabled.value,
);

const aiGatewayBalancePill = computed(() => getAiGatewayBalancePill(aiGateway.balance.value, i18n));

onMounted(() => {
	// Load the gateway config so `isCredentialTypeSupported` can gate the managed
	// option, and the wallet for the balance. Both self-guard when disabled.
	void aiGateway.fetchConfig();
	if (aiGateway.isEnabled.value) void aiGateway.fetchWallet();
});
const selectedCredentialId = computed(() => {
	if (!selectedModel) return undefined;
	if (selectedModel.provider === 'ollama' && boundCredentialId) return boundCredentialId;
	return credentials?.[selectedModel.provider];
});

const projectHasOpenAiCredential = computed(() =>
	Boolean(credentials?.[FREE_OPENAI_CREDITS_PROVIDER]),
);

const { aiCreditsQuota, userCanClaimOpenAiCredits, claimingCredits, claimCreditsAndGetCredential } =
	useFreeAiCredits({ hasOpenAiCredential: projectHasOpenAiCredential });

const selectedCredential = computed(() =>
	selectedCredentialId.value
		? credentialsStore.getCredentialById(selectedCredentialId.value)
		: null,
);

// Derived rather than passed in: the selection is already in `credentials`, and a
// prop duplicating it drifted — the memory panel never passed it, and the
// sub-agents panel derived it from the persisted mapping, which is stale while a
// per-difficulty choice is still pending.
const isManagedCredential = computed(() => selectedCredentialId.value === AI_GATEWAY_MANAGED_TAG);

const selectedCredentialName = computed(() =>
	selectedInstalledModel
		? credentialsStore.getCredentialById(selectedInstalledModel.credentialId)?.name
		: isManagedCredential.value
			? i18n.baseText('aiGateway.credentialMode.n8nConnect.title')
			: selectedCredential.value?.name,
);

// For the main model, an unbound managed default (e.g. an Assistant-built agent) still
// fails validation, so it only counts once the host has persisted the managed tag.
const isManagedCredentialBound = computed(
	() =>
		isManagedCredential.value &&
		(!requireBoundManagedCredential || boundCredentialId === AI_GATEWAY_MANAGED_TAG),
);

const isCredentialsMissing = computed(
	() =>
		credentials !== null &&
		!isManagedCredentialBound.value &&
		warnMissingCredentials &&
		(Boolean(selectedModel?.provider) || selectedInstalledModel !== null) &&
		!(boundCredentialId && credentialsStore.getCredentialById(boundCredentialId)),
);

const selectedInstalledGroup = computed(() =>
	installedChatModels.find(({ nodeType }) => nodeType === selectedInstalledModel?.nodeType),
);

const selectedInstalledModelName = computed(() => {
	if (!selectedInstalledModel) return undefined;
	const model = selectedInstalledGroup.value?.models.find(
		({ id }) => id === selectedInstalledModel.model,
	);
	return model?.name ?? selectedInstalledModel.model;
});

const selectedLabel = computed(
	() =>
		selectedModel?.name ??
		selectedInstalledModelName.value ??
		i18n.baseText('agents.modelSelector.defaultLabel'),
);

const triggerCredentialTypeName = computed(() => {
	switch (true) {
		case selectedModel !== null:
			return getProviderCredentialTypes(selectedModel.provider)[0];
		case selectedInstalledModel !== null:
			return credentialsStore.getCredentialById(selectedInstalledModel.credentialId)?.type ?? null;
		default:
			return null;
	}
});

const projectForPermissions = computed(() => {
	if (projectId) {
		if (projectsStore.currentProject?.id === projectId) return projectsStore.currentProject;
		if (projectsStore.personalProject?.id === projectId) return projectsStore.personalProject;
		return projectsStore.myProjects.find((project) => project.id === projectId) ?? null;
	}

	return projectsStore.currentProject ?? projectsStore.personalProject;
});

const createCredentialProjectId = computed(
	() => projectForPermissions.value?.id ?? projectId ?? projectsStore.personalProject?.id,
);

const canCreateCredentials = computed(() => {
	return !!getResourcePermissions(projectForPermissions.value?.scopes).credential.create;
});

function getCredentialTypeDisplayName(credentialType: string): string {
	return credentialsStore.getCredentialTypeByName(credentialType)?.displayName ?? credentialType;
}

function getCredentialsForProvider(provider: AgentModelProvider) {
	const credentialsById = new Map<
		string,
		ReturnType<typeof credentialsStore.getUsableCredentialByType>[number]
	>();

	for (const credentialType of getProviderCredentialTypes(provider)) {
		for (const credential of credentialsStore.getUsableCredentialByType(credentialType)) {
			if (!credentialsById.has(credential.id)) {
				credentialsById.set(credential.id, credential);
			}
		}
	}

	return [...credentialsById.values()].toSorted((a, b) => a.name.localeCompare(b.name));
}

const canUseFreeOpenAiCredits = computed(
	() => credentials !== null && canCreateCredentials.value && userCanClaimOpenAiCredits.value,
);

const freeOpenAiCreditsDescription = computed(() =>
	i18n.baseText('agents.modelSelector.freeCredits.description', {
		interpolate: { credits: aiCreditsQuota.value },
	}),
);

/** Set when every credential type is restricted, so no credential can run the models. */
function getCredentialTypesRestriction(
	credentialTypes: readonly string[],
): CredentialTypeAvailability | null {
	const restrictions = credentialTypes.map((credentialType) =>
		credentialTypeRestriction(credentialType),
	);

	return restrictions.every((restriction) => restriction !== null)
		? (restrictions[0] ?? null)
		: null;
}

function getProviderRestriction(provider: AgentModelProvider): CredentialTypeAvailability | null {
	return getCredentialTypesRestriction(getProviderCredentialTypes(provider));
}

const restrictedLabel = computed(() => {
	const isRestricted = selectedModel
		? getProviderRestriction(selectedModel.provider) !== null
		: selectedInstalledGroup.value !== undefined &&
			getCredentialTypesRestriction(selectedInstalledGroup.value.credentialTypes) !== null;
	return isRestricted ? i18n.baseText('agents.modelSelector.restricted') : undefined;
});

function restrictedCredentialsName(item: MenuItem): string {
	return i18n.baseText('agents.modelSelector.restrictedCredentials', {
		interpolate: { provider: item.label },
	});
}

function requestContactAdmin(subject: string, audience: ContactAudience) {
	dropdownRef.value?.close();
	contactAdmin.value = { subject, audience };
}

/** Puts a "Connect to" header above the credentials and a "Models" header above the models. */
function withSectionHeaders(
	id: string,
	displayName: string,
	connectItems: MenuItem[],
	modelsSection: MenuItem[],
): MenuItem[] {
	const connectHeader: MenuItem[] = connectItems.length
		? [
				{
					id: `${id}::header::connect`,
					label: i18n.baseText('agents.modelSelector.connectTo', {
						interpolate: { provider: displayName },
					}),
					header: true,
					disabled: true,
				},
			]
		: [];
	const modelsHeader: MenuItem[] = modelsSection.length
		? [
				{
					id: `${id}::header::models`,
					label: i18n.baseText('agents.modelSelector.models'),
					header: true,
					disabled: true,
					// Separator above the models section when a connect section precedes it.
					divided: connectItems.length > 0,
				},
			]
		: [];
	return [...connectHeader, ...connectItems, ...modelsHeader, ...modelsSection];
}

function providerToMenuItem(provider: AgentModelProvider): MenuItem {
	const definition = AGENT_MODEL_PROVIDER_DEFINITIONS[provider];
	const credentialTypes = getProviderCredentialTypes(provider);
	const restriction = getProviderRestriction(provider);
	if (restriction) {
		return {
			id: provider,
			label: definition.displayName,
			disabled: true,
			data: {
				provider,
				credentialType: credentialTypes[0],
				restrictedLabel: i18n.baseText(SCOPE_LABEL_KEY[restriction.scope ?? 'instance']),
				restriction,
			},
		};
	}

	const credentialOptions = getCredentialsForProvider(provider);
	const selectedProviderCredentialId = credentials?.[provider] ?? null;
	const models = modelsByProvider[provider]?.models ?? [];
	const isAiGatewayManagedSelected = selectedProviderCredentialId === AI_GATEWAY_MANAGED_TAG;
	const hasProviderCredential =
		isAiGatewayManagedSelected ||
		(selectedProviderCredentialId !== null &&
			credentialOptions.some((credential) => credential.id === selectedProviderCredentialId));

	// Existing credentials as selectable rows; `keepOpen` lets a model be picked next.
	const credentialItems: MenuItem[] = credentialOptions.map<MenuItem>((credential) => ({
		id: buildMenuItemId(provider, 'select', credential.id),
		label: credential.name,
		disabled: false,
		checked:
			(provider === 'ollama' || selectedModel?.provider === provider) &&
			selectedProviderCredentialId === credential.id,
		keepOpen: true,
		data: { provider },
	}));

	const createCredentialItems: MenuItem[] = canCreateCredentials.value
		? credentialTypes.length === 1
			? [
					{
						id: buildMenuItemId(provider, 'configure', credentialTypes[0]),
						label: i18n.baseText('agents.modelSelector.configureCredentials'),
						disabled: false,
						data: { provider, leadingIcon: 'plus' },
					},
				]
			: [
					{
						id: `${provider}::configure`,
						label: i18n.baseText('agents.modelSelector.configureCredentials'),
						disabled: false,
						data: { provider, leadingIcon: 'plus' },
						children: credentialTypes.map<MenuItem>((credentialType) => ({
							id: buildMenuItemId(provider, 'configure', credentialType),
							label: getCredentialTypeDisplayName(credentialType),
							disabled: false,
							data: { provider, leadingIcon: 'plus' },
						})),
					},
				]
		: [];

	// The type the gateway actually serves, which for a multi-credential-type
	// provider need not be the first one listed.
	const gatewayServedCredentialType = aiGateway.isEnabled.value
		? credentialTypes.find((credentialType) => aiGateway.canServeCredentialType(credentialType))
		: undefined;
	const isAiGatewayManagedAvailable =
		isAiGatewayManagedSelected || gatewayServedCredentialType !== undefined;

	const n8nCreditsItems: MenuItem[] = isAiGatewayManagedAvailable
		? [
				{
					// `parseMenuItemId` requires a value segment, so this cannot be dropped.
					id: buildMenuItemId(
						provider,
						'n8nConnect',
						gatewayServedCredentialType ?? credentialTypes[0],
					),
					label: i18n.baseText('aiGateway.credentialMode.n8nConnect.title'),
					disabled: false,
					// Mirror the "Credentials missing" badge: an unbound default isn't saved.
					checked:
						isAiGatewayManagedSelected &&
						(!requireBoundManagedCredential || boundCredentialId === AI_GATEWAY_MANAGED_TAG),
					keepOpen: true,
					data: {
						provider,
						actionPill: aiGatewayBalancePill.value,
					},
				},
			]
		: [];

	const freeOpenAiCreditsItems: MenuItem[] =
		provider === FREE_OPENAI_CREDITS_PROVIDER && canUseFreeOpenAiCredits.value
			? [
					{
						id: buildMenuItemId(
							FREE_OPENAI_CREDITS_PROVIDER,
							'freeCredits',
							FREE_OPENAI_CREDITS_MODEL,
						),
						icon: { type: 'icon', value: 'sparkles' },
						label: i18n.baseText('agents.modelSelector.freeCredits.label'),
						disabled: claimingCredits.value,
						data: {
							provider,
							credentialType: credentialTypes[0],
							leadingIcon: 'sparkles',
							description: freeOpenAiCreditsDescription.value,
							descriptionTooltipTeleported: false,
						},
					},
				]
			: [];

	const modelItems = hasProviderCredential
		? models.map<MenuItem>((model) => ({
				id: buildMenuItemId(provider, 'model', model.model),
				label: truncateBeforeLast(model.name, MAX_MODEL_NAME_CHARS),
				disabled: isResolvingDefaultModel.value,
				checked:
					selectedModel?.provider === provider &&
					selectedModel.model === model.model &&
					selectedCredentialId.value === selectedProviderCredentialId,
				data: {
					provider,
					loading: isResolvingDefaultModel.value,
					description: model.description ?? undefined,
					descriptionTooltipTeleported: false,
					fullName: `${model.name} ${model.model}`,
					credentialType: credentialTypes[0],
				},
			}))
		: [];

	const statusItems: MenuItem[] = !hasProviderCredential
		? []
		: isLoading ||
			  (provider === 'ollama' &&
					selectedProviderCredentialId &&
					getVerificationStatus(projectId, provider, selectedProviderCredentialId) === 'loading')
			? [
					{
						id: `${provider}::loading`,
						label: i18n.baseText('generic.loadingEllipsis'),
						disabled: true,
					},
				]
			: modelItems.length === 0
				? [emptyModelsItem(provider)]
				: [];

	// Group the submenu into a "Connect to <provider>" credentials section and a
	// "Models" section, each introduced by a non-interactive header row.
	const connectItems: MenuItem[] = [
		...freeOpenAiCreditsItems,
		...n8nCreditsItems,
		...credentialItems,
		...createCredentialItems,
	];
	const modelsSection: MenuItem[] = [...modelItems, ...statusItems];

	return {
		id: provider,
		label: definition.displayName,
		data: {
			provider,
			credentialType: credentialTypes[0],
			// Two independent offers, and an instance can have either: n8n Connect is
			// licensed separately from the one-time free OpenAI credits, which most
			// plans get instead of the gateway.
			badgeLabel:
				provider === FREE_OPENAI_CREDITS_PROVIDER && canUseFreeOpenAiCredits.value
					? i18n.baseText('agents.modelSelector.freeCredits.badge')
					: undefined,
			actionPill: isAiGatewayManagedAvailable
				? {
						text: i18n.baseText(aiGateway.creditsLabelKey.value),
						type:
							aiGateway.creditsLabelKey.value === 'generic.freeCredits'
								? ('default' as const)
								: ('info' as const),
					}
				: undefined,
		},
		children: withSectionHeaders(provider, definition.displayName, connectItems, modelsSection),
	};
}

function installedToMenuItem(group: InstalledChatModelGroup): MenuItem {
	const groupId = `${INSTALLED_GROUP_PREFIX}${group.nodeType}`;
	const credentialType = group.credentialTypes[0];
	const credentialOptions = group.credentialTypes
		.flatMap((type) => credentialsStore.getUsableCredentialByType(type))
		.toSorted((a, b) => a.name.localeCompare(b.name));
	const isSelectedGroup = selectedInstalledModel?.nodeType === group.nodeType;
	const restriction = getCredentialTypesRestriction(group.credentialTypes);
	if (restriction) {
		return {
			id: groupId,
			label: group.displayName,
			disabled: true,
			data: {
				groupId,
				nodeType: group.nodeType,
				credentialType,
				restrictedLabel: i18n.baseText(SCOPE_LABEL_KEY[restriction.scope ?? 'instance']),
				restriction,
			},
		};
	}

	const credentialItems = credentialOptions.map<MenuItem>((credential) => ({
		id: buildMenuItemId(groupId, 'select', credential.id),
		label: credential.name,
		disabled: false,
		checked: group.credentialId === credential.id,
		keepOpen: true,
		data: { groupId },
	}));
	const createCredentialItems: MenuItem[] = canCreateCredentials.value
		? group.credentialTypes.map<MenuItem>((type) => ({
				id: buildMenuItemId(groupId, 'configure', type),
				label:
					group.credentialTypes.length === 1
						? i18n.baseText('agents.modelSelector.configureCredentials')
						: getCredentialTypeDisplayName(type),
				disabled: false,
				data: { groupId, leadingIcon: 'plus' },
			}))
		: [];
	const connectItems = [...credentialItems, ...createCredentialItems];

	const modelItems = group.credentialId
		? group.models.map<MenuItem>((model) => ({
				id: buildMenuItemId(groupId, 'model', model.id),
				label: truncateBeforeLast(model.name, MAX_MODEL_NAME_CHARS),
				disabled: false,
				checked:
					isSelectedGroup &&
					selectedInstalledModel?.model === model.id &&
					selectedInstalledModel.credentialId === group.credentialId,
				data: {
					groupId,
					nodeType: group.nodeType,
					fullName: `${model.name} ${model.id}`,
					credentialType,
				},
			}))
		: [];
	const statusItems: MenuItem[] =
		!group.credentialId || modelItems.length > 0
			? []
			: [
					{
						id: `${groupId}::status`,
						label: group.isLoading
							? i18n.baseText('generic.loadingEllipsis')
							: i18n.baseText(
									group.unavailable
										? 'agents.modelSelector.modelsUnavailable'
										: 'agents.modelSelector.noModels',
								),
						disabled: true,
					},
				];
	const modelsSection = [...modelItems, ...statusItems];

	return {
		id: groupId,
		label: group.displayName,
		data: {
			groupId,
			nodeType: group.nodeType,
			credentialType,
			connectedLabel: isSelectedGroup ? i18n.baseText('agents.modelSelector.connected') : undefined,
		},
		children: withSectionHeaders(groupId, group.displayName, connectItems, modelsSection),
	};
}

function isAggregatorProvider(provider: AgentModelProvider): boolean {
	return 'isAggregator' in AGENT_MODEL_PROVIDER_DEFINITIONS[provider];
}

function isAiGatewayProvider(provider: AgentModelProvider): boolean {
	return (
		aiGateway.isEnabled.value &&
		getProviderCredentialTypes(provider).some((credentialType) =>
			aiGateway.canServeCredentialType(credentialType),
		)
	);
}

// Order: the currently selected provider (pinned to the top and marked as
// connected), then providers the n8n gateway can serve, then everything else
// (aggregators last). A single divider separates the n8n Connect group from
// the rest.
const menu = computed(() => {
	const selectedProvider = selectedModel?.provider ?? null;
	const aiGatewayProviders: AgentModelProvider[] = [];
	const aggregatorProviders: AgentModelProvider[] = [];
	const regularProviders: AgentModelProvider[] = [];

	for (const provider of AGENT_MODEL_PROVIDERS) {
		if (provider === selectedProvider) continue;
		if (isAiGatewayProvider(provider)) aiGatewayProviders.push(provider);
		else if (isAggregatorProvider(provider)) aggregatorProviders.push(provider);
		else regularProviders.push(provider);
	}

	const menuItems: MenuItem[] = [];

	if (selectedProvider) {
		const item = providerToMenuItem(selectedProvider);
		menuItems.push(
			item.data?.restrictedLabel
				? item
				: {
						...item,
						data: { ...item.data, connectedLabel: i18n.baseText('agents.modelSelector.connected') },
					},
		);
	}

	// Like a selected provider, the node of the selected model is pinned to the top.
	const selectedGroup = selectedInstalledGroup.value;
	if (selectedGroup) menuItems.push(installedToMenuItem(selectedGroup));
	// Restricted nodes go last, so that the usable ones show first.
	const otherGroups = installedChatModels
		.filter((group) => group !== selectedGroup)
		.toSorted(
			(a, b) =>
				Number(Boolean(getCredentialTypesRestriction(a.credentialTypes))) -
				Number(Boolean(getCredentialTypesRestriction(b.credentialTypes))),
		);

	if (aiGatewayProviders.length) {
		menuItems.push({
			id: 'n8nConnect::header',
			label: i18n.baseText('agents.modelSelector.includedInN8n'),
			header: true,
			disabled: true,
		});
		menuItems.push(...aiGatewayProviders.map(providerToMenuItem));
	}

	[...regularProviders, ...aggregatorProviders].forEach((provider, index) => {
		const item = providerToMenuItem(provider);
		menuItems.push(index === 0 && aiGatewayProviders.length ? { ...item, divided: true } : item);
	});

	if (otherGroups.length) {
		menuItems.push({
			id: 'installed::header',
			label: i18n.baseText('agents.modelSelector.installedNodes'),
			header: true,
			disabled: true,
			divided: true,
		});
		menuItems.push(...otherGroups.map(installedToMenuItem));
	}

	return menuItems;
});

function isSearchableItem(item: MenuItem): boolean {
	return (item.id.includes('::model::') || item.id.includes('::freeCredits::')) && !item.disabled;
}

const {
	search: searchQuery,
	filteredItems: matchingModelItems,
	handleSearch,
} = useDropdownSearch(menu, {
	flatList: true,
	isSearchable: isSearchableItem,
	searchFields: (item) => [item.label, item.data?.fullName],
	mapResult: (item, path) => ({
		...item,
		divided: false,
		data: item.data
			? {
					...item.data,
					parts: path.map((pathItem) => pathItem.label),
					descriptionTooltipTeleported: true,
				}
			: undefined,
	}),
});

const filteredMenu = computed(() => {
	if (!searchQuery.value.trim()) return menu.value;

	return menu.value.flatMap<MenuItem>((providerItem) => {
		const results = matchingModelItems.value.filter(
			(item) => (item.data?.groupId ?? item.data?.provider) === providerItem.id,
		);
		if (results.length <= MAX_SEARCH_RESULTS_PER_PROVIDER) return results;

		return [
			...results.slice(0, MAX_SEARCH_RESULTS_PER_PROVIDER),
			{
				...providerItem,
				label: i18n.baseText('agents.modelSelector.moreModels', {
					interpolate: { provider: providerItem.label },
				}),
				children: results.slice(MAX_SEARCH_RESULTS_PER_PROVIDER),
				divided: false,
				// The provider's offer badges belong on the provider row, not on an
				// overflow row that just holds the rest of the search results.
				data: { ...providerItem.data, badgeLabel: undefined, actionPill: undefined },
			},
		];
	});
});

function emptyModelsItem(provider: AgentModelProvider): MenuItem {
	const message = emptyModelsMessage(modelsByProvider[provider]);
	return {
		id: `${provider}::empty`,
		label: i18n.baseText(message.label),
		disabled: true,
		...(message.hint
			? { data: { description: i18n.baseText(message.hint), descriptionTooltipTeleported: false } }
			: {}),
	};
}

function selectCredentialAndResolveDefaultModel(
	provider: AgentModelProvider,
	credentialId: string,
) {
	void ensureLoaded(projectId);
	emit('selectCredential', provider, credentialId);
	pendingDefaultCredential.value = provider === 'ollama' ? null : { provider, credentialId };
}

function getPendingDefaultModelResolution() {
	const pending = pendingDefaultCredential.value;
	if (!pending) return null;

	const pendingCredentials: AgentCredentialsByProvider = {
		...(credentials ?? {}),
		[pending.provider]: pending.credentialId,
	};
	const defaultModel = getDefaultModelForPicker(pendingCredentials, pending.provider);
	const status = getVerificationStatus(projectId, pending.provider, pending.credentialId);
	return { pending, defaultModel, status };
}

function handleDefaultModelResolution(result: ReturnType<typeof getPendingDefaultModelResolution>) {
	if (!result || result.status === 'idle' || result.status === 'loading') return;
	if (
		pendingDefaultCredential.value?.provider !== result.pending.provider ||
		pendingDefaultCredential.value.credentialId !== result.pending.credentialId
	) {
		return;
	}

	pendingDefaultCredential.value = null;
	if (result.status === 'resolved' && result.defaultModel) {
		emit(
			'change',
			{
				provider: result.defaultModel.provider,
				model: result.defaultModel.model,
			},
			'auto',
		);
	}
}

watch(getPendingDefaultModelResolution, handleDefaultModelResolution);

function openNewCredential(credentialType: string, onCreated: (credentialId: string) => void) {
	if (!disabled && canCreateCredentials.value) {
		uiStore.openNewCredential(
			credentialType,
			false,
			false,
			createCredentialProjectId.value,
			undefined,
			undefined,
			undefined,
			{
				hideAskAssistant: true,
				onCredentialCreated: async function selectCreatedCredential(credential) {
					// The picker reads the scoped usable list, which only a fetch writes.
					// Refetch so the new credential is in the list before it is selected,
					// else the picker treats the selection as invalid and falls back.
					const scopeProjectId = createCredentialProjectId.value;
					try {
						await (scopeProjectId
							? credentialsStore.fetchUsableCredentials({
									projectId: scopeProjectId,
									forAgent: true,
								})
							: credentialsStore.refreshUsableCredentials());
					} catch (error) {
						toast.showError(error, i18n.baseText('agents.builder.credentials.refreshError'));
					}
					onCreated(credential.id);
				},
				...(credentialModalAppendToBody ? { appendToBody: true } : {}),
			},
		);
	}
}

async function onSelect(id: string) {
	if (disabled) return;

	const parsed = parseMenuItemId(id);
	if (parsed?.provider.startsWith(INSTALLED_GROUP_PREFIX)) {
		onSelectInstalled(parsed.provider.slice(INSTALLED_GROUP_PREFIX.length), parsed);
		return;
	}
	if (!parsed || !isAgentModelProvider(parsed.provider)) return;
	const { provider: providerId, action, value } = parsed;

	if (action === 'configure') {
		emit('configureCredential', providerId);
		openNewCredential(value, (credentialId) =>
			selectCredentialAndResolveDefaultModel(providerId, credentialId),
		);
		return;
	}

	if (action === 'select') {
		selectCredentialAndResolveDefaultModel(providerId, value);
		return;
	}

	if (action === 'n8nConnect') {
		// Radio-style: selecting n8n credits always picks the managed tag. There's no
		// toggle-off — you switch away by choosing another credential.
		selectCredentialAndResolveDefaultModel(providerId, AI_GATEWAY_MANAGED_TAG);
		return;
	}

	if (action === 'freeCredits' && providerId === FREE_OPENAI_CREDITS_PROVIDER) {
		if (!canUseFreeOpenAiCredits.value) return;

		const credential = await claimCreditsAndGetCredential(
			'agentBuilderModelSelector',
			createCredentialProjectId.value,
		);

		if (!credential) return;

		selectCredentialAndResolveDefaultModel(providerId, credential.id);
		return;
	}

	if (action === 'model') {
		pendingDefaultCredential.value = null;
		emit('change', { provider: providerId, model: value });
	}
}

function onSelectInstalled(nodeType: string, { action, value }: ParsedMenuItemId) {
	switch (action) {
		case 'configure':
			openNewCredential(value, (credentialId) =>
				emit('selectInstalledCredential', nodeType, credentialId),
			);
			break;
		case 'select':
			emit('selectInstalledCredential', nodeType, value);
			break;
		case 'model': {
			const credentialId = installedChatModels.find(
				(group) => group.nodeType === nodeType,
			)?.credentialId;
			if (credentialId) emit('changeInstalled', { nodeType, model: value, credentialId });
			break;
		}
		default:
			break;
	}
}

function openDropdown() {
	if (!disabled) dropdownRef.value?.open();
}

function setModelOptionsDisabled(disabled: boolean) {
	if (import.meta.env.DEV) forceModelOptionsDisabled.value = disabled;
}

defineExpose({
	open: openDropdown,
	setModelOptionsDisabled,
});
</script>

<template>
	<div :class="$style.root">
		<N8nAiModelSelectorDropdown
			ref="dropdownRef"
			:items="filteredMenu"
			:is-loading="isLoading || isResolvingDefaultModel"
			:selected-label="selectedLabel"
			:selected-credential-name="selectedCredentialName"
			:credentials-missing="isCredentialsMissing"
			:restricted-label="restrictedLabel"
			:no-match-label="i18n.baseText('agents.modelSelector.noMatch')"
			:disabled="disabled"
			data-test-id="agent-model-selector"
			credential-data-test-id="agent-model-selector-credential"
			@search="handleSearch"
			@select="onSelect"
			@update:model-value="(open: boolean) => !open && emit('close')"
		>
			<template #trigger-leading="{ ui }">
				<ModelSelectorTriggerIcon
					:credential-type-name="triggerCredentialTypeName"
					:node-type-name="selectedInstalledModel?.nodeType ?? undefined"
					:class="ui.class"
				/>
			</template>

			<template #item-leading="{ item, ui }">
				<ModelSelectorItemLeadingIcon :item="item" :class="ui.class" />
			</template>

			<template #item-restricted="{ item }">
				<RestrictedMenuItemMarker
					telemetry-source="agent_model_selector"
					kind="credential"
					:node-type-name="restrictedCredentialsName(item)"
					:restriction="item.data?.restriction"
					@contact-admin="
						(audience) => requestContactAdmin(restrictedCredentialsName(item), audience)
					"
				/>
			</template>
		</N8nAiModelSelectorDropdown>
		<ContactAdminModal
			telemetry-source="agent_model_selector"
			kind="credential"
			:type-name="contactAdmin?.subject ?? ''"
			:audience="contactAdmin?.audience ?? 'instance'"
			:open="contactAdmin !== null"
			@update:open="(isOpen) => !isOpen && (contactAdmin = null)"
		/>
	</div>
</template>

<style lang="scss" module>
// The dialog is a sibling of the dropdown; the wrapper must not change the host layout.
.root {
	display: contents;
}
</style>
