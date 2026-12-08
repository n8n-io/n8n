<script setup lang="ts">
import { computed, inject, nextTick, ref, watch } from 'vue';
import { N8nButton, N8nIcon, N8nInput, N8nPopover, N8nSpinner, N8nText } from '@n8n/design-system';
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
		connectVariant?: 'solid' | 'outline';
		teleported?: boolean;
		adapter?: ToolConnectionCredentialAdapter | null;
		showConnectedIcon?: boolean;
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
	'first-credential-connect': [item: ToolConnectionItem];
	'new-credential-connect': [item: ToolConnectionItem];
}>();

const i18n = useI18n();

const injectedAdapter = inject(TOOL_CONNECTION_CREDENTIAL_ADAPTER_KEY, null);
const adapter = computed(() => props.adapter ?? injectedAdapter);

const isOpen = ref(false);
const searchQuery = ref('');
const searchInputRef = ref<InstanceType<typeof N8nInput> | null>(null);

function open(): void {
	if (props.item.status !== 'connecting') isOpen.value = true;
}

defineExpose({ open });

// Gateway credits have no stored credential, so they get their own row; the
// lists below cover the own credential options only.
const aiGatewayRef = computed(() => props.credentials.find((ref) => ref.aiGateway));
const ownRefs = computed(() => props.credentials.filter((ref) => !ref.aiGateway));
const isAiGatewayOnly = computed(
	() => aiGatewayRef.value !== undefined && ownRefs.value.length === 0,
);
const isAiGatewaySelected = computed(
	() => aiGatewayRef.value?.credentialId === AI_GATEWAY_MANAGED_TAG,
);
const aiGatewayLabel = i18n.baseText('aiGateway.credentialMode.n8nConnect.title');
const showAiGatewayRow = computed(
	() =>
		aiGatewayRef.value !== undefined &&
		aiGatewayLabel.toLowerCase().includes(searchQuery.value.trim().toLowerCase()),
);

