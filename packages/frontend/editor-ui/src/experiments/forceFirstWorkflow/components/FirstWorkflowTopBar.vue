<script lang="ts" setup>
import { N8nButton, N8nLogo } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

defineProps<{ showSkip: boolean }>();

const emit = defineEmits<{ skip: [] }>();

const i18n = useI18n();
</script>

<template>
	<header :class="$style.bar" data-test-id="first-workflow-top-bar">
		<N8nLogo size="small" :collapsed="false" release-channel="stable" />

		<!-- Hidden, not removed, so the bar keeps its height and the page does not move after Publish. -->
		<N8nButton
			:class="{ [$style.hidden]: !showSkip }"
			:aria-hidden="!showSkip"
			:tabindex="showSkip ? undefined : -1"
			variant="ghost"
			:label="i18n.baseText('experiments.forceFirstWorkflow.skip')"
			data-test-id="first-workflow-skip"
			data-attr="first-workflow-skip"
			@click="emit('skip')"
		/>
	</header>
</template>

<style lang="scss" module>
.bar {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
	padding: var(--spacing--sm) var(--spacing--lg);
}

.hidden {
	visibility: hidden;
}
</style>
