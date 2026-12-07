<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useUIStore } from '@/app/stores/ui.store';
import type {
	AddDatasetRowDto,
	DatasetCandidateResponse,
	DatasetFieldSource,
	EvaluationConfigDto,
} from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import {
	N8nButton,
	N8nCombobox2,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nInputLabel,
	N8nSelect2,
	N8nSpinner,
	N8nText,
} from '@n8n/design-system';

import { ADD_EXECUTION_TO_DATASET_MODAL_KEY } from '@/app/constants';
import { useToast } from '@n8n/composables/useToast';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useEvaluationStore } from '../../evaluation.store';
import { stringifyValue } from '../../evaluation.utils';

defineOptions({ inheritAttrs: false });
const props = defineProps<{
	modalName: string;
	data: {
		workflowId: string;
		executionId: string;
		configs: EvaluationConfigDto[];
	};
}>();

const locale = useI18n();
const toast = useToast();
const telemetry = useTelemetry();
const evaluationStore = useEvaluationStore();
const uiStore = useUIStore();
const modalOpen = computed(
	() => uiStore.modalsById[ADD_EXECUTION_TO_DATASET_MODAL_KEY]?.open === true,
);

async function closeDialog() {
	uiStore.closeModal(ADD_EXECUTION_TO_DATASET_MODAL_KEY);
}

function onDialogOpenUpdate(open: boolean) {
	if (!open) void closeDialog();
}

const selectedConfigId = ref<string>(props.data.configs[0]?.id ?? '');
const candidate = ref<DatasetCandidateResponse | null>(null);
const loadingCandidate = ref(false);
const submitting = ref(false);

// Combobox items cannot use an empty value. This sentinel is the leave-empty choice.
// The submit payload stores null for that choice.
const LEAVE_EMPTY_VALUE = '__leave_empty__';

// Per-column selection. Value is LEAVE_EMPTY_VALUE or `${source}:${field}`.
const mapping = ref<Record<string, string>>({});

const hasMultipleConfigs = computed(() => props.data.configs.length > 1);
const selectedConfigName = computed(
	() => props.data.configs.find((c) => c.id === selectedConfigId.value)?.name ?? '',
);

type FieldOption = {
	value: string;
	field: string;
	source: DatasetFieldSource;
	sourceLabel: string;
	sample: unknown;
};

const fieldOptions = computed<FieldOption[]>(() => {
	if (!candidate.value) return [];
	const inputLabel = locale.baseText('evaluations.addToDataset.source.input');
	const outputLabel = locale.baseText('evaluations.addToDataset.source.output');
	return [
		...candidate.value.fields.inputs.map((f) => ({
			value: `input:${f.key}`,
			field: f.key,
			source: 'input' as const,
			sourceLabel: inputLabel,
			sample: f.sample,
		})),
		...candidate.value.fields.outputs.map((f) => ({
			value: `output:${f.key}`,
			field: f.key,
			source: 'output' as const,
			sourceLabel: outputLabel,
			sample: f.sample,
		})),
	];
});

const sampleByValue = computed<Record<string, unknown>>(() =>
	fieldOptions.value.reduce<Record<string, unknown>>((acc, option) => {
		acc[option.value] = option.sample;
		return acc;
	}, {}),
);

const configItems = computed(() =>
	props.data.configs.map((config) => ({ value: config.id, label: config.name })),
);

const fieldItems = computed(() => [
	{
		value: LEAVE_EMPTY_VALUE,
		label: locale.baseText('evaluations.addToDataset.leaveEmpty'),
	},
	...fieldOptions.value.map((option) => ({
		value: option.value,
		label: `${option.field} (${option.sourceLabel})`,
	})),
]);

function isMappedField(value: string | undefined): boolean {
	return Boolean(value) && value !== LEAVE_EMPTY_VALUE;
}

const hasColumns = computed(() => (candidate.value?.columns.length ?? 0) > 0);

const mappedColumnCount = computed(
	() => Object.values(mapping.value).filter((value) => isMappedField(value)).length,
);

