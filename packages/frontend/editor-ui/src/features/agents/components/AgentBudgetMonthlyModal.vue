<script setup lang="ts">
import type { AgentHitlConfiguration } from '@n8n/api-types';
import { N8nButton, N8nInputNumber, N8nSwitch, N8nText } from '@n8n/design-system';
import { N8nOption, N8nSelect } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { computed, ref, watch } from 'vue';

import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';

import type { AgentJsonConfig } from '../types';
import { monthlyBudgetSave, parseBudgetAmount, snapAlertPercent } from '../utils/budget-config';
import AgentModal from './modals/AgentModal.vue';
import BudgetAlertSlider from './BudgetAlertSlider.vue';

const props = withDefaults(
	defineProps<{
		open: boolean;
		config: AgentJsonConfig | null;
		projectId: string;
		/** Editing locked (read-only builder): keep the modal view-only so a save cannot be dropped by the locked autosave. */
		disabled?: boolean;
		/** The agent's human-review configurations. Workflow entries fill the workflow select. */
		approvalConfigurations?: AgentHitlConfiguration[];
	}>(),
	{
		disabled: false,
		approvalConfigurations: () => [],
	},
);

const emit = defineEmits<{
	'update:open': [value: boolean];
	save: [changes: Partial<AgentJsonConfig>];
}>();

type AlertDestination = 'email' | 'workflow';

const i18n = useI18n();
const settingsStore = useSettingsStore();
const workflowsListStore = useWorkflowsListStore();
const isCloud = computed(() => settingsStore.isCloudDeployment);

const amount = ref<number | undefined>();
const alertOn = ref(false);
const alertDestination = ref<AlertDestination>('email');
const alertPercent = ref(80);
const alertConfigurationId = ref('');
const reviewError = ref(false);
const reviewFieldRef = ref<HTMLElement | null>(null);
const reviewErrorId = 'agent-budget-alert-review-error';

const hasAmount = () => amount.value !== undefined;
const alertEnabled = computed(() => hasAmount() && alertOn.value);
const showDestination = computed(() => isCloud.value && alertEnabled.value);
// Self-hosted alerts always use a workflow. Cloud alerts use one only when the user picks Workflow.
const showWorkflowSelect = computed(
	() => alertEnabled.value && (!isCloud.value || alertDestination.value === 'workflow'),
);
/**
 * Workflow ids that still exist unarchived, or null until the check lands.
 */
const liveWorkflowIds = ref<Set<string> | null>(null);

const workflowOptions = computed(() => {
	// Several configurations can point at one workflow; the destination is the
	// workflow, so each one appears once. The saved configuration stays visible
	// under its name even when its workflow is gone; the select would otherwise
	// show the raw configuration id.
	const seen = new Set<string>();
	return props.approvalConfigurations
		.filter((configuration) => configuration.method === 'workflow')
		.sort(
			(a, b) =>
				Number(b.id === alertConfigurationId.value) - Number(a.id === alertConfigurationId.value),
		)
		.filter((configuration) => {
			if (seen.has(configuration.workflowId)) return false;
			seen.add(configuration.workflowId);
			if (configuration.id === alertConfigurationId.value) return true;
			return liveWorkflowIds.value === null || liveWorkflowIds.value.has(configuration.workflowId);
		});
});

/** Visible label of the workflow select; its accessible name must match it. */
const workflowSelectLabel = computed(() =>
	isCloud.value
		? i18n.baseText('agents.builder.budget.alert.option.workflow')
		: i18n.baseText('agents.builder.budget.alert.review.label'),
);

const alertPercentLabel = computed(() =>
	i18n.baseText('agents.builder.budget.alert.percent', {
		interpolate: { percent: alertPercent.value },
	}),
);

