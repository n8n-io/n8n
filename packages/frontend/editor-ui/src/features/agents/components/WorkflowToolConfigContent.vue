<script setup lang="ts">
/** Configure a workflow tool without changing its trigger. */
import { computed, inject, onBeforeUnmount, onMounted, ref, toRaw, watch } from 'vue';
import dateformat from 'dateformat';
import {
	N8nButton,
	N8nCombobox,
	N8nIcon,
	N8nIconButton,
	N8nInput,
	N8nSelect2,
	N8nSwitch,
	N8nText,
} from '@n8n/design-system';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n } from '@n8n/i18n';
import { useRoute, useRouter } from 'vue-router';

import {
	agentsEventBus,
	WORKFLOW_PUBLISH_HELP_ACCEPTED_KEY,
	type AgentWorkflowPublishHelpRequest,
} from '@/features/agents/agents.eventBus';
import { AGENT_BUILDER_VIEW, AGENT_PREVIEW_VIEW } from '@/features/agents/constants';
import { useInstanceAiReady } from '@/features/ai/instanceAi/composables/useInstanceAiAvailability';
import { mergeWorkflowsById, useAgentToolCatalog } from '../composables/useAgentToolCatalog';
import type { WorkflowToolRef } from '../types';
import { listWorkflowToolInputFields } from '../utils/workflowToolInputFields';
import WorkflowToolInputs from './WorkflowToolInputs.vue';
import AgentFormSettingRow from './AgentFormSettingRow.vue';
import { workflowToolTriggerLabel } from '../utils/workflowToolTriggers';

const props = defineProps<{
	initialRef: WorkflowToolRef;
	projectId?: string;
	submitCount?: number;
}>();

const emit = defineEmits<{
	'update:valid': [isValid: boolean];
	'update:node-name': [name: string];
}>();

const i18n = useI18n();
const triggerLabel = workflowToolTriggerLabel();

const route = useRoute();
const router = useRouter();
const instanceAiReady = useInstanceAiReady();
const {
	availableWorkflows,
	availableCrossProjectWorkflows,
	projectWorkflows,
	crossProjectWorkflows,
	loadWorkflows,
} = useAgentToolCatalog();
const isAskingAssistant = ref(false);
const onPublishHelpAccepted = inject(WORKFLOW_PUBLISH_HELP_ACCEPTED_KEY, undefined);
const isAgentUi = computed(
	() => route?.name === AGENT_BUILDER_VIEW || route?.name === AGENT_PREVIEW_VIEW,
);

const name = ref(props.initialRef.name ?? props.initialRef.workflow ?? '');
const description = ref(props.initialRef.description ?? '');
const showDescriptionError = computed(
	() => (props.submitCount ?? 0) > 0 && description.value.trim().length === 0,
);
const allOutputs = ref(props.initialRef.allOutputs ?? false);
const workflow = ref(props.initialRef.workflow ?? '');
const workflowId = ref<string | undefined>(props.initialRef.workflowId);
const inputs = ref<NonNullable<WorkflowToolRef['inputs']>>({
	...toRaw(props.initialRef.inputs ?? {}),
});
const isLoadingWorkflows = ref(true);
const workflowsLoaded = ref(false);
const inputsValid = ref(true);
const advancedExpanded = ref(false);
const mode = ref<'list' | 'id'>('list');
const enteredId = ref('');
const isIdUnresolvable = ref(false);

async function reloadWorkflows() {
	isLoadingWorkflows.value = true;
	workflowsLoaded.value = await loadWorkflows(props.projectId, true);
	isLoadingWorkflows.value = false;
}

onMounted(reloadWorkflows);
onBeforeUnmount(() => {
	isAskingAssistant.value = false;
});