function pickAiGateway(): void {
	if (!aiGatewayRef.value) return;
	emit('select-credential', props.item, aiGatewayRef.value.authType, AI_GATEWAY_MANAGED_TAG);
	isOpen.value = false;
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

const selectedCredentialName = computed(() => {
	for (const credentialRef of ownRefs.value) {
		if (!credentialRef.credentialId) continue;
		const credential = adapter.value
			?.getCredentialsByType(credentialRef.authType)
			.find(({ id }) => id === credentialRef.credentialId);
		if (credential) return credential.name;
	}
	return undefined;
});

const statusLabel = computed(() => {
	if (isAiGatewaySelected.value) return aiGatewayLabel;
	if (selectedCredentialName.value) return selectedCredentialName.value;
	if (props.item.status === 'connected') return i18n.baseText('tools.connection.action.connected');
	if (props.item.status === 'disconnected')
		return i18n.baseText('tools.connection.action.reconnect');
	return '';
});

const filteredCredentials = computed(() => {
	const query = searchQuery.value.trim().toLowerCase();
	if (!query) return availableCredentials.value;
	return availableCredentials.value.filter((cred) => cred.name.toLowerCase().includes(query));
});

watch(isOpen, (open) => {
	if (open) {
		emit('credential-dropdown-open', props.item);
		searchQuery.value = '';
		void nextTick(() => {
			(searchInputRef.value?.$el as HTMLElement | undefined)
				?.querySelector('input')
				?.focus({ preventScroll: true });
		});
	}
});

function pickCredential(authType: string, credentialId: string) {
	emit('select-credential', props.item, authType, credentialId);
	isOpen.value = false;
}

const creatableCredentials = computed(() =>
	ownRefs.value.filter(
		(credential, index, credentials) =>
			credentials.findIndex(({ authType }) => authType === credential.authType) === index,
	),
);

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
		:class="[$style.statusPill, $style.aiGatewayStatus]"
		data-test-id="tool-credential-picker-ai-gateway-connected"
	>
		<N8nIcon
			v-if="showConnectedIcon"
			icon="check"
			:size="12"
			:class="$style.statusIconConnected"
			aria-hidden="true"
		/>
		<span :class="$style.statusLabel">{{ aiGatewayLabel }}</span>
	</span>
	<N8nButton
		v-else-if="isAiGatewayOnly && !hasToolConnection(item.status)"
		:variant="connectVariant"
		size="small"
		data-test-id="tool-credential-picker-ai-gateway"
		@click="pickAiGateway"
	>
		<span>{{ i18n.baseText('tools.connection.action.connect') }}</span>
	</N8nButton>
	<N8nPopover
		v-else-if="
			hasToolConnection(item.status) ||
			aiGatewayRef !== undefined ||
			availableCredentials.length > 0 ||
			creatableCredentials.length > 1
		"
		v-model:open="isOpen"
		side="bottom"
		align="end"
		:side-offset="6"
		:width="'260px'"
		:teleported="teleported"
		:z-index="2000"
		data-test-id="tool-credential-picker"
	>
		<template #trigger>
			<N8nButton
				v-if="item.status === 'disconnected'"
				variant="outline"
				size="small"
				:class="$style.disconnectedTrigger"
				data-test-id="tool-credential-picker-trigger-disconnected"
			>
				<N8nIcon
					icon="circle-x"
					:size="16"
					:class="$style.statusIconDisconnected"
					aria-hidden="true"
				/>
				<span :class="$style.statusLabel" :title="statusLabel">{{ statusLabel }}</span>
				<N8nIcon icon="chevron-down" :size="12" />
			</N8nButton>
			<button
				v-else-if="hasToolConnection(item.status)"
				type="button"
				:class="$style.statusPill"
				:data-test-id="`tool-credential-picker-trigger-${item.status}`"
			>
				<N8nIcon
					v-if="showConnectedIcon"
					icon="check"
					:size="12"
					:class="$style.statusIconConnected"
					aria-hidden="true"
				/>
				<span :class="$style.statusLabel" :title="statusLabel">{{ statusLabel }}</span>
				<N8nIcon icon="chevron-down" :size="12" />
			</button>
			<N8nButton
				v-else
				:variant="connectVariant"
				size="small"
				data-test-id="tool-credential-picker-trigger-connect"
			>
				<span>{{ i18n.baseText('tools.connection.action.connect') }}</span>
				<N8nIcon icon="chevron-down" :size="14" :class="$style.triggerCaret" />
			</N8nButton>
		</template>

		<template #content>
			<div :class="$style.searchWrapper">
				<N8nInput
					ref="searchInputRef"
					v-model="searchQuery"
					size="small"
					:placeholder="i18n.baseText('tools.connection.credentialPicker.search')"
					data-test-id="tool-credential-picker-search"
					:class="$style.searchInput"
				>
					<template #prefix>
						<N8nIcon icon="search" :size="14" />
					</template>
				</N8nInput>
			</div>
			<ul :class="$style.list" data-test-id="tool-credential-picker-list">
				<li
					v-if="showAiGatewayRow"
					:class="$style.row"
					data-test-id="tool-credential-picker-ai-gateway-row"
					@click="pickAiGateway"
				>
					<span :class="$style.aiGatewayRowLabel">
						<N8nIcon icon="wallet" :size="14" aria-hidden="true" />
						{{ aiGatewayLabel }}
					</span>
					<span :class="$style.rowActions">
						<span :class="$style.rowCheck" aria-hidden="true">
							<N8nIcon v-if="isAiGatewaySelected" icon="check" :size="14" />
						</span>
					</span>
				</li>
				<li v-if="filteredCredentials.length === 0 && !showAiGatewayRow" :class="$style.emptyRow">
					<N8nText size="small" color="text-light">
						{{ i18n.baseText('tools.connection.credentialPicker.noResults') }}
					</N8nText>
				</li>
				<li
					v-for="cred in filteredCredentials"
					:key="`${cred.authType}:${cred.id}`"
					:class="$style.row"
					data-test-id="tool-credential-picker-row"
					:data-credential-id="cred.id"
					:data-auth-type="cred.authType"
					@click="pickCredential(cred.authType, cred.id)"
				>
					<span :class="$style.rowLabel">
						{{ cred.name }}
						<small
							v-if="creatableCredentials.length > 1 && cred.authDisplayName"
							:class="$style.authLabel"
						>
							{{ cred.authDisplayName }}
						</small>
					</span>
					<span :class="$style.rowActions">
						<span :class="$style.rowCheck" aria-hidden="true">
							<N8nIcon v-if="selectedCredentialIds.includes(cred.id)" icon="check" :size="14" />
						</span>
						<button
							type="button"
							:class="$style.rowEdit"
							:title="i18n.baseText('generic.edit')"
							:aria-label="i18n.baseText('generic.edit')"
							data-test-id="tool-credential-picker-edit"
							@click.stop="editCredential(cred.id)"
						>
							<N8nIcon icon="square-pen" :size="14" />
						</button>
					</span>
				</li>
			</ul>
			<button
				v-if="creatableCredentials[0]"
				type="button"
				:class="$style.createRow"
				data-test-id="tool-credential-picker-create"
				@click="createCredential(creatableCredentials[0].authType, 'dropdown')"
			>
				<N8nIcon icon="plus" :size="14" />
				<span>{{ i18n.baseText('tools.connection.credentialPicker.create') }}</span>
			</button>
		</template>
	</N8nPopover>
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

.statusMarker,
.statusPill {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	min-height: var(--height--xs);
	padding: var(--spacing--4xs) var(--spacing--2xs);
	color: var(--text-color--subtle);
	font-size: var(--font-size--2xs);
	white-space: nowrap;
}

.statusMarker {
	border: var(--border-width) dashed var(--border-color);
	border-radius: var(--radius--3xs);
}

.statusPill {
	background: none;
	border: 0;
	cursor: pointer;
	max-width: 180px;
}

.disconnectedTrigger {
	max-width: 180px;
	white-space: nowrap;
}

.statusLabel {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.statusIconConnected,
.statusIconDisconnected {
	flex-shrink: 0;
}

.statusIconConnected {
	color: var(--color--success--accent);
}

.statusIconDisconnected {
	color: var(--color--danger--accent);
}

.searchWrapper {
	padding: var(--spacing--2xs);
}

.searchInput {
	width: 100%;
}

.list {
	list-style: none;
	padding: 0 var(--spacing--4xs) var(--spacing--4xs);
	margin: 0;
	max-height: 260px;
	overflow-y: auto;
}

.row {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--2xs);
	cursor: pointer;
	border-radius: var(--radius--2xs);
	font-size: var(--font-size--xs);
	line-height: var(--line-height--md);
	transition: background-color 80ms ease;

	&:hover {
		background: var(--background--subtle);

		.rowEdit {
			opacity: 1;
			pointer-events: auto;
			color: var(--text-color--subtle);
		}
	}
}

.aiGatewayStatus {
	cursor: default;
}

.aiGatewayRowLabel {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
}

.rowLabel {
	display: flex;
	flex-direction: column;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.authLabel {
	color: var(--text-color--subtler);
	font-size: var(--font-size--3xs);
}

.rowActions {
	margin-left: auto;
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--2xs);
	flex-shrink: 0;
}

.rowCheck {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	color: var(--text-color--subtler);
}

.rowEdit {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	padding: 0;
	border: 0;
	opacity: 0;
	background: none;
	pointer-events: none;
	color: var(--text-color--subtler);
	cursor: pointer;
}

.emptyRow {
	padding: var(--spacing--2xs);
	text-align: center;
}

.createRow {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	width: 100%;
	padding: var(--spacing--xs);
	border-top: 1px solid var(--border-color);
	background: none;
	border-left: 0;
	border-right: 0;
	border-bottom: 0;
	color: var(--text-color--subtle);
	border-bottom-left-radius: var(--radius--2xs);
	border-bottom-right-radius: var(--radius--2xs);
	cursor: pointer;
	text-align: left;

	&:hover {
		background: var(--background--subtle);
	}
}
</style>