const canSubmit = computed(
	() =>
		!loadingCandidate.value && !submitting.value && hasColumns.value && mappedColumnCount.value > 0,
);

function formatSample(value: unknown): string {
	if (value === null || value === undefined)
		return locale.baseText('evaluations.addToDataset.empty');
	return stringifyValue(value);
}

function initMappingFromSuggestion(response: DatasetCandidateResponse): void {
	mapping.value = response.columns.reduce<Record<string, string>>((acc, column) => {
		const suggestion = response.suggestedMapping[column.name];
		acc[column.name] = suggestion ? `${suggestion.source}:${suggestion.field}` : LEAVE_EMPTY_VALUE;
		return acc;
	}, {});
}

async function loadCandidate(configId: string): Promise<void> {
	if (!configId) return;
	loadingCandidate.value = true;
	candidate.value = null;
	try {
		const response = await evaluationStore.getDatasetCandidate({
			workflowId: props.data.workflowId,
			configId,
			executionId: props.data.executionId,
		});
		// Switching configs fires overlapping requests; ignore a response that no
		// longer matches the active selection so a stale config can't overwrite it.
		if (configId !== selectedConfigId.value) return;
		candidate.value = response;
		initMappingFromSuggestion(response);
	} catch (error) {
		if (configId !== selectedConfigId.value) return;
		toast.showError(error, locale.baseText('evaluations.addToDataset.error.candidate'));
	} finally {
		if (configId === selectedConfigId.value) loadingCandidate.value = false;
	}
}

function buildPayloadMapping(): AddDatasetRowDto['mapping'] {
	const result: AddDatasetRowDto['mapping'] = {};
	for (const column of candidate.value?.columns ?? []) {
		const selected = mapping.value[column.name];
		if (!isMappedField(selected)) {
			result[column.name] = null;
			continue;
		}
		// Source is always `input`/`output` (no colon); field may contain colons.
		const separatorIndex = selected.indexOf(':');
		const source = selected.slice(0, separatorIndex) as DatasetFieldSource;
		const field = selected.slice(separatorIndex + 1);
		result[column.name] = { source, field };
	}
	return result;
}

function onConfigChange(value: string | number | undefined) {
	if (typeof value === 'string') selectedConfigId.value = value;
}

function onFieldChange(columnName: string, value: string | string[] | undefined) {
	if (typeof value !== 'string') return;
	mapping.value[columnName] = value;
}

function isCurrentDialogSession(session: typeof props.data): boolean {
	const current = uiStore.modalsById[ADD_EXECUTION_TO_DATASET_MODAL_KEY];
	if (current?.open !== true) return false;
	// A later open replaces the store payload. Finish only the session that started this submit.
	if (current.data !== undefined && current.data !== session) return false;
	return true;
}

async function onSubmit(): Promise<void> {
	if (!canSubmit.value) return;
	const session = props.data;
	submitting.value = true;
	try {
		await evaluationStore.addExecutionToDataset({
			workflowId: session.workflowId,
			configId: selectedConfigId.value,
			payload: {
				executionId: session.executionId,
				mapping: buildPayloadMapping(),
			},
		});
		telemetry.track('User added execution to evaluation dataset', {
			workflow_id: session.workflowId,
			execution_id: session.executionId,
			config_id: selectedConfigId.value,
			columns_mapped: mappedColumnCount.value,
		});
		toast.showMessage({
			type: 'success',
			title: locale.baseText('evaluations.addToDataset.success.title'),
		});
		if (isCurrentDialogSession(session)) void closeDialog();
	} catch (error) {
		toast.showError(error, locale.baseText('evaluations.addToDataset.error.submit'));
	} finally {
		submitting.value = false;
	}
}

watch(selectedConfigId, async (configId) => await loadCandidate(configId));

onMounted(async () => {
	telemetry.track('User opened add execution to dataset modal', {
		workflow_id: props.data.workflowId,
		execution_id: props.data.executionId,
		config_count: props.data.configs.length,
	});
	await loadCandidate(selectedConfigId.value);
});
</script>

