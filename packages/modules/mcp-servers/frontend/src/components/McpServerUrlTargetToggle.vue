<script setup lang="ts">
import type { McpServerResponse, McpServerUrlTarget } from '@n8n/api-types';
import { N8nSegmentControl, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import { isProductionUrlAvailable } from '../utils/server-url-target';

// The toggle of the webhook node: "Test URL" serves the draft, "Production URL" the published version.
const props = defineProps<{
	server: Pick<McpServerResponse, 'publishState'>;
}>();

const target = defineModel<McpServerUrlTarget>('target', { required: true });

const i18n = useI18n();

const productionAvailable = computed(() => isProductionUrlAvailable(props.server));

const options = computed(() => [
	{ label: i18n.baseText('mcpServers.serverUrl.test'), value: 'preview' as const },
	{
		label: i18n.baseText('mcpServers.serverUrl.production'),
		value: 'published' as const,
		disabled: !productionAvailable.value,
	},
]);

const hint = computed(() =>
	target.value === 'preview'
		? i18n.baseText('mcpServers.serverUrl.test.hint')
		: i18n.baseText('mcpServers.serverUrl.production.hint'),
);
</script>

<template>
	<div :class="$style.toggle" data-test-id="mcp-server-url-target">
		<N8nSegmentControl v-model="target" :class="$style.control" :options="options" size="small" />
		<N8nText step="xs" color="text-light" data-test-id="mcp-server-url-hint">{{ hint }}</N8nText>
		<N8nText
			v-if="!productionAvailable"
			step="xs"
			color="text-light"
			data-test-id="mcp-server-url-production-off"
		>
			{{ i18n.baseText('mcpServers.serverUrl.production.off') }}
		</N8nText>
	</div>
</template>

<style lang="scss" module>
.toggle {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
}

.control {
	align-self: flex-start;
}
</style>
