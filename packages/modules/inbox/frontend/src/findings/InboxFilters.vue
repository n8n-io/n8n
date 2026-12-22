<script setup lang="ts">
/** DESIGN PREVIEW ONLY. Filters of the Inbox list by project and by workflow or agent. */
import { N8nSelect2 } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

const props = defineProps<{
	projects: Array<{ value: string; label: string }>;
	sources: Array<{ value: string; label: string; icon: 'workflow' | 'bot' }>;
	project?: string;
	source?: string;
}>();
const emit = defineEmits<{
	'update:project': [value?: string];
	'update:source': [value?: string];
}>();
const i18n = useI18n();

const ALL = '__all__';
const projectItems = computed(() => [
	{ value: ALL, label: i18n.baseText('inbox.findings.filter.allProjects') },
	{ type: 'separator' as const },
	...props.projects,
]);
const sourceItems = computed(() => [
	{ value: ALL, label: i18n.baseText('inbox.findings.filter.allSources') },
	{ type: 'separator' as const },
	...props.sources.map(({ value, label, icon }) => ({
		value,
		label,
		icon: { type: 'icon' as const, value: icon },
	})),
]);

function toFilter(value: unknown) {
	return typeof value === 'string' && value !== ALL ? value : undefined;
}
</script>

<template>
	<div :class="$style.filters" data-test-id="inbox-filters">
		<N8nSelect2
			:model-value="project ?? ALL"
			:items="projectItems"
			size="small"
			variant="ghost"
			:class="$style.select"
			:aria-label="i18n.baseText('inbox.findings.filter.allProjects')"
			data-test-id="inbox-filter-project"
			@update:model-value="emit('update:project', toFilter($event))"
		/>
		<N8nSelect2
			:model-value="source ?? ALL"
			:items="sourceItems"
			size="small"
			variant="ghost"
			:class="$style.select"
			:aria-label="i18n.baseText('inbox.findings.filter.allSources')"
			data-test-id="inbox-filter-source"
			@update:model-value="emit('update:source', toFilter($event))"
		/>
	</div>
</template>

<style module lang="scss">
.filters {
	display: flex;
	gap: var(--spacing--3xs);
	min-width: 0;
	margin: 0 var(--spacing--md) var(--spacing--2xs) 0;
}
/* Each select sizes to its value, so the two fit in one row. */
.filters > * {
	flex: 0 1 auto;
	width: auto;
	min-width: 0;
}
.select {
	width: auto;
	max-width: 100%;
}
</style>
