<script setup lang="ts">
import { useClipboard } from '@n8n/composables/useClipboard';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nButton,
	N8nCodeBlock,
	N8nCopyInput,
	N8nDropdownMenu,
	N8nIcon,
	N8nSettingsRow,
	N8nSettingsRowGroup,
	N8nText,
	type DropdownMenuItemProps,
} from '@n8n/design-system';
import {
	claudeAddConnectorUrl,
	getMcpClientCatalog,
	type McpClientId,
	type McpClientSetup,
	type McpSetupCategory,
} from '@n8n/frontend-utils/mcpClients';
import { useI18n } from '@n8n/i18n';
import { TELEMETRY_EVENT, type InferTelemetryProps } from '@n8n/telemetry';
import { computed, markRaw, ref, type Component } from 'vue';

import AntigravityIcon from '../assets/client-icons/antigravity.svg?component';
import ClaudeIcon from '../assets/client-icons/claude.svg?component';
import CodexIcon from '../assets/client-icons/codex.svg?component';
import CursorIcon from '../assets/client-icons/cursor.svg?component';
import DevinIcon from '../assets/client-icons/devin.svg?component';
import GeminiIcon from '../assets/client-icons/gemini.svg?component';
import OpenAiIcon from '../assets/client-icons/openai.svg?component';
import VsCodeIcon from '../assets/client-icons/vscode.svg?component';

const CLIENT_CLICKED =
	TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_CLICKED_CLIENT_ON_MCP_SERVER_SHARE_PAGE;
type ClientClickProps = InferTelemetryProps<typeof CLIENT_CLICKED>;

const UNVERIFIED_CLIENTS: McpClientId[] = ['mistral-vibe'];

const ICONS: Partial<Record<McpClientId, Component>> = {
	'claude-code': markRaw(ClaudeIcon),
	codex: markRaw(CodexIcon),
	'gemini-cli': markRaw(GeminiIcon),
	'claude-ai': markRaw(ClaudeIcon),
	chatgpt: markRaw(OpenAiIcon),
	antigravity: markRaw(AntigravityIcon),
	cursor: markRaw(CursorIcon),
	devin: markRaw(DevinIcon),
	vscode: markRaw(VsCodeIcon),
};

const props = defineProps<{
	server: { id: string; name: string; slug: string; serverUrl: string };
	surface: ClientClickProps['surface'];
}>();

const i18n = useI18n();
const telemetry = useTelemetry();
const toast = useToast();
const { copy } = useClipboard();

const catalog = computed(() =>
	getMcpClientCatalog(props.server.serverUrl, { serverName: props.server.slug }).map((group) => ({
		...group,
		clients: group.clients.filter((client) => !UNVERIFIED_CLIENTS.includes(client.id)),
	})),
);

const activeClientId = ref<McpClientId>('claude-ai');
const activeClient = computed(() =>
	catalog.value
		.flatMap((group) => group.clients)
		.find((client) => client.id === activeClientId.value),
);

type MenuItemData = { kind: 'header' } | { kind: 'client'; client: McpClientSetup };

const categoryLabels = computed<Record<McpSetupCategory, string>>(() => ({
	cli: i18n.baseText('mcpServers.share.category.cli'),
	web: i18n.baseText('mcpServers.share.category.web'),
	ide: i18n.baseText('mcpServers.share.category.ide'),
}));

const menuItems = computed<Array<DropdownMenuItemProps<string, MenuItemData>>>(() =>
	catalog.value.flatMap((group, index) => [
		{
			id: `header:${group.id}`,
			label: categoryLabels.value[group.id],
			disabled: true,
			divided: index > 0,
			data: { kind: 'header' },
		},
		...group.clients.map(
			(client): DropdownMenuItemProps<string, MenuItemData> => ({
				id: client.id,
				label: client.name,
				checked: client.id === activeClientId.value,
				data: { kind: 'client', client },
			}),
		),
	]),
);

function onSelectClient(id: string) {
	const client = catalog.value.flatMap((group) => group.clients).find((item) => item.id === id);
	if (client) activeClientId.value = client.id;
}

const oneClickLink = computed(() => {
	const client = activeClient.value;
	if (client?.id !== 'claude-ai') return client?.deepLink;
	return props.server.serverUrl.startsWith('https://')
		? claudeAddConnectorUrl(props.server.name, props.server.serverUrl)
		: undefined;
});

const oneClickDescription = computed(() =>
	activeClient.value?.id === 'claude-ai'
		? i18n.baseText('mcpServers.share.oneClick.claude')
		: i18n.baseText('mcpServers.share.oneClick.ide', {
				interpolate: { client: activeClient.value?.name ?? '' },
			}),
);

