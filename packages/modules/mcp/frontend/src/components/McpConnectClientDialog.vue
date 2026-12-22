<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from '@n8n/i18n';
import type { BaseTextKey } from '@n8n/i18n';
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogDescription,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nDropdownMenu,
	N8nIcon,
	N8nLink,
	N8nItem,
	N8nItemGroup,
	N8nTabs,
	N8nText,
} from '@n8n/design-system';
import type { DropdownMenuItemProps, TabOptions } from '@n8n/design-system';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useMCPStore } from '../mcp.store';
import { getMcpClientCatalog } from '../mcp.clients.catalog';
import type { McpClientSetup } from '../mcp.clients.catalog';
import ConnectionParameter from './ConnectionParameter.vue';
import McpConfigSnippet from './McpConfigSnippet.vue';
import McpAccessTokenTab from './McpAccessTokenTab.vue';
import McpChatGptSetup from './McpChatGptSetup.vue';

const i18n = useI18n();
const telemetry = useTelemetry();
const mcpStore = useMCPStore();

// Prefer the backend's dedicated MCP server URL (falls back to the editor URL in
// the store), so every copied command/config and the token tab target the endpoint
// the instance actually exposes.
const serverUrl = computed(() => mcpStore.serverUrl);
const catalog = computed(() => getMcpClientCatalog(serverUrl.value));
const clientsById = computed(
	() =>
		new Map<string, McpClientSetup>(
			catalog.value.flatMap((group) => group.clients.map((client) => [client.id, client])),
		),
);

type ConnectMethod = 'oauth' | 'apiKey';
const activeMethod = ref<ConnectMethod>('oauth');
const methodTabs = computed<Array<TabOptions<ConnectMethod>>>(() => [
	{ label: i18n.baseText('settings.mcp.connectDialog.method.oauth'), value: 'oauth' },
	{ label: i18n.baseText('settings.mcp.connectDialog.method.apiKey'), value: 'apiKey' },
]);

// Experiment cleanup (175_surface_mcp_to_trial_users_v2): restore activeClientId = ref('n8n-werk').
const trial = capabilityRegistry.tryUse(capabilities.mcpTrial);
const isTrial = computed(() => trial?.isActive() ?? false);
const selectedClientId = ref('');
const activeClientId = computed(() => {
	if (isTrial.value) return selectedClientId.value;
	return clientsById.value.has(selectedClientId.value) ? selectedClientId.value : 'n8n-werk';
});
const isOtherClient = computed(() => activeClientId.value === 'other');
watch(
	() => mcpStore.connectPopoverOpen,
	(open) => {
		if (open && isTrial.value) {
			selectedClientId.value = '';
			activeMethod.value = 'oauth';
		}
	},
);
// EOF Experiment cleanup

const activeClient = computed(() => clientsById.value.get(activeClientId.value));

type MenuItemData =
	| { kind: 'header' }
	| { kind: 'client'; client: McpClientSetup }
	| { kind: 'other' };

// Grouped picker items: each category is a disabled, divided header item
// (non-selectable) followed by its clients; the active client carries `checked`.
const clientMenuItems = computed<Array<DropdownMenuItemProps<string, MenuItemData>>>(() => {
	const items: Array<DropdownMenuItemProps<string, MenuItemData>> = [];
	for (const group of catalog.value) {
		items.push({
			id: `header:${group.id}`,
			label: i18n.baseText(`settings.mcp.connectDialog.category.${group.id}` as BaseTextKey),
			disabled: true,
			divided: items.length > 0,
			data: { kind: 'header' },
		});
		for (const client of group.clients) {
			items.push({
				id: client.id,
				label: client.name,
				checked: client.id === activeClientId.value,
				data: { kind: 'client', client },
			});
		}
	}
	// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
	if (isTrial.value) {
		items.push({
			id: 'other',
			label: i18n.baseText('experiments.mcpTrial.picker.other'),
			checked: isOtherClient.value,
			divided: true,
			data: { kind: 'other' },
		});
	}
	// EOF Experiment cleanup
	return items;
});

