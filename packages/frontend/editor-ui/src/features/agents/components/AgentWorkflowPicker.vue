<script setup lang="ts">
/**
 * Workflow target picker with the list/id modes the workflow tool form uses:
 * list mode offers the project's callable workflows by name, id mode takes a
 * raw id. The saved value stays visible even when the loaded list no longer
 * holds it, so an edit keeps its target.
 */
import dateformat from 'dateformat';
import { N8nCombobox2, N8nIconButton, N8nInput, N8nSelect2, N8nText } from '@n8n/design-system';
import type { ComboboxItem } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { matchesAllTerms } from '@n8n/utils/search/matches-all-terms';
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';

import {
	AGENT_DECISION_TRIGGER_NODE_TYPE,
	getGuardrailCheckWorkflowIncompatibilityReason,
} from '@n8n/api-types';

import { VIEWS } from '@n8n/frontend-constants/views';
import { useAgentToolCatalog } from '../composables/useAgentToolCatalog';
import { useCanCreateAgentWorkflow } from '../composables/useCanCreateAgentWorkflow';
import { useCreateAgentSampleWorkflow } from '../composables/useCreateAgentSampleWorkflow';

/** Sentinel value for the create action. It never becomes the selected workflow. */
const CREATE_WORKFLOW_VALUE = '__create_workflow__';

const props = withDefaults(
	defineProps<{
		/** The selected workflow id. Empty when no target is set. */
		modelValue: string;
		projectId?: string;
		disabled?: boolean;
		/** A guardrail check also accepts workflows starting with the decision trigger. */
		forGuardrailCheck?: boolean;
	}>(),
	{ projectId: undefined, disabled: false, forGuardrailCheck: false },
);

const emit = defineEmits<{
	'update:modelValue': [value: string];
	/** A new workflow was created from the dropdown and selected. */
	created: [workflowId: string];
}>();

const i18n = useI18n();
const router = useRouter();
const { availableWorkflows, projectWorkflows, loadWorkflows } = useAgentToolCatalog();
const canCreateWorkflow = useCanCreateAgentWorkflow(() => props.projectId);
const { isCreating, createAndOpenWorkflow } = useCreateAgentSampleWorkflow();

const listOpen = ref(false);
const searchTerm = ref('');
/** Remounts the combobox so a create action drops the typed search. */
const listFieldKey = ref(0);
const isLoading = ref(true);
const mode = ref<'list' | 'id'>('list');
const enteredId = ref('');
const isIdUnresolvable = ref(false);

onMounted(async () => {
	await loadWorkflows(props.projectId);
	isLoading.value = false;
});

/** The workflows this picker offers: tool-callable, plus decision-trigger ones for a check. */
const sourceWorkflows = computed(() => {
	if (!props.forGuardrailCheck) return availableWorkflows.value;
	const seen = new Set(availableWorkflows.value.map((workflow) => workflow.id));
	// The decision-trigger extras must pass the same compatibility check the
	// backend validation applies, so the picker cannot offer a check workflow
	// that saving or publishing would reject.
	const decisionWorkflows = projectWorkflows.value.filter(
		(workflow) =>
			!workflow.isArchived &&
			!seen.has(workflow.id) &&
			(workflow.nodes ?? []).some(
				(node) => node.type === AGENT_DECISION_TRIGGER_NODE_TYPE && !node.disabled,
			) &&
			getGuardrailCheckWorkflowIncompatibilityReason(workflow) === null,
	);
	return [...availableWorkflows.value, ...decisionWorkflows];
});

/** Options are keyed by id so same-named workflows remain individually selectable. */
const workflowOptions = computed(() =>
	[...sourceWorkflows.value]
		.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
		.map((workflow) => ({
			id: workflow.id,
			name: workflow.name,
			meta: [dateformat(workflow.updatedAt, 'd mmm yyyy, HH:MM'), workflow.description]
				.filter(Boolean)
				.join(' · '),
		})),
);

/** A saved target outside the loaded list still displays, so an edit keeps its value. */
const isKnown = computed(() =>
	workflowOptions.value.some((option) => option.id === props.modelValue),
);

const modeItems = computed(() => [
	{ value: 'list', label: i18n.baseText('resourceLocator.mode.list') },
	{ value: 'id', label: i18n.baseText('resourceLocator.mode.id') },
]);

function workflowMeta(id: string | number) {
	return workflowOptions.value.find((option) => option.id === id)?.meta;
}

function handleModeSwitch(next: 'list' | 'id') {
	mode.value = next;
	isIdUnresolvable.value = false;
	enteredId.value = props.modelValue;
}

function onModeChange(value: string | number | undefined) {
	if (value === 'list' || value === 'id') handleModeSwitch(value);
}

function onSearchTerm(term: string) {
	searchTerm.value = term;
}

// A closed field shows the selected name. That name is not a search.
const listQuery = computed(() => {
	if (!listOpen.value) return '';
	const term = searchTerm.value.trim();
	if (!term) return '';
	const selected = workflowOptions.value.find((option) => option.id === props.modelValue);
	const selectedLabel = selected?.name || selected?.id || props.modelValue;
	if (term === selectedLabel) return '';
	return term;
});

