<script setup lang="ts">
/**
 * Model picker for the agent builder: a trigger row that opens a dialog with
 * suggested models and the full, filterable model list. It lists the models of
 * the credentials that the agent can use. The host saves the selection.
 * A credential step in the same dialog creates a credential.
 */
import {
	N8nBadge,
	N8nButton,
	N8nCheckbox,
	N8nDropdownMenu,
	N8nEmptyState,
	N8nIcon,
	N8nInput,
	N8nListbox,
	N8nListboxItem,
	N8nLoading2,
	N8nScrollArea,
	N8nText,
	type DropdownMenuItemProps,
} from '@n8n/design-system';
import { AI_GATEWAY_MANAGED_TAG } from '@n8n/api-types';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import sortBy from 'lodash/sortBy';
import { computed, defineAsyncComponent, nextTick, reactive, ref, useTemplateRef } from 'vue';

import type { AiGatewayBalancePillValue } from '@/app/utils/formatters/aiGatewayBalanceFormatter';
import type { ICredentialsResponse } from '@/features/credentials/credentials.types';
import AgentModalMultiStep from '@/features/agents/components/modals/AgentModalMultiStep.vue';
import ModelSelectorTriggerIcon from '@/features/agents/components/model-selector/ModelSelectorTriggerIcon.vue';
import { useCredentialTypesLoad } from '@/features/credentials/composables/useCredentialTypesLoad';
import {
	AGENT_MODEL_PROVIDER_DEFINITIONS,
	AGENT_MODEL_PROVIDERS,
	getProviderCredentialTypes,
	isAgentModelProvider,
	type AgentModelProvider,
} from '@/features/agents/model-providers';

import {
	builtInProviderDisplay,
	byReleaseDate,
	filterModels,
	getPresets,
	MODEL_PICKER_FEATURES,
	type ModelPickerCostFilter,
	type ModelPickerFeature,
	type ModelPickerFilters,
	type ModelPickerModel,
	type ModelPickerPresetId,
	type ModelPickerProvider,
	type ModelPickerProviderId,
	type ModelPickerSelection,
} from './modelPicker.utils';
import ModelPickerList from './ModelPickerList.vue';
import ModelPickerProviders from './ModelPickerProviders.vue';
import type ModelPickerCredentialFormInstance from './ModelPickerCredentialForm.vue';

/** Loaded on first use. It brings the credential editor, which the model list does not need. */
const ModelPickerCredentialForm = defineAsyncComponent(
	async () => await import('./ModelPickerCredentialForm.vue'),
);

const CREATE_CREDENTIAL_ID = 'create-credential';

const PRESET_LABELS: Record<ModelPickerPresetId, BaseTextKey> = {
	recommended: 'agents.modelPicker.preset.recommended',
	cheaper: 'agents.modelPicker.preset.cheaper',
	largestContext: 'agents.modelPicker.preset.largestContext',
};
const COST_LABELS: Record<ModelPickerCostFilter, BaseTextKey> = {
	any: 'agents.modelPicker.cost.any',
	free: 'agents.modelPicker.cost.free',
	upTo1: 'agents.modelPicker.cost.upTo1',
	upTo5: 'agents.modelPicker.cost.upTo5',
};

const props = withDefaults(
	defineProps<{
		/** The models that the selected credentials can call. */
		models: ModelPickerModel[];
		/** The agent's model. It can be missing from `models`, for example when its credential is gone. */
		selected: ModelPickerSelection | null;
		/** Name of the credential that pays for the selected model. */
		credentialName?: string;
		/** The agent has no usable credential for the selected model. */
		credentialMissing?: boolean;
		/** The credential works, but its provider does not offer the selected model with it. */
		modelUnavailable?: boolean;
		/** The providers that the user can call, and their credentials. */
		providers?: ModelPickerProvider[];
		/** The Gateway credits balance. */
		gatewayBalance?: AiGatewayBalancePillValue;
		/** `provider/model` that the backend resolver chooses as the default. */
		defaultModelKey?: string;
		/** The user can create a credential in the agent's project. */
		canCreateCredential?: boolean;
		/** The project that gets a new credential. */
		projectId?: string;
		/**
		 * The user created a credential, and it passed its test. The form stays busy until the
		 * returned promise settles, so the list shows the credential's own models at once.
		 */
		onCredentialCreated?: (
			provider: AgentModelProvider,
			credentialId: string,
		) => Promise<void> | void;
		isLoading?: boolean;
		disabled?: boolean;
	}>(),
	{
		credentialName: undefined,
		credentialMissing: false,
		modelUnavailable: false,
		providers: () => [],
		gatewayBalance: undefined,
		defaultModelKey: undefined,
		canCreateCredential: false,
		projectId: undefined,
		onCredentialCreated: undefined,
		isLoading: false,
		disabled: false,
	},
);

