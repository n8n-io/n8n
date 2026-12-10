<script setup lang="ts">
import type { McpServerToolResponse } from '@n8n/api-types';
import { N8nButton, N8nIcon, N8nPopover, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, ref } from 'vue';

import { MCP_SERVER_TOOL_COUNT_WARNING } from '../mcp-servers.constants';
import { exposedToolGroups } from '../utils/connector-config';

// How many tools AI clients see, and on click their exact names, as `tools/list` gives them.
const props = defineProps<{
	tools: McpServerToolResponse[];
}>();

const i18n = useI18n();
const open = ref(false);

const groups = computed(() => exposedToolGroups(props.tools));
const count = computed(() => groups.value.reduce((sum, group) => sum + group.names.length, 0));
const tooMany = computed(() => count.value > MCP_SERVER_TOOL_COUNT_WARNING);
</script>

<template>
	<N8nPopover v-model:open="open" width="320px" max-height="360px" align="start">
		<template #trigger>
			<N8nButton
				variant="ghost"
				size="small"
				:class="{ [$style.tooMany]: tooMany }"
				:aria-expanded="open"
				data-test-id="mcp-server-tool-count"
				data-attr="mcp-server-tool-preview"
			>
				{{
					i18n.baseText('mcpServers.server.capabilities.toolCount', {
						adjustToNumber: count,
						interpolate: { count: String(count) },
					})
				}}
				<N8nIcon :icon="open ? 'chevron-up' : 'chevron-down'" :size="14" />
			</N8nButton>
		</template>
		<template #content>
			<div :class="$style.content" data-test-id="mcp-server-tool-preview">
				<N8nText bold>{{ i18n.baseText('mcpServers.server.capabilities.preview.title') }}</N8nText>
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('mcpServers.server.capabilities.preview.hint') }}
				</N8nText>
				<section
					v-for="group in groups"
					:key="group.connector ?? ''"
					:class="$style.group"
					:data-test-id="`mcp-server-tool-preview-${group.connector ?? 'tools'}`"
				>
					<N8nText size="small" bold color="text-light">
						<template v-if="group.connector">
							{{ group.title ?? group.connector }}
							<code v-if="group.title" :class="$style.prefix">· {{ group.connector }}_</code>
						</template>
						<template v-else>
							{{ i18n.baseText('mcpServers.server.capabilities.preview.tools') }}
						</template>
					</N8nText>
					<ul :class="$style.names">
						<li v-for="name in group.names" :key="name">
							<code>{{ name }}</code>
						</li>
					</ul>
				</section>
			</div>
		</template>
	</N8nPopover>
</template>

<style lang="scss" module>
.tooMany {
	color: var(--text-color--warning);
}

.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	padding: var(--spacing--sm);
}

.group {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.prefix {
	font-family: var(--font-family--monospace);
	font-weight: var(--font-weight--regular);
}

.names {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	margin: 0;
	padding: 0;
	list-style: none;
	font-family: var(--font-family--monospace);
	font-size: var(--font-size--2xs);
	overflow-wrap: anywhere;
}
</style>