watch(
	() => props.initialRef,
	(updated) => {
		name.value = updated.name ?? updated.workflow ?? '';
		description.value = updated.description ?? '';
		allOutputs.value = updated.allOutputs ?? false;
		workflow.value = updated.workflow ?? '';
		workflowId.value = updated.workflowId;
		inputs.value = { ...toRaw(updated.inputs ?? {}) };
		mode.value = 'list';
		enteredId.value = '';
		isIdUnresolvable.value = false;
	},
);

function matchesReference(candidate: { id: string; name: string }) {
	return workflowId.value !== undefined
		? candidate.id === workflowId.value
		: candidate.name === workflow.value;
}

const matchingProjectWorkflows = computed(() => {
	// Id refs match across projects; legacy name-only refs stay
	// project-scoped, because the backend resolves names in the agent's
	// project only. A same-named workflow in another project must not take
	// over the reference.
	const pool =
		workflowId.value !== undefined
			? mergeWorkflowsById(projectWorkflows.value, crossProjectWorkflows.value)
			: projectWorkflows.value;
	return pool.filter(matchesReference);
});
const matchingAvailableWorkflows = computed(() => {
	const pool =
		workflowId.value !== undefined
			? mergeWorkflowsById(availableWorkflows.value, availableCrossProjectWorkflows.value)
			: availableWorkflows.value;
	return pool.filter(matchesReference);
});

/** Ids that came from another project, so the option can name the owning project. */
const crossProjectIds = computed(
	() => new Set(availableCrossProjectWorkflows.value.map((workflow) => workflow.id)),
);

/** Resolve an exact id, or a unique legacy name. */
const targetWorkflow = computed(() => {
	if (workflowId.value !== undefined) return matchingProjectWorkflows.value[0];
	return matchingProjectWorkflows.value.length === 1
		? matchingProjectWorkflows.value[0]
		: undefined;
});

/** Target is gone from the project entirely — deleted, moved, or inaccessible. */
const isMissing = computed(
	() =>
		workflowsLoaded.value &&
		!isLoadingWorkflows.value &&
		workflow.value.length > 0 &&
		matchingProjectWorkflows.value.length === 0,
);

/** Target still exists but is archived or holds a node that can't run as a tool. */
const isUnusable = computed(
	() =>
		workflowsLoaded.value &&
		!isLoadingWorkflows.value &&
		!isMissing.value &&
		workflow.value.length > 0 &&
		matchingAvailableWorkflows.value.length === 0,
);

/** Only legacy name-based refs can be ambiguous. */
const isAmbiguous = computed(
	() => workflowId.value === undefined && matchingProjectWorkflows.value.length > 1,
);

/** Target works in preview, but the published agent cannot call it until it is published. */
const isUnpublished = computed(
	() =>
		workflowsLoaded.value &&
		!isLoadingWorkflows.value &&
		!isUnusable.value &&
		targetWorkflow.value?.activeVersionId === null,
);

const canAskAssistant = computed(
	() =>
		instanceAiReady.value &&
		isAgentUi.value &&
		typeof route.params?.projectId === 'string' &&
		typeof route.params?.agentId === 'string' &&
		Boolean(targetWorkflow.value?.id),
);

async function askAssistantToPublish() {
	if (isAskingAssistant.value) return;
	const target = targetWorkflow.value;
	const { projectId, agentId } = route.params;
	if (!target?.id || typeof projectId !== 'string' || typeof agentId !== 'string') return;
	isAskingAssistant.value = true;
	try {
		const request: AgentWorkflowPublishHelpRequest = {
			projectId,
			agentId,
			workflow: { id: target.id, name: target.name },
			onAccepted: () => {
				if (isAskingAssistant.value) onPublishHelpAccepted?.();
			},
		};
		agentsEventBus.emit('workflowPublishHelpRequested', request);
		await request.handle?.();
	} finally {
		isAskingAssistant.value = false;
	}
}

/**
 * Options are keyed by id so same-named workflows remain individually
 * selectable.
 */
