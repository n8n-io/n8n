<script setup lang="ts">
import type { McpRegistryServerResponse } from '@n8n/api-types';
import type {
	SlotNodeConnectionItem,
	SlotToolConnectionItem,
	SlotToolsConnectionCreateAction,
} from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import McpServerAddModal from './McpServerAddModal.vue';

// The catalog of the MCP registry. Each server is a node type, so the shared picker shows its icon.
// The first row adds an MCP server that is not in the catalog, by its URL.
const props = defineProps<{
	servers: McpRegistryServerResponse[];
	loading: boolean;
}>();

const open = defineModel<boolean>('open', { required: true });

const emit = defineEmits<{
	select: [server: McpRegistryServerResponse];
	create: [];
}>();

const i18n = useI18n();

const items = computed<SlotNodeConnectionItem[]>(() =>
	props.servers.map((server) => ({
		kind: 'node',
		id: server.slug,
		nodeTypeName: server.nodeTypeName,
		title: server.title,
		description: server.tagline,
		status: 'none',
		category: 'mcp',
	})),
);

const createAction = computed<SlotToolsConnectionCreateAction>(() => ({
	label: i18n.baseText('mcpServers.connectors.custom.create'),
	description: i18n.baseText('mcpServers.connectors.custom.createDescription'),
	testId: 'mcp-connector-picker-custom',
}));

function onCreate() {
	open.value = false;
	emit('create');
}

function onSelect(item: SlotToolConnectionItem) {
	const server = props.servers.find(({ slug }) => slug === item.id);
	if (!server) return;
	open.value = false;
	emit('select', server);
}
</script>

<template>
	<McpServerAddModal
		v-model:open="open"
		step="select"
		:title="i18n.baseText('mcpServers.connectors.picker.title')"
		:search-placeholder="i18n.baseText('mcpServers.connectors.picker.search')"
		:no-results-message="i18n.baseText('mcpServers.connectors.picker.noResults')"
		:items="items"
		:categories="['mcp']"
		:create-action="createAction"
		:loading="loading"
		:connect-label="() => i18n.baseText('mcpServers.connectors.picker.add')"
		data-test-id="mcp-connector-picker"
		@select="onSelect"
		@create="onCreate"
	/>
</template>
