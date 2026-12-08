<script setup lang="ts">
import type { McpServerConnectorTool, McpServerToolResponse } from '@n8n/api-types';
import { N8nText } from '@n8n/design-system';
import type { SlotToolConnectionItem } from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import { useConnectorAppearance } from '../composables/useConnectorAppearance';
import { isConnectorToolAllowed } from '../utils/connector-config';
import McpServerAddModal from './McpServerAddModal.vue';

// A connector for a person who cannot change the server: which tools AI clients get, and which
// the builders blocked. It changes nothing.
const props = defineProps<{
	tool: McpServerToolResponse | null;
}>();

const open = defineModel<boolean>('open', { required: true });

const NO_ITEMS: SlotToolConnectionItem[] = [];

const i18n = useI18n();
const { title } = useConnectorAppearance(() => props.tool);

const groups = computed(() => {
	const permissions = props.tool?.connector?.toolPermissions;
	const tools = props.tool?.connectorTools ?? [];
	if (!permissions) return { allowed: [], blocked: tools };
	const allowed: McpServerConnectorTool[] = [];
	const blocked: McpServerConnectorTool[] = [];
	for (const item of tools) {
		(isConnectorToolAllowed(permissions, item) ? allowed : blocked).push(item);
	}
	return { allowed, blocked };
});
const sections = computed(() => [
	{
		key: 'allowed',
		label: i18n.baseText('mcpServers.connectors.view.allowed', {
			interpolate: { count: String(groups.value.allowed.length) },
		}),
		tools: groups.value.allowed,
	},
	{
		key: 'blocked',
		label: i18n.baseText('mcpServers.connectors.view.blocked', {
			interpolate: { count: String(groups.value.blocked.length) },
		}),
		tools: groups.value.blocked,
	},
]);
</script>

<template>
	<McpServerAddModal
		v-model:open="open"
		step="configure"
		:title="title"
		:items="NO_ITEMS"
		:categories="['mcp']"
		:stable-height="false"
		data-test-id="mcp-connector-view-modal"
	>
		<template #configure>
			<div :class="$style.content">
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('mcpServers.connectors.view.hint') }}
				</N8nText>
				<section
					v-for="section in sections"
					:key="section.key"
					:class="$style.section"
					:data-test-id="`mcp-connector-view-${section.key}`"
				>
					<N8nText size="small" bold>{{ section.label }}</N8nText>
					<ul v-if="section.tools.length > 0" :class="$style.tools">
						<li v-for="item in section.tools" :key="item.name" :class="$style.tool">
							<code>{{ item.name }}</code>
							<N8nText v-if="item.description" size="small" color="text-light">
								{{ item.description }}
							</N8nText>
						</li>
					</ul>
				</section>
			</div>
		</template>
	</McpServerAddModal>
</template>

<style lang="scss" module>
.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.tools {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	margin: 0;
	padding: 0;
	list-style: none;
}

.tool {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);

	code {
		font-family: var(--font-family--monospace);
		font-size: var(--font-size--2xs);
	}
}
</style>
