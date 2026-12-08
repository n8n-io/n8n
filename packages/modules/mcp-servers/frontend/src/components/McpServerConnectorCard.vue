<script setup lang="ts">
import { AI_GATEWAY_MANAGED_TAG, type McpServerToolResponse } from '@n8n/api-types';
import { N8nIcon, N8nText } from '@n8n/design-system';
import { capabilities, capabilityRegistry, componentRegistry } from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { computed, onMounted } from 'vue';

import { allowedConnectorTools, titleFromUrl } from '../utils/connector-config';
import { brokenReasonText } from '../utils/tool-broken-reason';

// One connector on the Build tab: the app, the account that its calls run as, and how many of
// its tools AI clients get. The prefix is the start of each tool name that AI clients see.
const props = defineProps<{
	tool: McpServerToolResponse;
	/** A viewer sees the card, but cannot open the setup. */
	disabled?: boolean;
}>();

const emit = defineEmits<{
	click: [];
}>();

const i18n = useI18n();
const NodeTypeIcon = computed(() => componentRegistry.get('node-type-icon'));

const connector = computed(() => props.tool.connector);
const nodeTypeName = computed(() => connector.value?.metadata?.nodeTypeName);
const nodeType = computed(() => {
	const name = nodeTypeName.value;
	if (!name) return null;
	const types = capabilityRegistry.tryUse(capabilities.typeDescriptions);
	return types?.nodeTypes().find((type) => type.name === name) ?? null;
});
/** The app: "Notion" for the registry node "Notion MCP", or else the host of the URL. */
const title = computed(() => {
	const registryTitle = nodeType.value?.displayName.replace(/\s+MCP$/, '');
	if (registryTitle) return registryTitle;
	const fromUrl = connector.value ? titleFromUrl(connector.value.url) : '';
	return fromUrl || props.tool.toolName;
});
const account = computed(() => {
	const credential = connector.value?.credential;
	if (!credential) return i18n.baseText('mcpServers.connectors.card.noSignIn');
	if (credential === AI_GATEWAY_MANAGED_TAG) {
		return i18n.baseText('mcpServers.connectors.card.gatewayCredits');
	}
	const name = props.tool.connectorCredentialName;
	return name ? i18n.baseText('mcpServers.connectors.card.runsAs', { interpolate: { name } }) : '';
});
/** The full second line, for a hover over a line that is cut off. */
const accountLine = computed(() =>
	account.value ? `${props.tool.toolName}_ · ${account.value}` : `${props.tool.toolName}_`,
);
const savedCount = computed(() => props.tool.connectorTools?.length ?? 0);
const allowedCount = computed(() => allowedConnectorTools(props.tool).length);
/** What needs the attention of a builder, if anything. */
const problem = computed(() => {
	const broken = brokenReasonText(props.tool);
	if (broken) return broken;
	return savedCount.value === 0 ? i18n.baseText('mcpServers.connectors.card.noTools') : null;
});

onMounted(() => {
	if (!nodeTypeName.value) return;
	void capabilityRegistry
		.tryUse(capabilities.typeDescriptions)
		?.load()
		.catch(() => undefined);
});
</script>

<template>
	<button
		type="button"
		:class="$style.card"
		:disabled="disabled"
		:data-tool-name="tool.toolName"
		data-test-id="mcp-connector-card"
		@click="emit('click')"
	>
		<span :class="$style.icon" aria-hidden="true">
			<component
				:is="NodeTypeIcon"
				v-if="NodeTypeIcon && nodeType"
				:node-type="nodeType"
				:size="20"
			/>
			<N8nIcon v-else icon="mcp" :size="20" />
		</span>
		<span :class="$style.body">
			<N8nText bold :class="$style.line">{{ title }}</N8nText>
			<N8nText size="small" color="text-light" :class="$style.line" :title="accountLine">
				<code :class="$style.prefix">{{ tool.toolName }}_</code>
				<template v-if="account"> · {{ account }}</template>
			</N8nText>
			<N8nText
				v-if="problem"
				size="small"
				color="warning"
				data-test-id="mcp-connector-card-problem"
			>
				<N8nIcon icon="triangle-alert" :size="12" /> {{ problem }}
			</N8nText>
			<N8nText v-else size="small" :class="$style.line" data-test-id="mcp-connector-card-count">
				{{
					i18n.baseText('mcpServers.connectors.card.toolsOn', {
						interpolate: { allowed: String(allowedCount), total: String(savedCount) },
					})
				}}
			</N8nText>
		</span>
	</button>
</template>

<style lang="scss" module>
.card {
	display: flex;
	align-self: stretch;
	align-items: flex-start;
	gap: var(--spacing--xs);
	width: 18rem;
	padding: var(--spacing--xs) var(--spacing--sm);
	text-align: start;
	background-color: var(--background--surface);
	border: var(--border);
	border-radius: var(--radius);
	cursor: pointer;

	&:hover:not(:disabled) {
		border-color: var(--border-color--strong);
	}

	&:focus-visible {
		outline: var(--focus--border-width) solid var(--focus--outline-color);
		outline-offset: var(--spacing--5xs);
	}

	&:disabled {
		cursor: default;
	}
}

.icon {
	display: flex;
	flex-shrink: 0;
	align-items: center;
	justify-content: center;
	padding-top: var(--spacing--5xs);
	color: var(--color--text);
}

.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	min-width: 0;
}

.line {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.prefix {
	font-family: var(--font-family--monospace);
}
</style>