const emit = defineEmits<{
	change: [selection: Pick<ModelPickerSelection, 'provider' | 'model'>];
	selectCredential: [provider: ModelPickerProviderId, credentialId: string];
}>();

const i18n = useI18n();
const searchInput = useTemplateRef('searchInput');
// Typed by hand: inferring it from the template is circular, because the template reads credentialBusy.
const credentialForm =
	useTemplateRef<InstanceType<typeof ModelPickerCredentialFormInstance>>('credentialForm');

const open = ref(false);
const step = ref<'select' | 'list' | 'credential'>('select');
const filters = reactive<ModelPickerFilters>({ search: '', features: [], cost: 'any' });
// ponytail: the hidden providers live in the picker, so a reload shows them all again.
// Persist them per user if people ask for it.
const hiddenProviders = ref<ModelPickerProviderId[]>([]);

/** The models of the providers that the user did not hide. */
const visibleModels = computed(() =>
	props.models.filter((model) => !hiddenProviders.value.includes(model.provider)),
);

const selectedKey = computed(() =>
	props.selected ? `${props.selected.provider}/${props.selected.model}` : undefined,
);
const selectedModel = computed(() => props.models.find((model) => model.key === selectedKey.value));

const presetRows = computed(() =>
	getPresets(visibleModels.value, props.defaultModelKey).map(({ id, model }) => ({
		model,
		presetLabel: i18n.baseText(PRESET_LABELS[id]),
	})),
);

/**
 * The selected model first when it is not a suggestion, so the active model is in view.
 * A hidden provider hides its selected model too. The trigger still shows it.
 */
const suggestionRows = computed(() => {
	const model = visibleModels.value.find((candidate) => candidate.key === selectedKey.value);
	if (!model || presetRows.value.some((row) => row.model.key === model.key)) {
		return presetRows.value;
	}
	return [
		{ model, presetLabel: i18n.baseText('agents.modelPicker.preset.selected') },
		...presetRows.value,
	];
});

/** The filtered list: the suggestions first, then the newest models. */
const allRows = computed(() => {
	const presetKeys = presetRows.value.map((row) => row.model.key);
	return sortBy(
		filterModels(visibleModels.value, filters)
			.sort(byReleaseDate)
			.map((model) => ({
				model,
				presetLabel: presetRows.value[presetKeys.indexOf(model.key)]?.presetLabel,
			})),
		({ model }) =>
			presetKeys.includes(model.key) ? presetKeys.indexOf(model.key) : presetKeys.length,
	);
});

const maxima = computed(() => ({
	context: Math.max(0, ...visibleModels.value.map((model) => model.contextTokens ?? 0)),
	input: Math.max(0, ...visibleModels.value.map((model) => model.cost?.input ?? 0)),
	output: Math.max(0, ...visibleModels.value.map((model) => model.cost?.output ?? 0)),
}));

/** The credentials that can pay for the selected model. */
const selectedProvider = computed(() =>
	props.providers.find((candidate) => candidate.provider === props.selected?.provider),
);

const triggerIcon = computed(() => {
	const provider = props.selected?.provider;
	if (!provider) return null;
	if (isAgentModelProvider(provider)) return builtInProviderDisplay(provider).icon;
	return selectedProvider.value?.icon ?? selectedModel.value?.icon ?? null;
});

/** Only a built-in provider has the form that creates its credential. */
const canCreateSelectedCredential = computed(
	() =>
		props.canCreateCredential &&
		props.selected !== null &&
		isAgentModelProvider(props.selected.provider),
);

const modelWarning = computed(() =>
	!props.credentialMissing && props.modelUnavailable
		? i18n.baseText('agents.modelPicker.modelUnavailable', {
				interpolate: { model: selectedModel.value?.name ?? props.selected?.name ?? '' },
			})
		: undefined,
);