const onSelectClient = (id: string) => {
	const item = clientMenuItems.value.find((menuItem) => menuItem.id === id);
	if (!item?.data || item.data.kind === 'header') return;
	// Experiment cleanup (175_surface_mcp_to_trial_users_v2): set activeClientId instead.
	selectedClientId.value = id;
	telemetry.track('User selected MCP client in connect dialog', { client: id });
};

const onOpenChange = (open: boolean) => {
	if (open) {
		mcpStore.openConnectPopover();
	} else {
		mcpStore.closeConnectPopover();
		mcpStore.resetCurrentUserMCPKey();
		activeMethod.value = 'oauth';
	}
};

// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
onBeforeUnmount(() => {
	if (isTrial.value && mcpStore.connectPopoverOpen) onOpenChange(false);
});
// EOF Experiment cleanup

const trackCopy = (parameter: string) => {
	telemetry.track('User copied MCP connection parameter', {
		parameter,
		source: 'connect-dialog',
	});
};

const handleTokenTabCopy = (type: 'serverUrl' | 'accessToken' | 'mcpJson') => {
	const itemMap = { serverUrl: 'server-url', accessToken: 'access-token', mcpJson: 'mcp-json' };
	trackCopy(itemMap[type]);
};

const installTitle = computed(() =>
	i18n.baseText('settings.mcp.connectDialog.install.title', {
		interpolate: { client: activeClient.value?.name ?? '' },
	}),
);
const installDescription = computed(() =>
	i18n.baseText('settings.mcp.connectDialog.install.description', {
		interpolate: { client: activeClient.value?.name ?? '' },
	}),
);
const authenticateDescription = computed(() =>
	activeClient.value?.authCommand
		? i18n.baseText('settings.mcp.connectDialog.authenticate.description.command')
		: i18n.baseText('settings.mcp.connectDialog.authenticate.description.mcpCommand', {
				interpolate: { client: activeClient.value?.name ?? '' },
			}),
);
const oneClickDescription = computed(() =>
	activeClient.value?.category === 'web'
		? i18n.baseText('settings.mcp.connectDialog.oneClick.description.web', {
				interpolate: { client: activeClient.value?.name ?? '' },
			})
		: i18n.baseText('settings.mcp.connectDialog.oneClick.description.ide', {
				interpolate: { client: activeClient.value?.name ?? '' },
			}),
);
const addButtonLabel = computed(() =>
	i18n.baseText('settings.mcp.connectDialog.oneClick.button', {
		interpolate: { client: activeClient.value?.name ?? '' },
	}),
);
const sharedConfigFileDescriptionKeys: Partial<Record<string, BaseTextKey>> = {
	'n8n-werk': 'settings.mcp.connectDialog.configure.n8nWerk.description',
	antigravity: 'settings.mcp.connectDialog.configure.antigravity.description',
	devin: 'settings.mcp.connectDialog.configure.devin.description',
};
const configureDescription = computed(() =>
	i18n.baseText(
		sharedConfigFileDescriptionKeys[activeClient.value?.id ?? ''] ??
			'settings.mcp.connectDialog.configure.description',
	),
);
const serverUrlDescription = computed(() => {
	// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
	if (isOtherClient.value) return i18n.baseText('experiments.mcpTrial.picker.otherDescription');
	// EOF Experiment cleanup
	if (activeClient.value?.id === 'nod') {
		return i18n.baseText('settings.mcp.connectDialog.serverUrl.nod.description');
	}
	return i18n.baseText('settings.mcp.connectDialog.serverUrl.description', {
		interpolate: { client: activeClient.value?.name ?? '' },
	});
});

const preferencesEntryPoints = capabilityRegistry.tryUse(capabilities.mcpPreferencesEntryPoints);
// Experiment cleanup (175_surface_mcp_to_trial_users_v2): restore the preferences prompt.
const showPreferencesPrompt = computed(
	() => !isTrial.value && !!preferencesEntryPoints?.entryPoint(),
);
const activeClientName = computed(() => activeClient.value?.name ?? '');
const pickerLabel = computed(() => {
	if (isOtherClient.value) return i18n.baseText('experiments.mcpTrial.picker.other');
	return activeClientName.value || i18n.baseText('experiments.mcpTrial.picker.placeholder');
});
// EOF Experiment cleanup
const preferencesPromptTitle = computed(() =>
	i18n.baseText('settings.mcp.connectDialog.preferences.title', {
		interpolate: { client: activeClientName.value },
	}),
);
const preferencesPromptDescription = computed(() =>
	i18n.baseText('settings.mcp.connectDialog.preferences.description', {
		interpolate: { client: activeClientName.value },
	}),
);

