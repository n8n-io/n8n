<script setup lang="ts">
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { componentRegistry } from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { computed, onMounted } from 'vue';

import InsightsHeader from './InsightsHeader.vue';

const i18n = useI18n();

// The n8n Assistant feature of the shell owns the usage page and loads its data.
const assistantUsage = computed(() => componentRegistry.get('assistant-usage'));

onMounted(() => {
	useDocumentTitle().set(i18n.baseText('insights.heading'));
});
</script>

<template>
	<div :class="$style.insightsView">
		<div :class="$style.insightsContainer">
			<InsightsHeader />
			<component :is="assistantUsage" v-if="assistantUsage" class="mt-s" />
		</div>
	</div>
</template>

<style lang="scss" module>
// The same frame as the dashboard.
.insightsView {
	flex: 1;
	display: flex;
	flex-direction: column;
	overflow: auto;
	// Keep space for the scrollbar. Else the content moves when you change to a tab that scrolls.
	scrollbar-gutter: stable;
}

.insightsContainer {
	width: 100%;
	max-width: var(--content-container--width);
	padding: var(--spacing--lg) var(--spacing--2xl);
	margin: 0 auto;
}
</style>
