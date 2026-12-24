<script lang="ts" setup>
import { N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

const i18n = useI18n();
</script>

<template>
	<div :class="$style.emptyState" data-test-id="instance-ai-embed-agent-empty-state">
		<N8nText tag="h2" step="xl" bold>
			{{ i18n.baseText('instanceAi.embed.agentEmptyState.title') }}
		</N8nText>
		<N8nText tag="p" color="text-light">
			{{ i18n.baseText('instanceAi.embed.agentEmptyState.description') }}
		</N8nText>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/motion';

.emptyState {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--4xs);
	text-align: center;

	> * {
		@include motion.fade-in-up;
		animation-fill-mode: backwards;
	}

	> :nth-child(2) {
		animation-delay: calc(var(--duration--snappy) / 2);
	}
}
</style>
