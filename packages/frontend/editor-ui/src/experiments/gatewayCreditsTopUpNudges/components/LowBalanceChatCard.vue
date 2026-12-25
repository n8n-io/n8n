<script setup lang="ts">
import { computed } from 'vue';
import { N8nButton, N8nCard, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useAiGatewayTopUp, type AiGatewayTopUpSource } from '@/app/composables/useAiGatewayTopUp';
import type { ChatNudge } from '@/experiments/gatewayCreditsTopUpNudges/stores/gatewayCreditsTopUpNudges.store';
import { formatUsd } from '@/experiments/gatewayCreditsTopUpNudges/utils/balance';

const props = defineProps<{
	nudge: ChatNudge;
	/** What stops when the credits run out. */
	subject: 'agent' | 'automation';
	source: AiGatewayTopUpSource;
}>();

const emit = defineEmits<{ dismiss: [] }>();

const i18n = useI18n();
const { openTopUp } = useAiGatewayTopUp();

const title = computed(() =>
	i18n.baseText(
		props.nudge.level === 'empty'
			? 'aiGateway.chatNudge.empty.title'
			: 'aiGateway.chatNudge.low.title',
	),
);

const message = computed(() => {
	const { level, runsLeft, balance } = props.nudge;
	const isAgent = props.subject === 'agent';

	if (level === 'empty') {
		return i18n.baseText(
			isAgent
				? 'aiGateway.chatNudge.empty.message.agent'
				: 'aiGateway.chatNudge.empty.message.automation',
		);
	}
	if (runsLeft > 0) {
		return i18n.baseText(
			isAgent
				? 'aiGateway.chatNudge.low.runsLeft.agent'
				: 'aiGateway.chatNudge.low.runsLeft.automation',
			{ adjustToNumber: runsLeft, interpolate: { count: String(runsLeft) } },
		);
	}
	return i18n.baseText(
		isAgent
			? 'aiGateway.chatNudge.low.balance.agent'
			: 'aiGateway.chatNudge.low.balance.automation',
		{ interpolate: { balance: formatUsd(balance) } },
	);
});

function topUp() {
	emit('dismiss');
	void openTopUp({ source: props.source });
}
</script>

<template>
	<N8nCard :class="$style.card" data-test-id="ai-gateway-low-balance-chat-card">
		<div :class="$style.body">
			<N8nText tag="p" bold :class="$style.title">{{ title }}</N8nText>
			<N8nText tag="p" size="small" :class="$style.message">{{ message }}</N8nText>
			<div :class="$style.actions">
				<N8nButton
					variant="outline"
					size="medium"
					data-test-id="ai-gateway-low-balance-chat-not-now"
					data-attr="ai-gateway-low-balance-chat-not-now"
					@click="emit('dismiss')"
				>
					{{ i18n.baseText('aiGateway.chatNudge.notNow') }}
				</N8nButton>
				<N8nButton
					size="medium"
					data-test-id="ai-gateway-low-balance-chat-top-up"
					data-attr="ai-gateway-low-balance-chat-top-up"
					@click="topUp"
				>
					{{ i18n.baseText('aiGateway.topUpNudge.topUp') }}
				</N8nButton>
			</div>
		</div>
	</N8nCard>
</template>

<style lang="scss" module>
.card {
	--card--padding: var(--spacing--sm);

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

.actions {
	display: flex;
	justify-content: flex-end;
	gap: var(--spacing--2xs);
	padding-top: var(--spacing--2xs);
}
</style>