const credentialItems = computed<
	Array<DropdownMenuItemProps<string, { balance?: AiGatewayBalancePillValue }>>
>(() => [
	// The menu says why the badge warns, above the credentials that can fix it.
	...(modelWarning.value
		? [{ id: 'model-unavailable', label: modelWarning.value, header: true, disabled: true }]
		: []),
	...(selectedProvider.value?.credentials ?? []).map((credential) => ({
		id: credential.id,
		label: credential.name,
		checked: !props.credentialMissing && credential.id === selectedProvider.value?.selectedId,
		data: {
			balance: credential.id === AI_GATEWAY_MANAGED_TAG ? props.gatewayBalance : undefined,
		},
	})),
	...(canCreateSelectedCredential.value
		? [
				{
					id: CREATE_CREDENTIAL_ID,
					label: i18n.baseText('agents.modelSelector.configureCredentials'),
					icon: { type: 'icon' as const, value: 'plus' as const },
					divided: true,
					// The credential step takes focus, so the menu must not give it back to the badge.
					suppressCloseAutoFocus: true,
				},
			]
		: []),
]);

const credentialLabel = computed(() =>
	props.credentialMissing
		? i18n.baseText('agents.modelSelector.credentialsMissing')
		: props.credentialName,
);

function selectCredential(credentialId: string) {
	const provider = props.selected?.provider;
	if (!provider) return;
	if (credentialId !== CREATE_CREDENTIAL_ID) emit('selectCredential', provider, credentialId);
	else if (isAgentModelProvider(provider)) startCredential(provider, null);
}

// The name comes from the catalog and the icon from the credential types. Each loads on its own,
// so the row shows a placeholder until both are in, and then shows them together.
const credentialTypes = useCredentialTypesLoad();
const triggerLoading = computed(
	() => Boolean(props.selected) && (props.isLoading || credentialTypes.isLoading.value),
);

const featureItems = computed<DropdownMenuItemProps[]>(() =>
	(Object.keys(MODEL_PICKER_FEATURES) as ModelPickerFeature[]).map((feature) => ({
		id: feature,
		label: i18n.baseText(MODEL_PICKER_FEATURES[feature].labelKey),
		checkbox: true,
		checked: filters.features.includes(feature),
		keepOpen: true,
	})),
);

const costItems = computed<Array<DropdownMenuItemProps<ModelPickerCostFilter>>>(() =>
	(['any', 'free', 'upTo1', 'upTo5'] as const).map((cost) => ({
		id: cost,
		label: i18n.baseText(COST_LABELS[cost]),
		checked: filters.cost === cost,
	})),
);

function openPicker() {
	if (props.disabled) return;
	credentialFlow.value = null;
	step.value = 'select';
	open.value = true;
}

async function showAllModels() {
	step.value = 'list';
	await nextTick();
	searchInput.value?.focus();
}

function selectModel(key: string) {
	const model = props.models.find((candidate) => candidate.key === key);
	if (!model) return;
	open.value = false;
	if (key !== selectedKey.value) emit('change', { provider: model.provider, model: model.id });
}

/** Shows the whole list again. */
function clearFilters() {
	filters.search = '';
	filters.features = [];
	filters.cost = 'any';
	searchInput.value?.focus();
}

function isFeature(id: string): id is ModelPickerFeature {
	return id in MODEL_PICKER_FEATURES;
}

function toggleFeature(id: string) {
	if (!isFeature(id)) return;
	filters.features = filters.features.includes(id)
		? filters.features.filter((candidate) => candidate !== id)
		: [...filters.features, id];
}

/**
 * Creating a credential: the chosen provider, and the step to return to. No
 * return step means the flow started on the trigger, so saving closes the dialog.
 */
const credentialFlow = ref<{
	provider?: AgentModelProvider;
	returnStep: 'select' | 'list' | null;
} | null>(null);
const credentialProvider = computed(() => credentialFlow.value?.provider);

const providerSearch = ref('');
const providerSearchInput = useTemplateRef('providerSearchInput');
const providerChoices = computed(() => {
	const query = providerSearch.value.trim().toLowerCase();
	return AGENT_MODEL_PROVIDERS.filter((provider) =>
		AGENT_MODEL_PROVIDER_DEFINITIONS[provider].displayName.toLowerCase().includes(query),
	);
});

