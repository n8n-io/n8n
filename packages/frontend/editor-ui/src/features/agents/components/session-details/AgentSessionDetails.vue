<script setup lang="ts">
import { N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import type { SessionTimelineMetadata } from '@/features/agents/types';
import { compactTokenFormatter } from '@/features/agents/utils/token-count';

import AgentSessionDetailsList from './AgentSessionDetailsList.vue';
import AgentSessionDetailsListItem from './AgentSessionDetailsListItem.vue';
import AgentSessionDetailsSection from './AgentSessionDetailsSection.vue';

const props = defineProps<{
	metadata: SessionTimelineMetadata;
}>();

const i18n = useI18n();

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
						<N8nIcon color="text-light" icon="hash" />
						<N8nText step="sm">
							{{ compactTokenFormatter.format(props.metadata.totalTokens).toUpperCase() }}
						</N8nText>
						<template v-if="price" #action>
							<N8nText step="sm" color="text-light" data-testid="agent-session-details-price">
								{{ price }}
							</N8nText>
						</template>
					</AgentSessionDetailsListItem>
					<AgentSessionDetailsListItem>
						<N8nIcon color="text-light" icon="clock" />
						<N8nText step="sm">{{ props.metadata.durationLabel }}</N8nText>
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
</style>
