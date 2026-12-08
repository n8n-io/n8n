<script setup lang="ts">
import type { McpRegistryServerResponse } from '@n8n/api-types';
import type {
	SlotNodeConnectionItem,
	SlotToolConnectionItem,
	SlotToolsConnectionCreateAction,
} from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import { popularFirst } from '../utils/connector-config';
import McpServerAddModal from './McpServerAddModal.vue';

// The catalog of the MCP registry. Each server is a node type, so the shared picker shows its icon.
// The first row adds an MCP server that is not in the catalog, by its URL.
const props = defineProps<{
	servers: McpRegistryServerResponse[];
	loading: boolean;
	/** The registry nodes of the connectors of the server. Their apps show as added. */
	addedNodeTypes: string[];
}>();

const open = defineModel<boolean>('open', { required: true });

const emit = defineEmits<{
	select: [server: McpRegistryServerResponse];
	create: [];
}>();

const i18n = useI18n();

// The popular apps come first. An app can have more than one connector, for example one for
// each account, so an added app stays open to a new setup.
const items = computed<SlotNodeConnectionItem[]>(() =>
	popularFirst(props.servers).map((server) => ({
		kind: 'node',
		id: server.slug,
		nodeTypeName: server.nodeTypeName,
		title: server.title,
		description: server.tagline,
		status: props.addedNodeTypes.includes(server.nodeTypeName) ? 'connected' : 'none',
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
		:connected-label="() => i18n.baseText('mcpServers.connectors.picker.added')"
		keep-item-order
		data-test-id="mcp-connector-picker"
		@select="onSelect"
		@create="onCreate"
	/>
</template>