<template>
	<N8nDialog
		:open="modalOpen"
		size="xlarge"
		:header="locale.baseText('evaluations.addToDataset.title')"
		@update:open="onDialogOpenUpdate"
	>
		<N8nDialogBody>
			<div :class="$style.content" data-test-id="add-execution-to-dataset-modal">
				<div :class="$style.field">
					<N8nInputLabel
						:label="locale.baseText('evaluations.addToDataset.config.label')"
						:bold="false"
						size="small"
					/>
					<N8nSelect2
						v-if="hasMultipleConfigs"
						:model-value="selectedConfigId"
						:items="configItems"
						size="medium"
						data-test-id="add-execution-to-dataset-config-select"
						@update:model-value="onConfigChange"
					/>
					<N8nText v-else size="medium" color="text-dark">
						{{ selectedConfigName }}
					</N8nText>
				</div>

				<div v-if="loadingCandidate" :class="$style.loading" data-test-id="add-execution-loading">
					<N8nSpinner type="brand" size="xxlarge" />
				</div>

				<div v-else-if="!hasColumns" :class="$style.empty">
					<N8nText color="text-base">
						{{ locale.baseText('evaluations.addToDataset.noColumns') }}
					</N8nText>
				</div>

				<div v-else :class="$style.mapping" data-test-id="add-execution-to-dataset-mapping">
					<N8nInputLabel
						:label="locale.baseText('evaluations.addToDataset.mapping.title')"
						size="small"
					/>
					<div
						v-for="column in candidate?.columns ?? []"
						:key="column.name"
						:class="$style.row"
						:data-test-id="`add-execution-to-dataset-column-${column.name}`"
					>
						<div :class="$style.column">
							<N8nInputLabel :label="column.name" size="small" />
							<N8nText size="xsmall" color="text-light">{{ column.type }}</N8nText>
						</div>
						<div :class="$style.source">
							<N8nCombobox2
								:model-value="mapping[column.name]"
								:items="fieldItems"
								size="medium"
								:teleported="false"
								:placeholder="locale.baseText('evaluations.addToDataset.field.placeholder')"
								:data-test-id="`add-execution-to-dataset-select-${column.name}`"
								@update:model-value="onFieldChange(column.name, $event)"
							/>
							<N8nText
								v-if="isMappedField(mapping[column.name])"
								size="xsmall"
								color="text-light"
								:class="$style.sample"
							>
								{{ formatSample(sampleByValue[mapping[column.name]]) }}
							</N8nText>
						</div>
					</div>
				</div>
			</div>
		</N8nDialogBody>
		<N8nDialogFooter>
			<div :class="$style.footer">
				<N8nButton
					variant="outline"
					:label="locale.baseText('generic.cancel')"
					data-test-id="add-execution-to-dataset-cancel"
					@click="closeDialog"
				/>
				<N8nButton
					:label="locale.baseText('evaluations.addToDataset.submit')"
					:loading="submitting"
					:disabled="!canSubmit"
					data-test-id="add-execution-to-dataset-submit"
					@click="onSubmit"
				/>
			</div>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style module lang="scss">
.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

.field {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
}

.loading,
.empty {
	display: flex;
	justify-content: center;
	padding: var(--spacing--lg) 0;
}

.mapping {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

.row {
	display: grid;
	// `minmax(0, …)` lets each track shrink below its content so a long sample
	// value ellipsizes instead of widening the modal.
	grid-template-columns: minmax(0, 1fr) minmax(0, 1.5fr);
	gap: var(--spacing--sm);
	align-items: start;
}

.column {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	padding-top: var(--spacing--5xs);
	word-break: break-word;
}

.source {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	// Allow the column to shrink so the ellipsized sample never grows the track.
	min-width: 0;
}

.sample {
	display: block;
	max-width: 100%;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.footer {
	display: flex;
	gap: var(--spacing--2xs);
	justify-content: flex-end;
}
</style>
