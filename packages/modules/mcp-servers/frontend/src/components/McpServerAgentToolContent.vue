<script setup lang="ts">
import type { McpServerToolResponse } from '@n8n/api-types';
import { N8nCallout, N8nSpinner, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import { brokenReasonText } from '../utils/tool-broken-reason';
import McpServerToolDescriptionField from './McpServerToolDescriptionField.vue';

const props = defineProps<{
	tool: McpServerToolResponse;
	canUpdate: boolean;
	showGenerate: boolean;
	drafting: boolean;
	generatingDescription: boolean;
	busy?: boolean;
}>();

const description = defineModel<string>('description', { required: true });

const emit = defineEmits<{
	'generate-description': [];
}>();

const i18n = useI18n();

const brokenText = computed(() => brokenReasonText(props.tool));
</script>

<template>
	<div :class="$style.container">
		<N8nCallout v-if="brokenText" theme="warning" data-test-id="mcp-tool-dialog-broken-callout">
			{{ brokenText }}
		</N8nCallout>

		<div v-if="drafting" :class="$style.drafting" data-test-id="mcp-tool-dialog-drafting">
			<N8nSpinner size="small" />
			<N8nText size="small" color="text-light">
				{{ i18n.baseText('mcpServers.tools.row.drafting') }}
			</N8nText>
		</div>

		<McpServerToolDescriptionField
			v-else-if="canUpdate"
			v-model="description"
			:label="i18n.baseText('agents.builder.subAgents.useWhen.label')"
			hide-hint
			:disabled="busy"
			:generating="generatingDescription"
			:can-generate="showGenerate"
			warn-when-empty
			test-id-prefix="mcp-tool-dialog"
			@generate="emit('generate-description')"
		/>

		<div v-else :class="$style.section">
			<N8nText tag="p" size="small" bold>
				{{ i18n.baseText('agents.builder.subAgents.useWhen.label') }}
			</N8nText>
			<N8nText
				tag="p"
				size="small"
				:color="tool.description ? 'text-dark' : 'text-light'"
				:class="$style.preWrap"
				data-test-id="mcp-tool-dialog-description-readonly"
			>
				{{ tool.description || i18n.baseText('mcpServers.tools.row.noDescription') }}
			</N8nText>
		</div>
	</div>
</template>

<style lang="scss" module>
.container {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.drafting {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.preWrap {
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}
</style>