const workflowItems = computed<ComboboxItem[]>(() => {
	// The combobox filter matches every item label, so Create workflow disappears.
	// Filter the workflow names here and always keep the action.
	const items: ComboboxItem[] = [];
	const includeWorkflow = (value: string, label: string) => {
		if (!matchesAllTerms(listQuery.value, [label])) return;
		items.push({ value, label });
	};
	if (props.modelValue && !isKnown.value) {
		includeWorkflow(props.modelValue, props.modelValue);
	}
	for (const option of workflowOptions.value) {
		includeWorkflow(option.id, option.name || option.id);
	}
	if (canCreateWorkflow.value) {
		if (items.length > 0) items.push({ type: 'separator' });
		items.push({
			value: CREATE_WORKFLOW_VALUE,
			label: i18n.baseText('generic.create.workflow'),
			icon: { type: 'icon', value: isCreating.value ? 'loader-circle' : 'plus' },
			disabled: isCreating.value || props.disabled,
			onSelect: (event) => {
				event.preventDefault();
				void handleCreateWorkflow();
			},
		});
	}
	return items;
});

function handleSelectWorkflow(optionId: string) {
	const selected = workflowOptions.value.find((option) => option.id === optionId);
	if (selected) emit('update:modelValue', selected.id);
}

function onWorkflowChange(value: string | string[] | undefined) {
	if (typeof value !== 'string' || value === CREATE_WORKFLOW_VALUE) return;
	handleSelectWorkflow(value);
}

/** Only workflows this picker offers are valid targets, the same rule as the tool form. */
function handleEnterWorkflowId(id: string) {
	const trimmed = id.trim();
	if (!trimmed) return;
	const known = sourceWorkflows.value.find((workflow) => workflow.id === trimmed);
	isIdUnresolvable.value = !known;
	if (known) emit('update:modelValue', known.id);
}

/** Same flow as creating a workflow tool: sample sub-workflow, then open it in a new tab. */
async function handleCreateWorkflow() {
	const projectId = props.projectId;
	if (!projectId || !canCreateWorkflow.value || isCreating.value || props.disabled) return;

	listOpen.value = false;
	// Setting `open` skips the combobox close step, so the typed search stays in the input.
	// Remount the field. It drops that text and shows the name of the workflow this creates.
	// Do not wait for the remount. The new tab has to open during this click.
	searchTerm.value = '';
	listFieldKey.value += 1;

	const workflow = await createAndOpenWorkflow(projectId, (created) =>
		emit('update:modelValue', created.id),
	);
	if (!workflow) return;

	emit('created', workflow.id);
	// Reload so the new workflow shows its name instead of its id.
	await loadWorkflows(projectId);
}

function openWorkflow() {
	if (!props.modelValue) return;
	const { href } = router.resolve({
		name: VIEWS.WORKFLOW,
		params: { workflowId: props.modelValue },
	});
	window.open(href, '_blank');
}
</script>

<template>
	<div :class="$style.container">
		<div :class="$style.controlRow">
			<N8nSelect2
				:model-value="mode"
				:items="modeItems"
				:class="$style.modeSelector"
				:disabled="disabled"
				size="large"
				data-testid="agent-workflow-picker-mode"
				@update:model-value="onModeChange"
			/>

			<N8nCombobox2
				v-if="mode === 'list'"
				:key="listFieldKey"
				v-model:open="listOpen"
				:model-value="modelValue"
				:items="workflowItems"
				:class="$style.controlInput"
				:loading="isLoading"
				:disabled="disabled"
				:placeholder="i18n.baseText('agents.toolConfig.workflow.target.placeholder')"
				ignore-filter
				data-testid="agent-workflow-picker-target"
				@update:model-value="onWorkflowChange"
				@update:search-term="onSearchTerm"
			>
				<template #item-label="{ item }">
					<div v-if="workflowMeta(item.value)" :class="$style.option">
						<N8nText size="small" bold>{{ item.label }}</N8nText>
						<N8nText size="xsmall" color="text-light" :class="$style.optionMeta">
							{{ workflowMeta(item.value) }}
						</N8nText>
					</div>
					<!-- ComboboxItem drops fallthrough attributes. The create label carries the analytics id. -->
					<span
						v-else-if="item.value === CREATE_WORKFLOW_VALUE"
						data-attr="agent-workflow-picker-create"
						data-testid="agent-workflow-picker-create"
						>{{ item.label }}</span
					>
					<template v-else>{{ item.label }}</template>
				</template>
			</N8nCombobox2>
			<N8nInput
				v-else
				:model-value="enteredId"
				:class="$style.controlInput"
				:disabled="disabled"
				:placeholder="i18n.baseText('resourceLocator.id.placeholder')"
				data-testid="agent-workflow-picker-target-id"
				@update:model-value="enteredId = $event"
				@blur="handleEnterWorkflowId(enteredId)"
				@keyup.enter="handleEnterWorkflowId(enteredId)"
			/>

			<N8nIconButton
				v-if="modelValue"
				icon="external-link"
				variant="ghost"
				size="small"
				:disabled="disabled"
				:title="i18n.baseText('agents.toolConfig.workflow.target.open')"
				:aria-label="i18n.baseText('agents.toolConfig.workflow.target.open')"
				data-testid="agent-workflow-picker-open"
				@click="openWorkflow"
			/>
		</div>
		<N8nText
			v-if="isIdUnresolvable"
			size="xsmall"
			color="danger"
			data-testid="agent-workflow-picker-unresolvable"
		>
			{{ i18n.baseText('agents.builder.guardrails.workflow.checkWorkflow.idNotFound') }}
		</N8nText>
	</div>
</template>

<style lang="scss" module>
.container {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.controlRow {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
}

.modeSelector {
	flex: 0 0 auto;
	width: 120px;
}

.controlInput {
	flex: 1;
	min-width: 0;
}

.option {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	min-width: 0;
	white-space: normal;
}

.optionMeta {
	display: block;
	overflow: hidden;
	text-overflow: ellipsis;
}
</style>
