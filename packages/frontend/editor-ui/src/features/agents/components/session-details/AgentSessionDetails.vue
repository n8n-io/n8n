<script setup lang="ts">
import {
	N8nIcon,
	N8nIconButton,
	N8nText,
	N8nTooltip,
	type IconColor,
	type IconName,
} from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed, inject } from 'vue';

import { SESSION_TIMELINE_FIX_ERRORS_KEY } from '@/features/agents/components/agentChatInjectionKeys';
import type {
	SessionAlertKind,
	SessionAlertStatus,
	TimelineItem,
} from '@/features/agents/session-timeline.types';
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

/** A pending request shows the pulse dot of the timeline approval card instead. **/
const alertIcons: Record<SessionAlertKind, { icon: IconName; color: IconColor }> = {
	error: { icon: 'circle-alert', color: 'danger' },
	guardrail: { icon: 'shield', color: 'warning' },
	interrupted: { icon: 'circle-pause', color: 'text-light' },
	approval: { icon: 'user-check', color: 'text-light' },
};

const answeredLabelKeys: Record<Exclude<SessionAlertStatus, 'pending'>, BaseTextKey> = {
	approved: 'agentSessions.timeline.approved',
	declined: 'agentSessions.timeline.declined',
	responded: 'agentSessions.details.responded',
};

/** Shows the full label on hover, only when the row cuts it off. **/
function titleIfTruncated(event: MouseEvent, label: string) {
	if (!(event.currentTarget instanceof HTMLElement)) return;
	const element = event.currentTarget;
	element.title = element.scrollWidth > element.clientWidth ? label : '';
}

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

/** Only the saved turns, so the heading matches the breakdown under it. **/
const usageTotalTokens = computed(() =>
	compactTokenFormatter.format(props.metadata.usage?.totalTokens ?? 0).toUpperCase(),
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
					<AgentSessionDetailsListItem v-if="price" data-testid="agent-session-details-tokens">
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
					<AgentSessionDetailsListItem
						v-else-if="props.metadata.totalTokens > 0"
						data-testid="agent-session-details-tokens"
					>
						<N8nIcon color="text-light" icon="circle-dollar-sign" />
						<N8nText step="sm">
							{{
								i18n.baseText('agentSessions.details.tokenCount', {
									interpolate: { count: totalTokens },
								})
							}}
						</N8nText>
					</AgentSessionDetailsListItem>
					<AgentSessionDetailsListItem>
						<N8nIcon color="text-light" icon="clock" />
						<N8nText step="sm">{{ props.metadata.durationLabel }}</N8nText>
					</AgentSessionDetailsListItem>
				</AgentSessionDetailsList>
			</AgentSessionDetailsSection>
			<AgentSessionDetailsSection
				v-if="props.metadata.usage?.turns && props.metadata.usage.totalTokens > 0"
				:header="i18n.baseText('agentSessions.details.usage')"
			>
				<template #action>
					<N8nText step="sm" data-testid="agent-session-details-usage-total">
						{{ usageTotalTokens }}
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
						<span
							v-if="alert.status === 'pending'"
							:class="$style.dotContainer"
							role="img"
							:aria-label="i18n.baseText('agentSessions.details.pending')"
							:title="i18n.baseText('agentSessions.details.pending')"
						>
							<span
								:class="[$style.dot, $style.pulse]"
								aria-hidden="true"
								data-testid="agent-session-details-alert-dot"
							/>
						</span>
						<N8nIcon v-else v-bind="alertIcons[alert.kind]" />
						<N8nText step="sm" @mouseenter="titleIfTruncated($event, alert.label)">
							{{ alert.label }}
						</N8nText>
						<template v-if="alert.status && alert.status !== 'pending'" #action>
							<N8nText
								step="sm"
								color="text-light"
								data-testid="agent-session-details-alert-status"
							>
								{{ i18n.baseText(answeredLabelKeys[alert.status]) }}
							</N8nText>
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
@use '@n8n/design-system/css/mixins/motion';

.panel {
	width: 280px;
	flex-shrink: 0;
	display: flex;
	flex-direction: column;
	padding: var(--spacing--sm);
	max-height: 100%;
}

/**
 * Each section scrolls on its own when the card reaches its height limit. Grid rows of
 * `minmax(0, auto)` share the height equally up to each content height, so short sections
 * keep their full height and long sections scroll.
 **/
.group {
	display: grid;
	grid-template-columns: minmax(0, 1fr);
	grid-auto-rows: minmax(0, auto);
	min-height: 0;
	max-height: 75dvh;
	border: var(--border);
	border-radius: var(--radius--xl);
	background: var(--background--surface);
	box-shadow: var(--shadow--xs);
	background-clip: padding-box;
	overflow: hidden;
}

/** The same dot as the approval card in the timeline. **/
.dotContainer {
	display: flex;
	align-items: center;
	justify-content: center;
	width: var(--spacing--sm);
	flex-shrink: 0;
}

.dot {
	width: var(--height--5xs);
	height: var(--height--5xs);
	border-radius: 50%;
	background-color: light-dark(var(--color--purple-700), var(--color--purple-400));
}

.pulse {
	@include motion.pulse;
}

.alertActionButton {
	transform: translateX(6px);
}
</style>
