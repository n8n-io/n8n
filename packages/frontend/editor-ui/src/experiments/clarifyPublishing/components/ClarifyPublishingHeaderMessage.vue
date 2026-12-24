<!-- Experiment cleanup (169_clarify_publishing) -->
<!-- The message next to the Publish button of the workflow header. Variant A only. -->
<script setup lang="ts">
import { N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

defineProps<{ show: boolean }>();

const i18n = useI18n();
</script>

<template>
	<Transition
		:enter-from-class="$style.publishNudgeHidden"
		:leave-to-class="$style.publishNudgeHidden"
		:enter-active-class="$style.publishNudgeActive"
		:leave-active-class="$style.publishNudgeActive"
	>
		<div v-if="show" :class="$style.publishNudge" data-test-id="workflow-publish-nudge">
			<N8nIcon icon="info" size="small" aria-hidden="true" />
			<N8nText step="sm" color="text-base">
				{{ i18n.baseText('workflows.publish.clarifyPublishing.message') }}
			</N8nText>
		</div>
	</Transition>
</template>

<style lang="scss" module>
.publishNudge {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--3xs);
	margin-inline-end: var(--spacing--xs);
	color: var(--text-color--subtle);
	white-space: nowrap;
}

// The same timing as the styling of the Publish button in the header, so they appear together.
.publishNudgeActive {
	transition: opacity var(--duration--base) var(--easing--ease-out);
}

.publishNudgeHidden {
	opacity: 0;
}
</style>
<!-- EOF Experiment cleanup -->
