<script setup lang="ts">
/**
 * Model picker for the agent builder: a trigger row that opens a dialog with the
 * full, filterable model list. The suggested models come first, each with a label.
 * The providers stand in a column beside the list.
 */
import {
	N8nButton,
	N8nBadge,
	N8nCheckbox,
	N8nEmptyState,
	N8nIcon,
	N8nInput,
	N8nListbox,
	N8nListboxItem,
	N8nPopover,
	N8nRadioGroup,
	N8nRadioGroupItem,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import sortBy from 'lodash/sortBy';
import {
	computed,
	defineAsyncComponent,
	nextTick,
	reactive,
	ref,
	useTemplateRef,
	watch,
} from 'vue';

import type { ICredentialsResponse } from '@/features/credentials/credentials.types';

import {
	AGENT_MODEL_PROVIDER_DEFINITIONS,
	AGENT_MODEL_PROVIDERS,
	getProviderCredentialTypes,
	isAgentModelProvider,
	type AgentModelProvider,
} from '../../model-providers';
import shared from '../../styles/agent-panel.module.scss';
import AgentModalMultiStep from '../modals/AgentModalMultiStep.vue';
import ModelSelectorTriggerIcon from '../model-selector/ModelSelectorTriggerIcon.vue';
import { FAKE_MODEL_CATALOG } from './fakeModelCatalog';
import ModelPickerCredentialMenu from './ModelPickerCredentialMenu.vue';
import { MODEL_PICKER_SCENARIOS, useModelPickerScenario } from './modelPickerScenarios';
import {
	connectionsByProvider,
	connectionsForModel,
	defaultConnection,
	filterModels,
	getPresets,
	MODEL_PICKER_FEATURES,
	pickConnection,
	splitByProvider,
	type ModelPickerConnection,
	type ModelPickerCostFilter,
	type ModelPickerFeature,
	type ModelPickerFilters,
	type ModelPickerModel,
	type ModelPickerPresetId,
	type ModelPickerSelection,
} from './modelPicker.utils';
import ModelPickerList from './ModelPickerList.vue';
// Preview experiment. See modelPickerPreview.ts.
import { getProviderPreview, providerPreviewLine } from './modelPickerPreview';
import ModelPickerProviderLine from './ModelPickerProviderLine.vue';
import ModelPickerProviderPreview from './ModelPickerProviderPreview.vue';
import ModelPickerProviders from './ModelPickerProviders.vue';

/** Loaded on first use. It brings the credential editor, which the model list does not need. */
const ModelPickerCredentialForm = defineAsyncComponent(
	async () => await import('./ModelPickerCredentialForm.vue'),
);

const PRESET_LABELS: Record<ModelPickerPresetId, BaseTextKey> = {
	recommended: 'agents.modelPickerPrototype.preset.recommended',
	cheaper: 'agents.modelPickerPrototype.preset.cheaper',
	largestContext: 'agents.modelPickerPrototype.preset.largestContext',
};
const COST_LABELS: Record<ModelPickerCostFilter, BaseTextKey> = {
	any: 'agents.modelPickerPrototype.cost.any',
	free: 'agents.modelPickerPrototype.cost.free',
	upTo1: 'agents.modelPickerPrototype.cost.upTo1',
	upTo5: 'agents.modelPickerPrototype.cost.upTo5',
};

const props = withDefaults(
	defineProps<{
		/** Models to offer. The fake catalog is the default until the real catalog is connected. */
		models?: ModelPickerModel[];
		/** Gateway credits and credentials that can pay for model calls. The prototype scenario sets them when omitted. */
		connections?: ModelPickerConnection[];
		disabled?: boolean;
	}>(),
	{
		models: () => FAKE_MODEL_CATALOG,
		connections: undefined,
		disabled: false,
	},
);

/** The model and the connection that pays for it. Kept in the picker when the host does not bind it. */
const selection = defineModel<ModelPickerSelection | null>('selection', { default: null });

const i18n = useI18n();
const searchInput = useTemplateRef('searchInput');
const credentialForm = useTemplateRef('credentialForm');

const open = ref(false);
const step = ref<'list' | 'credential'>('list');

const { scenario, skipKeyCheck, previewModels } = useModelPickerScenario();
/** Every connection is of one provider: the Gateway credits count as a credential of each provider they pay for. */
const startConnections = computed(() =>
	splitByProvider(props.connections ?? MODEL_PICKER_SCENARIOS[scenario.value].connections),
);

/** Credentials created in the picker. The fake connections do not come from the server, so the picker keeps them. */
const createdConnections = ref<ModelPickerConnection[]>([]);
const allConnections = computed(() => [...startConnections.value, ...createdConnections.value]);

/** A provider uses one connection at a time. It starts on a credential of its own when it has one. */
function defaultActiveIds(list: ModelPickerConnection[]): string[] {
	return [...connectionsByProvider(list).values()].flatMap(
		(connections) => defaultConnection(connections)?.id ?? [],
	);
}
const activeConnectionIds = ref(defaultActiveIds(startConnections.value));
const filters = reactive<ModelPickerFilters>({ search: '', features: [], cost: 'any' });

/** The connection each provider uses. */
const activeConnections = computed(() =>
	allConnections.value.filter((connection) => activeConnectionIds.value.includes(connection.id)),
);

/** The provider chosen in the provider column. With none, the list shows the models of every connected provider. */
const providerFilter = ref<AgentModelProvider | null>(null);

/**
 * The provider column is a rail of icons until its toggle widens it, like the sidebar of
 * the app. It stays as the person left it while the page is open. The dialog keeps the
 * standard width either way: beside the rail the list has its full form, and beside the
 * widened column it makes room by showing its compact form, with narrower number columns.
 */
const sidebarOpen = ref(false);

/**
 * The search names the provider it searches, so a list narrowed to one provider says so
 * in words while the provider column is a rail of icons.
 */
const searchPlaceholder = computed(() =>
	providerFilter.value
		? i18n.baseText('agents.modelPickerPrototype.search.placeholderProvider', {
				interpolate: {
					provider: AGENT_MODEL_PROVIDER_DEFINITIONS[providerFilter.value].displayName,
				},
			})
		: i18n.baseText('agents.modelPickerPrototype.search.placeholder'),
);

/**
 * The connections behind the list: every provider's, or only the chosen provider's. A
 * model picked while one provider is chosen runs on that provider, even when another
 * provider serves it too.
 */
const listedConnections = computed(() => {
	const provider = providerFilter.value;
	return provider
		? activeConnections.value.filter((connection) => connection.providers.includes(provider))
		: activeConnections.value;
});
const availableModels = computed(() =>
	props.models.filter((model) => connectionsForModel(model, listedConnections.value).length > 0),
);

const presetRows = computed(() =>
	getPresets(availableModels.value).map(({ id, model }) => ({
		model,
		presetLabel: i18n.baseText(PRESET_LABELS[id]),
	})),
);

/**
 * The filtered list. The selected model leads it when it is not a suggestion, so the
 * active model is in view when the picker opens. Its tick says what it is, so it needs
 * no label. Then come the suggested models, in the order of the suggestions.
 */
const allRows = computed(() => {
	const presetIds = presetRows.value.map((row) => row.model.id);
	const selectedId = selection.value?.modelId;
	return sortBy(
		filterModels(availableModels.value, filters).map((model) => ({
			model,
			presetLabel: presetRows.value[presetIds.indexOf(model.id)]?.presetLabel,
		})),
		({ model }) => {
			if (presetIds.includes(model.id)) return presetIds.indexOf(model.id);
			return model.id === selectedId ? -1 : presetIds.length;
		},
	);
});

const maxima = computed(() => ({
	context: Math.max(0, ...props.models.map((model) => model.limits?.context ?? 0)),
	input: Math.max(0, ...props.models.map((model) => model.cost?.input ?? 0)),
	output: Math.max(0, ...props.models.map((model) => model.cost?.output ?? 0)),
}));

/** Preview experiment: what the catalogue says each provider offers. */
const providerPreviews = computed(
	() =>
		new Map(
			AGENT_MODEL_PROVIDERS.map((provider) => [
				provider,
				getProviderPreview(props.models, provider),
			]),
		),
);

const selectedModel = computed(() =>
	props.models.find((model) => model.id === selection.value?.modelId),
);
const selectedConnection = computed(() =>
	allConnections.value.find((connection) => connection.id === selection.value?.connectionId),
);
const triggerIconCredentialType = computed(() => {
	const lab = selectedModel.value?.lab;
	return lab && isAgentModelProvider(lab) ? getProviderCredentialTypes(lab)[0] : null;
});

/** Every provider, with the ones that serve the selected model first. */
const createProviders = computed(() => {
	const serving = selectedModel.value?.providers ?? [];
	return [...serving, ...AGENT_MODEL_PROVIDERS.filter((provider) => !serving.includes(provider))];
});

/** Every connection that can run the selected model, whether or not the picker lists its provider. */
const modelConnections = computed(() =>
	selectedModel.value ? connectionsForModel(selectedModel.value, allConnections.value) : [],
);
/**
 * The Credential field is always on the page. It is greyed out until a model is
 * selected, which takes a connected provider, so there is something to choose.
 */
const credentialDisabled = computed(() => props.disabled || !selectedConnection.value);

/**
 * The layer of the filter panel: the one the design system's menus use, over the dialog.
 * A popover is under a dialog by default, so inside this one it would open out of sight.
 */
const FILTERS_Z_INDEX = 2000;

/** The features and the costs to filter by, for the one filter button of the toolbar. */
const featureOptions = computed(() =>
	(Object.keys(MODEL_PICKER_FEATURES) as ModelPickerFeature[]).map((feature) => ({
		id: feature,
		label: i18n.baseText(MODEL_PICKER_FEATURES[feature].labelKey),
	})),
);

const costOptions = computed(() =>
	(Object.keys(COST_LABELS) as ModelPickerCostFilter[]).map((cost) => ({
		id: cost,
		label: i18n.baseText(COST_LABELS[cost]),
	})),
);

/** How many filters narrow the list. The filter button shows it, since its panel is closed most of the time. */
const activeFilterCount = computed(
	() => filters.features.length + (filters.cost === 'any' ? 0 : 1),
);

function setCost(cost: string) {
	if (cost in COST_LABELS) filters.cost = cost as ModelPickerCostFilter;
}

/** Clears the features and the cost. The search and the chosen provider stay. */
function resetFilters() {
	filters.features = [];
	filters.cost = 'any';
}

function openPicker() {
	if (props.disabled) return;
	// Preview experiment: with nothing connected, the provider list is the first page.
	// It shows what each provider offers, so the empty page before it has nothing to add.
	if (previewModels.value && allConnections.value.length === 0) {
		startCredential([], 'list', true);
		return;
	}
	credentialFlow.value = null;
	// Each opening shows the whole list again. The filters stay as the person set them.
	filters.search = '';
	step.value = 'list';
	open.value = true;
}

function selectModel(modelId: string) {
	const model = props.models.find((candidate) => candidate.id === modelId);
	const connection =
		model && pickConnection(model, listedConnections.value, selection.value?.connectionId);
	if (!connection) return;
	selection.value = { modelId, connectionId: connection.id };
	open.value = false;
}

function selectConnection(connectionId: string) {
	if (selection.value) selection.value = { ...selection.value, connectionId };
}

/** Starts from the Credential field: one provider's menu, or every provider with the model's first. */
function onCredentialFieldCreate(provider?: AgentModelProvider) {
	startCredential(provider ? [provider] : createProviders.value, null);
}

/** Shows the whole list again. */
function clearFilters() {
	filters.search = '';
	filters.features = [];
	filters.cost = 'any';
	searchInput.value?.focus();
}

function toggleFeature(id: string) {
	if (!(id in MODEL_PICKER_FEATURES)) return;
	const feature = id as ModelPickerFeature;
	filters.features = filters.features.includes(feature)
		? filters.features.filter((candidate) => candidate !== feature)
		: [...filters.features, feature];
}

/**
 * Creating a credential: the providers to choose from, the chosen one, and the
 * step to return to. No return step means the flow started outside the dialog,
 * so saving closes it.
 */
const credentialFlow = ref<{
	providers: AgentModelProvider[];
	provider?: AgentModelProvider;
	returnStep: 'list' | null;
	/** Preview experiment: the provider list is the picker's first page, so it has no Back. */
	root?: boolean;
} | null>(null);

const credentialProvider = computed(() => credentialFlow.value?.provider);

/**
 * Narrows the provider choice by the provider's name only. A model's name finds nothing
 * here: listing the providers that carry a model would promise it before a credential
 * has confirmed it.
 */
const providerSearch = ref('');
const providerSearchInput = useTemplateRef('providerSearchInput');
const providerChoices = computed(() => {
	const providers = credentialFlow.value?.providers ?? [];
	const query = providerSearch.value.trim().toLowerCase();
	if (!query) return providers;
	return providers.filter((provider) =>
		AGENT_MODEL_PROVIDER_DEFINITIONS[provider].displayName.toLowerCase().includes(query),
	);
});
/**
 * New matches start at the first one: the provider list goes back to its top, like the
 * model list. Without it, a search typed into a scrolled list would hide its top matches.
 */
const providerScroll = useTemplateRef<HTMLElement>('providerScroll');
watch(providerChoices, async () => {
	await nextTick();
	if (providerScroll.value) providerScroll.value.scrollTop = 0;
});

/** Preview experiment: one line under each provider's name. */
const providerPreviewLines = computed(
	() =>
		new Map(
			providerChoices.value.map((provider) => {
				const preview = providerPreviews.value.get(provider);
				return [provider, preview && providerPreviewLine(preview)] as const;
			}),
		),
);

/** The search takes focus whenever the provider choice appears, so typing filters at once. */
async function focusProviderSearch() {
	providerSearch.value = '';
	await nextTick();
	providerSearchInput.value?.focus();
}

/** Enter in the search picks the first match. */
function chooseFirstProvider() {
	const [first] = providerChoices.value;
	if (first) chooseCredentialProvider(first);
}

function startCredential(
	providers: readonly AgentModelProvider[],
	returnStep: 'list' | null,
	root = false,
) {
	const choices = providers.length > 0 ? [...providers] : [...AGENT_MODEL_PROVIDERS];
	credentialFlow.value = {
		providers: choices,
		provider: choices.length === 1 ? choices[0] : undefined,
		returnStep,
		root,
	};
	step.value = 'credential';
	open.value = true;
	if (!credentialFlow.value.provider) void focusProviderSearch();
}

/** Starts from the provider column: the menu of one provider, or its plus for any provider. */
function onProvidersCreate(provider?: AgentModelProvider) {
	if (step.value === 'credential') return;
	startCredential(provider ? [provider] : [], 'list');
}

function chooseCredentialProvider(provider: string | undefined) {
	const flow = credentialFlow.value;
	if (flow && provider && isAgentModelProvider(provider)) flow.provider = provider;
}

const canGoBack = computed(() => {
	const flow = credentialFlow.value;
	if (step.value !== 'credential' || !flow) return false;
	if (flow.root && !flow.provider) return false;
	return Boolean(flow.returnStep) || (Boolean(flow.provider) && flow.providers.length > 1);
});

function goBack() {
	const flow = credentialFlow.value;
	if (step.value !== 'credential' || !flow) return;
	if (flow.provider && flow.providers.length > 1) {
		flow.provider = undefined;
		void focusProviderSearch();
		return;
	}
	step.value = 'list';
	credentialFlow.value = null;
}

const credentialTitle = computed(() =>
	credentialProvider.value
		? i18n.baseText('agents.modelSelector.connectTo', {
				interpolate: {
					provider: AGENT_MODEL_PROVIDER_DEFINITIONS[credentialProvider.value].displayName,
				},
			})
		: // Preview experiment: the list is for looking as well as connecting, so it is named for the choice.
			i18n.baseText(
				credentialFlow.value?.root
					? 'agents.modelPickerPrototype.empty.heading'
					: previewModels.value
						? 'agents.modelPickerPrototype.credential.chooseProvider'
						: 'agents.modelSelector.configureCredentials',
			),
);

/** Adds the new credential, makes it the one its provider uses, and selects it when it serves the model. */
function onCredentialCreated(credential: ICredentialsResponse) {
	const flow = credentialFlow.value;
	const provider = flow?.provider;
	if (!flow || !provider) return;

	const connection: ModelPickerConnection = {
		id: credential.id,
		name: credential.name,
		kind: 'credential',
		providers: [provider],
	};
	createdConnections.value = [...createdConnections.value, connection];
	const sameProvider = allConnections.value
		.filter((other) => other.providers.includes(provider))
		.map((other) => other.id);
	activeConnectionIds.value = [
		...activeConnectionIds.value.filter((id) => !sameProvider.includes(id)),
		connection.id,
	];

	const model = selectedModel.value;
	const servesModel = model?.providers.includes(provider);
	const selectionOff = !activeConnectionIds.value.includes(selection.value?.connectionId ?? '');
	if (model && servesModel && (flow.returnStep === null || selectionOff)) {
		selection.value = { modelId: model.id, connectionId: connection.id };
	}

	credentialFlow.value = null;
	if (flow.returnStep) step.value = flow.returnStep;
	else open.value = false;
}

/** A new scenario starts the walkthrough again: nothing created, nothing selected. */
watch(startConnections, (list) => {
	open.value = false;
	step.value = 'list';
	credentialFlow.value = null;
	createdConnections.value = [];
	activeConnectionIds.value = defaultActiveIds(list);
	providerFilter.value = null;
	sidebarOpen.value = false;
	selection.value = null;
	selectRecommended();
});

/**
 * With providers connected, the agent starts on the recommended model, like the
 * product's default when a credential can run it. With none, it stays a draft.
 */
function selectRecommended() {
	if (selection.value) return;
	const recommended = getPresets(availableModels.value).find(({ id }) => id === 'recommended');
	const connection = recommended && pickConnection(recommended.model, activeConnections.value);
	if (recommended && connection) {
		selection.value = { modelId: recommended.model.id, connectionId: connection.id };
	}
}
selectRecommended();

defineExpose({ open: openPicker });
</script>

<template>
	<div :class="$style.root">
		<div :class="$style.trigger" :data-disabled="props.disabled ? '' : undefined">
			<button
				type="button"
				:class="$style.open"
				:disabled="props.disabled"
				data-testid="agent-model-picker-trigger"
				@click="openPicker"
			>
				<ModelSelectorTriggerIcon :credential-type-name="triggerIconCredentialType" />
				<N8nText size="small" bold :class="$style.selectedName">
					{{ selectedModel?.name ?? i18n.baseText('agents.modelSelector.defaultLabel') }}
				</N8nText>
			</button>

			<N8nIcon icon="arrow-right" size="small" :class="$style.arrow" />
		</div>

		<!--
			The credential that runs the selected model: a field of its own under the model.
			With nothing connected it stays on the page, greyed out, with a placeholder.
		-->
		<div :class="$style.credentialField">
			<div :class="[$style.fieldLabel, props.disabled && shared.disabled]">
				<N8nText step="sm" bold :class="shared.dataEntryLabel">
					{{ i18n.baseText('agents.modelPickerPrototype.credential.label') }}
					<N8nText step="sm" bold color="danger">*</N8nText>
				</N8nText>
				<N8nText step="sm" color="text-light">
					{{ i18n.baseText('agents.modelPickerPrototype.credential.description') }}
				</N8nText>
			</div>
			<!--
				The connections that can run the model, to choose the one that does. Greyed out,
				a tooltip says what to do first.
			-->
			<N8nTooltip
				:content="i18n.baseText('agents.modelPickerPrototype.credential.unavailable')"
				:disabled="props.disabled || !!selectedConnection"
				placement="top"
			>
				<ModelPickerCredentialMenu
					v-model="activeConnectionIds"
					:connections="modelConnections"
					:selected-id="selectedConnection?.id"
					:disabled="credentialDisabled"
					:menu-class="$style.credentialMenu"
					@choose="selectConnection"
					@create-credential="onCredentialFieldCreate"
				>
					<template #trigger>
						<button
							type="button"
							:class="[$style.trigger, $style.credentialTrigger]"
							:disabled="credentialDisabled"
							:data-disabled="credentialDisabled ? '' : undefined"
							:aria-label="
								selectedConnection
									? i18n.baseText('agents.modelPickerPrototype.connection', {
											interpolate: { name: selectedConnection.name },
										})
									: i18n.baseText('agents.modelPickerPrototype.credential.label')
							"
							data-testid="agent-model-picker-connection"
						>
							<N8nText size="small" bold :class="$style.selectedName">
								{{
									selectedConnection?.name ??
									i18n.baseText('agents.modelPickerPrototype.credential.placeholder')
								}}
							</N8nText>
							<N8nIcon icon="chevron-down" size="small" :class="$style.arrow" />
						</button>
					</template>
				</ModelPickerCredentialMenu>
			</N8nTooltip>
		</div>

		<AgentModalMultiStep
			:open="open"
			:step="step"
			:title="
				step === 'credential' ? credentialTitle : i18n.baseText('agents.builder.agent.model.label')
			"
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
				:class="[$style.credentialStep, { [$style.connectStep]: credentialFlow.provider }]"
			>
				<!--
					Preview experiment: what the provider offers, above its credential form.
					The form is long, so below it the preview would be off screen.
				-->
				<ModelPickerProviderPreview
					v-if="previewModels && credentialFlow.provider"
					:key="credentialFlow.provider"
					:provider="credentialFlow.provider"
					:models="props.models"
					:maxima="maxima"
				/>
				<ModelPickerCredentialForm
					v-if="credentialFlow.provider"
					ref="credentialForm"
					:key="credentialFlow.provider"
					:check-key="!skipKeyCheck"
					:provider="credentialFlow.provider"
					@created="onCredentialCreated"
				/>
				<div v-else :class="$style.providerChoice">
					<N8nInput
						ref="providerSearchInput"
						v-model="providerSearch"
						:placeholder="i18n.baseText('agents.modelPickerPrototype.credential.searchProviders')"
						clearable
						data-testid="agent-model-picker-provider-search"
						@keydown.enter.prevent="chooseFirstProvider"
					>
						<template #prefix><N8nIcon icon="search" /></template>
					</N8nInput>
					<!-- The list scrolls under the search, like the model list. -->
					<div v-if="providerChoices.length > 0" ref="providerScroll" :class="$style.scroll">
						<N8nListbox
							:label="i18n.baseText('agents.modelPickerPrototype.credential.chooseProvider')"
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
								<!-- Preview experiment: the provider's top models, or the labs it carries. -->
								<ModelPickerProviderLine
									v-if="previewModels && providerPreviewLines.get(provider)"
									:line="providerPreviewLines.get(provider)!"
								/>
								<template #trailing>
									<N8nIcon icon="chevron-right" size="small" color="text-light" />
								</template>
							</N8nListboxItem>
						</N8nListbox>
					</div>
					<N8nEmptyState
						v-else
						:icon="{ type: 'icon', value: 'search' }"
						:heading="i18n.baseText('agents.modelPickerPrototype.credential.noProviders')"
						:description="i18n.baseText('agents.modelPickerPrototype.credential.noProvidersHint')"
						:class="$style.emptyState"
					/>
				</div>
			</div>

			<!--
				The model list and the provider column share the dialog's step frame.
				Hidden, not removed, on the credential step, so Back finds them as they were.
				It also keeps the button of a provider's credential menu on the page: the
				dialog's focus trap remembers that button while its menu is open, and if the
				button left the page the trap would pull focus out of the credential step.
			-->
			<div v-show="step !== 'credential'" :class="$style.modelSteps">
				<!--
					One row for the search and the filters of the list. With nothing connected
					there is nothing to search or filter, so the row is left out.
				-->
				<div v-if="allConnections.length > 0" :class="$style.toolbar">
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
					<!--
						One button for the filters of the list, as in the lists of the product: a
						funnel that opens a panel, with the number of filters in use on it.
					-->
					<N8nPopover
						side="bottom"
						align="end"
						width="calc(var(--spacing--5xl) + var(--spacing--xl))"
						:z-index="FILTERS_Z_INDEX"
						show-arrow
					>
						<template #trigger>
							<N8nButton
								variant="outline"
								icon="funnel"
								size="medium"
								:icon-only="activeFilterCount === 0"
								:aria-label="i18n.baseText('forms.resourceFiltersDropdown.filters')"
								data-testid="agent-model-picker-filters"
							>
								<N8nBadge
									v-if="activeFilterCount > 0"
									variant="primary"
									:class="$style.filterCount"
									data-testid="agent-model-picker-filters-count"
								>
									{{ activeFilterCount }}
								</N8nBadge>
							</N8nButton>
						</template>

						<template #content>
							<div :class="$style.filterForm" data-testid="agent-model-picker-filters-form">
								<fieldset :class="$style.filterGroup">
									<legend>
										{{ i18n.baseText('agents.modelPickerPrototype.filter.features') }}
									</legend>
									<N8nCheckbox
										v-for="feature in featureOptions"
										:key="feature.id"
										:model-value="filters.features.includes(feature.id)"
										:label="feature.label"
										@update:model-value="toggleFeature(feature.id)"
									/>
								</fieldset>

								<fieldset :class="$style.filterGroup">
									<legend>{{ i18n.baseText('agents.modelPickerPrototype.filter.cost') }}</legend>
									<N8nRadioGroup
										:model-value="filters.cost"
										:aria-label="i18n.baseText('agents.modelPickerPrototype.filter.cost')"
										@update:model-value="setCost"
									>
										<N8nRadioGroupItem
											v-for="cost in costOptions"
											:key="cost.id"
											:value="cost.id"
											:label="cost.label"
										/>
									</N8nRadioGroup>
								</fieldset>

								<N8nButton
									v-if="activeFilterCount > 0"
									variant="ghost"
									size="large"
									:class="$style.filterReset"
									data-testid="agent-model-picker-filters-reset"
									@click="resetFilters"
								>
									{{ i18n.baseText('forms.resourceFiltersDropdown.reset') }}
								</N8nButton>
							</div>
						</template>
					</N8nPopover>
				</div>

				<div :class="$style.columns">
					<!--
						The connected providers, always beside the list: a rail of icons, or a
						column with their names. A click on one shows only its models. They scroll
						on their own when there are more than fit, over the way to connect another.
					-->
					<div
						v-if="allConnections.length > 0"
						:class="[$style.sidebar, { [$style.sidebarRail]: !sidebarOpen }]"
					>
						<ModelPickerProviders
							v-model="activeConnectionIds"
							v-model:expanded="sidebarOpen"
							v-model:provider="providerFilter"
							:connections="allConnections"
							@create-credential="onProvidersCreate"
						/>
					</div>

					<div
						:class="[
							$style.step,
							$style.listStep,
							{ [$style.listRuled]: allConnections.length > 0 && allRows.length > 0 },
						]"
					>
						<N8nEmptyState
							v-if="allConnections.length === 0"
							:icon="{ type: 'icon', value: 'key-round' }"
							:heading="i18n.baseText('agents.modelPickerPrototype.empty.heading')"
							:description="i18n.baseText('agents.modelPickerPrototype.empty.description')"
							:button-text="i18n.baseText('agents.modelSelector.configureCredentials')"
							button-icon="plus"
							:class="$style.emptyState"
							data-testid="agent-model-picker-empty"
							@click:button="startCredential([], 'list')"
						/>
						<div v-else :class="$style.scroll">
							<ModelPickerList
								v-if="allRows.length > 0"
								:rows="allRows"
								:label="i18n.baseText('agents.modelPickerPrototype.allModelsLabel')"
								:selected-model-id="selection?.modelId"
								:maxima="maxima"
								:page-size="100"
								:compact="sidebarOpen"
								@select="selectModel"
							/>
							<N8nEmptyState
								v-else-if="availableModels.length > 0"
								:icon="{ type: 'icon', value: 'search' }"
								:heading="i18n.baseText('agents.modelPickerPrototype.noMatch.heading')"
								:description="i18n.baseText('agents.modelPickerPrototype.noMatch.description')"
								:button-text="i18n.baseText('agents.modelPickerPrototype.noMatch.clear')"
								button-variant="outline"
								:class="$style.emptyState"
								data-testid="agent-model-picker-no-match"
								@click:button="clearFilters"
							/>
							<N8nEmptyState
								v-else
								:icon="{ type: 'icon', value: 'key-round' }"
								:heading="i18n.baseText('agents.modelPickerPrototype.noModels.heading')"
								:description="i18n.baseText('agents.modelPickerPrototype.noModels.description')"
								:class="$style.emptyState"
								data-testid="agent-model-picker-no-models"
							/>
						</div>
					</div>
				</div>
			</div>

			<template v-if="step === 'credential' && credentialProvider" #footerActions>
				<N8nButton
					variant="solid"
					:loading="credentialForm?.isSaving ?? false"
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

