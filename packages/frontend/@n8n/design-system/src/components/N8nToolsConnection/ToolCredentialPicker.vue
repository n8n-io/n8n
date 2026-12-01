<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue';
import N8nButton from '../N8nButton';
import { N8nDropdownMenu, type DropdownMenuItemProps } from '../N8nDropdownMenu';
import N8nIcon from '../N8nIcon';
import N8nIconButton from '../N8nIconButton';
import N8nSpinner from '../N8nSpinner';
import N8nTooltip from '../N8nTooltip';
import { useI18n } from '@n8n/i18n';
import { AI_GATEWAY_MANAGED_TAG } from '@n8n/api-types';
import {
	hasToolConnection,
	TOOL_CONNECTION_CREDENTIAL_ADAPTER_KEY,
	type ToolConnectionCredentialAdapter,
	type ToolConnectionItem,
	type ToolCredentialRef,
} from './types';

const props = withDefaults(
	defineProps<{
		item: ToolConnectionItem;
		credentials: ToolCredentialRef[];
		connectVariant?: 'solid' | 'brand' | 'outline';
		teleported?: boolean;
		showConnectedIcon?: boolean;
		/** Let a parent restore focus after the menu closes. */
		suppressCloseAutoFocus?: boolean;
		adapter?: ToolConnectionCredentialAdapter | null;
	}>(),
	{
		connectVariant: 'solid',
		teleported: true,
		showConnectedIcon: true,
	},
);

const emit = defineEmits<{
	'select-credential': [item: ToolConnectionItem, authType: string, credentialId: string];
	'credential-dropdown-open': [item: ToolConnectionItem];
	'credential-dropdown-close': [item: ToolConnectionItem];
	'first-credential-connect': [item: ToolConnectionItem];
	'new-credential-connect': [item: ToolConnectionItem];
}>();

const i18n = useI18n();

const injectedAdapter = inject(TOOL_CONNECTION_CREDENTIAL_ADAPTER_KEY, null);
const adapter = computed(() => props.adapter ?? injectedAdapter);

const isOpen = ref(false);
const searchQuery = ref('');

function open() {
	if (props.item.status !== 'connecting') isOpen.value = true;
}
defineExpose({ open });

const aiGatewayRef = computed(() => props.credentials.find((credential) => credential.aiGateway));
const ownRefs = computed(() => props.credentials.filter((credential) => !credential.aiGateway));
const isAiGatewayOnly = computed(
	() => aiGatewayRef.value !== undefined && ownRefs.value.length === 0,
);
const isAiGatewaySelected = computed(
	() => aiGatewayRef.value?.credentialId === AI_GATEWAY_MANAGED_TAG,
);
const aiGatewayLabel = computed(() => i18n.baseText('aiGateway.credentialMode.n8nConnect.title'));

function pickAiGateway() {
	if (aiGatewayRef.value)
		emit('select-credential', props.item, aiGatewayRef.value.authType, AI_GATEWAY_MANAGED_TAG);
}

const selectedCredentialIds = computed(() =>
	ownRefs.value.map((c) => c.credentialId).filter((id): id is string => Boolean(id)),
);

const availableCredentials = computed(() => {
	const credentialAdapter = adapter.value;
	if (!credentialAdapter) return [];
	return ownRefs.value.flatMap((cred) =>
		credentialAdapter.getCredentialsByType(cred.authType).map((c) => ({
			id: c.id,
			name: c.name,
			authType: cred.authType,
			authDisplayName: cred.displayName,
		})),
	);
});

const statusLabel = computed(() => {
	if (isAiGatewaySelected.value) return aiGatewayLabel.value;
	const selected = availableCredentials.value.find((credential) =>
		selectedCredentialIds.value.includes(credential.id),
	);
	if (selected) return selected.name;
	if (props.item.status === 'connected') {
		return i18n.baseText('tools.connection.action.connected');
	}
	if (props.item.status === 'disconnected') {
		return i18n.baseText('tools.connection.action.reconnect');
	}
	return '';
});

type CredentialMenuData = {
	action: 'select' | 'edit' | 'create';
	authType?: string;
	credentialId?: string;
	authDisplayName?: string;
};

const creatableCredentials = computed(() =>
	ownRefs.value.filter(
		(credential, index, credentials) =>
			credentials.findIndex(({ authType }) => authType === credential.authType) === index,
	),
);

