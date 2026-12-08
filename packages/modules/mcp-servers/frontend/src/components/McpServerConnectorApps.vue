<script setup lang="ts">
import type { McpServerConnectorApp } from '@n8n/api-types';
import { N8nIcon, N8nText, N8nTooltip } from '@n8n/design-system';
import { capabilities, capabilityRegistry, componentRegistry } from '@n8n/frontend-module-sdk';
import { computed, watch } from 'vue';

// The apps that the connectors of a server bring in, as icons on its card.
const props = defineProps<{
	apps: McpServerConnectorApp[];
}>();

const SHOWN = 4;

const NodeTypeIcon = computed(() => componentRegistry.get('node-type-icon'));

const shown = computed(() => {
	const nodeTypes = capabilityRegistry.tryUse(capabilities.typeDescriptions)?.nodeTypes() ?? [];
	return props.apps.slice(0, SHOWN).map((app) => ({
		app,
		nodeType: app.nodeTypeName
			? (nodeTypes.find(({ name }) => name === app.nodeTypeName) ?? null)
			: null,
	}));
});
const hidden = computed(() => Math.max(0, props.apps.length - SHOWN));
const names = computed(() => props.apps.map(({ title }) => title).join(', '));

// Only a registry app needs the node types, for its icon.
watch(
	() => props.apps.some(({ nodeTypeName }) => nodeTypeName),
	(needed) => {
		if (!needed) return;
		void capabilityRegistry
			.tryUse(capabilities.typeDescriptions)
			?.load()
			.catch(() => undefined);
	},
	{ immediate: true },
);
</script>

<template>
	<N8nTooltip :content="names" placement="top">
		<span :class="$style.apps" :aria-label="names" data-test-id="mcp-server-card-apps">
			<span
				v-for="{ app, nodeType } in shown"
				:key="app.nodeTypeName ?? app.title"
				:class="$style.app"
			>
				<component
					:is="NodeTypeIcon"
					v-if="NodeTypeIcon && nodeType"
					:node-type="nodeType"
					:size="14"
				/>
				<N8nIcon v-else icon="mcp" :size="14" />
			</span>
			<N8nText v-if="hidden > 0" size="xsmall" color="text-light">+{{ hidden }}</N8nText>
		</span>
	</N8nTooltip>
</template>

<style lang="scss" module>
.apps {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
}

.app {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	padding: var(--spacing--5xs);
	border: var(--border);
	border-radius: var(--radius);
	background-color: var(--background--surface);
	color: var(--color--text);
}
</style>