const serverUrlDescription = computed(() => {
	const client = activeClient.value;
	if (client?.id === 'claude-ai') return i18n.baseText('mcpServers.share.claude.steps');
	if (client?.id === 'chatgpt') return i18n.baseText('mcpServers.share.chatgpt.steps');
	return i18n.baseText('mcpServers.share.serverUrl.ide', {
		interpolate: { client: client?.name ?? '' },
	});
});

const signInCommand = computed(() => {
	const client = activeClient.value;
	if (client?.authCommand) return client.authCommand;
	return client?.id === 'gemini-cli' ? `/mcp auth ${props.server.slug}` : '/mcp';
});

const authDescription = computed(() =>
	activeClient.value?.authCommand
		? i18n.baseText('mcpServers.share.auth.description.command')
		: i18n.baseText('mcpServers.share.auth.description.inClient', {
				interpolate: { client: activeClient.value?.name ?? '' },
			}),
);

const configDescription = computed(() => {
	const client = activeClient.value;
	if (client?.id === 'antigravity') return i18n.baseText('mcpServers.share.configure.antigravity');
	if (client?.id === 'devin') return i18n.baseText('mcpServers.share.configure.devin');
	return i18n.baseText('mcpServers.share.configure.description', {
		interpolate: { client: client?.name ?? '' },
	});
});

const prompt = computed(() =>
	i18n.baseText('mcpServers.share.prompt.text', {
		interpolate: { name: props.server.name, url: props.server.serverUrl },
	}),
);

function track(client: McpClientId | 'any', method: ClientClickProps['method']) {
	telemetry.track(CLIENT_CLICKED, {
		server_id: props.server.id,
		client,
		method,
		surface: props.surface,
	});
}

async function copyPrompt() {
	await copy(prompt.value);
	toast.showMessage({ type: 'success', title: i18n.baseText('mcpServers.share.prompt.copied') });
	track('any', 'copy_prompt');
}
</script>