const credentialMenuItems = computed<Array<DropdownMenuItemProps<string, CredentialMenuData>>>(
	() => {
		const query = searchQuery.value.trim().toLowerCase();
		const items: Array<DropdownMenuItemProps<string, CredentialMenuData>> =
			availableCredentials.value
				.filter((credential) => !query || credential.name.toLowerCase().includes(query))
				.map((credential) => ({
					id: `select:${credential.authType}:${credential.id}`,
					label: credential.name,
					testId: 'tool-credential-picker-row',
					checked: selectedCredentialIds.value.includes(credential.id),
					data: {
						action: 'select',
						authType: credential.authType,
						credentialId: credential.id,
						...(credential.authDisplayName ? { authDisplayName: credential.authDisplayName } : {}),
					},
				}));
		if (aiGatewayRef.value && aiGatewayLabel.value.toLowerCase().includes(query)) {
			items.unshift({
				id: AI_GATEWAY_MANAGED_TAG,
				label: aiGatewayLabel.value,
				checked: isAiGatewaySelected.value,
				icon: { type: 'icon', value: 'wallet' },
				testId: 'tool-credential-picker-ai-gateway-row',
			});
		}
		for (const item of [...items]) {
			if (item.data?.action !== 'select') continue;
			items.push({
				id: `edit:${item.id}`,
				label: i18n.baseText('tools.connection.credentialPicker.edit', {
					interpolate: { name: item.label },
				}),
				icon: { type: 'icon', value: 'square-pen' },
				testId: 'tool-credential-picker-edit-row',
				data: { ...item.data, action: 'edit' },
			});
		}
		if (creatableCredentials.value[0]) {
			items.push({
				id: `create:${creatableCredentials.value[0].authType}`,
				label: i18n.baseText('tools.connection.credentialPicker.create'),
				icon: { type: 'icon', value: 'plus' },
				testId: 'tool-credential-picker-create',
				divided: items.length > 0,
				data: { action: 'create', authType: creatableCredentials.value[0].authType },
			});
		}
		return items;
	},
);

watch(isOpen, (open) => {
	if (open) {
		emit('credential-dropdown-open', props.item);
	} else {
		searchQuery.value = '';
		emit('credential-dropdown-close', props.item);
	}
});

function pickCredential(itemId: string) {
	if (itemId === AI_GATEWAY_MANAGED_TAG) return pickAiGateway();
	const credential = credentialMenuItems.value.find((item) => item.id === itemId)?.data;
	if (!credential) return;
	if (credential.action === 'create') {
		createCredential(credential.authType ?? '', 'dropdown');
	} else if (credential.action === 'edit' && credential.credentialId) {
		editCredential(credential.credentialId);
	} else if (credential.action === 'select' && credential.authType && credential.credentialId) {
		emit('select-credential', props.item, credential.authType, credential.credentialId);
	}
}

function createCredential(authType: string, source: 'direct' | 'dropdown') {
	if (!authType) return;
	if (source === 'direct') {
		emit('first-credential-connect', props.item);
	} else {
		emit('new-credential-connect', props.item);
	}
	const credentialTypes =
		creatableCredentials.value.length > 1
			? creatableCredentials.value.map((credential) => credential.authType)
			: undefined;

	adapter.value?.openNewCredential(authType, props.item, credentialTypes);
	isOpen.value = false;
}

function editCredential(credentialId: string) {
	adapter.value?.openExistingCredential(credentialId);
	isOpen.value = false;
}
</script>

