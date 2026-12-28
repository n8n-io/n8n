<script setup lang="ts">
import type { McpServerUsage, McpServerUsageKind } from '@n8n/api-types';
import { N8nCallout } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

/** The list shows this many server names, then "and N more". */
const MAX_NAMES = 5;

const props = defineProps<{
	kind: McpServerUsageKind;
	usage: McpServerUsage;
}>();

const i18n = useI18n();

const total = computed(() => props.usage.servers.length + props.usage.hiddenCount);
/** One server that the person can see: the sentence names it, with no list. */
const onlyServer = computed(() =>
	total.value === 1 && props.usage.servers.length === 1 ? props.usage.servers[0] : null,
);
const shown = computed(() => props.usage.servers.slice(0, MAX_NAMES));
const more = computed(() => total.value - shown.value.length);
</script>

<template>
	<N8nCallout theme="warning" icon="triangle-alert" data-test-id="mcp-server-usage-notice">
		<template v-if="onlyServer">
			{{
				i18n.baseText(`mcpServers.usage.${props.kind}.one`, {
					interpolate: { name: onlyServer.name },
				})
			}}
		</template>
		<template v-else>
			{{
				i18n.baseText(`mcpServers.usage.${props.kind}.many`, {
					adjustToNumber: total,
					interpolate: { count: String(total) },
				})
			}}
			<ul :class="$style.servers">
				<li v-for="server in shown" :key="server.id" data-test-id="mcp-server-usage-server">
					{{ server.name }}
				</li>
				<li v-if="more > 0" data-test-id="mcp-server-usage-more">
					{{
						shown.length > 0
							? i18n.baseText('mcpServers.usage.more', { interpolate: { count: String(more) } })
							: i18n.baseText('mcpServers.usage.hiddenOnly', {
									interpolate: { count: String(more) },
								})
					}}
				</li>
			</ul>
		</template>
	</N8nCallout>
</template>

<style module lang="scss">
.servers {
	margin: var(--spacing--3xs) 0 0;
	padding-inline-start: var(--spacing--md);
	list-style: disc;
}
</style>