watch(
	() => props.open,
	(open) => {
		if (!open) return;
		const budget = props.config?.config?.guardrails?.budget;
		amount.value = parseBudgetAmount(budget?.monthlyBudgetUsd);
		const saved = budget?.alertThresholdPercent;
		const enabled = saved !== undefined && amount.value !== undefined;
		alertOn.value = enabled;
		alertDestination.value = budget?.alertConfigurationId ? 'workflow' : 'email';
		alertPercent.value = saved === undefined ? 80 : snapAlertPercent(saved);
		alertConfigurationId.value = budget?.alertConfigurationId ?? '';
		reviewError.value = false;
		void resolveLiveWorkflows();
	},
	{ immediate: true },
);

/** Check which alert workflows still exist unarchived; keep the saved options when the check fails. */
async function resolveLiveWorkflows() {
	const ids = [
		...new Set(
			props.approvalConfigurations
				.filter((configuration) => configuration.method === 'workflow')
				.map((configuration) => configuration.workflowId),
		),
	];
	if (ids.length === 0) {
		liveWorkflowIds.value = new Set();
		return;
	}
	try {
		const rows = await workflowsListStore.searchWorkflows({
			projectId: props.projectId,
			ids,
			isArchived: false,
			select: ['id'],
		});
		liveWorkflowIds.value = new Set(rows.map((row) => row.id));
	} catch {
		liveWorkflowIds.value = null;
	}
}

function onAmount(value: number | null | undefined) {
	amount.value = parseBudgetAmount(value);
	if (!hasAmount()) {
		alertOn.value = false;
		reviewError.value = false;
	}
}

function onAlertToggle(value: boolean) {
	if (!hasAmount()) return;
	alertOn.value = value;
	reviewError.value = false;
	if (value) alertPercent.value = snapAlertPercent(alertPercent.value);
}

function onAlertDestination(value: AlertDestination) {
	if (!hasAmount()) return;
	alertDestination.value = value;
	reviewError.value = false;
}

function onWorkflow(value: string) {
	if (props.disabled) return;
	alertConfigurationId.value = value;
	reviewError.value = false;
}

function save() {
	if (showWorkflowSelect.value && !alertConfigurationId.value) {
		reviewError.value = true;
		const workflow = reviewFieldRef.value?.querySelector<HTMLElement>(
			'[data-testid="agent-budget-alert-workflow"]',
		);
		(workflow?.querySelector<HTMLElement>('input, select, button') ?? workflow)?.focus();
		return;
	}
	const configurationId = showWorkflowSelect.value ? alertConfigurationId.value : '';
	emit(
		'save',
		monthlyBudgetSave(props.config, amount.value, {
			enabled: alertEnabled.value,
			percent: alertPercent.value,
			...(configurationId ? { configurationId } : {}),
		}),
	);
	emit('update:open', false);
}
</script>

