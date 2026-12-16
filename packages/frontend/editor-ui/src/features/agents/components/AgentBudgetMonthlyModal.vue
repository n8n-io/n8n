<script setup lang="ts">
import type { AgentHitlConfiguration } from '@n8n/api-types';
import { N8nButton, N8nInputNumber, N8nSwitch, N8nText } from '@n8n/design-system';
import { N8nOption, N8nSelect } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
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
	{ disabled: false, approvalConfigurations: () => [], approvalContext: undefined, projectId: undefined },
);

const emit = defineEmits<{
	'update:open': [value: boolean];
	save: [changes: Partial<AgentJsonConfig>];
}>();

const i18n = useI18n();
const amount = ref<number | undefined>();
const alertOn = ref(false);
const alertPercent = ref(80);
const alertConfigurationId = ref('');

const hasAmount = () => amount.value !== undefined;

const alertPercentLabel = computed(() =>
	i18n.baseText('agents.builder.budget.alert.percent', {
		interpolate: { percent: alertPercent.value },
	}),
);

// Channel destinations have no notify-only delivery yet, so the alert routes to
// a workflow review only — mirroring the tool-guardrail approval picker.
const approvalOptions = computed(() =>
	props.approvalConfigurations
		.filter((configuration) => configuration.method === 'workflow')
		.map((configuration) => ({ value: configuration.id, label: configuration.name })),
);

watch(
	() => props.open,
	(open) => {
		if (!open) return;
		const budget = props.config?.config?.guardrails?.budget;
		amount.value = parseBudgetAmount(budget?.monthlyBudgetUsd);
		const saved = budget?.alertThresholdPercent;
		alertOn.value = saved !== undefined && amount.value !== undefined;
		alertPercent.value = saved === undefined ? 80 : snapAlertPercent(saved);
		alertConfigurationId.value = budget?.alertConfigurationId ?? '';
	},
	{ immediate: true },
);

function onAmount(value: number | null | undefined) {
	amount.value = parseBudgetAmount(value);
	if (!hasAmount()) alertOn.value = false;
}

function onAlertToggle(value: boolean) {
	if (!hasAmount()) return;
	alertOn.value = value;
	if (value) alertPercent.value = snapAlertPercent(alertPercent.value);
}

/** Saves a picked review destination into the agent's configurations and selects it for this alert. */
function addApprovalConfiguration(destination: ApprovalDestination) {
	if (!props.approvalContext || props.disabled) return;
	if (destination.method !== 'workflow') return;
	const configuration = { ...destination, id: generateNanoId() };
	props.approvalContext.saveConfiguration(configuration);
	alertConfigurationId.value = configuration.id;
}

function save() {
	emit(
		'save',
		monthlyBudgetSave(props.config, amount.value, {
			enabled: alertOn.value && hasAmount(),
			percent: alertPercent.value,
			...(alertConfigurationId.value ? { configurationId: alertConfigurationId.value } : {}),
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
			<div v-if="alertOn && hasAmount()" :class="$style.slider">
				<N8nText size="small">
					{{ alertPercentLabel }}
				</N8nText>
				<BudgetAlertSlider
					v-model="alertPercent"
					:disabled="disabled"
					:label="alertPercentLabel"
				/>
				<div :class="$style.reviewField">
					<N8nText size="small" bold>
						{{ i18n.baseText('agents.builder.budget.alert.review.label') }}
					</N8nText>
					<!-- Email-only is a valid alert destination, so the builder can
					clear a picked review without turning the alert off. -->
					<N8nSelect
						v-if="approvalOptions.length > 0"
						:model-value="alertConfigurationId"
						size="small"
						:disabled="disabled"
						clearable
						:placeholder="i18n.baseText('agents.builder.budget.alert.review.placeholder')"
						data-testid="agent-budget-alert-configuration"
						@update:model-value="alertConfigurationId = $event ?? ''"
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
