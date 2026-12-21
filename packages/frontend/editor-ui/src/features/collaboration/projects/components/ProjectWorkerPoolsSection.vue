<script setup lang="ts">
import { computed } from 'vue';
import { N8nSelect2, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

const i18n = useI18n();

// N8nSelect2 skips an empty value. This stand-in is the default queue.
const DEFAULT_QUEUE = '__default_queue__';

const props = defineProps<{
	defaultPool: string | null;
	availablePools: string[];
	disabled?: boolean;
}>();

const emit = defineEmits<{
	'update:defaultPool': [value: string | null];
}>();

const poolItems = computed(() => [
	{
		value: DEFAULT_QUEUE,
		label: i18n.baseText('projects.settings.workerPools.defaultQueue'),
	},
	...props.availablePools.map((pool) => ({ value: pool, label: pool })),
]);

const selectedPool = computed(() => (props.defaultPool ? props.defaultPool : DEFAULT_QUEUE));

const onUpdate = (value: unknown) => {
	if (typeof value !== 'string') return;
	emit('update:defaultPool', value === DEFAULT_QUEUE ? '' : value);
};
</script>

<template>
	<fieldset class="project-worker-pools" data-test-id="project-worker-pools-section">
		<h3>
			<label for="projectDefaultPool">
				{{ i18n.baseText('projects.settings.workerPools.title') }}
			</label>
		</h3>

		<N8nSelect2
			id="projectDefaultPool"
			:model-value="selectedPool"
			:items="poolItems"
			:disabled="props.disabled"
			size="large"
			:class="$style.input"
			data-test-id="project-default-pool-input"
			@update:model-value="onUpdate"
		/>
		<N8nText color="text-light" size="small" :class="$style.help">
			{{ i18n.baseText('projects.settings.workerPools.help') }}
		</N8nText>
	</fieldset>
</template>

<style module lang="scss">
.input {
	max-width: var(--project-field--width);
}

.help {
	display: block;
	margin-top: var(--spacing--3xs);
}
</style>