<template>
	<span
		v-if="item.status === 'connecting'"
		:class="$style.statusMarker"
		data-test-id="tool-credential-picker-trigger-connecting"
	>
		<N8nSpinner size="small" />
		{{ i18n.baseText('tools.connection.action.connecting') }}
	</span>
	<span
		v-else-if="isAiGatewayOnly && item.status === 'connected'"
		:class="$style.statusMarker"
		data-test-id="tool-credential-picker-ai-gateway-connected"
	>
		<N8nIcon v-if="showConnectedIcon" icon="check" :size="12" :class="$style.statusIconConnected" />
		{{ aiGatewayLabel }}
	</span>
	<N8nButton
		v-else-if="isAiGatewayOnly && !hasToolConnection(item.status)"
		:variant="connectVariant"
		size="small"
		data-test-id="tool-credential-picker-ai-gateway"
		@click="pickAiGateway"
	>
		{{ i18n.baseText('tools.connection.action.connect') }}
	</N8nButton>
	<N8nDropdownMenu
		v-else-if="
			hasToolConnection(item.status) ||
			aiGatewayRef !== undefined ||
			availableCredentials.length > 0 ||
			creatableCredentials.length > 1
		"
		v-model="isOpen"
		:items="credentialMenuItems"
		:teleported="teleported"
		:search-placeholder="i18n.baseText('tools.connection.credentialPicker.search')"
		:empty-text="i18n.baseText('tools.connection.credentialPicker.noResults')"
		content-test-id="tool-credential-picker"
		placement="bottom-end"
		width="260px"
		searchable
		:suppress-close-auto-focus="suppressCloseAutoFocus"
		@search="searchQuery = $event"
		@select="pickCredential"
	>
		<template #trigger>
			<N8nButton
				v-if="item.status === 'disconnected'"
				variant="ghost"
				size="small"
				data-test-id="tool-credential-picker-trigger-disconnected"
			>
				<N8nIcon icon="circle-x" :size="14" :class="$style.statusIconDisconnected" />
				<span :class="$style.statusLabel" :title="statusLabel">{{ statusLabel }}</span>
				<N8nIcon icon="chevron-down" :size="12" />
			</N8nButton>
			<N8nButton
				v-else-if="hasToolConnection(item.status)"
				variant="ghost"
				size="small"
				:data-test-id="`tool-credential-picker-trigger-${item.status}`"
			>
				<N8nIcon
					v-if="showConnectedIcon"
					icon="check"
					:size="12"
					:class="$style.statusIconConnected"
				/>
				<span :class="$style.statusLabel" :title="statusLabel">{{ statusLabel }}</span>
			</N8nButton>
			<N8nButton
				v-else
				:variant="connectVariant"
				size="small"
				data-test-id="tool-credential-picker-trigger-connect"
			>
				<span>{{ i18n.baseText('tools.connection.action.connect') }}</span>
			</N8nButton>
		</template>

		<template #item-label="{ item, ui }">
			<span :class="[$style.rowLabel, ui.class]">
				{{ item.label }}
				<small
					v-if="
						item.data?.action === 'select' &&
						creatableCredentials.length > 1 &&
						item.data.authDisplayName
					"
					:class="$style.authLabel"
				>
					{{ item.data.authDisplayName }}
				</small>
			</span>
		</template>
		<template #item-trailing="{ item, ui }">
			<N8nTooltip
				v-if="item.data?.action === 'select'"
				:content="i18n.baseText('generic.edit')"
				as-child
			>
				<N8nIconButton
					:class="[ui.class, $style.itemIcon]"
					:aria-label="i18n.baseText('generic.edit')"
					icon="square-pen"
					icon-size="medium"
					size="xsmall"
					variant="ghost"
					data-test-id="tool-credential-picker-edit"
					@click.stop="item.data.credentialId && editCredential(item.data.credentialId)"
				/>
			</N8nTooltip>
		</template>
	</N8nDropdownMenu>
	<N8nButton
		v-else
		:variant="connectVariant"
		size="small"
		data-test-id="tool-credential-picker-trigger-connect"
		@click="createCredential(creatableCredentials[0]?.authType ?? '', 'direct')"
	>
		<span>{{ i18n.baseText('tools.connection.action.connect') }}</span>
	</N8nButton>
</template>

<style lang="scss" module>
.triggerCaret {
	margin-left: var(--spacing--4xs);
}

.statusMarker {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--3xs);
	padding: var(--spacing--4xs) var(--spacing--3xs);
	color: var(--color--text--tint-1);
	font-size: var(--font-size--2xs);
	white-space: nowrap;
}

.statusLabel {
	max-width: 180px;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.itemIcon {
	opacity: 0;
	pointer-events: none;
	color: var(--text-color--subtle);
}

:global([role='menuitem']:hover) .itemIcon,
:global([role='menuitem'][data-virtual-highlighted]) .itemIcon,
:global([role='menuitem']:focus-within) .itemIcon {
	opacity: 1;
	pointer-events: auto;
}

.statusIconConnected,
.statusIconDisconnected {
	flex-shrink: 0;
}

.statusIconConnected {
	color: var(--color--success);
}

.statusIconDisconnected {
	color: var(--color--danger);
}

.rowLabel {
	display: flex;
	flex-direction: column;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.authLabel {
	color: var(--color--text--tint-1);
	font-size: var(--font-size--3xs);
}
</style>