<template>
	<AgentModal
		:open="open"
		size="medium"
		:title="i18n.baseText('agents.builder.budget.monthly.modalTitle')"
		data-testid="agent-budget-monthly-modal"
		@update:open="emit('update:open', $event)"
	>
		<div :class="$style.body">
			<label :class="$style.amountRow">
				<N8nInputNumber
					:model-value="amount"
					:min="0"
					:controls="false"
					:disabled="disabled"
					:class="$style.amountInput"
					data-testid="agent-budget-monthly-amount"
					@update:model-value="onAmount"
				>
					<template #prefix>{{ i18n.baseText('agents.builder.budget.currencyPrefix') }}</template>
				</N8nInputNumber>
				<N8nText size="small" :class="$style.suffix">{{
					i18n.baseText('agents.builder.budget.monthly.suffix')
				}}</N8nText>
			</label>
			<N8nText size="small" :class="$style.hint">
				{{ i18n.baseText('agents.builder.budget.monthly.stop') }}
			</N8nText>

			<div :class="$style.alert">
				<div :class="$style.alertCopy">
					<N8nText step="sm" bold>{{ i18n.baseText('agents.builder.budget.alert.label') }}</N8nText>
					<N8nText size="small" :class="$style.hint">
						{{ i18n.baseText('agents.builder.budget.alert.hint') }}
					</N8nText>
				</div>
				<N8nSwitch
					:model-value="alertOn"
					:disabled="disabled || !hasAmount()"
					size="small"
					:aria-label="i18n.baseText('agents.builder.budget.alert.label')"
					data-testid="agent-budget-alert-switch"
					@update:model-value="onAlertToggle"
				/>
			</div>
			<div v-if="alertEnabled" :class="$style.slider">
				<N8nText size="small">
					{{ alertPercentLabel }}
				</N8nText>
				<BudgetAlertSlider v-model="alertPercent" :disabled="disabled" :label="alertPercentLabel" />
			</div>
			<div
				v-if="showDestination || showWorkflowSelect"
				ref="reviewFieldRef"
				:class="$style.selectGroup"
				data-testid="agent-budget-alert-review"
			>
				<div v-if="showDestination" :class="$style.selectRow">
					<N8nText size="medium" bold>
						{{ i18n.baseText('agents.builder.budget.alert.review.label') }}
						<N8nText color="primary" bold size="small">*</N8nText>
					</N8nText>
					<N8nSelect
						:model-value="alertDestination"
						:disabled="disabled"
						size="small"
						:class="$style.select"
						:aria-label="i18n.baseText('agents.builder.budget.alert.review.label')"
						data-testid="agent-budget-alert-destination"
						@update:model-value="onAlertDestination"
					>
						<N8nOption
							value="email"
							:label="i18n.baseText('agents.builder.budget.alert.option.email')"
						/>
						<N8nOption
							value="workflow"
							:label="i18n.baseText('agents.builder.budget.alert.option.workflow')"
						/>
					</N8nSelect>
				</div>
				<div
					v-if="showDestination && showWorkflowSelect"
					:class="$style.divider"
					aria-hidden="true"
				/>
				<div v-if="showWorkflowSelect" :class="$style.selectRow">
					<N8nText size="medium" bold>
						{{ workflowSelectLabel }}
						<N8nText color="primary" bold size="small">*</N8nText>
					</N8nText>
					<N8nSelect
						:model-value="alertConfigurationId || undefined"
						:placeholder="i18n.baseText('agents.builder.budget.alert.review.choose')"
						:disabled="disabled"
						size="small"
						:class="$style.select"
						:aria-label="workflowSelectLabel"
						:aria-invalid="reviewError ? 'true' : undefined"
						:aria-describedby="reviewError ? reviewErrorId : undefined"
						data-testid="agent-budget-alert-workflow"
						@update:model-value="onWorkflow"
					>
						<N8nOption
							v-for="option in workflowOptions"
							:key="option.id"
							:value="option.id"
							:label="option.name"
						/>
					</N8nSelect>
				</div>
			</div>
			<N8nText
				v-if="reviewError"
				:id="reviewErrorId"
				size="small"
				color="danger"
				data-testid="agent-budget-alert-review-error"
			>
				{{ i18n.baseText('agents.builder.budget.alert.review.required') }}
			</N8nText>
		</div>
		<template #footerActions>
			<N8nButton :disabled="disabled" data-testid="agent-budget-monthly-save" @click="save">
				{{ i18n.baseText('generic.save') }}
			</N8nButton>
		</template>
	</AgentModal>
</template>

<style lang="scss" module>
.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	width: 100%;
	min-width: 0;
	max-width: 100%;
}

.amountRow {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
}

.amountInput {
	flex: 1;
	min-width: 0;
}

.suffix {
	flex-shrink: 0;
	white-space: nowrap;
}

.hint {
	color: var(--text-color--subtler);
}

.alert {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
}

.alertCopy {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.slider {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	width: 100%;
	min-width: 0;
	max-width: 100%;
}

.selectGroup {
	display: flex;
	flex-direction: column;
	border: var(--border);
	border-radius: var(--radius--md);
}

.selectRow {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
	padding: var(--spacing--sm);
}

.divider {
	height: var(--border-width);
	background-color: var(--border-color--subtle);
}

.select {
	flex: 0 1 50%;
	min-width: 0;
}
</style>
