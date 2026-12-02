<script setup lang="ts">
import { computed } from 'vue';
import { N8nButton, N8nEmptyState } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import type { FailedTypeLoads } from '@/app/composables/useWorkflowInitialization';

const props = defineProps<{
	/** The type loads that failed. The heading names them. */
	failed: FailedTypeLoads;
	/** True while a retry runs. */
	retrying: boolean;
}>();

const emit = defineEmits<{
	/** The user asks to load the failed types again. */
	retry: [];
}>();

const i18n = useI18n();

const heading = computed(() => {
	if (props.failed.nodeTypes && props.failed.credentialTypes) {
		return i18n.baseText('typesLoadError.both.heading');
	}
	return props.failed.nodeTypes
		? i18n.baseText('typesLoadError.nodeTypes.heading')
		: i18n.baseText('typesLoadError.credentialTypes.heading');
});
</script>

<template>
	<div :class="$style.container" role="alert" data-test-id="types-load-error">
		<N8nEmptyState
			:icon="{ type: 'icon', value: 'triangle-alert' }"
			:heading="heading"
			:description="i18n.baseText('typesLoadError.description')"
		>
			<template #additionalContent>
				<N8nButton
					:label="i18n.baseText('generic.retry')"
					:loading="retrying"
					size="large"
					data-test-id="types-load-error-retry"
					@click="emit('retry')"
				/>
			</template>
		</N8nEmptyState>
	</div>
</template>

<style lang="scss" module>
.container {
	display: flex;
	flex-direction: column;
	justify-content: center;
	width: 100%;
	padding: var(--spacing--xl);
}
</style>