/** The search takes focus whenever the provider choice shows, so typing filters at once. */
async function focusProviderSearch() {
	providerSearch.value = '';
	await nextTick();
	providerSearchInput.value?.focus();
}

function startCredential(
	provider: AgentModelProvider | undefined,
	returnStep: 'select' | 'list' | null,
) {
	credentialFlow.value = { provider, returnStep };
	step.value = 'credential';
	open.value = true;
	if (!provider) void focusProviderSearch();
}

/** Enter in the search picks the first match. */
function chooseFirstProvider() {
	const [first] = providerChoices.value;
	if (first) chooseCredentialProvider(first);
}

function chooseCredentialProvider(provider: string | undefined) {
	if (credentialFlow.value && provider && isAgentModelProvider(provider)) {
		credentialFlow.value.provider = provider;
	}
}

const canGoBack = computed(() => {
	if (step.value === 'list') return true;
	return step.value === 'credential' && Boolean(credentialFlow.value?.returnStep);
});

function goBack() {
	const flow = credentialFlow.value;
	if (step.value !== 'credential' || !flow) {
		step.value = 'select';
		return;
	}
	// A provider that the user chose in this step goes back to the choice.
	if (flow.provider && flow.returnStep) {
		flow.provider = undefined;
		void focusProviderSearch();
		return;
	}
	step.value = flow.returnStep ?? 'select';
	credentialFlow.value = null;
}

const dialogTitle = computed(() => {
	if (step.value !== 'credential') return i18n.baseText('agents.builder.agent.model.label');
	return credentialProvider.value
		? i18n.baseText('agents.modelSelector.connectTo', {
				interpolate: {
					provider: AGENT_MODEL_PROVIDER_DEFINITIONS[credentialProvider.value].displayName,
				},
			})
		: i18n.baseText('agents.modelSelector.configureCredentials');
});

const finishingCredential = ref(false);
const credentialBusy = computed(
	() => (credentialForm.value?.isSaving ?? false) || finishingCredential.value,
);

async function finishCredential(credential: ICredentialsResponse) {
	const flow = credentialFlow.value;
	if (!flow?.provider) return;
	finishingCredential.value = true;
	try {
		await props.onCredentialCreated?.(flow.provider, credential.id);
	} finally {
		finishingCredential.value = false;
	}
	credentialFlow.value = null;
	if (flow.returnStep) step.value = flow.returnStep;
	else open.value = false;
}

defineExpose({ open: openPicker });
</script>

