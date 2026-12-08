<script setup lang="ts">
import type { McpRegistryServerResponse } from '@n8n/api-types';
import { N8nButton, N8nText } from '@n8n/design-system';
import { capabilities, capabilityRegistry, componentRegistry } from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { computed, onMounted } from 'vue';

// The Connectors row of a server without connectors. It says what a connector is for, and puts
// the apps that the MCP registry offers first one click from their setup.
const props = defineProps<{
	servers: McpRegistryServerResponse[];
}>();

const emit = defineEmits<{
	select: [server: McpRegistryServerResponse];
	browse: [];
}>();

const i18n = useI18n();
const NodeTypeIcon = computed(() => componentRegistry.get('node-type-icon'));

// Each server of the MCP registry is a node type, so the shell has its icon.
const apps = computed(() => {
	const nodeTypes = capabilityRegistry.tryUse(capabilities.typeDescriptions)?.nodeTypes() ?? [];
	return props.servers.map((server) => ({
		server,
		nodeType: nodeTypes.find(({ name }) => name === server.nodeTypeName) ?? null,
	}));
});

onMounted(() => {
	void capabilityRegistry
		.tryUse(capabilities.typeDescriptions)
		?.load()
		.catch(() => undefined);
});
</script>

<template>
	<div :class="$style.quickPicks" data-test-id="mcp-connector-quick-picks">
		<div :class="$style.copy">
			<N8nText bold>{{ i18n.baseText('mcpServers.connectors.quickPicks.title') }}</N8nText>
			<N8nText size="small" color="text-light">
				{{ i18n.baseText('mcpServers.connectors.quickPicks.description') }}
			</N8nText>
		</div>
		<div :class="$style.apps">
			<N8nButton
				v-for="{ server, nodeType } in apps"
				:key="server.slug"
				variant="outline"
				size="small"
				:data-test-id="`mcp-connector-quick-pick-${server.slug}`"
				:data-attr="`mcp-connector-quick-pick-${server.slug}`"
				@click="emit('select', server)"
			>
				<template v-if="NodeTypeIcon && nodeType" #icon>
					<component :is="NodeTypeIcon" :node-type="nodeType" :size="14" />
				</template>
				{{ server.title }}
			</N8nButton>
			<N8nButton
				variant="ghost"
				size="small"
				data-test-id="mcp-connector-quick-picks-browse"
				data-attr="mcp-connector-quick-picks-browse"
				@click="emit('browse')"
			>
				{{ i18n.baseText('mcpServers.connectors.quickPicks.browse') }}
			</N8nButton>
		</div>
	</div>
</template>

<style lang="scss" module>
.quickPicks {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	padding: var(--spacing--sm);
	border: var(--border);
	border-style: dashed;
	border-radius: var(--radius);
}

.copy {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.apps {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--2xs);
}
</style>
