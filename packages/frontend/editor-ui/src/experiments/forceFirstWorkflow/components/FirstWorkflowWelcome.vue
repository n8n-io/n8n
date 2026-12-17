<script lang="ts" setup>
import { N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import FirstWorkflowLogos from './FirstWorkflowLogos.vue';

const i18n = useI18n();
</script>

<template>
	<header :class="$style.welcome" data-test-id="first-workflow-welcome">
		<FirstWorkflowLogos />

		<div :class="$style.text">
			<N8nText size="small" color="text-light" bold>
				{{ i18n.baseText('experiments.forceFirstWorkflow.welcome') }}
			</N8nText>
			<N8nText tag="h1" size="xlarge" bold :class="$style.headline">
				{{ i18n.baseText('experiments.forceFirstWorkflow.headline') }}
			</N8nText>
			<N8nText tag="p" color="text-base" :class="$style.intro">
				{{ i18n.baseText('experiments.forceFirstWorkflow.intro') }}
			</N8nText>
		</div>
	</header>
</template>

<style lang="scss" module>
.welcome {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.text {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.headline {
	margin: 0;
}

.intro {
	margin: 0;
	max-width: 34em;
	line-height: var(--line-height--xl);
}
</style>