<template>
	<N8nSettingsRowGroup data-test-id="mcp-client-setup">
		<N8nSettingsRow
			:title="i18n.baseText('mcpServers.share.client.title')"
			:description="i18n.baseText('mcpServers.share.client.description')"
		>
			<template #action>
				<N8nDropdownMenu
					:items="menuItems"
					placement="bottom-end"
					data-test-id="mcp-client-setup-picker"
					@select="onSelectClient"
				>
					<template #trigger>
						<N8nButton
							variant="outline"
							size="medium"
							:aria-label="i18n.baseText('mcpServers.share.client.title')"
							data-test-id="mcp-client-setup-picker-trigger"
						>
							<span :class="$style.pickerTrigger">
								<component :is="ICONS[activeClientId]" :class="$style.brandIcon" />
								{{ activeClient?.name }}
								<N8nIcon icon="chevron-down" size="small" />
							</span>
						</N8nButton>
					</template>
					<template #item-leading="{ item }">
						<template v-if="item.data?.kind === 'client'">
							<component :is="ICONS[item.data.client.id]" :class="$style.brandIcon" />
						</template>
					</template>
					<template #item-label="{ item }">
						<span v-if="item.data?.kind === 'header'" :class="$style.category">
							{{ item.label }}
						</span>
						<N8nText v-else size="medium" color="text-dark" :class="$style.clientLabel">
							{{ item.label }}
						</N8nText>
					</template>
				</N8nDropdownMenu>
			</template>
		</N8nSettingsRow>

		<template v-if="activeClient?.category === 'cli'">
			<N8nSettingsRow
				layout="vertical"
				:show-divider="false"
				:title="
					i18n.baseText('mcpServers.share.install.title', {
						interpolate: { client: activeClient.name },
					})
				"
				:description="
					i18n.baseText('mcpServers.share.install.description', {
						interpolate: { client: activeClient.name },
					})
				"
				data-test-id="mcp-client-setup-install"
			>
				<template #action>
					<N8nCopyInput
						:class="$style.field"
						:value="activeClient.installCommand ?? ''"
						:label="activeClient.name"
						size="medium"
						@copy="track(activeClient.id, 'copy_command')"
					/>
				</template>
			</N8nSettingsRow>
			<N8nSettingsRow
				layout="vertical"
				:show-divider="false"
				:title="i18n.baseText('mcpServers.share.configure.manualTitle')"
				:description="configDescription"
			>
				<template #action>
					<N8nCodeBlock
						:class="$style.field"
						:code="activeClient.configSnippet ?? ''"
						:language="activeClient.id === 'codex' ? 'ini' : 'json'"
						data-test-id="mcp-client-setup-config"
						@copy="track(activeClient.id, 'copy_config')"
					/>
				</template>
			</N8nSettingsRow>
			<N8nSettingsRow
				layout="vertical"
				:show-divider="false"
				:title="i18n.baseText('mcpServers.share.auth.title')"
				:description="authDescription"
				data-test-id="mcp-client-setup-sign-in"
			>
				<template #action>
					<N8nCopyInput
						:class="$style.field"
						:value="signInCommand"
						:label="activeClient.name"
						size="medium"
						@copy="track(activeClient.id, 'copy_sign_in_command')"
					/>
				</template>
			</N8nSettingsRow>
		</template>

		<template v-else-if="activeClient">
			<N8nSettingsRow
				v-if="oneClickLink"
				:show-divider="false"
				:title="i18n.baseText('mcpServers.share.oneClick.title')"
				:description="oneClickDescription"
			>
				<template #action>
					<N8nButton
						variant="outline"
						size="medium"
						:href="oneClickLink"
						:target="activeClient.id === 'claude-ai' ? '_blank' : undefined"
						:rel="activeClient.id === 'claude-ai' ? 'noopener noreferrer' : undefined"
						data-test-id="mcp-client-setup-one-click"
						data-attr="mcp-client-setup-one-click"
						@click="track(activeClient.id, 'deep_link')"
					>
						<component :is="ICONS[activeClient.id]" :class="$style.brandIcon" />
						{{
							i18n.baseText('mcpServers.share.addTo', {
								interpolate: { client: activeClient.name },
							})
						}}
					</N8nButton>
				</template>
			</N8nSettingsRow>
			<N8nSettingsRow
				layout="vertical"
				:show-divider="false"
				:title="i18n.baseText('mcpServers.share.serverUrl')"
				:description="serverUrlDescription"
				:max-description-lines="3"
				data-test-id="mcp-client-setup-steps"
			>
				<template #action>
					<N8nCopyInput
						:class="$style.field"
						:value="server.serverUrl"
						:label="i18n.baseText('mcpServers.share.serverUrl')"
						size="medium"
						@copy="track(activeClient.id, 'copy_url')"
					/>
				</template>
			</N8nSettingsRow>
			<N8nSettingsRow
				v-if="activeClient.category === 'ide'"
				layout="vertical"
				:show-divider="false"
				:title="i18n.baseText('mcpServers.share.configure.title')"
				:description="configDescription"
			>
				<template #action>
					<N8nCodeBlock
						:class="$style.field"
						:code="activeClient.configSnippet ?? ''"
						language="json"
						data-test-id="mcp-client-setup-config"
						@copy="track(activeClient.id, 'copy_config')"
					/>
				</template>
			</N8nSettingsRow>
			<div :class="$style.notes">
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('mcpServers.share.oneClick.afterAdd') }}
				</N8nText>
				<N8nText v-if="activeClient.id === 'claude-ai'" size="small" color="text-light">
					{{ i18n.baseText('mcpServers.share.claude.plans') }}
				</N8nText>
				<N8nText v-if="activeClient.id === 'chatgpt'" size="small" color="text-light">
					{{ i18n.baseText('mcpServers.share.chatgpt.plans') }}
				</N8nText>
			</div>
		</template>

		<N8nSettingsRow
			layout="vertical"
			:title="i18n.baseText('mcpServers.share.prompt.title')"
			:description="i18n.baseText('mcpServers.share.prompt.description')"
			data-test-id="mcp-client-setup-prompt"
		>
			<template #action>
				<div :class="$style.field">
					<N8nCodeBlock :code="prompt" language="plaintext" :copyable="false" />
					<N8nButton
						variant="outline"
						size="medium"
						icon="copy"
						:class="$style.copyPrompt"
						:label="i18n.baseText('mcpServers.share.prompt.copy')"
						data-test-id="mcp-client-setup-copy-prompt"
						data-attr="mcp-client-setup-copy-prompt"
						@click="copyPrompt"
					/>
				</div>
			</template>
		</N8nSettingsRow>
	</N8nSettingsRowGroup>
</template>

<style lang="scss" module>
.pickerTrigger {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.clientLabel {
	white-space: nowrap;
}

.brandIcon {
	width: var(--spacing--sm);
	height: var(--spacing--sm);
	flex-shrink: 0;
}

.category {
	display: block;
	padding-block: var(--spacing--5xs);
	font-size: var(--font-size--3xs);
	font-weight: var(--font-weight--medium);
	text-transform: uppercase;
	color: var(--color--text--tint-1);
}

.field {
	width: 100%;
}

.notes {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	padding-bottom: var(--spacing--sm);
}

.copyPrompt {
	margin-top: var(--spacing--2xs);
}
</style>
