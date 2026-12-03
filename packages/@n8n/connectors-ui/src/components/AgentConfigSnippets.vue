<script setup lang="ts">
import { N8nCodeBlock, N8nCopyInput, N8nTabs, N8nText } from '@n8n/design-system';
import { computed, ref } from 'vue';

import type { MessageKey } from '@/i18n';
import { t } from '@/i18n';

const props = defineProps<{
	url: string;
	/** With a token, the snippets send it in the Authorization header instead of signing in. */
	token?: string | null;
}>();

const SERVER_NAME = 'n8n-connectors';

type Client = 'opencode' | 'claudeCode' | 'cursor' | 'claudeDesktop' | 'inspector';

interface Snippet {
	client: Client;
	title: MessageKey;
	hint: MessageKey;
	code: string;
	language: string;
}

const selected = ref<Client>('opencode');

const authHeader = computed(() => (props.token ? `Bearer ${props.token}` : null));

const json = (value: unknown) => JSON.stringify(value, null, 2);
const withHeaders = <T extends object>(entry: T) =>
	authHeader.value ? { ...entry, headers: { Authorization: authHeader.value } } : entry;

const snippets = computed<Snippet[]>(() => {
	const list: Snippet[] = [
		{
			client: 'opencode',
			title: 'snippets.opencode.title',
			hint: 'snippets.opencode.hint',
			language: 'json',
			code: json({ mcp: { [SERVER_NAME]: withHeaders({ type: 'remote', url: props.url }) } }),
		},
		{
			client: 'claudeCode',
			title: 'snippets.claudeCode.title',
			hint: 'snippets.claudeCode.hint',
			language: 'bash',
			code: authHeader.value
				? `claude mcp add --transport http ${SERVER_NAME} ${props.url} --header "Authorization: ${authHeader.value}"`
				: `claude mcp add --transport http ${SERVER_NAME} ${props.url}`,
		},
		{
			client: 'cursor',
			title: 'snippets.cursor.title',
			hint: 'snippets.cursor.hint',
			language: 'json',
			code: json({ mcpServers: { [SERVER_NAME]: withHeaders({ url: props.url }) } }),
		},
	];
	// Claude Desktop and MCP Inspector sign in through the browser. Token setups use the clients above.
	if (authHeader.value) return list;
	return [
		...list,
		{
			client: 'claudeDesktop',
			title: 'snippets.claudeDesktop.title',
			hint: 'snippets.claudeDesktop.hint',
			language: 'json',
			code: json({
				mcpServers: { [SERVER_NAME]: { command: 'npx', args: ['mcp-remote', props.url] } },
			}),
		},
		{
			client: 'inspector',
			title: 'snippets.inspector.title',
			hint: 'snippets.inspector.hint',
			language: 'bash',
			code: 'npx @modelcontextprotocol/inspector',
		},
	];
});

const tabs = computed(() =>
	snippets.value.map((snippet) => ({ value: snippet.client, label: t(snippet.title) })),
);
const current = computed(
	() => snippets.value.find((snippet) => snippet.client === selected.value) ?? snippets.value[0],
);
</script>

<template>
	<div :class="$style.snippets" data-test-id="agent-snippets">
		<N8nTabs v-model="selected" :options="tabs" show-border />
		<N8nText size="small" color="text-light" data-test-id="agent-snippet-hint">
			{{ t(current.hint) }}
		</N8nText>
		<N8nCodeBlock
			:key="current.client"
			:code="current.code"
			:language="current.language"
			:collapsed="false"
			data-test-id="agent-snippet-code"
		/>
		<div v-if="current.client === 'inspector'" :class="$style.inspector">
			<N8nCopyInput :value="url" :label="t('snippets.inspector.url')" size="medium" />
			<N8nCopyInput
				:value="t('snippets.inspector.transportValue')"
				:label="t('snippets.inspector.transport')"
				size="medium"
			/>
		</div>
	</div>
</template>

<style module>
.snippets {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	min-width: 0;
}

.inspector {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}
</style>