<template>
	<div :class="$style.root">
		<div :class="$style.trigger" :data-disabled="props.disabled ? '' : undefined">
			<!-- The button covers the row, so a click anywhere but the credential opens the dialog. -->
			<button
				type="button"
				:class="[$style.open, triggerLoading && $style.openLoading]"
				:disabled="props.disabled"
				:aria-label="triggerLoading ? i18n.baseText('generic.loading') : undefined"
				:aria-busy="triggerLoading"
				data-testid="agent-model-picker-trigger"
				@click="openPicker"
			>
				<N8nLoading2
					v-if="triggerLoading"
					variant="text"
					:class="$style.triggerLoading"
					data-testid="agent-model-picker-trigger-loading"
				/>
				<template v-else>
					<ModelSelectorTriggerIcon
						:credential-type-name="triggerIcon?.credentialType ?? null"
						:node-type-name="triggerIcon?.nodeType"
					/>
					<N8nText size="small" bold :class="$style.selectedName">
						{{
							selectedModel?.name ??
							props.selected?.name ??
							i18n.baseText('agents.modelSelector.defaultLabel')
						}}
					</N8nText>
				</template>
			</button>

			<N8nDropdownMenu
				v-if="!triggerLoading && props.selected && credentialLabel"
				:items="credentialItems"
				:disabled="props.disabled || credentialItems.length === 0"
				placement="bottom-start"
				@select="selectCredential"
			>
				<template #trigger>
					<!--
						The chevron goes in the slot, not in trailing-icon. With an icon prop the badge moves
						its label 1px down, which puts the label below the model name in this row.
					-->
					<N8nBadge
						clickable
						:variant="props.credentialMissing ? 'danger' : modelWarning ? 'warning' : 'outline'"
						:disabled="props.disabled || credentialItems.length === 0"
						:class="$style.credential"
						:aria-label="
							[
								i18n.baseText('agents.modelPicker.connection', {
									interpolate: { name: credentialLabel },
								}),
								modelWarning,
							]
								.filter(Boolean)
								.join('. ')
						"
						data-testid="agent-model-picker-credential"
					>
						<template v-if="modelWarning" #leading>
							<N8nIcon icon="triangle-alert" size="small" :class="$style.badgeIcon" />
						</template>
						{{ credentialLabel }}
						<template #trailing>
							<N8nIcon icon="chevron-down" size="small" :class="$style.badgeIcon" />
						</template>
					</N8nBadge>
				</template>
				<template #item-trailing="{ item, ui }">
					<N8nBadge
						v-if="item.data?.balance"
						:class="ui.class"
						size="xxsmall"
						:variant="item.data.balance.type === 'default' ? 'success' : item.data.balance.type"
					>
						{{ item.data.balance.text }}
					</N8nBadge>
					<!-- Room for the menu's tick on unticked rows, so the menu keeps its width when the tick moves. -->
					<N8nIcon
						v-if="item.checked === false"
						icon="check"
						size="large"
						:class="[ui.class, $style.tickSpace]"
						aria-hidden="true"
					/>
				</template>
			</N8nDropdownMenu>

			<N8nIcon icon="arrow-right" size="small" :class="$style.arrow" />
		</div>

		<AgentModalMultiStep
			:open="open"
			:step="step"
			:title="dialogTitle"
			:show-back="canGoBack"
			:show-footer="step === 'credential' && Boolean(credentialProvider)"
			:busy="credentialBusy"
			data-testid="agent-model-picker-modal"
			@update:open="open = $event"
			@back="goBack"
		>
			<template v-if="step === 'credential' && credentialProvider" #titlePrefix>
				<ModelSelectorTriggerIcon
					:credential-type-name="getProviderCredentialTypes(credentialProvider)[0]"
				/>
			</template>

			<template v-if="props.providers.length > 0" #headerActions>
				<!--
					Hidden, not removed, on the credential step. The dialog's focus trap remembers
					this button while its menu is open. If the button left the page, the trap would
					pull focus out of the provider search.
				-->
				<span v-show="step !== 'credential'" :class="$style.providersAction">
					<ModelPickerProviders
						v-model="hiddenProviders"
						:providers="props.providers"
						:gateway-balance="props.gatewayBalance"
						:can-create-credential="props.canCreateCredential"
						@select-credential="(provider, id) => emit('selectCredential', provider, id)"
						@create-credential="startCredential(undefined, step === 'list' ? 'list' : 'select')"
					/>
				</span>
			</template>

			<div v-if="step === 'credential' && credentialFlow" :class="$style.credentialStep">
				<ModelPickerCredentialForm
					v-if="credentialProvider"
					ref="credentialForm"
					:key="credentialProvider"
					:provider="credentialProvider"
					:project-id="props.projectId"
					:busy="finishingCredential"
					@created="finishCredential"
				/>
				<div v-else :class="$style.providerChoice">
					<N8nInput
						ref="providerSearchInput"
						v-model="providerSearch"
						:placeholder="i18n.baseText('agents.modelPicker.credential.searchProviders')"
						clearable
						data-testid="agent-model-picker-provider-search"
						@keydown.enter.prevent="chooseFirstProvider"
					>
						<template #prefix><N8nIcon icon="search" /></template>
					</N8nInput>
					<N8nListbox
						v-if="providerChoices.length > 0"
						:label="i18n.baseText('agents.modelPicker.credential.chooseProvider')"
						@update:model-value="chooseCredentialProvider"
					>
						<N8nListboxItem
							v-for="provider in providerChoices"
							:key="provider"
							:value="provider"
							:data-testid="`agent-model-picker-credential-provider-${provider}`"
						>
							<template #leading>
								<ModelSelectorTriggerIcon
									:credential-type-name="getProviderCredentialTypes(provider)[0]"
								/>
							</template>
							<N8nText size="medium" color="text-dark">
								{{ AGENT_MODEL_PROVIDER_DEFINITIONS[provider].displayName }}
							</N8nText>
							<template #trailing>
								<N8nIcon icon="chevron-right" size="small" color="text-light" />
							</template>
						</N8nListboxItem>
					</N8nListbox>
					<N8nEmptyState
						v-else
						:icon="{ type: 'icon', value: 'search' }"
						:heading="i18n.baseText('agents.modelPicker.credential.noProviders')"
						:description="i18n.baseText('agents.modelPicker.credential.noProvidersHint')"
						:class="$style.emptyState"
					/>
				</div>
			</div>

			<!-- Both steps stay mounted, so Back keeps the search, the filters, and the scroll position. -->
			<div v-show="step === 'select'" :class="$style.step">
				<ModelPickerList
					v-if="suggestionRows.length > 0"
					variant="presets"
					:rows="suggestionRows"
					:label="i18n.baseText('agents.modelPicker.suggested')"
					:selected-key="selectedKey"
					:maxima="maxima"
					@select="selectModel"
				/>
				<N8nEmptyState
					v-else-if="props.models.length > 0 && visibleModels.length === 0"
					:icon="{ type: 'icon', value: 'funnel' }"
					:heading="i18n.baseText('agents.modelPicker.hidden.heading')"
					:description="i18n.baseText('agents.modelPicker.hidden.description')"
					:class="$style.emptyState"
					data-testid="agent-model-picker-all-hidden"
				/>
				<N8nEmptyState
					v-else-if="!props.isLoading && props.models.length === 0"
					:icon="{ type: 'icon', value: 'key-round' }"
					:heading="i18n.baseText('agents.modelPicker.empty.heading')"
					:description="i18n.baseText('agents.modelPicker.empty.description')"
					:button-text="
						props.canCreateCredential
							? i18n.baseText('agents.modelSelector.configureCredentials')
							: undefined
					"
					button-icon="plus"
					:class="$style.emptyState"
					data-testid="agent-model-picker-empty"
					@click:button="startCredential(undefined, 'select')"
				/>
				<div v-if="visibleModels.length > 0" :class="$style.allModelsRow">
					<N8nButton
						variant="ghost"
						:class="$style.allModels"
						data-agent-modal-autofocus
						data-testid="agent-model-picker-show-all"
						@click="showAllModels"
					>
						{{
							i18n.baseText('agents.modelPicker.allModels', {
								adjustToNumber: visibleModels.length,
								interpolate: { count: String(visibleModels.length) },
							})
						}}
						<N8nIcon icon="arrow-right" size="small" />
					</N8nButton>
				</div>
			</div>

			<div v-show="step === 'list'" :class="[$style.step, $style.listStep]">
				<div :class="$style.toolbar">
					<N8nInput
						ref="searchInput"
						v-model="filters.search"
						:class="$style.search"
						:placeholder="i18n.baseText('agents.modelPicker.search.placeholder')"
						clearable
						data-testid="agent-model-picker-search"
					>
						<template #prefix><N8nIcon icon="search" /></template>
					</N8nInput>

					<N8nDropdownMenu :items="featureItems" placement="bottom-end" @select="toggleFeature">
						<template #trigger>
							<N8nButton variant="outline" data-testid="agent-model-picker-features">
								{{
									filters.features.length > 0
										? i18n.baseText('agents.modelPicker.filter.featuresCount', {
												interpolate: { count: String(filters.features.length) },
											})
										: i18n.baseText('agents.modelPicker.filter.features')
								}}
								<N8nIcon icon="chevron-down" size="small" />
							</N8nButton>
						</template>
						<template #item-leading="{ item, ui }">
							<!-- The menu item owns the checked state. This box only shows it. -->
							<N8nCheckbox
								:model-value="item.checked"
								:class="[ui.class, $style.passive]"
								tabindex="-1"
								aria-hidden="true"
							/>
						</template>
					</N8nDropdownMenu>

					<N8nDropdownMenu
						:items="costItems"
						placement="bottom-end"
						@select="filters.cost = $event"
					>
						<template #trigger>
							<N8nButton variant="outline" data-testid="agent-model-picker-cost">
								{{
									i18n.baseText(
										filters.cost === 'any'
											? 'agents.modelPicker.filter.cost'
											: COST_LABELS[filters.cost],
									)
								}}
								<N8nIcon icon="chevron-down" size="small" />
							</N8nButton>
						</template>
					</N8nDropdownMenu>
				</div>

				<N8nScrollArea :class="$style.scroll">
					<ModelPickerList
						v-if="allRows.length > 0"
						variant="all"
						:rows="allRows"
						:label="i18n.baseText('agents.modelPicker.allModelsLabel')"
						:selected-key="selectedKey"
						:maxima="maxima"
						:page-size="100"
						@select="selectModel"
					/>
					<N8nEmptyState
						v-else-if="visibleModels.length > 0"
						:icon="{ type: 'icon', value: 'search' }"
						:heading="i18n.baseText('agents.modelPicker.noMatch.heading')"
						:description="i18n.baseText('agents.modelPicker.noMatch.description')"
						:button-text="i18n.baseText('agents.modelPicker.noMatch.clear')"
						button-variant="outline"
						:class="$style.emptyState"
						data-testid="agent-model-picker-no-match"
						@click:button="clearFilters"
					/>
					<!-- Clear filters does not show hidden providers, so this state has no button. -->
					<N8nEmptyState
						v-else
						:icon="{ type: 'icon', value: 'funnel' }"
						:heading="i18n.baseText('agents.modelPicker.hidden.heading')"
						:description="i18n.baseText('agents.modelPicker.hidden.description')"
						:class="$style.emptyState"
						data-testid="agent-model-picker-list-all-hidden"
					/>
				</N8nScrollArea>
			</div>

			<template v-if="step === 'credential' && credentialProvider" #footerActions>
				<N8nButton
					variant="solid"
					:loading="credentialBusy"
					data-testid="agent-model-picker-credential-save"
					@click="credentialForm?.save()"
				>
					{{ i18n.baseText('generic.save') }}
				</N8nButton>
			</template>
		</AgentModalMultiStep>
	</div>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/focus';