const workflowOptions = computed(() =>
	[...mergeWorkflowsById(availableWorkflows.value, availableCrossProjectWorkflows.value)]
		.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
		.map((candidate) => ({
			id: candidate.id,
			name: candidate.name,
			// Rendered in a <bdi> so an RTL project name cannot reorder the meta.
			projectName:
				crossProjectIds.value.has(candidate.id) && candidate.homeProject?.name
					? candidate.homeProject.name
					: undefined,
			meta: [dateformat(candidate.updatedAt, 'd mmm yyyy, HH:MM'), candidate.description]
				.filter(Boolean)
				.join(' · '),
		})),
);

const targetWorkflowId = computed(() => targetWorkflow.value?.id ?? workflowId.value);

/** Falls back to the raw stored name so an unresolved target still displays. */
const selectedOptionId = computed(
	() => targetWorkflowId.value ?? workflowId.value ?? workflow.value,
);

const declaredInputFields = computed(() => listWorkflowToolInputFields(targetWorkflow.value));

const inputSchemaLoaded = computed(
	() =>
		workflowsLoaded.value &&
		!isLoadingWorkflows.value &&
		Array.isArray(targetWorkflow.value?.nodes),
);
const hasInputErrors = computed(
	() => inputSchemaLoaded.value && declaredInputFields.value.length > 0 && !inputsValid.value,
);

watch(
	[name, description, workflow, hasInputErrors],
	([nameValue, descriptionValue, workflowValue]) => {
		emit(
			'update:valid',
			nameValue.trim().length > 0 &&
				descriptionValue.trim().length > 0 &&
				workflowValue.trim().length > 0 &&
				!hasInputErrors.value,
		);
		emit('update:node-name', nameValue);
	},
	{ immediate: true },
);

watch(
	() =>
		props.initialRef.allOutputs === true || Object.keys(props.initialRef.inputs ?? {}).length > 0,
	(configured) => {
		if (configured) advancedExpanded.value = true;
	},
	{ immediate: true },
);

watch([() => props.submitCount, hasInputErrors], ([submitCount, hasErrors]) => {
	if (submitCount && hasErrors) advancedExpanded.value = true;
});

function handleChangeName(newName: string) {
	name.value = newName;
}

function applyTarget(next: { id: string; name: string }) {
	// Re-selecting the current option still emits, and blurring the prefilled id
	// field re-resolves it — neither is a change, and both would clear the
	// description the user just wrote.
	if (
		next.id === workflowId.value ||
		(workflowId.value === undefined && next.name === workflow.value)
	) {
		workflowId.value = next.id;
		return;
	}
	// Carry the tool name over only while it's still the old target's default,
	// so a name the user typed themselves survives a target change.
	if (name.value === workflow.value) name.value = next.name;
	workflowId.value = next.id;
	workflow.value = next.name;
	description.value = '';
	inputs.value = {};
}

const modeItems = computed(() => [
	{ value: 'list', label: i18n.baseText('resourceLocator.mode.list') },
	{ value: 'id', label: i18n.baseText('resourceLocator.mode.id') },
]);

const workflowItems = computed(() => {
	const items = workflowOptions.value.map((option) => ({
		value: option.id,
		label: option.name || option.id,
	}));
	if (isMissing.value || isUnusable.value || isAmbiguous.value) {
		const value = workflowId.value ?? workflow.value;
		if (value) items.unshift({ value, label: workflow.value || value });
	}
	return items;
});

function workflowOption(id: string | number) {
	return workflowOptions.value.find((option) => option.id === id);
}

function handleSelectWorkflow(optionId: string) {
	const selected = workflowOptions.value.find((option) => option.id === optionId);
	if (selected) applyTarget(selected);
}

function onWorkflowChange(value: string | string[] | undefined) {
	if (typeof value === 'string') handleSelectWorkflow(value);
}

function openTargetWorkflow() {
	if (!targetWorkflowId.value) return;
	const { href } = router.resolve({
		name: VIEWS.WORKFLOW,
		params: { workflowId: targetWorkflowId.value },
	});
	window.open(href, '_blank');
}

