<script setup lang="ts">
import type { McpRegistryServerResponse, McpServerToolResponse } from '@n8n/api-types';
import { N8nIcon } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import McpServerConnectorCard from './McpServerConnectorCard.vue';
import McpServerConnectorQuickPicks from './McpServerConnectorQuickPicks.vue';
import McpServerPanel from './McpServerPanel.vue';

// The connectors of a server: each one brings the tools of an app, with its own account and
// permissions, so it gets a card and a panel of its own.
defineProps<{
	connectors: McpServerToolResponse[];
	/** The popular apps of the MCP registry, for a server without connectors. */
	quickPickServers: McpRegistryServerResponse[];
	showQuickPicks: boolean;
	canUpdate: boolean;
}>();

const emit = defineEmits<{
	open: [tool: McpServerToolResponse];
	add: [];
	select: [server: McpRegistryServerResponse];
}>();

const i18n = useI18n();
</script>

<template>
	<McpServerPanel
		:header="i18n.baseText('mcpServers.connectors.title')"
		:description="i18n.baseText('mcpServers.connectors.hint')"
		data-test-id="mcp-server-connectors-panel"
	>
		<McpServerConnectorQuickPicks
			v-if="showQuickPicks"
			:servers="quickPickServers"
			@select="emit('select', $event)"
			@browse="emit('add')"
		/>
		<div v-else :class="$style.cards" data-test-id="mcp-server-connector-cards">
			<McpServerConnectorCard
				v-for="tool in connectors"
				:key="tool.id"
				:tool="tool"
				:disabled="!canUpdate"
				@click="emit('open', tool)"
			/>
			<button
				v-if="canUpdate"
				type="button"
				:class="$style.add"
				data-test-id="mcp-server-add-connector"
				data-attr="mcp-server-add-connector"
				@click="emit('add')"
			>
				<N8nIcon icon="plus" :size="16" />
				{{ i18n.baseText('mcpServers.connectors.add') }}
			</button>
		</div>
	</McpServerPanel>
</template>

<style lang="scss" module>
.cards {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--xs);
}

.add {
	display: flex;
	align-items: center;
	justify-content: center;
	gap: var(--spacing--3xs);
	width: 18rem;
	min-height: var(--spacing--3xl);
	padding: var(--spacing--xs) var(--spacing--sm);
	color: var(--color--text--tint-1);
	background: none;
	border: var(--border-width) dashed var(--border-color);
	border-radius: var(--radius);
	font-size: var(--font-size--sm);
	cursor: pointer;

	&:hover {
		color: var(--color--text);
		border-color: var(--border-color--strong);
	}

	&:focus-visible {
		outline: var(--focus--border-width) solid var(--focus--outline-color);
		outline-offset: var(--spacing--5xs);
	}
}
</style>