const onPreferencesPromptCopy = () => {
	preferencesEntryPoints?.trackPromptCopied(activeClientId.value);
};

const onPreferencesLinkClick = () => {
	preferencesEntryPoints?.trackEntryPointClicked('connect_dialog');
	onOpenChange(false);
};
</script>

<template>
	<N8nDialog
		:open="mcpStore.connectPopoverOpen"
		size="large"
		data-test-id="mcp-connect-dialog"
		@update:open="onOpenChange"
	>
		<N8nDialogHeader :class="$style.header">
			<div :class="$style['header-main']">
				<N8nDialogTitle>
					{{ i18n.baseText('settings.mcp.connectDialog.title') }}
				</N8nDialogTitle>
				<N8nDialogDescription :class="$style.description">
					{{ i18n.baseText('settings.mcp.connectDialog.description') }}
				</N8nDialogDescription>
				<N8nTabs
					:model-value="activeMethod"
					:options="methodTabs"
					:class="$style.tabs"
					data-test-id="mcp-connect-method-tabs"
					@update:model-value="activeMethod = $event"
				/>
			</div>
		</N8nDialogHeader>
		<N8nDialogBody :class="$style.body">
			<N8nItemGroup v-if="activeMethod === 'oauth'" :class="$style.group">
				<N8nItem
					:title="i18n.baseText('settings.mcp.connectDialog.yourClient.title')"
					:description="i18n.baseText('settings.mcp.connectDialog.yourClient.description')"
				>
					<template #actions>
						<N8nDropdownMenu
							:items="clientMenuItems"
							placement="bottom-end"
							max-height="min(var(--reka-dropdown-menu-content-available-height), 30rem)"
							:extra-popper-class="$style['picker-menu']"
							data-test-id="mcp-connect-client-picker"
							@select="onSelectClient"
						>
							<template #trigger>
								<!-- Experiment cleanup (175_surface_mcp_to_trial_users_v2): restore the default label. -->
								<N8nButton
									variant="outline"
									size="medium"
									:aria-label="
										isTrial
											? pickerLabel
											: i18n.baseText('settings.mcp.connectDialog.yourClient.title')
									"
									data-test-id="mcp-connect-client-picker-trigger"
									data-attr="mcp-connect-client-picker-trigger"
								>
									<span :class="$style['picker-trigger']">
										<component
											:is="activeClient.icon"
											v-if="activeClient?.icon"
											:class="$style['brand-icon']"
										/>
										<N8nIcon v-else icon="mcp" size="small" color="text-light" />
										{{ pickerLabel }}
										<N8nIcon icon="chevron-down" size="small" />
									</span>
								</N8nButton>
							</template>
							<template #item-leading="{ item }">
								<template v-if="item.data?.kind === 'client'">
									<component
										:is="item.data.client.icon"
										v-if="item.data.client.icon"
										:class="$style['brand-icon']"
									/>
									<N8nIcon v-else icon="mcp" size="large" color="text-light" />
								</template>
								<N8nIcon
									v-else-if="item.data?.kind === 'other'"
									icon="mcp"
									size="large"
									color="text-light"
								/>
							</template>
							<template #item-label="{ item }">
								<span v-if="item.data?.kind === 'header'" :class="$style.category">
									{{ item.label }}
								</span>
								<N8nText v-else size="medium" color="text-dark" :class="$style['client-label']">
									{{ item.label }}
								</N8nText>
							</template>
						</N8nDropdownMenu>
					</template>
				</N8nItem>

				<!-- CLI: one command adds the server (requires the client installed and
				     writes its config), OR edit the config file manually → Authenticate. -->
				<template v-if="activeClient?.category === 'cli'">
					<N8nItem
						orientation="vertical"
						data-divider="none"
						:title="installTitle"
						:description="installDescription"
					>
						<template #actions>
							<ConnectionParameter
								id="mcp-install-command"
								:class="$style['copy-field']"
								:label="''"
								:value="activeClient.installCommand ?? ''"
								@copy="trackCopy('install-command')"
							/>
						</template>
					</N8nItem>
					<N8nItem
						orientation="vertical"
						data-divider="none"
						:title="i18n.baseText('settings.mcp.connectDialog.configure.titleAlt')"
						:description="i18n.baseText('settings.mcp.connectDialog.configure.descriptionAlt')"
					>
						<template #actions>
							<McpConfigSnippet
								:class="$style['copy-field']"
								:value="activeClient.configSnippet ?? ''"
								:language="activeClient.id === 'codex' ? 'toml' : 'json'"
								@copy="trackCopy('config')"
							/>
						</template>
					</N8nItem>
					<N8nItem
						orientation="vertical"
						data-divider="none"
						:title="i18n.baseText('settings.mcp.connectDialog.authenticate.title')"
						:description="authenticateDescription"
					>
						<template #actions>
							<ConnectionParameter
								id="mcp-auth-command"
								:class="$style['copy-field']"
								:label="''"
								:value="activeClient.authCommand ?? '/mcp'"
								@copy="trackCopy('auth-command')"
							/>
						</template>
					</N8nItem>
				</template>

				<!-- ChatGPT has no one-click setup, so it gets numbered steps for its web and desktop apps. -->
				<McpChatGptSetup
					v-else-if="activeClient?.id === 'chatgpt'"
					:server-url="serverUrl"
					@copy="trackCopy"
				/>

				<!-- Web: one-click connector (when supported) + the mandatory server URL to paste in. -->
				<!-- Experiment cleanup (175_surface_mcp_to_trial_users_v2): remove isOtherClient. -->
				<template v-else-if="activeClient?.category === 'web' || isOtherClient">
					<N8nItem
						v-if="activeClient?.addUrl"
						data-divider="none"
						:title="i18n.baseText('settings.mcp.connectDialog.oneClick.title')"
						:description="oneClickDescription"
					>
						<template #actions>
							<N8nButton
								variant="outline"
								size="medium"
								:href="activeClient.addUrl"
								target="_blank"
								data-test-id="mcp-connect-one-click"
							>
								<component
									:is="activeClient.icon"
									v-if="activeClient.icon"
									:class="$style['brand-icon']"
								/>
								{{ addButtonLabel }}
							</N8nButton>
						</template>
					</N8nItem>
					<N8nItem
						orientation="vertical"
						data-divider="none"
						:title="i18n.baseText('settings.mcp.connectDialog.serverUrl')"
						:description="serverUrlDescription"
					>
						<template #actions>
							<ConnectionParameter
								id="mcp-web-server-url"
								:class="$style['copy-field']"
								:label="''"
								:value="serverUrl"
								@copy="trackCopy('server-url')"
							/>
						</template>
					</N8nItem>
				</template>

				<!-- IDE: one-click deep link (when supported) + manual config -->
				<template v-else-if="activeClient">
					<N8nItem
						v-if="activeClient.deepLink"
						data-divider="none"
						:title="i18n.baseText('settings.mcp.connectDialog.oneClick.title')"
						:description="oneClickDescription"
					>
						<template #actions>
							<N8nButton
								variant="outline"
								size="medium"
								:href="activeClient.deepLink"
								data-test-id="mcp-connect-one-click"
							>
								<component
									:is="activeClient.icon"
									v-if="activeClient.icon"
									:class="$style['brand-icon']"
								/>
								{{ addButtonLabel }}
							</N8nButton>
						</template>
					</N8nItem>
					<N8nItem
						orientation="vertical"
						data-divider="none"
						:title="i18n.baseText('settings.mcp.connectDialog.serverUrl')"
						:description="serverUrlDescription"
					>
						<template #actions>
							<ConnectionParameter
								id="mcp-server-url"
								:class="$style['copy-field']"
								:label="''"
								:value="serverUrl"
								@copy="trackCopy('server-url')"
							/>
						</template>
					</N8nItem>
					<N8nItem
						v-if="activeClient.configSnippet"
						orientation="vertical"
						data-divider="none"
						:title="i18n.baseText('settings.mcp.connectDialog.configure.title')"
						:description="configureDescription"
					>
						<template #actions>
							<McpConfigSnippet
								:class="$style['copy-field']"
								:value="activeClient.configSnippet ?? ''"
								@copy="trackCopy('config')"
							/>
						</template>
					</N8nItem>
				</template>

				<N8nItem
					v-if="showPreferencesPrompt && activeClient && activeClient.id !== 'chatgpt'"
					orientation="vertical"
					data-divider="none"
					data-test-id="mcp-connect-preferences-prompt"
				>
					<template #content>
						<div :class="$style['prompt-info']">
							<span :class="$style['prompt-title']">
								<N8nText step="sm" color="text-dark" bold>
									{{ preferencesPromptTitle }}
								</N8nText>
								<N8nText step="2xs" color="text-light">
									{{ i18n.baseText('settings.mcp.connectDialog.preferences.optional') }}
								</N8nText>
							</span>
							<N8nText step="sm" color="text-base">
								{{ preferencesPromptDescription }}
							</N8nText>
						</div>
					</template>
					<template #actions>
						<div :class="$style['copy-field']">
							<McpConfigSnippet
								wrap
								:value="i18n.baseText('settings.mcp.connectDialog.preferences.prompt')"
								language="text"
								@copy="onPreferencesPromptCopy"
							/>
							<N8nText tag="p" size="small" color="text-base" :class="$style['prompt-hint']">
								{{ i18n.baseText('settings.mcp.connectDialog.preferences.settingsHint') }}
								<N8nLink
									:to="{ name: VIEWS.SETTINGS_CONTEXT_PREFERENCES }"
									size="small"
									underline
									data-test-id="mcp-connect-preferences-link"
									data-attr="mcp-connect-preferences-link"
									@click="onPreferencesLinkClick"
								>
									{{ i18n.baseText('settings.mcp.connectDialog.preferences.settingsLink') }}
								</N8nLink>
							</N8nText>
						</div>
					</template>
				</N8nItem>
			</N8nItemGroup>

			<div v-else data-test-id="mcp-connect-token-setup">
				<McpAccessTokenTab :server-url="serverUrl" @copied="handleTokenTabCopy" />
			</div>
		</N8nDialogBody>
	</N8nDialog>