@use '@n8n/design-system/css/mixins/utils';

/* The dialog is a sibling of the trigger. The wrapper must not change the host layout. */
.root {
	display: contents;
}

.trigger {
	position: relative;
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	width: 100%;
	height: var(--height--xl);
	padding: 0 var(--spacing--xs);
	border: var(--border);
	border-radius: var(--radius--2xs);
	background-color: var(--background--surface);

	&:hover:not([data-disabled]) {
		background-color: var(--background--hover);
	}

	&:has(.open:focus-visible) {
		@include focus.focus-ring;
	}

	&[data-disabled] {
		opacity: 0.5;
	}
}

.open {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-width: 0;
	padding: 0;
	border: none;
	background: none;
	color: inherit;
	font: inherit;
	text-align: left;
	cursor: pointer;

	/* Stretches the click area over the whole row. */
	&::after {
		content: '';
		position: absolute;
		inset: 0;
	}

	/* The row draws the focus ring. */
	&:focus-visible {
		outline: none;
	}

	&:disabled {
		cursor: not-allowed;
	}
}

/* While loading, the button fills the row, so the placeholder has a width. */
.openLoading {
	flex: 1;
}

.triggerLoading {
	flex: 1;
	max-width: 50%;
}

.selectedName {
	min-width: 0;

	@include utils.utils-ellipsis;
}

