<script setup lang="ts">
import type { McpServerUsage, McpServerUsageKind } from '@n8n/api-types';
import { N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

const props = defineProps<{
	kind: McpServerUsageKind;
	usage: McpServerUsage;
}>();

const i18n = useI18n();

const count = computed(() => props.usage.servers.length + props.usage.hiddenCount);
</script>

<template>
	<div data-test-id="mcp-server-usage-notice">
		<N8nText tag="p" size="medium">
			{{
				i18n.baseText(`mcpServers.usage.${props.kind}`, {
					adjustToNumber: count,
					interpolate: { count: String(count) },
				})
			}}
		</N8nText>
		<ul :class="$style.servers">
			<li
				v-for="server in props.usage.servers"
				:key="server.id"
				data-test-id="mcp-server-usage-server"
			>
				<N8nText bold>{{ server.name }}</N8nText>
			</li>
			<li v-if="props.usage.hiddenCount > 0" data-test-id="mcp-server-usage-hidden">
				<N8nText color="text-light">
					{{
						i18n.baseText('mcpServers.usage.hidden', {
							adjustToNumber: props.usage.hiddenCount,
							interpolate: { count: String(props.usage.hiddenCount) },
						})
					}}
				</N8nText>
			</li>
		</ul>
	</div>
</template>

<style module lang="scss">
.servers {
	margin: var(--spacing--3xs) 0 0;
	padding-inline-start: var(--spacing--lg);
	list-style: disc;
}
</style>
