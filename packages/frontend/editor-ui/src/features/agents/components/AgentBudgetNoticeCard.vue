<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute } from 'vue-router';
import { I18nT } from 'vue-i18n';
import { N8nButton, N8nCard, N8nInputNumber, N8nLink, N8nText } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';

import { useAiGatewayTopUp } from '@/app/composables/useAiGatewayTopUp';

import { agentsEventBus } from '../agents.eventBus';
import { AGENT_BUILDER_VIEW, PENDING_BUDGET_FOCUS_STATE } from '../constants';
import {
	parseBudgetAmount,
	type BudgetAmountField,
	type BudgetNoticeCode,
} from '../utils/budget-config';

const COPY: Record<
	BudgetNoticeCode,
	{ title: BaseTextKey; message: BaseTextKey; input?: BaseTextKey; dismissed: BaseTextKey }
> = {
	'budget.monthly': {
		title: 'agents.chat.budget.monthly.title',
		message: 'agents.chat.budget.monthly.message',
		input: 'agents.chat.budget.monthly.input',
		dismissed: 'agents.chat.budget.monthly.dismissed',
	},
	'budget.session': {
		title: 'agents.chat.budget.session.title',
		message: 'agents.chat.budget.session.message',
		input: 'agents.chat.budget.session.input',
		dismissed: 'agents.chat.budget.session.dismissed',
	},
	'budget.alert': {
		title: 'agents.chat.budget.alert.title',
		message: 'agents.chat.budget.alert.message',
		input: 'agents.chat.budget.alert.input',
		dismissed: 'agents.chat.budget.alert.dismissed',
	},
	'budget.credits': {
		title: 'agents.chat.budget.credits.title',
		message: 'agents.chat.budget.credits.message',
		dismissed: 'agents.chat.budget.credits.dismissed',
	},
};

const props = withDefaults(
	defineProps<{
		code: BudgetNoticeCode;
		/** False when the user cannot edit the agent — the increase action is hidden. */
		canIncrease?: boolean;
		/** True while the cap increase is being saved. */
		pending?: boolean;
		/** Locate the agent's builder view, for the dismissed state's Guardrails link. */
		projectId?: string;
		agentId?: string;
	}>(),
	{ canIncrease: false, pending: false, projectId: undefined, agentId: undefined },
);

const emit = defineEmits<{
	increase: [payload: { field: BudgetAmountField; amount: number }];
}>();

const i18n = useI18n();
const { openTopUp } = useAiGatewayTopUp();
const dismissed = ref(false);
const amount = ref<number | undefined>();

const copy = computed(() => COPY[props.code]);
const isCredits = computed(() => props.code === 'budget.credits');
/** Budget notices other than the credits one point at the builder's Guardrails section. */
const guardrailsRoute = computed(() =>
	props.projectId && props.agentId && !isCredits.value
		? {
				name: AGENT_BUILDER_VIEW,
				params: { projectId: props.projectId, agentId: props.agentId },
				state: { [PENDING_BUDGET_FOCUS_STATE]: true },
			}
		: undefined,
);
const route = useRoute();
/** True when the Guardrails link points at the page the user is already on. */
const isOnBuilder = computed(
	() =>
		route.name === AGENT_BUILDER_VIEW &&
		route.params.projectId === props.projectId &&
		route.params.agentId === props.agentId,
);

function onGuardrailsLinkClick(event: MouseEvent) {
	// New-tab intents (Cmd/Ctrl/middle-click) keep the default link behaviour.
	if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
		return;
	}
	if (!isOnBuilder.value) return; // The link navigates, carrying the focus marker.
	// A same-URL navigation is dropped as redundant, so ask the builder directly.
	event.preventDefault();
	agentsEventBus.emit('budgetFocusRequested', { agentId: props.agentId as string });
}
const field = computed<BudgetAmountField>(() =>
	props.code === 'budget.session' ? 'sessionCostCapUsd' : 'monthlyBudgetUsd',
);

function onAmount(value: number | null | undefined) {
	amount.value = parseBudgetAmount(value);
}

function increase() {
	const value = amount.value;
	if (value === undefined || props.pending) return;
	emit('increase', { field: field.value, amount: value });
}

function topUp() {
	void openTopUp({ source: 'agent_budget_card' });
}
</script>

<template>
	<N8nCard :class="$style.card" data-testid="agent-budget-notice-card">
		<div :class="$style.body">
			<N8nText tag="p" bold :class="$style.title" data-testid="agent-budget-notice-title">
				{{ i18n.baseText(copy.title) }}
			</N8nText>
			<N8nText tag="p" size="small" :class="$style.message">
				{{ i18n.baseText(copy.message) }}
			</N8nText>
			<N8nText v-if="dismissed" size="small" data-testid="agent-budget-notice-dismissed">
				<I18nT :keypath="copy.dismissed" scope="global">
					<template #link>
						<N8nLink
							v-if="guardrailsRoute"
							:to="guardrailsRoute"
							size="small"
							data-testid="agent-budget-notice-guardrails-link"
							@click="onGuardrailsLinkClick"
						>
							{{ i18n.baseText('agents.chat.budget.guardrailsLink') }}
						</N8nLink>
						<template v-else>{{ i18n.baseText('agents.chat.budget.guardrailsLink') }}</template>
					</template>
				</I18nT>
			</N8nText>
			<template v-else>
				<label v-if="canIncrease && copy.input !== undefined" :class="$style.amount">
					<N8nText size="small">{{ i18n.baseText(copy.input) }}</N8nText>
					<N8nInputNumber
						:model-value="amount"
						:min="0"
						:controls="false"
						:disabled="pending"
						data-testid="agent-budget-notice-amount"
						@update:model-value="onAmount"
					>
						<template #prefix>{{ i18n.baseText('agents.builder.budget.currencyPrefix') }}</template>
					</N8nInputNumber>
				</label>
				<div :class="$style.actions">
					<N8nButton
						variant="outline"
						size="medium"
						:disabled="pending"
						data-testid="agent-budget-notice-not-now"
						@click="dismissed = true"
					>
						{{ i18n.baseText('agents.chat.budget.notNow') }}
					</N8nButton>
					<N8nButton
						v-if="isCredits"
						size="medium"
						data-testid="agent-budget-notice-top-up"
						@click="topUp"
					>
						{{ i18n.baseText('agents.chat.budget.credits.topUp') }}
					</N8nButton>
					<N8nButton
						v-else-if="canIncrease"
						size="medium"
						:loading="pending"
						data-testid="agent-budget-notice-increase"
						@click="increase"
					>
						{{ i18n.baseText('agents.chat.budget.increase') }}
					</N8nButton>
				</div>
			</template>
		</div>
	</N8nCard>
</template>

<style lang="scss" module>
.card {
	--card--padding: var(--spacing--sm);

	width: 90%;
	max-width: 90%;
}

.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

.title,
.message {
	margin: 0;
}

.title {
	font-size: var(--font-size--sm);
}

.amount {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.actions {
	display: flex;
	justify-content: flex-end;
	gap: var(--spacing--2xs);
	padding-top: var(--spacing--2xs);
}
</style>