/*
 * Every list of the picker that scrolls fades out at its bottom edge, the design system's
 * hint that it goes on. The mixin takes the length of the fade: here it is three rows
 * long, far longer than its default, so the list is seen thinning out well before its
 * edge. The space under the last row keeps its text clear of the fade at the end of the
 * list.
 */
$list-fade: calc(var(--spacing--xl) * 3);
$list-fade-clearance: calc(var(--spacing--xl) * 2.5);

/* The credential form is a page, not a list. A shorter fade leaves the last field in view readable. */
$form-fade: var(--spacing--2xl);
$form-fade-clearance: var(--spacing--xl);

/*
 * The height of a step: most of the window, up to five tall rows, as the frame of the
 * Agents dialog has it, rounded up to a whole pixel. The dialog is centred by half of its
 * own height, so a height with a fraction of a pixel puts everything in it between two
 * pixels of the screen, and its lines are drawn soft. Rounded up, the step is never
 * shorter than the frame, so it is the step that sets the height of the dialog.
 */
$step-height: round(up, min(60dvh, calc(var(--height--5xl) * 5)), 1px);

.providerChoice {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	/*
	 * The same height as the model steps, so the dialog does not shrink while the search
	 * filters, and the list scrolls under the search.
	 */
	height: $step-height;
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
	height: calc(#{$step-height} - var(--spacing--md) * 2 - var(--height--md) - var(--border-width));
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

/* The dialog is a sibling of the trigger. The wrapper must not change the host layout. */
.root {
	display: contents;
}

.trigger {
	position: relative;
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
	height: var(--height--xl);
	padding: 0 var(--spacing--xs);
	border: var(--border);
	border-radius: var(--radius--2xs);
	background-color: var(--background--surface);

	&:hover:not([data-disabled]) {
		background-color: color-mix(in srgb, var(--background--surface) 90%, black 5%);
	}

	&:has(.open:focus-visible) {
		@include focus.focus-ring;
	}

	&[data-disabled] {
		opacity: 0.5;
	}
}

/* The button covers the row, so a click anywhere but the credential opens the dialog. */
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
	cursor: pointer;

	&::after {
		content: '';
		position: absolute;
		inset: 0;
	}

	&:focus-visible {
		outline: none;
	}

	&:disabled {
		cursor: not-allowed;
	}
}

.selectedName {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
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
	width: 100%;
	color: inherit;
	font: inherit;
	text-align: left;
	cursor: pointer;

	&:focus-visible {
		@include focus.focus-ring;
	}

	&:disabled {
		cursor: not-allowed;
	}
}

/* The menu is as wide as the field, like a select. */
.credentialMenu {
	min-width: var(--reka-dropdown-menu-trigger-width);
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

/* The same height as the step frame of the dialog, so the columns scroll inside it. */
.modelSteps {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	height: $step-height;
}

/*
 * The providers and the models, side by side under the search. Each column scrolls on its
 * own. They stand close: each row has its own inset, and the list needs the width.
 */
.columns {
	display: flex;
	flex: 1;
	gap: var(--spacing--xs);
	min-height: 0;
}

/* The model list takes the room beside the providers. */
.listStep {
	flex: 1;
	min-width: 0;
	min-height: 0;
}

/*
 * The line under the header of the model list, when the list is shown. The step draws it
 * over the list, and the header leaves its own out. The browser draws a list that scrolls
 * on a layer of its own, set on whole pixels, and the dialog can stand half a pixel off
 * them. A line drawn by the header would then be one sharp pixel beside the line under
 * the providers toggle, which would be two faint ones. Drawn here, the two lines are on
 * the same layer, at the same height, and always look the same.
 */
.listRuled {
	--model-picker--header-line: transparent;

	position: relative;

	&::after {
		content: '';
		position: absolute;
		z-index: 2;
		top: calc(var(--spacing--xl) - var(--border-width));
		right: 0;
		left: 0;
		border-top: var(--border-width) var(--border-style) var(--border-color--subtle);
		pointer-events: none;
	}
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

/* A list that scrolls in the room it is given, with the fade at its bottom edge. */
.scroll {
	flex: 1;
	min-height: 0;
	/* Positioned, so the hidden labels of the rows scroll with the list and add no height to the page. */
	position: relative;
	padding-bottom: $list-fade-clearance;
	overflow-y: auto;

	@include scrollbar-mixins.scroll-bar;
	@include scrollbar-mixins.scroll-mask(bottom, $list-fade);
}

/*
 * The provider column, as narrow as the name of a credential under its provider allows,
 * so the list beside it keeps its names, its features and its numbers in the standard
 * dialog. It gives its height to the providers, which scroll inside it over the row that
 * connects another one.
 */
.sidebar {
	position: relative;
	display: flex;
	flex: none;
	flex-direction: column;
	width: calc(var(--spacing--xl) * 5.25);
	min-height: 0;
}

/* The rail: an icon wide, with the inset of a row on each side. */
.sidebarRail {
	width: calc(var(--spacing--xl) + var(--spacing--xs));
}

/*
 * A faint line between the providers and the models, in the middle of the space between
 * them. The two lists have rows of different heights. The line makes them two panes, so
 * the eye does not read across from one row to the other.
 */
.sidebar::after {
	content: '';
	position: absolute;
	top: 0;
	right: calc(var(--spacing--xs) / -2);
	bottom: 0;
	border-right: var(--border-width) var(--border-style) var(--border-color--subtle);
}

/* A narrow window has no room beside the list, so the providers go above it, a few rows high. */
@media (max-width: 768px) {
	.columns {
		flex-direction: column;
		gap: var(--spacing--2xs);
	}

	.sidebar {
		width: auto;
		height: calc(var(--spacing--xl) * 7);
	}

	.sidebar::after {
		display: none;
	}
}

/* The number of filters in use, beside the funnel, as in the filter button of the product's lists. */
.filterCount > span {
	font-size: var(--font-size--3xs);
	font-weight: var(--font-weight--semibold);
}

/* The panel of the filters. Its scroll area clips its content, so the inset is inside it. */
.filterForm {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	padding: var(--spacing--sm);
}

/* A labelled group of choices, one under the other. */
.filterGroup {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	min-width: 0;
	margin: 0;
	padding: 0;
	border: none;

	legend {
		margin-bottom: var(--spacing--2xs);
		padding: 0;
		color: var(--color--text--shade-1);
		font-size: var(--font-size--2xs);
	}
}

.filterReset {
	align-self: flex-start;
	padding: 0;
}
</style>