</template>

<style lang="scss" module>
.group {
	--n8n-item-group--shadow: none;
}

.header {
	border-bottom: var(--border);
	padding-block-end: 0;
}

/* One column so the title, description, and tabs stack. The header row
   otherwise lays its children out beside the close button. */
.header-main {
	display: flex;
	flex: 1 1 auto;
	flex-direction: column;
	gap: var(--spacing--2xs);
	min-width: 0;
	width: 100%;
}

.description {
	margin: 0;
}

.tabs {
	margin-top: var(--spacing--2xs);
}

.body {
	padding-block-start: var(--n8n-dialog-region--padding, var(--spacing--md));
}

.picker-trigger {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

/* Give the menu room so client names (e.g. "Claude Code") never wrap. */
.picker-menu {
	min-width: 15rem;
}

.client-label {
	white-space: nowrap;
}

.brand-icon {
	width: 1em;
	height: 1em;
	flex: 0 0 auto;
	font-size: var(--font-size--md);
}

.category {
	display: block;
	padding-block: var(--spacing--5xs);
	font-size: var(--font-size--3xs);
	font-weight: var(--font-weight--medium);
	letter-spacing: 0.06em;
	text-transform: uppercase;
	color: var(--color--text--tint-1);
}

/* Vertical settings rows hug the action to its content; the copy fields
   should span the full row width. */
.copy-field {
	width: 100%;
}

.prompt-info {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
}

.prompt-title {
	display: inline-flex;
	align-items: baseline;
	gap: var(--spacing--2xs);
}

.prompt-hint {
	margin-top: var(--spacing--2xs);
}
</style>
