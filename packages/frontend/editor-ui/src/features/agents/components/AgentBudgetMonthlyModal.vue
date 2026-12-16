<script setup lang="ts">
import type { AgentHitlConfiguration } from '@n8n/api-types';
import {
	N8nButton,
	N8nInputNumber,
	N8nSegmentControl,
	N8nSwitch,
	N8nText,
	type SegmentOption,
} from '@n8n/design-system';
import { N8nOption, N8nSelect } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { generateNanoId } from '@n8n/utils/generate-nano-id';
import { computed, ref, watch } from 'vue';

import type { AgentJsonConfig } from '../types';
import { monthlyBudgetSave, parseBudgetAmount, snapAlertPercent } from '../utils/budget-config';
import type { ApprovalDestination } from '../utils/approvalDestination';
import AgentApprovalDestinationMenu from './AgentApprovalDestinationMenu.vue';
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

type AlertMode = 'none' | 'email' | 'custom';

const i18n = useI18n();
const settingsStore = useSettingsStore();
const isCloud = computed(() => settingsStore.isCloudDeployment);

const amount = ref<number | undefined>();
const alertOn = ref(false);
const alertMode = ref<AlertMode>('none');
const alertPercent = ref(80);
const alertConfigurationId = ref('');
const reviewError = ref(false);
const reviewFieldRef = ref<HTMLElement | null>(null);
const reviewErrorId = 'agent-budget-alert-review-error';

const hasAmount = () => amount.value !== undefined;
const showSlider = computed(
	() => hasAmount() && (isCloud.value ? alertMode.value !== 'none' : alertOn.value),
);
const showReviewField = computed(
	() => hasAmount() && (isCloud.value ? alertMode.value === 'custom' : alertOn.value),
);

// Channel destinations have no notify-only delivery yet, so the alert routes to
// a workflow review only — mirroring the tool-guardrail approval picker.
const approvalOptions = computed(() =>
	props.approvalConfigurations
		.filter((configuration) => configuration.method === 'workflow')
		.map((configuration) => ({ value: configuration.id, label: configuration.name })),
);

const canUseCustomReview = computed(
	() => approvalOptions.value.length > 0 || Boolean(props.approvalContext),
);

const alertModeOptions = computed<Array<SegmentOption<AlertMode>>>(() => [
	{ value: 'none', label: i18n.baseText('agents.builder.budget.alert.option.none') },
	{ value: 'email', label: i18n.baseText('agents.builder.budget.alert.option.email') },
	{
		value: 'custom',
		label: i18n.baseText('agents.builder.budget.alert.option.custom'),
		disabled: !canUseCustomReview.value,
	},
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
		alertMode.value = !enabled ? 'none' : budget?.alertConfigurationId ? 'custom' : 'email';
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
		alertMode.value = 'none';
		reviewError.value = false;
	}
}

function onAlertToggle(value: boolean) {
	if (!hasAmount()) return;
	alertOn.value = value;
	if (value) alertPercent.value = snapAlertPercent(alertPercent.value);
}

function onAlertMode(value: AlertMode) {
	if (!hasAmount()) return;
	alertMode.value = value;
	reviewError.value = false;
	if (value !== 'none') alertPercent.value = snapAlertPercent(alertPercent.value);
}

function onReviewSelect(value: string | null | undefined) {
	alertConfigurationId.value = value ?? '';
	if (alertConfigurationId.value) reviewError.value = false;
}

/** Saves a picked review destination into the agent's configurations and selects it for this alert. */
function addApprovalConfiguration(destination: ApprovalDestination) {
	if (!props.approvalContext || props.disabled) return;
	if (destination.method !== 'workflow') return;
	const configuration = { ...destination, id: generateNanoId() };
	props.approvalContext.saveConfiguration(configuration);
	alertConfigurationId.value = configuration.id;
	reviewError.value = false;
}

function save() {
	if (isCloud.value && hasAmount() && alertMode.value === 'custom' && !alertConfigurationId.value) {
		reviewError.value = true;
		reviewFieldRef.value?.querySelector<HTMLElement>('input, select, button')?.focus();
		return;
	}
	const enabled = isCloud.value
		? alertMode.value !== 'none' && hasAmount()
		: alertOn.value && hasAmount();
	const configurationId = isCloud.value
		? alertMode.value === 'custom'
			? alertConfigurationId.value
			: ''
		: alertConfigurationId.value;
	emit(
		'save',
		monthlyBudgetSave(props.config, amount.value, {
			enabled,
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
				<N8nSegmentControl
					v-if="isCloud"
					:model-value="alertMode"
					:options="alertModeOptions"
					:disabled="disabled || !hasAmount()"
					size="small"
					:aria-label="i18n.baseText('agents.builder.budget.alert.label')"
					data-testid="agent-budget-alert-mode"
					@update:model-value="onAlertMode"
				/>
				<N8nSwitch
					v-else
					:model-value="alertOn"
					:disabled="disabled || !hasAmount()"
					size="small"
					:aria-label="i18n.baseText('agents.builder.budget.alert.label')"
					data-testid="agent-budget-alert-switch"
					@update:model-value="onAlertToggle"
				/>
			</div>
			<div v-if="showSlider" :class="$style.slider">
				<N8nText size="small">
					{{ alertPercentLabel }}
				</N8nText>
				<BudgetAlertSlider v-model="alertPercent" :disabled="disabled" :label="alertPercentLabel" />
				<div v-if="showReviewField" ref="reviewFieldRef" :class="$style.reviewField">
					<N8nText size="small" bold>
						{{ i18n.baseText('agents.builder.budget.alert.review.label') }}
					</N8nText>
					<N8nSelect
						v-if="approvalOptions.length > 0"
						:model-value="alertConfigurationId"
						size="small"
						:disabled="disabled"
						:clearable="!isCloud"
						:aria-invalid="reviewError ? 'true' : undefined"
						:aria-describedby="reviewError ? reviewErrorId : undefined"
						:placeholder="i18n.baseText('agents.builder.budget.alert.review.placeholder')"
						data-testid="agent-budget-alert-configuration"
						@update:model-value="onReviewSelect"
					>
						<N8nOption
							v-for="option in approvalOptions"
							:key="option.value"
							:value="option.value"
							:label="option.label"
						/>
					</N8nSelect>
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
					<AgentApprovalDestinationMenu
						v-if="approvalContext"
						:context="approvalContext"
						:project-id="projectId ?? ''"
						:disabled="disabled"
						workflow-only
						:class="$style.addReview"
						:label="i18n.baseText('agents.builder.budget.alert.review.add')"
						data-testid="agent-budget-alert-configuration-add"
						@select="addApprovalConfiguration"
					/>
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

.addReview {
	align-self: flex-start;
}
</style>