function handleModeSwitch(next: 'list' | 'id') {
	mode.value = next;
	isIdUnresolvable.value = false;
	enteredId.value = targetWorkflowId.value ?? '';
}

function onModeChange(value: string | number | undefined) {
	if (value === 'list' || value === 'id') handleModeSwitch(value);
}

/** Only IDs offered in list mode can be used as workflow tools here. */
function handleEnterWorkflowId(id: string) {
	const trimmed = id.trim();
	if (!trimmed) return;

	const known = mergeWorkflowsById(
		availableWorkflows.value,
		availableCrossProjectWorkflows.value,
	).find((candidate) => candidate.id === trimmed);
	isIdUnresolvable.value = !known;
	if (known) applyTarget(known);
}

function getWorkflow() {
	return targetWorkflow.value?.name ?? workflow.value;
}

function getWorkflowId() {
	return targetWorkflowId.value;
}

function getInputs(): WorkflowToolRef['inputs'] {
	const bindings = toRaw(inputs.value);
	if (Object.keys(bindings).length === 0) return undefined;
	if (!inputSchemaLoaded.value) return bindings;
	// Drop bindings for fields that no longer exist on the selected workflow.
	const allowed = new Set(declaredInputFields.value.map((field) => field.name));
	const pruned: NonNullable<WorkflowToolRef['inputs']> = {};
	for (const [key, binding] of Object.entries(bindings)) {
		if (allowed.has(key)) pruned[key] = binding;
	}
	return Object.keys(pruned).length > 0 ? pruned : undefined;
}

defineExpose({
	name,
	description,
	allOutputs,
	getWorkflow,
	getWorkflowId,
	getInputs,
	handleChangeName,
	/** Fixed for parity with the node content's `nodeTypeDescription` expose — the
	 *  workflow form has no node type to render in the header icon. */
	nodeTypeDescription: null,
});
</script>

