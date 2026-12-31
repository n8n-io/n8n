<script lang="ts" setup>
import { N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

const i18n = useI18n();
</script>

<template>
	<section :class="$style.intro" data-test-id="first-workflow-intro">
		<N8nText tag="h1" size="xlarge" bold :class="$style.headline">
			{{ i18n.baseText('experiments.forceFirstWorkflow.headline') }}
		</N8nText>
		<N8nText tag="p" color="text-base" :class="$style.text">
			{{ i18n.baseText('experiments.forceFirstWorkflow.intro') }}
		</N8nText>
	</section>
</template>

<style lang="scss" module>
// Space above the first question separates the two, like between the other steps.
.intro {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.headline {
	margin: 0;
}

.text {
	margin: 0;
	max-width: 34em;
	line-height: var(--line-height--xl);
}
</style>
