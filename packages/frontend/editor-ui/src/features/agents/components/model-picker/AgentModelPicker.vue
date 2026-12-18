<script setup lang="ts">
/**
 * Model picker for the agent builder: a trigger row that opens a dialog with the
 * full, filterable model list. The suggested models come first, each with a label.
 * It lists the models of the credentials that the agent can use. The host saves the
 * selection. A credential step in the same dialog creates a credential.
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
	N8nRadioGroup,
	N8nRadioGroupItem,
	N8nScrollArea,
	N8nText,
	N8nTooltip,
	N8nVisuallyHidden,
	type DropdownMenuItemProps,
} from '@n8n/design-system';
import { AI_GATEWAY_MANAGED_TAG } from '@n8n/api-types';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import sortBy from 'lodash/sortBy';
import {
	computed,
	defineAsyncComponent,
	nextTick,
	reactive,
	ref,
	useId,
	useTemplateRef,
	watch,
} from 'vue';
import { createReusableTemplate } from '@vueuse/core';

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
	type AgentModelOption,
	type AgentModelProvider,
	type AgentModelSelection,
} from '@/features/agents/model-providers';
import shared from '@/features/agents/styles/agent-panel.module.scss';

import {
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
} from './modelPicker.utils';
import ModelPickerList from './ModelPickerList.vue';
import { getProviderPreview, providerPreviewLine } from './modelPickerPreview';
import ModelPickerProviderLine from './ModelPickerProviderLine.vue';
import ModelPickerProviderPreview from './ModelPickerProviderPreview.vue';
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
		/** Every model in the public catalog. It shows what a provider offers before it is connected. */
		catalog?: ModelPickerModel[];
		/** The agent's model. It can be missing from `models`, for example when its credential is gone. */
		selected: AgentModelOption | null;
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
		/** The credentials or the Gateway config still load, so `providers` can still grow. */
		providersLoading?: boolean;
		/** A new agent waits for its default model. Both fields show their placeholders meanwhile. */
		defaultLoading?: boolean;
		disabled?: boolean;
	}>(),
	{
		catalog: () => [],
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
		defaultLoading: false,
		disabled: false,
	},
);

const emit = defineEmits<{
	change: [selection: AgentModelSelection];
	selectCredential: [provider: AgentModelProvider, credentialId: string];
}>();

const i18n = useI18n();
const searchInput = useTemplateRef('searchInput');
// Typed by hand: inferring it from the template is circular, because the template reads credentialBusy.
const credentialForm =
	useTemplateRef<InstanceType<typeof ModelPickerCredentialFormInstance>>('credentialForm');

const open = ref(false);
const step = ref<'list' | 'credential'>('list');
const filters = reactive<ModelPickerFilters>({ search: '', features: [], cost: 'any' });
/** The provider chosen in the provider column. With none, the list shows every provider's models. */
const providerFilter = ref<AgentModelProvider | null>(null);

/** The provider column is a rail of icons until its toggle widens it, like the app's sidebar. */
const providersExpanded = ref(false);

/** The models of the chosen provider, or of every provider. */
const visibleModels = computed(() =>
	providerFilter.value
		? props.models.filter((model) => model.provider === providerFilter.value)
		: props.models,
);

