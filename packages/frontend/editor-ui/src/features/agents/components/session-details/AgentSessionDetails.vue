<script setup lang="ts">
import {
	N8nIcon,
	N8nIconButton,
	N8nText,
	N8nTooltip,
	type IconColor,
	type IconName,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, inject } from 'vue';

import { SESSION_TIMELINE_FIX_ERRORS_KEY } from '@/features/agents/components/agentChatInjectionKeys';
import type { SessionAlertKind, TimelineItem } from '@/features/agents/session-timeline.types';
import { sessionAlertsOf } from '@/features/agents/session-timeline.utils';
import type { SessionTimelineMetadata } from '@/features/agents/types';
import { compactTokenFormatter } from '@/features/agents/utils/token-count';

import AgentSessionDetailsList from './AgentSessionDetailsList.vue';
import AgentSessionDetailsListItem from './AgentSessionDetailsListItem.vue';
import AgentSessionDetailsSection from './AgentSessionDetailsSection.vue';
import AgentSessionUsageBreakdown from './AgentSessionUsageBreakdown.vue';

const props = defineProps<{
	metadata: SessionTimelineMetadata;
	/** The timeline items of the session. The alerts come from them. **/
	items: TimelineItem[];
}>();

const i18n = useI18n();
const fixErrors = inject(SESSION_TIMELINE_FIX_ERRORS_KEY, undefined);

const alertIcons: Record<SessionAlertKind, { icon: IconName; color: IconColor }> = {
	error: { icon: 'circle-alert', color: 'danger' },
	guardrail: { icon: 'shield', color: 'warning' },
	interrupted: { icon: 'circle-pause', color: 'text-light' },
	approval: { icon: 'user-check', color: 'text-light' },
};

const alerts = computed(() => sessionAlertsOf(props.items, i18n));

const costFormatter = new Intl.NumberFormat('en-US', {
	maximumFractionDigits: 4,
});

const creditsFormatter = new Intl.NumberFormat('en-US', {
	maximumFractionDigits: 2,
});

/** Credits where the Assistant pays with them, else the cost in dollars. **/
const price = computed(() => {
	const { totalCredits, totalCost } = props.metadata;
	if (totalCredits !== undefined) {
		return i18n.baseText('agentSessions.timeline.credits', {
			/** Only a total shown as exactly 1 is singular, not 0.5 or 1.01. **/
			adjustToNumber: Math.round(totalCredits * 100) === 100 ? 1 : 2,
			interpolate: { count: creditsFormatter.format(totalCredits) },
		});
	}
	if (totalCost === null) return undefined;
	return `$${costFormatter.format(totalCost)}`;
});

const totalTokens = computed(() =>
	compactTokenFormatter.format(props.metadata.totalTokens).toUpperCase(),
);
</script>

<template>
	<aside :class="$style.panel" data-testid="agent-session-details">
		<div :class="$style.group">
			<AgentSessionDetailsSection>
				<AgentSessionDetailsList data-testid="agent-session-details-metadata">
					<AgentSessionDetailsListItem v-if="props.metadata.trigger.label">
						<N8nIcon color="text-light" :icon="props.metadata.trigger.icon" />
						<N8nText step="sm">{{ props.metadata.trigger.label }}</N8nText>
					</AgentSessionDetailsListItem>
					<AgentSessionDetailsListItem data-testid="agent-session-details-tokens">
						<N8nIcon color="text-light" icon="circle-dollar-sign" />
						<N8nTooltip
							:content="
								i18n.baseText('agentSessions.details.tokenCount', {
									interpolate: { count: totalTokens },
								})
							"
						>
							<N8nText step="sm">
								{{ price }}
							</N8nText>
						</N8nTooltip>
					</AgentSessionDetailsListItem>
					<AgentSessionDetailsListItem>
						<N8nIcon color="text-light" icon="clock" />
						<N8nText step="sm">{{ props.metadata.durationLabel }}</N8nText>
					</AgentSessionDetailsListItem>
				</AgentSessionDetailsList>
			</AgentSessionDetailsSection>
			<AgentSessionDetailsSection
				v-if="props.metadata.usage?.turns"
				:header="i18n.baseText('agentSessions.details.usage')"
			>
				<template #action>
					<N8nText step="sm" data-testid="agent-session-details-usage-total">
						{{ totalTokens }}
					</N8nText>
				</template>
				<AgentSessionUsageBreakdown
					:usage="props.metadata.usage"
					:no-cache-data-text="i18n.baseText('agentSessions.timeline.usage.sessionNoCacheData')"
					data-testid="agent-session-details-usage"
				/>
			</AgentSessionDetailsSection>
			<AgentSessionDetailsSection
				v-if="alerts.length > 0"
				:header="i18n.baseText('agentSessions.details.alerts')"
			>
				<AgentSessionDetailsList data-testid="agent-session-details-alerts">
					<AgentSessionDetailsListItem
						v-for="alert in alerts"
						:key="alert.key"
						:data-testid="`agent-session-details-alert-${alert.kind}`"
					>
						<N8nIcon v-bind="alertIcons[alert.kind]" />
						<N8nText step="sm">{{ alert.label }}</N8nText>
						<template v-if="alert.status" #action>
							<N8nText step="sm" color="text-light">{{ alert.status }}</N8nText>
						</template>
						<template v-else-if="alert.kind === 'error' && fixErrors?.isAvailable.value" #action>
							<N8nTooltip :content="i18n.baseText('agents.builder.preview.fixWithAssistant')">
								<N8nIconButton
									icon="sparkles"
									variant="ghost"
									size="xsmall"
									icon-size="small"
									:aria-label="i18n.baseText('agents.builder.preview.fixWithAssistant')"
									data-testid="agent-session-details-fix-error"
									:class="$style.alertActionButton"
									@click="fixErrors.fixErrors()"
								/>
							</N8nTooltip>
						</template>
					</AgentSessionDetailsListItem>
				</AgentSessionDetailsList>
			</AgentSessionDetailsSection>
		</div>
	</aside>
</template>

<style module lang="scss">
.panel {
	width: 280px;
	flex-shrink: 0;
	display: flex;
	flex-direction: column;
	padding: var(--spacing--sm);
	overflow-y: auto;
	max-height: 100%;
}

.group {
	border: var(--border);
	border-radius: var(--radius--xl);
	background: var(--background--surface);
	box-shadow: var(--shadow--xs);
	overflow: hidden;
}

.alertActionButton {
	transform: translateX(6px);
}
</style>
