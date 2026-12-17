<script setup lang="ts">
import type { AgentApprovalRoute, AgentHitlConfiguration } from '@n8n/api-types';
import {
	N8nButton,
	N8nInputNumber,
	N8nSegmentControl,
	N8nSwitch,
	N8nText,
	type SegmentOption,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { computed, ref, watch } from 'vue';

import type { AgentJsonConfig } from '../types';
import { monthlyBudgetSave, parseBudgetAmount, snapAlertPercent } from '../utils/budget-config';
import AgentApprovalRouteSelect from './AgentApprovalRouteSelect.vue';
import type { AgentHitlContext } from './agent-hitl.types';
import AgentModal from './modals/AgentModal.vue';
import BudgetAlertSlider from './BudgetAlertSlider.vue';

const props = withDefaults(
	defineProps<{
		open: boolean;
		config: AgentJsonConfig | null;
		/** Editing locked (read-only builder): keep the modal view-only so a save cannot be dropped by the locked autosave. */
		disabled?: boolean;
		/** The agent's human-review configurations, for the alert destination picker. */
		approvalConfigurations?: AgentHitlConfiguration[];
		/** Write access to the agent's configurations, so an empty picker can add a reviewer. */
		approvalContext?: AgentHitlContext;
		/** The agent's project: the destination menu lists its workflows. */
		projectId?: string;
	}>(),
	{
		disabled: false,
		approvalConfigurations: () => [],
		approvalContext: undefined,
		projectId: undefined,
	},
);

const emit = defineEmits<{
	'update:open': [value: boolean];
	save: [changes: Partial<AgentJsonConfig>];
}>();

type AlertDestination = 'email' | 'workflow';

const i18n = useI18n();
const settingsStore = useSettingsStore();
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
// Self-hosted alerts always use a workflow review. Cloud alerts use one only
// when the user picks Workflow instead of Email.
const showReviewField = computed(
	() => alertEnabled.value && (!isCloud.value || alertDestination.value === 'workflow'),
);

// The budget stores one review. A later pick replaces the previous id.
const approvalRoute = computed<AgentApprovalRoute | undefined>(() =>
	alertConfigurationId.value
		? { type: 'configuration', configurationIds: [alertConfigurationId.value] }
		: undefined,
);

const destinationOptions = computed<Array<SegmentOption<AlertDestination>>>(() => [
	{ value: 'email', label: i18n.baseText('agents.builder.budget.alert.option.email') },
	{ value: 'workflow', label: i18n.baseText('agents.builder.budget.alert.option.workflow') },
]);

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
	},
	{ immediate: true },
);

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

function onApprovalRoute(route: AgentApprovalRoute | undefined) {
	if (props.disabled) return;
	const ids = route?.type === 'configuration' ? route.configurationIds : [];
	alertConfigurationId.value = ids.at(-1) ?? '';
	reviewError.value = false;
}

function save() {
	if (showReviewField.value && !alertConfigurationId.value) {
		reviewError.value = true;
		reviewFieldRef.value?.querySelector<HTMLElement>('input, select, button')?.focus();
		return;
	}
	const configurationId = showReviewField.value ? alertConfigurationId.value : '';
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
			<N8nSegmentControl
				v-if="showDestination"
				:model-value="alertDestination"
				:options="destinationOptions"
				:disabled="disabled"
				size="small"
				:class="$style.destination"
				:aria-label="i18n.baseText('agents.builder.budget.alert.label')"
				data-testid="agent-budget-alert-destination"
				@update:model-value="onAlertDestination"
			/>
			<div v-if="alertEnabled" :class="$style.slider">
				<N8nText size="small">
					{{ alertPercentLabel }}
				</N8nText>
				<BudgetAlertSlider v-model="alertPercent" :disabled="disabled" :label="alertPercentLabel" />
				<div
					v-if="showReviewField"
					ref="reviewFieldRef"
					:class="$style.reviewField"
					data-testid="agent-budget-alert-review"
					:aria-invalid="reviewError ? 'true' : undefined"
					:aria-describedby="reviewError ? reviewErrorId : undefined"
				>
					<AgentApprovalRouteSelect
						v-if="approvalContext && projectId"
						:model-value="approvalRoute"
						:context="approvalContext"
						:project-id="projectId"
						:disabled="disabled"
						:label="i18n.baseText('agents.builder.budget.alert.review.label')"
						:add-label="i18n.baseText('agents.builder.budget.alert.review.choose')"
						:subtitle="i18n.baseText('agents.builder.budget.alert.review.subtitle')"
						@update:model-value="onApprovalRoute"
					/>
					<N8nText v-else size="small" :class="$style.hint">
						{{ i18n.baseText('agents.builder.budget.alert.review.none') }}
					</N8nText>
					<N8nText
						v-if="reviewError"
						:id="reviewErrorId"
						size="small"
						color="danger"
						role="alert"
						data-testid="agent-budget-alert-review-error"
					>
						{{ i18n.baseText('agents.builder.budget.alert.review.required') }}
					</N8nText>
					<N8nText size="small" :class="$style.hint">
						{{ i18n.baseText('agents.builder.budget.alert.review.hint') }}
					</N8nText>
				</div>
			</div>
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

.destination {
	align-self: flex-start;
	width: fit-content;
	max-width: 100%;

	/* The track defaults to the full parent width. Size it to the options. */
	:global([role='radiogroup']) {
		flex: 0 0 auto;
		width: auto;
	}
}

.slider {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	width: 100%;
	min-width: 0;
	max-width: 100%;
}

.reviewField {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	margin-top: var(--spacing--2xs);
}
</style>