<template>
	<div :class="$style.container">
		<div :class="$style.field">
			<label :class="$style.label" for="workflow-tool-target">
				{{ i18n.baseText('agents.toolConfig.workflow.target') }}
				<N8nText color="primary" size="small" bold>*</N8nText>
			</label>
			<div :class="$style.controlRow">
				<!-- The v2 controls set inheritAttrs: false and put class on an inner
				     element, so the flex sizes have to live on these wrappers. -->
				<div :class="$style.modeSelector">
					<N8nSelect2
						:model-value="mode"
						:items="modeItems"
						size="large"
						data-test-id="agent-workflow-tool-target-mode"
						@update:model-value="onModeChange"
					/>
				</div>

				<div v-if="mode === 'list'" :class="$style.controlInput">
					<N8nCombobox
						id="workflow-tool-target"
						:model-value="selectedOptionId"
						:items="workflowItems"
						:loading="isLoadingWorkflows"
						:placeholder="i18n.baseText('agents.toolConfig.workflow.target.placeholder')"
						data-test-id="agent-workflow-tool-target"
						@update:model-value="onWorkflowChange"
					>
						<template #item-label="{ item }">
							<div v-if="workflowOption(item.value)" :class="$style.option">
								<N8nText size="small" bold>{{ item.label }}</N8nText>
								<N8nText size="xsmall" color="text-light" :class="$style.optionMeta">
									<template v-if="workflowOption(item.value)?.projectName"
										><bdi>{{ workflowOption(item.value)?.projectName }}</bdi> · </template
									>{{ workflowOption(item.value)?.meta }}
								</N8nText>
							</div>
							<template v-else>{{ item.label }}</template>
						</template>
					</N8nCombobox>
				</div>
				<div v-else :class="$style.controlInput">
					<N8nInput
						id="workflow-tool-target"
						v-model="enteredId"
						:placeholder="i18n.baseText('resourceLocator.id.placeholder')"
						data-test-id="agent-workflow-tool-target-id"
						@blur="handleEnterWorkflowId(enteredId)"
						@keyup.enter="handleEnterWorkflowId(enteredId)"
					/>
				</div>

				<N8nIconButton
					v-if="targetWorkflowId"
					icon="external-link"
					variant="ghost"
					size="small"
					:class="$style.openTarget"
					:title="i18n.baseText('agents.toolConfig.workflow.target.open')"
					:aria-label="i18n.baseText('agents.toolConfig.workflow.target.open')"
					data-test-id="agent-workflow-tool-target-open"
					@click="openTargetWorkflow"
				/>
			</div>
			<N8nText
				v-if="isIdUnresolvable"
				size="xsmall"
				color="danger"
				data-test-id="agent-workflow-tool-target-id-unresolvable"
			>
				{{
					i18n.baseText('agents.toolConfig.workflow.target.idNotFound', {
						interpolate: { trigger: triggerLabel },
					})
				}}
			</N8nText>
			<N8nText
				v-else-if="isMissing"
				size="xsmall"
				color="danger"
				data-test-id="agent-workflow-tool-target-missing"
			>
				{{
					i18n.baseText('agents.toolConfig.workflow.target.unavailable', {
						interpolate: { name: workflow },
					})
				}}
			</N8nText>
			<N8nText
				v-else-if="isUnusable"
				size="xsmall"
				color="danger"
				data-test-id="agent-workflow-tool-target-unusable"
			>
				{{
					i18n.baseText('agents.builder.validation.issue.tool.workflow.incompatibleReference', {
						interpolate: { id: workflow },
					})
				}}
			</N8nText>
			<N8nText
				v-else-if="isAmbiguous"
				size="xsmall"
				color="warning"
				data-test-id="agent-workflow-tool-target-duplicate"
			>
				{{
					i18n.baseText('agents.toolConfig.workflow.target.duplicateName', {
						interpolate: { name: workflow },
					})
				}}
			</N8nText>
			<N8nText
				v-else-if="isUnpublished"
				size="small"
				color="warning"
				data-test-id="agent-workflow-tool-target-unpublished"
			>
				{{ i18n.baseText('agents.toolConfig.workflow.target.notPublished') }}
				<!-- Inline text action inside the warning line; N8nButton adds block padding and height. -->
				<button
					v-if="canAskAssistant"
					type="button"
					:class="$style.askAssistantLink"
					:disabled="isAskingAssistant"
					data-test-id="agent-workflow-tool-target-unpublished-fix-with-assistant"
					data-attr="agent-workflow-tool-target-unpublished-fix-with-assistant"
					@click="askAssistantToPublish"
				>
					{{ i18n.baseText('agents.builder.preview.fixWithAssistant') }}
				</button>
			</N8nText>
		</div>

		<div :class="$style.field">
			<label :class="$style.label" for="workflow-tool-description">
				{{ i18n.baseText('agents.toolConfig.workflow.description') }}
				<N8nText color="primary" size="small" bold>*</N8nText>
			</label>
			<N8nInput
				id="workflow-tool-description"
				v-model="description"
				:class="{ [$style.invalidDescription]: showDescriptionError }"
				type="textarea"
				:rows="4"
				aria-required="true"
				:aria-invalid="showDescriptionError"
				:placeholder="i18n.baseText('agents.toolConfig.workflow.description.placeholder')"
				data-test-id="agent-workflow-tool-description"
			/>
			<N8nText size="xsmall" color="text-light">
				{{ i18n.baseText('agents.toolConfig.workflow.description.hint') }}
			</N8nText>
		</div>

		<div :class="$style.advanced">
			<button
				type="button"
				:class="$style.advancedTrigger"
				:aria-expanded="advancedExpanded"
				aria-controls="workflow-tool-advanced"
				data-test-id="agent-workflow-tool-advanced"
				@click="advancedExpanded = !advancedExpanded"
			>
				<N8nText size="medium" bold>{{
					i18n.baseText('agents.toolConfig.workflow.advanced')
				}}</N8nText>
				<N8nIcon :icon="advancedExpanded ? 'chevron-up' : 'chevron-down'" size="medium" />
			</button>
			<div id="workflow-tool-advanced" v-show="advancedExpanded" :class="$style.advancedContent">
				<AgentFormSettingRow
					control-id="agent-workflow-tool-all-outputs"
					:title="i18n.baseText('agents.toolConfig.workflow.allOutputs')"
					:description="i18n.baseText('agents.toolConfig.workflow.allOutputs.hint')"
				>
					<N8nSwitch
						id="agent-workflow-tool-all-outputs"
						:model-value="allOutputs"
						:aria-label="i18n.baseText('agents.toolConfig.workflow.allOutputs')"
						data-test-id="agent-workflow-tool-all-outputs"
						@update:model-value="allOutputs = $event"
					/>
				</AgentFormSettingRow>

				<N8nText size="medium" bold>{{
					i18n.baseText('agents.toolConfig.workflow.inputs')
				}}</N8nText>
				<N8nText v-if="isLoadingWorkflows" size="small" color="text-light" role="status">
					{{ i18n.baseText('agents.toolConfig.workflow.inputs.loading') }}
				</N8nText>
				<template v-else-if="!workflowsLoaded">
					<N8nText size="small" color="danger" role="alert">
						{{ i18n.baseText('agents.toolConfig.workflow.inputs.loadError') }}
					</N8nText>
					<N8nButton
						variant="ghost"
						size="small"
						:label="i18n.baseText('generic.retry')"
						@click="reloadWorkflows"
					/>
				</template>
				<template v-else-if="inputSchemaLoaded">
					<N8nText v-if="!declaredInputFields.length" size="xsmall" color="text-light">
						{{ i18n.baseText('agents.toolConfig.workflow.inputs.empty') }}
					</N8nText>
					<WorkflowToolInputs
						v-else
						:key="targetWorkflowId"
						v-model="inputs"
						:fields="declaredInputFields"
						:tool-name="name"
						:submitted="(submitCount ?? 0) > 0"
						@update:valid="inputsValid = $event"
					/>
				</template>
			</div>
		</div>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/_focus.scss' as focus;
