<script setup lang="ts">
import type { AgentHitlConfiguration } from '@n8n/api-types';
import { computed, ref, watch } from 'vue';
import { I18nT } from 'vue-i18n';
import { N8nCallout, N8nIcon, N8nIconButton, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';

import { getAgentBudgetSpend } from '../composables/useAgentApi';
import { useBudgetCoverageCalloutDismissal } from '../composables/useBudgetCoverageCalloutDismissal';
import { useAgentExecutionUpdates } from '../composables/useAgentExecutionUpdates';
import type { AgentJsonConfig } from '../types';
import { formatBudgetUsd, parseBudgetAmount } from '../utils/budget-config';
import AgentBudgetMonthlyModal from './AgentBudgetMonthlyModal.vue';
import AgentBudgetSessionModal from './AgentBudgetSessionModal.vue';
import type { AgentHitlContext } from './agent-hitl.types';
import AgentPanel from './AgentPanel.vue';
import AgentPanelDisclosure from './AgentPanelDisclosure.vue';
import shared from '../styles/agent-panel.module.scss';

const props = withDefaults(
	defineProps<{
		config: AgentJsonConfig | null;
		projectId: string;
		agentId: string;
		disabled?: boolean;
		/** Render the body and modals only, without the panel wrapper. */
		embedded?: boolean;
		/** The agent's human-review configurations, for the monthly alert destination picker. */
		approvalConfigurations?: AgentHitlConfiguration[];
		/** Write access to the agent's configurations, so the picker can add a reviewer. */
		approvalContext?: AgentHitlContext;
	}>(),
	{
		disabled: false,
		embedded: false,
		approvalConfigurations: () => [],
		approvalContext: undefined,
	},
);

const emit = defineEmits<{ 'update:config': [changes: Partial<AgentJsonConfig>] }>();

const i18n = useI18n();
const rootStore = useRootStore();
const { dismissed: coverageCaptionDismissed, dismiss: dismissCoverageCaption } =
	useBudgetCoverageCalloutDismissal();
const monthlyOpen = ref(false);
const sessionOpen = ref(false);
const spentUsd = ref<number | undefined>();
const spendState = ref<'idle' | 'loading' | 'ready' | 'error'>('idle');
let spendRequest = 0;

const budget = computed(() => props.config?.config?.guardrails?.budget);
const monthlyBudget = computed(() => parseBudgetAmount(budget.value?.monthlyBudgetUsd));
const sessionCap = computed(() => parseBudgetAmount(budget.value?.sessionCostCapUsd));

const usagePercent = computed(() => {
	const limit = monthlyBudget.value;
	const spent = spentUsd.value;
	if (limit === undefined || spent === undefined || limit <= 0) {
		return limit === 0 && spent !== undefined && spent > 0 ? 100 : 0;
	}
	return Math.min(100, Math.round((spent / limit) * 100));
});

async function loadSpend(silent = false) {
	const request = ++spendRequest;
	if (monthlyBudget.value === undefined || !props.projectId || !props.agentId) {
		spendState.value = 'idle';
		spentUsd.value = undefined;
		return;
	}
	// A silent refresh keeps the shown value while it re-reads, so the usage line does not flash.
	if (!silent) spendState.value = 'loading';
	try {
		const result = await getAgentBudgetSpend(
			rootStore.restApiContext,
			props.projectId,
			props.agentId,
		);
		if (request !== spendRequest) return;
		spentUsd.value = result.spentUsd;
		spendState.value = 'ready';
	} catch {
		if (request !== spendRequest) return;
		// Keep the last shown value when a silent refresh fails
		if (!silent || spentUsd.value === undefined) {
			spentUsd.value = undefined;
			spendState.value = 'error';
		} else {
			spendState.value = 'ready';
		}
	}
}

watch(
	[() => props.agentId, monthlyBudget],
	() => {
		loadSpend().catch(() => {
			spendState.value = 'error';
		});
	},
	{ immediate: true },
);

useAgentExecutionUpdates(
	{
		projectId: computed(() => props.projectId),
		agentId: computed(() => props.agentId),
	},
	() => loadSpend(true),
);

const monthlyValue = computed(() => {
	const amount = monthlyBudget.value;
	if (amount === undefined) return i18n.baseText('agents.builder.budget.notSet');
	return i18n.baseText('agents.builder.budget.monthly.value', {
		interpolate: { amount: formatBudgetUsd(amount) },
	});
});

const usageDescription = computed(() => {
	if (monthlyBudget.value === undefined) return i18n.baseText('agents.builder.budget.usage.none');
	if (spendState.value === 'error') return i18n.baseText('agents.builder.budget.usage.unavailable');
	return monthlyValue.value;
});

const sessionValue = computed(() => {
	const amount = sessionCap.value;
	if (amount === undefined) return i18n.baseText('agents.builder.budget.notSet');
	return formatBudgetUsd(amount);
});
</script>

<template>
	<component
		:is="embedded ? AgentPanelDisclosure : AgentPanel"
		v-bind="
			embedded
				? {
						title: i18n.baseText('agents.builder.budget.usage.label'),
						description: usageDescription,
						defaultOpen: monthlyBudget !== undefined || sessionCap !== undefined,
					}
				: {
						header: i18n.baseText('agents.builder.budget.title'),
						headerVisibility: 'visually-hidden',
					}
		"
		:class="embedded ? $style.embedded : undefined"
		data-testid="agent-budget-panel"
	>
		<div :class="[disabled && shared.disabled, $style.body]">
			<div
				v-if="!embedded || (monthlyBudget !== undefined && spendState === 'ready')"
				data-testid="agent-budget-usage"
				:class="$style.usageSection"
			>
				<div v-if="!embedded" :class="$style.usageHeader">
					<N8nText step="sm" bold :class="shared.dataEntryLabel">
						{{ i18n.baseText('agents.builder.budget.usage.label') }}
					</N8nText>
					<N8nText
						v-if="monthlyBudget === undefined"
						size="small"
						:class="shared.dataEntrySubLabel"
					>
						{{ i18n.baseText('agents.builder.budget.usage.none') }}
					</N8nText>
					<N8nText
						v-else-if="spendState === 'error'"
						size="small"
						:class="shared.dataEntrySubLabel"
					>
						{{ i18n.baseText('agents.builder.budget.usage.unavailable') }}
					</N8nText>
				</div>
				<template
					v-if="monthlyBudget !== undefined && spendState === 'ready' && spentUsd !== undefined"
				>
					<div :class="$style.usageLine">
						<I18nT
							keypath="agents.builder.budget.usage.spent"
							scope="global"
							tag="span"
							:class="$style.spent"
						>
							<template #spent>
								<span :class="$style.amount">{{ formatBudgetUsd(spentUsd) }}</span>
							</template>
							<template #budget>
								<span :class="$style.amount">{{ formatBudgetUsd(monthlyBudget) }}</span>
							</template>
						</I18nT>
						<N8nText size="small" color="text-light">{{ usagePercent }}%</N8nText>
					</div>
					<div
						:class="$style.track"
						role="meter"
						:aria-valuenow="usagePercent"
						aria-valuemin="0"
						aria-valuemax="100"
					>
						<div :class="$style.fill" :style="{ width: `${usagePercent}%` }" />
					</div>
					<N8nText size="small" :class="shared.dataEntrySubLabel">
						{{ i18n.baseText('agents.builder.budget.usage.estimate') }}
					</N8nText>
				</template>
			</div>

			<button
				type="button"
				:class="$style.row"
				:disabled="disabled"
				data-testid="agent-budget-monthly-row"
				@click="monthlyOpen = true"
			>
				<span :class="$style.rowLabel">
					<N8nText step="sm" bold :class="shared.dataEntryLabel">
						{{ i18n.baseText('agents.builder.budget.monthly.label') }}
					</N8nText>
					<N8nText size="small" :class="shared.dataEntrySubLabel">
						{{ i18n.baseText('agents.builder.budget.monthly.hint') }}
					</N8nText>
				</span>
				<span :class="$style.rowValue">
					<div :class="$style.rowValueStack">
						<N8nText size="small">{{ monthlyValue }}</N8nText>
						<N8nText
							v-if="monthlyBudget !== undefined && budget?.alertThresholdPercent !== undefined"
							size="small"
							:class="shared.dataEntrySubLabel"
							data-testid="agent-budget-alert-value"
						>
							{{
								i18n.baseText('agents.builder.budget.monthly.alert', {
									interpolate: { percent: budget.alertThresholdPercent },
								})
							}}
						</N8nText>
					</div>
					<N8nIcon icon="chevron-right" />
				</span>
			</button>

			<button
				type="button"
				:class="$style.row"
				:disabled="disabled"
				data-testid="agent-budget-session-row"
				@click="sessionOpen = true"
			>
				<span :class="$style.rowLabel">
					<N8nText step="sm" bold :class="shared.dataEntryLabel">
						{{ i18n.baseText('agents.builder.budget.session.label') }}
					</N8nText>
					<N8nText size="small" :class="shared.dataEntrySubLabel">
						{{ i18n.baseText('agents.builder.budget.session.hint') }}
					</N8nText>
				</span>
				<span :class="$style.rowValue">
					<div :class="$style.rowValueStack">
						<N8nText size="small">{{ sessionValue }}</N8nText>
					</div>
					<N8nIcon icon="chevron-right" />
				</span>
			</button>

			<N8nCallout
				v-if="!coverageCaptionDismissed"
				theme="info"
				slim
				data-testid="agent-budget-coverage-callout"
			>
				{{ i18n.baseText('agents.builder.budget.coverage.caption') }}
				<template #trailingContent>
					<N8nIconButton
						icon="x"
						variant="ghost"
						size="xsmall"
						:aria-label="i18n.baseText('generic.dismiss')"
						data-testid="agent-budget-coverage-dismiss"
						@click="dismissCoverageCaption"
					/>
				</template>
			</N8nCallout>
		</div>

		<AgentBudgetMonthlyModal
			:open="monthlyOpen"
			:config="config"
			:disabled="disabled"
			:approval-configurations="approvalConfigurations"
			:approval-context="approvalContext"
			:project-id="projectId"
			@update:open="monthlyOpen = $event"
			@save="emit('update:config', $event)"
		/>
		<AgentBudgetSessionModal
			:open="sessionOpen"
			:config="config"
			:disabled="disabled"
			@update:open="sessionOpen = $event"
			@save="emit('update:config', $event)"
		/>
	</component>
</template>
<style lang="scss" module>
.embedded .row {
	align-items: center;
}

.embedded .row:not(:last-child) {
	width: auto;
	margin-inline: calc(-1 * var(--agent-panel-padding-inline, var(--spacing--sm)));
	padding-inline: var(--agent-panel-padding-inline, var(--spacing--sm));
	border-block-end: var(--border-width) var(--border-style) var(--border-color--subtle);
	padding-block-end: var(--spacing--sm);
}

.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.usageSection {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

.usageHeader {
	display: flex;
	align-items: flex-start;
	justify-content: space-between;
	gap: var(--spacing--sm);
}

.usageHeader > :last-child {
	flex-shrink: 0;
	white-space: nowrap;
}

.spent {
	color: var(--text-color--subtler);
	font-size: var(--font-size--sm);
	line-height: var(--line-height--lg);
}

.amount {
	color: var(--text-color);
	font-weight: var(--font-weight--bold);
}

.usageLine {
	display: flex;
	align-items: center;
	justify-content: space-between;
	width: 100%;
	gap: var(--spacing--xs);
}

.rowValue {
	display: flex;
	align-items: center;
	flex-shrink: 0;
	gap: var(--spacing--xs);
}

.rowValueStack {
	display: flex;
	flex-direction: column;
	align-items: flex-end;
	gap: var(--spacing--4xs);
	white-space: nowrap;
}

.track {
	height: var(--spacing--2xs);
	border-radius: var(--radius--sm);
	background: var(--background--subtle);
	overflow: hidden;
}

.fill {
	height: 100%;
	background: var(--background--brand);
}

.row {
	display: flex;
	align-items: flex-start;
	justify-content: space-between;
	gap: var(--spacing--sm);
	width: 100%;
	padding: var(--spacing--2xs) 0;
	border: 0;
	background: transparent;
	text-align: left;
	cursor: pointer;
}

.row:disabled {
	cursor: default;
}

.rowLabel {
	opacity: var(--agent-row-label-opacity, 1);
	display: flex;
	flex: 1 1 auto;
	flex-direction: column;
	gap: var(--spacing--4xs);
	min-width: 0;
}
</style>