/* Above the button's click area, so a click on the credential opens its menu. */
.credential {
	position: relative;
	z-index: 1;
	flex-shrink: 0;
	max-width: 50%;
}

.badgeIcon {
	flex-shrink: 0;
}

.tickSpace {
	visibility: hidden;
}

.arrow {
	flex-shrink: 0;
	margin-left: auto;
	color: var(--text-color--subtler);
}

.step {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

/* The same height as the step frame of the dialog, so the list scrolls inside it. */
.listStep {
	height: min(60dvh, calc(var(--height--5xl) * 5));
}

/* The empty state fills the first page, centred like the other empty pages. */
.providersAction {
	display: inline-flex;
}

.credentialStep {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.providerChoice {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	/* The same height as the model steps, so the dialog does not shrink while the search filters. */
	min-height: min(60dvh, calc(var(--height--5xl) * 5));
}

.emptyState {
	flex: 1;
	justify-content: center;
	padding: var(--spacing--xl) 0;
}

/* A subtle divider sets the full list apart from the suggestions. The step gap is the space above it. */
.allModelsRow {
	padding-top: var(--spacing--2xs);
	border-top: var(--border-width) var(--border-style) var(--border-color--subtle);
}

.allModels {
	justify-content: space-between;
	width: 100%;
}

.toolbar {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--2xs);
}

.search {
	flex: 1;
	min-width: var(--spacing--4xl);
}

.scroll {
	flex: 1;
	min-height: 0;
}

.passive {
	pointer-events: none;
}
</style>
