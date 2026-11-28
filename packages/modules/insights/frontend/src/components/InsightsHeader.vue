<script setup lang="ts">
import { N8nHeading, N8nTabs, N8nText, type TabOptions } from '@n8n/design-system';
import { VIEWS } from '@n8n/frontend-constants/views';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';
import { useRoute } from 'vue-router';

const i18n = useI18n();
const route = useRoute();

// The shell owns the n8n Assistant, so it decides whether its tab shows.
const isAssistantUsageAvailable = computed(
	() => capabilityRegistry.tryUse(capabilities.assistantUsageAvailable)?.() === true,
);

// Mention the Assistant only to users who see its tab.
const subtitle = computed(() =>
	i18n.baseText(
		isAssistantUsageAvailable.value
			? 'insights.dashboard.subtitleWithAssistant'
			: 'insights.dashboard.subtitle',
	),
);

const tabs = computed<Array<TabOptions<string>>>(() => [
	{
		label: i18n.baseText('insights.tabs.workflows'),
		value: VIEWS.INSIGHTS,
		to: { name: VIEWS.INSIGHTS },
	},
	{
		label: i18n.baseText('insights.tabs.assistant'),
		value: VIEWS.INSIGHTS_ASSISTANT,
		to: { name: VIEWS.INSIGHTS_ASSISTANT },
	},
]);

const selectedTab = computed(() =>
	route.name === VIEWS.INSIGHTS_ASSISTANT ? VIEWS.INSIGHTS_ASSISTANT : VIEWS.INSIGHTS,
);
</script>

<template>
	<div :class="$style.header">
		<div :class="$style.titles">
			<N8nHeading bold tag="h2" size="xlarge" :class="$style.title">
				{{ i18n.baseText('insights.dashboard.title') }}
			</N8nHeading>
			<N8nText color="text-light" data-test-id="insights-subtitle">{{ subtitle }}</N8nText>
		</div>
		<N8nTabs
			v-if="isAssistantUsageAvailable"
			:model-value="selectedTab"
			:options="tabs"
			data-test-id="insights-tabs"
		/>
	</div>
</template>

<style lang="scss" module>
// The same spacing as the header of the project pages.
.header {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

.titles {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	min-height: var(--spacing--3xl);
}

.title {
	display: flex;
	align-items: center;
	min-height: var(--height--md);
}
</style>
