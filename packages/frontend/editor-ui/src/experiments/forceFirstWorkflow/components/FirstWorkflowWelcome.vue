<script lang="ts" setup>
import { N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import FirstWorkflowLogos from './FirstWorkflowLogos.vue';

const i18n = useI18n();
</script>

<template>
	<header :class="$style.welcome" data-test-id="first-workflow-welcome">
		<FirstWorkflowLogos />

		<N8nText size="small" color="text-light" bold>
			{{ i18n.baseText('experiments.forceFirstWorkflow.welcome') }}
		</N8nText>
	</header>
</template>

<style lang="scss" module>
.welcome {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}
</style>