.container {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

.field {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.field .invalidDescription {
	--input--border-color: var(--color--danger);
	--input--border-color--hover: var(--color--danger);
	--input--border-color--focus: var(--color--danger);
}

.label {
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--medium);
	color: var(--color--text);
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

.openTarget {
	flex: 0 0 auto;
}

.askAssistantLink {
	display: inline;
	margin-inline-start: var(--spacing--4xs);
	padding: 0;
	border: none;
	border-radius: var(--radius--sm);
	background: transparent;
	font: inherit;
	font-weight: var(--font-weight--medium);
	color: inherit;
	text-decoration: underline;
	cursor: pointer;

	&:hover:not(:disabled) {
		color: var(--text-color);
	}

	&:disabled {
		cursor: not-allowed;
	}

	&:focus-visible {
		@include focus.focus-ring;
	}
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
	white-space: nowrap;
	text-overflow: ellipsis;
}

.advanced {
	display: flex;
	flex-direction: column;
	border: var(--border);
	border-radius: var(--radius--lg);
}

.advancedTrigger {
	display: flex;
	align-items: center;
	justify-content: space-between;
	padding: var(--spacing--sm) var(--spacing--md);
	border: none;
	border-radius: inherit;
	background: transparent;
	color: inherit;
	cursor: pointer;

	&:hover {
		background: var(--background--hover);
	}

	&[aria-expanded='true'] {
		border-end-start-radius: 0;
		border-end-end-radius: 0;
	}

	&:focus-visible {
		@include focus.focus-ring;
	}
}

.advancedContent {
	padding: var(--spacing--sm) var(--spacing--md);
	border-top: var(--border);
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}
</style>
