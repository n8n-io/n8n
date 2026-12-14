<script setup lang="ts">
/**
 * Model picker for the agent builder: a trigger row that opens a dialog with
 * suggested models and the full, filterable model list. It lists the models of
 * the credentials that the agent can use. The host saves the selection.
 */
import {
	N8nBadge,
	N8nButton,
	N8nCheckbox,
	N8nDropdownMenu,
	N8nEmptyState,
	N8nIcon,
	N8nInput,
	N8nLoading2,
	N8nScrollArea,
	N8nText,
	type DropdownMenuItemProps,
} from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import sortBy from 'lodash/sortBy';
import { computed, nextTick, reactive, ref, useTemplateRef } from 'vue';

import AgentModalMultiStep from '@/features/agents/components/modals/AgentModalMultiStep.vue';
import ModelSelectorTriggerIcon from '@/features/agents/components/model-selector/ModelSelectorTriggerIcon.vue';
import { useNodeTypesLoad } from '@/app/composables/useNodeTypesLoad';
import { useCredentialTypesLoad } from '@/features/credentials/composables/useCredentialTypesLoad';
import {
	getProviderCredentialTypes,
	type AgentModelOption,
	type AgentModelSelection,
} from '@/features/agents/model-providers';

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
} from './modelPicker.utils';
import ModelPickerList from './ModelPickerList.vue';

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
		selected: AgentModelOption | null;
		/** Name of the credential that pays for the selected model. */
		credentialName?: string;
		/** `provider/model` that the backend resolver chooses as the default. */
		defaultModelKey?: string;
		isLoading?: boolean;
		disabled?: boolean;
	}>(),
	{ credentialName: undefined, defaultModelKey: undefined, isLoading: false, disabled: false },
);

const emit = defineEmits<{ change: [selection: AgentModelSelection] }>();

const i18n = useI18n();
const searchInput = useTemplateRef('searchInput');

const open = ref(false);
const step = ref<'select' | 'list'>('select');
const filters = reactive<ModelPickerFilters>({ search: '', features: [], cost: 'any' });

const selectedKey = computed(() =>
	props.selected ? `${props.selected.provider}/${props.selected.model}` : undefined,
);
const selectedModel = computed(() => props.models.find((model) => model.key === selectedKey.value));

const presetRows = computed(() =>
	getPresets(props.models, props.defaultModelKey).map(({ id, model }) => ({
		model,
		presetLabel: i18n.baseText(PRESET_LABELS[id]),
	})),
);

/** The selected model first when it is not a suggestion, so the active model is always in view. */
const suggestionRows = computed(() => {
	const model = selectedModel.value;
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
		filterModels(props.models, filters)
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
	context: Math.max(0, ...props.models.map((model) => model.contextTokens ?? 0)),
	input: Math.max(0, ...props.models.map((model) => model.cost?.input ?? 0)),
	output: Math.max(0, ...props.models.map((model) => model.cost?.output ?? 0)),
}));

const triggerIconCredentialType = computed(() =>
	props.selected ? getProviderCredentialTypes(props.selected.provider)[0] : null,
);

// The name comes from the catalog. The icon comes from the credential types, and for some
// providers from a node type. Each loads on its own, so the row shows a placeholder until all
// are in, and then shows the icon and the name together.
const credentialTypes = useCredentialTypesLoad();
const nodeTypes = useNodeTypesLoad();
const triggerLoading = computed(
	() =>
		Boolean(props.selected) &&
		(props.isLoading || credentialTypes.isLoading.value || nodeTypes.isLoading.value),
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

defineExpose({ open: openPicker });
</script>

<template>
	<div :class="$style.root">
		<!-- A whole-row button: it shows the model and its credential like a field, which N8nButton does not. -->
		<button
			type="button"
			:class="$style.trigger"
			:disabled="props.disabled"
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
			<N8nBadge
				v-if="!triggerLoading && props.selected && props.credentialName"
				:class="$style.credential"
				:aria-label="
					i18n.baseText('agents.modelPicker.connection', {
						interpolate: { name: props.credentialName },
					})
				"
				data-testid="agent-model-picker-credential"
			>
				{{ props.credentialName }}
			</N8nBadge>
			<N8nIcon icon="arrow-right" size="small" :class="$style.arrow" />
		</button>

		<AgentModalMultiStep
			:open="open"
			:step="step"
			:title="i18n.baseText('agents.builder.agent.model.label')"
			:show-back="step === 'list'"
			:show-footer="false"
			data-testid="agent-model-picker-modal"
			@update:open="open = $event"
			@back="step = 'select'"
		>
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
					v-else-if="!props.isLoading"
					:icon="{ type: 'icon', value: 'key-round' }"
					:heading="i18n.baseText('agents.modelPicker.empty.heading')"
					:description="i18n.baseText('agents.modelPicker.empty.description')"
					:class="$style.emptyState"
					data-testid="agent-model-picker-empty"
				/>
				<div v-if="props.models.length > 0" :class="$style.allModelsRow">
					<N8nButton
						variant="ghost"
						:class="$style.allModels"
						data-agent-modal-autofocus
						data-testid="agent-model-picker-show-all"
						@click="showAllModels"
					>
						{{
							i18n.baseText('agents.modelPicker.allModels', {
								adjustToNumber: props.models.length,
								interpolate: { count: String(props.models.length) },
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
						v-else
						:icon="{ type: 'icon', value: 'search' }"
						:heading="i18n.baseText('agents.modelPicker.noMatch.heading')"
						:description="i18n.baseText('agents.modelPicker.noMatch.description')"
						:button-text="i18n.baseText('agents.modelPicker.noMatch.clear')"
						button-variant="outline"
						:class="$style.emptyState"
						data-testid="agent-model-picker-no-match"
						@click:button="clearFilters"
					/>
				</N8nScrollArea>
			</div>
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
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	width: 100%;
	height: var(--height--xl);
	padding: 0 var(--spacing--xs);
	border: var(--border);
	border-radius: var(--radius--2xs);
	background-color: var(--background--surface);
	color: inherit;
	font: inherit;
	text-align: left;
	cursor: pointer;

	&:hover:not(:disabled) {
		background-color: var(--background--hover);
	}

	&:focus-visible {
		@include focus.focus-ring;
	}

	&:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
}

.triggerLoading {
	flex: 1;
	max-width: 50%;
}

.selectedName {
	min-width: 0;

	@include utils.utils-ellipsis;
}

.credential {
	flex-shrink: 0;
	max-width: 50%;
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