/** The search names the provider it searches, so a list narrowed to one provider says so on the rail too. */
const searchPlaceholder = computed(() =>
	providerFilter.value
		? i18n.baseText('agents.modelPicker.search.placeholderProvider', {
				interpolate: {
					provider: AGENT_MODEL_PROVIDER_DEFINITIONS[providerFilter.value].displayName,
				},
			})
		: i18n.baseText('agents.modelPicker.search.placeholder'),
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
 * The filtered list. The selected model leads it when it is not a suggestion, so the
 * active model is in view when the picker opens. Its tick says what it is, so it needs
 * no label. Then come the suggestions, then the newest models.
 */
const allRows = computed(() => {
	const presetKeys = presetRows.value.map((row) => row.model.key);
	return sortBy(
		filterModels(visibleModels.value, filters)
			.sort(byReleaseDate)
			.map((model) => ({
				model,
				presetLabel: presetRows.value[presetKeys.indexOf(model.key)]?.presetLabel,
			})),
		({ model }) => {
			if (presetKeys.includes(model.key)) return presetKeys.indexOf(model.key);
			return model.key === selectedKey.value ? -1 : presetKeys.length;
		},
	);
});

const maxima = computed(() => ({
	context: Math.max(0, ...visibleModels.value.map((model) => model.contextTokens ?? 0)),
	input: Math.max(0, ...visibleModels.value.map((model) => model.cost?.input ?? 0)),
	output: Math.max(0, ...visibleModels.value.map((model) => model.cost?.output ?? 0)),
}));

const catalogMaxima = computed(() => ({
	context: Math.max(0, ...props.catalog.map((model) => model.contextTokens ?? 0)),
	input: Math.max(0, ...props.catalog.map((model) => model.cost?.input ?? 0)),
	output: Math.max(0, ...props.catalog.map((model) => model.cost?.output ?? 0)),
}));

const triggerIconCredentialType = computed(() =>
	props.selected ? getProviderCredentialTypes(props.selected.provider)[0] : null,
);

/** The credentials that can pay for the selected model. */
const selectedProvider = computed(() =>
	props.providers.find((candidate) => candidate.provider === props.selected?.provider),
);

const MODEL_WARNING_ID = 'model-unavailable';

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
	// The menu says why the badge warns, above the credentials that can fix it. A disabled
	// row, not a header, so it can have the warning icon and colour.
	...(modelWarning.value
		? [{ id: MODEL_WARNING_ID, label: modelWarning.value, disabled: true }]
		: []),
	...(selectedProvider.value?.credentials ?? []).map((credential) => ({
		id: credential.id,
		label: credential.name,
		checked: !props.credentialMissing && credential.id === selectedProvider.value?.selectedId,
		data: {
			balance: credential.id === AI_GATEWAY_MANAGED_TAG ? props.gatewayBalance : undefined,
		},
	})),
	...(props.canCreateCredential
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

/**
 * The Credential field is always on the page. It is greyed out until a model is
 * selected, so there is something to choose.
 */
const credentialDisabled = computed(
	() =>
		props.disabled ||
		credentialLoading.value ||
		!props.selected ||
		credentialItems.value.length === 0,
);

function selectCredential(credentialId: string) {
	const provider = props.selected?.provider;
	if (!provider) return;
	if (credentialId === CREATE_CREDENTIAL_ID) startCredential(provider, null);
	else emit('selectCredential', provider, credentialId);
}

// The name comes from the catalog and the icon from the credential types. Each loads on its own,
// so the row shows a placeholder until both are in, and then shows them together.
const credentialTypes = useCredentialTypesLoad();
const triggerLoading = computed(
	() =>
		props.defaultLoading ||
		(Boolean(props.selected) && (props.isLoading || credentialTypes.isLoading.value)),
);

/** The credential's name also needs the credential list and the Gateway config. */
const credentialLoading = computed(
	() => triggerLoading.value || (Boolean(props.selected) && props.providersLoading),
);

const [DefineCredentialTrigger, ReuseCredentialTrigger] = createReusableTemplate();
const credentialReasonId = useId();

/** No model is selected yet, so the credential field explains why it waits. */
const credentialNeedsModel = computed(
	() => !props.disabled && !triggerLoading.value && !props.selected,
);

const credentialText = computed(() =>
	props.selected && credentialLabel.value && !credentialLoading.value
		? credentialLabel.value
		: i18n.baseText('agents.modelPicker.credential.placeholder'),
);

/** The name starts with the text that the trigger shows, for voice control. */
const credentialAriaLabel = computed(() =>
	credentialLoading.value
		? i18n.baseText('generic.loading')
		: [credentialText.value, modelWarning.value].filter(Boolean).join('. '),
);

/**
 * The list starts again at the top when the user changes what it shows, or connects a
 * provider. A credential's own model list that arrives later updates the rows in place.
 */
const listResetKey = computed(() =>
	JSON.stringify([
		filters.search,
		filters.features,
		filters.cost,
		providerFilter.value,
		props.providers.map(({ provider }) => provider),
	]),
);

const FEATURE_PREFIX = 'feature:';
const COST_PREFIX = 'cost:';

/**
 * Features are checkboxes and the cost is one choice, under a header each. The chosen
 * cost is in `data`: a checked row that is not a checkbox would also get the menu's tick.
 */
const filterItems = computed<Array<DropdownMenuItemProps<string, { selected?: boolean }>>>(() => [
	{ id: 'features', label: i18n.baseText('agents.modelPicker.filter.features'), header: true },
	...(Object.keys(MODEL_PICKER_FEATURES) as ModelPickerFeature[]).map((feature) => ({
		id: `${FEATURE_PREFIX}${feature}`,
		label: i18n.baseText(MODEL_PICKER_FEATURES[feature].labelKey),
		checkbox: true,
		checked: filters.features.includes(feature),
		keepOpen: true,
	})),
	{ id: 'cost', label: i18n.baseText('agents.modelPicker.filter.cost'), header: true },
	...(['any', 'free', 'upTo1', 'upTo5'] as const).map((cost) => ({
		id: `${COST_PREFIX}${cost}`,
		label: i18n.baseText(COST_LABELS[cost]),
		keepOpen: true,
		data: { selected: filters.cost === cost },
	})),
]);

const activeFilterCount = computed(
	() => filters.features.length + (filters.cost === 'any' ? 0 : 1),
);

const filterLabel = computed(() =>
	activeFilterCount.value > 0
		? i18n.baseText('agents.modelPicker.filter.labelCount', {
				interpolate: { count: String(activeFilterCount.value) },
			})
		: i18n.baseText('agents.modelPicker.filter.label'),
);

function selectFilter(id: string) {
	if (id.startsWith(FEATURE_PREFIX)) toggleFeature(id.slice(FEATURE_PREFIX.length));
	const cost = id.slice(COST_PREFIX.length);
	if (id.startsWith(COST_PREFIX) && isCostFilter(cost)) filters.cost = cost;
}

function openPicker() {
	if (props.disabled) return;
	// With nothing connected, the provider list is the first page. It shows what each
	// provider offers, so an empty page before it would add nothing.
	if (
		props.providers.length === 0 &&
		props.canCreateCredential &&
		!props.isLoading &&
		!props.providersLoading
	) {
		startCredential(undefined, 'list', true);
		return;
	}
	credentialFlow.value = null;
	// Each opening shows the whole list again. The filters stay as the user set them.
	filters.search = '';
	step.value = 'list';
	open.value = true;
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

function isCostFilter(id: string): id is ModelPickerCostFilter {
	return id in COST_LABELS;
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
	returnStep: 'list' | null;
	/** The provider list is the picker's first page, so it has no Back. */
	root?: boolean;
	/** The user chose the provider in the credential step, so Back returns to that choice. */
	chosenHere?: boolean;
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

/**
 * New matches start at the first one: the provider list goes back to its top, like the
 * model list. Without it, a search typed into a scrolled list would hide its top matches.
 */
const providerScroll = useTemplateRef('providerScroll');
watch(providerChoices, async () => await providerScroll.value?.scrollToTop());

/** One line under each provider's name: its newest models in the public catalog. */
const providerPreviewLines = computed(
	() =>
		new Map(
			providerChoices.value.map((provider) => [
				provider,
				providerPreviewLine(getProviderPreview(props.catalog, provider)),
			]),
		),
);

/** The search takes focus whenever the provider choice shows, so typing filters at once. */
async function focusProviderSearch() {
	providerSearch.value = '';
	await nextTick();
	providerSearchInput.value?.focus();
}

function startCredential(
	provider: AgentModelProvider | undefined,
	returnStep: 'list' | null,
	root = false,
) {
	credentialFlow.value = { provider, returnStep, root };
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
		// A new object, so a credential wait that ends later sees that the flow changed.
		credentialFlow.value = { ...credentialFlow.value, provider, chosenHere: true };
	}
}

const canGoBack = computed(() => {
	const flow = credentialFlow.value;
	if (step.value !== 'credential' || !flow) return false;
	if (flow.root && !flow.provider) return false;
	return Boolean(flow.returnStep);
});

function goBack() {
	const flow = credentialFlow.value;
	if (step.value !== 'credential' || !flow) return;
	// A provider that the user chose in this step goes back to the choice.
	if (flow.provider && flow.chosenHere) {
		credentialFlow.value = { ...flow, provider: undefined, chosenHere: false };
		void focusProviderSearch();
		return;
	}
	step.value = 'list';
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
		: // The list is for looking as well as connecting, so it is named for the choice.
			i18n.baseText(
				credentialFlow.value?.root
					? 'agents.modelPicker.empty.heading'
					: 'agents.modelPicker.credential.chooseProvider',
			);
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
	// The user closed or reopened the dialog during the wait. That choice stands.
	if (credentialFlow.value !== flow) return;
	credentialFlow.value = null;
	if (flow.returnStep) step.value = flow.returnStep;
	else open.value = false;
}

defineExpose({ open: openPicker });
</script>

<template>
	<div :class="$style.root">
		<div :class="$style.trigger" :data-disabled="props.disabled ? '' : undefined">
			<!-- The button covers the row, so a click anywhere on it opens the dialog. -->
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
					<ModelSelectorTriggerIcon :credential-type-name="triggerIconCredentialType" />
					<N8nText size="small" bold :class="$style.selectedName">
						{{
							selectedModel?.name ??
							props.selected?.name ??
							i18n.baseText('agents.modelSelector.defaultLabel')
						}}
					</N8nText>
				</template>
			</button>

			<N8nIcon icon="arrow-right" size="small" :class="$style.arrow" />
		</div>

		<!--
			The credential that runs the selected model: a field of its own under the model.
			With no model selected it stays on the page, greyed out, with a placeholder.
		-->
		<div :class="$style.credentialField" data-testid="agent-model-picker-credential-field">
			<div :class="[$style.fieldLabel, props.disabled && shared.disabled]">
				<N8nText step="sm" bold :class="shared.dataEntryLabel">
					{{ i18n.baseText('agents.modelPicker.credential.label') }}
					<N8nText step="sm" bold color="danger">*</N8nText>
				</N8nText>
				<N8nText step="sm" color="text-light">
					{{ i18n.baseText('agents.modelPicker.credential.description') }}
				</N8nText>
			</div>
			<!-- The row's text, in the menu's trigger and in the trigger that waits for a model. -->
			<DefineCredentialTrigger>
				<!-- The same placeholder as the model above, so the field does not ask for a credential it has. -->
				<N8nLoading2
					v-if="credentialLoading"
					variant="text"
					:class="$style.triggerLoading"
					data-testid="agent-model-picker-credential-loading"
				/>
				<template v-else>
					<N8nIcon
						v-if="modelWarning"
						icon="triangle-alert"
						size="small"
						:class="$style.warningIcon"
					/>
					<N8nText size="small" bold :class="$style.selectedName">{{ credentialText }}</N8nText>
				</template>
				<N8nIcon icon="chevron-down" size="small" :class="$style.arrow" />
			</DefineCredentialTrigger>
			<!--
				Without a model the trigger stays focusable, so the keyboard reaches its reason.
				A raw button: the trigger is a field row, a shape that no N8nButton variant has.
			-->
			<template v-if="credentialNeedsModel">
				<N8nTooltip
					:content="i18n.baseText('agents.modelPicker.credential.unavailable')"
					placement="top"
					as-child
				>
					<button
						type="button"
						:class="[$style.trigger, $style.credentialTrigger]"
						aria-disabled="true"
						data-disabled=""
						:aria-label="credentialAriaLabel"
						:aria-describedby="credentialReasonId"
						data-testid="agent-model-picker-credential"
					>
						<ReuseCredentialTrigger />
					</button>
				</N8nTooltip>
				<N8nVisuallyHidden :id="credentialReasonId">
					{{ i18n.baseText('agents.modelPicker.credential.unavailable') }}
				</N8nVisuallyHidden>
			</template>
			<N8nDropdownMenu
				v-else
				:items="credentialItems"
				:disabled="credentialDisabled"
				placement="bottom-start"
				:extra-popper-class="$style.credentialMenu"
				@select="selectCredential"
			>
				<template #trigger>
					<button
						type="button"
						:class="[
							$style.trigger,
							$style.credentialTrigger,
							props.credentialMissing && $style.credentialMissing,
						]"
						:disabled="credentialDisabled"
						:data-disabled="credentialDisabled ? '' : undefined"
						:aria-label="credentialAriaLabel"
						:aria-busy="credentialLoading"
						data-testid="agent-model-picker-credential"
					>
						<ReuseCredentialTrigger />
					</button>
				</template>
				<template #item-leading="{ item, ui }">
					<N8nIcon
						v-if="item.id === MODEL_WARNING_ID"
						icon="triangle-alert"
						size="large"
						:class="[ui.class, $style.warningIcon, $style.warningRowIcon]"
					/>
				</template>
				<template #item-label="{ item, ui }">
					<N8nText
						:class="[ui.class, item.id === MODEL_WARNING_ID && $style.warningText]"
						size="medium"
						:color="item.id === MODEL_WARNING_ID ? undefined : 'text-dark'"
					>
						{{ item.label }}
					</N8nText>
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
		</div>

		<!-- One size above the default: the provider column takes room from the model list. -->
		<AgentModalMultiStep
			:open="open"
			:step="step"
			size="3xlarge"
			:title="dialogTitle"
			:show-back="canGoBack"
			:show-footer="step === 'credential' && Boolean(credentialProvider)"
			:busy="credentialForm?.isSaving ?? false"
			data-testid="agent-model-picker-modal"
			@update:open="open = $event"
			@back="goBack"
		>
			<template v-if="step === 'credential' && credentialProvider" #titlePrefix>
				<ModelSelectorTriggerIcon
					:credential-type-name="getProviderCredentialTypes(credentialProvider)[0]"
				/>
			</template>

			<div
				v-if="step === 'credential' && credentialFlow"
				:class="[$style.credentialStep, { [$style.connectStep]: credentialProvider }]"
			>
				<!-- What the provider offers, above its credential form. Below the long form it would be off screen. -->
				<ModelPickerProviderPreview
					v-if="credentialProvider"
					:key="credentialProvider"
					:provider="credentialProvider"
					:models="props.catalog"
					:maxima="catalogMaxima"
					:loading="props.isLoading"
				/>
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
					<!-- The list scrolls under the search, like the model list. -->
					<N8nScrollArea
						v-if="providerChoices.length > 0"
						ref="providerScroll"
						edge-fade="bottom"
						:class="$style.scroll"
					>
						<N8nListbox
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
								<!-- The provider's newest models in the public catalog. -->
								<ModelPickerProviderLine
									v-if="providerPreviewLines.get(provider)"
									:line="providerPreviewLines.get(provider)!"
								/>
								<template #trailing>
									<N8nIcon icon="chevron-right" size="small" color="text-light" />
								</template>
							</N8nListboxItem>
						</N8nListbox>
					</N8nScrollArea>
					<N8nEmptyState
						v-else
						:icon="{ type: 'icon', value: 'search' }"
						:heading="i18n.baseText('agents.modelPicker.credential.noProviders')"
						:description="i18n.baseText('agents.modelPicker.credential.noProvidersHint')"
						:class="$style.emptyState"
					/>
				</div>
			</div>

			<!--
				The model list shares the dialog's step frame with the hint below it. Hidden, not
				removed, on the credential step, so Back finds it as it was. The dialog's focus trap
				also remembers the Providers button while its menu is open. If the button left the
				page, the trap would pull focus out of the provider search.
			-->
			<div v-show="step !== 'credential'" :class="$style.modelSteps">
				<div v-if="props.providers.length > 0" :class="$style.toolbar">
					<N8nInput
						ref="searchInput"
						v-model="filters.search"
						:class="$style.search"
						:placeholder="searchPlaceholder"
						clearable
						data-agent-modal-autofocus
						data-testid="agent-model-picker-search"
					>
						<template #prefix><N8nIcon icon="search" /></template>
					</N8nInput>
					<!-- Features and cost in one menu, so the toolbar keeps to the search and one button. -->
					<!-- A fixed width: the chosen row's hidden "selected" text would otherwise resize the menu. -->
					<N8nDropdownMenu
						:items="filterItems"
						placement="bottom-end"
						width="11rem"
						:extra-popper-class="$style.filterMenu"
						@select="selectFilter"
					>
						<template #trigger>
							<!-- Large, so it is as tall as the search. -->
							<N8nButton
								variant="outline"
								size="large"
								icon="funnel"
								:icon-only="activeFilterCount === 0"
								:aria-label="filterLabel"
								data-testid="agent-model-picker-filters"
							>
								<template v-if="activeFilterCount > 0">{{ activeFilterCount }}</template>
							</N8nButton>
						</template>
						<!-- The menu item owns the checked state. The box and the dot only show it. -->
						<template #item-leading="{ item, ui }">
							<N8nCheckbox
								v-if="item.checkbox"
								:model-value="item.checked"
								:class="[ui.class, $style.passive]"
								tabindex="-1"
								aria-hidden="true"
							/>
							<N8nRadioGroup
								v-else
								:model-value="item.data?.selected ? item.id : ''"
								:class="[ui.class, $style.passive]"
								aria-hidden="true"
							>
								<N8nRadioGroupItem :value="item.id" tabindex="-1" />
							</N8nRadioGroup>
						</template>
						<!--
							The box and the dot show the state. A tick as well would widen the menu.
							An empty slot would bring the menu's own tick back, so the slot has an empty element.
						-->
						<template #item-trailing="{ item }">
							<N8nVisuallyHidden v-if="item.data?.selected">
								{{ i18n.baseText('agents.modelPicker.filter.selected') }}
							</N8nVisuallyHidden>
							<span v-else aria-hidden="true" />
						</template>
					</N8nDropdownMenu>
				</div>

				<div :class="$style.columns">
					<!-- The connected providers, always beside the list: a rail of icons, or a column with their names. -->
					<div
						v-if="props.providers.length > 0"
						:class="[$style.sidebar, { [$style.sidebarRail]: !providersExpanded }]"
					>
						<ModelPickerProviders
							v-model:provider="providerFilter"
							v-model:expanded="providersExpanded"
							:providers="props.providers"
							:gateway-balance="props.gatewayBalance"
							:can-create-credential="props.canCreateCredential"
							@select-credential="(provider, id) => emit('selectCredential', provider, id)"
							@create-credential="(provider) => startCredential(provider, 'list')"
						/>
					</div>

					<div :class="[$style.step, $style.listStep]">
						<N8nScrollArea v-if="allRows.length > 0" edge-fade="bottom" :class="$style.scroll">
							<ModelPickerList
								:rows="allRows"
								:label="i18n.baseText('agents.modelPicker.allModelsLabel')"
								:selected-key="selectedKey"
								:maxima="maxima"
								:page-size="100"
								:reset-key="listResetKey"
								:compact="providersExpanded"
								@select="selectModel"
							/>
						</N8nScrollArea>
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
						<N8nEmptyState
							v-else-if="props.models.length > 0"
							:icon="{ type: 'icon', value: 'funnel' }"
							:heading="i18n.baseText('agents.modelPicker.hidden.heading')"
							:description="i18n.baseText('agents.modelPicker.hidden.description')"
							:class="$style.emptyState"
							data-testid="agent-model-picker-all-hidden"
						/>
						<N8nEmptyState
							v-else-if="!props.isLoading"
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
							@click:button="startCredential(undefined, 'list', props.providers.length === 0)"
						/>
					</div>
				</div>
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
@use '@n8n/design-system/css/mixins/mixins' as scrollbar-mixins;
@use '@n8n/design-system/css/mixins/utils';

/* The credential form is a page, not a list. A shorter fade leaves the last field in view readable. */
$form-fade: var(--spacing--2xl);
$form-fade-clearance: var(--spacing--xl);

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
	text-align: start;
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

/* The credential is a field of its own under the model, labelled like the panel's fields. */
.credentialField {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
	margin-top: var(--spacing--xs);
}

.fieldLabel {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	user-select: none;
}

/* The same row as the model's, as a button that opens the menu. */
.credentialTrigger {
	color: inherit;
	font: inherit;
	text-align: start;
	cursor: pointer;

	&:focus-visible {
		@include focus.focus-ring;
	}

	&:disabled,
	&[aria-disabled='true'] {
		cursor: not-allowed;
	}
}

.credentialMissing {
	border-color: var(--border-color--danger);
	color: var(--text-color--danger);
}

.warningIcon {
	flex-shrink: 0;
	color: var(--text-color--warning);
}

/* The menu is as wide as the field, like a select. */
/* On the first line of a warning that wraps. */
.warningRowIcon.warningRowIcon {
	align-self: flex-start;
	margin-top: calc(var(--spacing--5xs) / 2);
}

/* The warning icon's colour. It wraps, where the menu's labels cut long text with an ellipsis. */
.warningText.warningText {
	color: var(--text-color--warning);
	white-space: normal;
}

.filterMenu.filterMenu {
	width: var(--n8n--dropdown-menu-width);
}

.credentialMenu {
	min-width: var(--reka-dropdown-menu-trigger-width);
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

/* The same height as the step frame of the dialog, so the list scrolls inside it and the hint stays below. */
.modelSteps {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	height: min(60dvh, calc(var(--height--5xl) * 5));
}

/* The provider column and the model list share the room under the toolbar. */
.columns {
	display: flex;
	flex: 1;
	gap: var(--spacing--xs);
	min-height: 0;
}

/*
 * A rail of icons, or wide enough for the provider names when the toggle opens it.
 * The width is the rows' own: the line and its gap sit outside it, so a rail row fits its icon.
 */
.sidebar {
	display: flex;
	flex: none;
	flex-direction: column;
	box-sizing: content-box;
	width: calc(var(--spacing--xl) * 5.25);
	min-height: 0;
	padding-right: var(--spacing--xs);
	border-right: var(--border);
}

.sidebarRail {
	width: calc(var(--spacing--xl) + var(--spacing--xs));
}

/* The model list takes the room beside the provider column. */
.listStep {
	flex: 1;
	min-width: 0;
	min-height: 0;
}

.credentialStep {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

/*
 * Connecting a provider keeps the dialog at the height of its other steps: the step frame,
 * less the footer that only this step has (its padding, its buttons and its line). A form
 * too long for it scrolls here, with the same fade as the lists. The space at the sides
 * keeps the focus ring of a field inside the frame.
 */
.connectStep {
	position: relative;
	box-sizing: border-box;
	height: calc(
		min(60dvh, calc(var(--height--5xl) * 5)) - var(--spacing--md) *
			2 - var(--height--md) - var(--border-width)
	);
	margin-inline: calc(-1 * var(--spacing--4xs));
	padding: 0 var(--spacing--4xs) $form-fade-clearance;
	overflow-y: auto;

	@include scrollbar-mixins.scroll-bar;
	@include scrollbar-mixins.scroll-mask(bottom, $form-fade);

	/* A scrolling column must not squeeze the form to fit. */
	> * {
		flex-shrink: 0;
	}
}

.providerChoice {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	/*
	 * The same height as the model steps, so the dialog does not shrink while the search
	 * filters, and the list scrolls under the search.
	 */
	height: min(60dvh, calc(var(--height--5xl) * 5));
}

/* An empty state fills the page, centred like the other empty pages. */
.emptyState {
	flex: 1;
	justify-content: center;
	padding: var(--spacing--xl) 0;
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

/*
 * A list that scrolls in the room it is given. While it goes on, it fades out at its bottom
 * edge over three rows, so the list is seen thinning out well before its edge.
 */
.scroll {
	--scroll-area--fade-size: calc(var(--spacing--xl) * 3);

	flex: 1;
	min-height: 0;

	/* The scrollbar starts below the list's sticky header, so its thumb does not cover the header. */
	> [data-orientation='vertical'] {
		margin-top: var(--height--md);
	}

	/* Its thumb looks like the provider column's scrollbar: as wide, as round, in the scrollbar colour. */
	&.scroll > [data-orientation='vertical'] {
		&,
		&:hover {
			width: var(--spacing--3xs);
			padding: 0;
			background: transparent;
		}

		> * {
			border-radius: var(--radius--2xs);
			background-color: var(--color--text--tint-2);

			&:hover,
			&:active {
				background-color: var(--color--text--tint-1);
			}
		}
	}
}

.passive {
	pointer-events: none;
}
</style>
