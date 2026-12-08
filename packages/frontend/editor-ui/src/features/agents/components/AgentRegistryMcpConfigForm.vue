<script setup lang="ts">
import { useAgentApprovalDestinationsEnabled } from '@/features/agents/composables/useAgentApprovalDestinationsEnabled';
import { N8nCallout, N8nInput, N8nSpinner, N8nText } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import type { AgentApprovalRoute, McpToolPermissions } from '@n8n/api-types';
import { computed, ref, watch } from 'vue';

import AgentApprovalRouteSelect from './AgentApprovalRouteSelect.vue';
import { hitlMcpServerKey } from '../utils/hitlConfiguration';
import { MODAL_CONFIRM } from '@/app/constants';
import { useAgentConfirmationModal } from '../composables/useAgentConfirmationModal';
import McpConnectionStatusCallout from '@/features/shared/toolsConnection/McpConnectionStatusCallout.vue';
import McpDetailBody from '@/features/shared/toolsConnection/McpDetailBody.vue';
import McpToolPermissionsEditor from '@/features/shared/toolsConnection/McpToolPermissionsEditor.vue';
import type { McpToolSettings } from '@/features/shared/toolsConnection/types';

import {
	DEFAULT_AGENT_MCP_CONNECTION_TIMEOUT_MS,
	MAX_AGENT_MCP_CONNECTION_TIMEOUT_MS,
	MIN_AGENT_MCP_CONNECTION_TIMEOUT_MS,
	type AgentRegistryMcpModalData,
	useAgentRegistryMcpConfig,
} from '../composables/useAgentRegistryMcpConfig';

const props = defineProps<{
	data: AgentRegistryMcpModalData;
}>();

const emit = defineEmits<{
	'credential-deleted': [];
	'request-credential-picker': [];
	'update:title': [title: string];
}>();

const i18n = useI18n();
const { openAgentConfirmationModal } = useAgentConfirmationModal();
const modalData = computed(() => props.data);
const config = useAgentRegistryMcpConfig(modalData, () => emit('credential-deleted'));
const item = config.item;
const title = config.title;
const submitted = ref(false);
const approvalDestinationsEnabled = useAgentApprovalDestinationsEnabled();
const approvalRoute = ref<AgentApprovalRoute | undefined>(props.data.mcpServer.approvalRoute);
const initialConnectionTimeoutMs =
	props.data.mcpServer.connectionTimeoutMs ?? DEFAULT_AGENT_MCP_CONNECTION_TIMEOUT_MS;
const draftSettings = ref<McpToolSettings>({
	categories: {
		read: 'always_allow',
		write: 'always_allow',
	},
	connectionTimeoutMs: initialConnectionTimeoutMs,
});
const draftPermissions = computed<McpToolPermissions>({
	get: () => draftSettings.value,
	set: (permissions) => {
		draftSettings.value = {
			...permissions,
			connectionTimeoutMs: draftSettings.value.connectionTimeoutMs,
		};
	},
});
const timeoutInputSeconds = computed({
	get: () =>
		draftSettings.value.connectionTimeoutMs === undefined
			? ''
			: String(draftSettings.value.connectionTimeoutMs / 1_000),
	set: (value: string) => {
		draftSettings.value = {
			...draftSettings.value,
			connectionTimeoutMs: value.trim() ? Number(value) * 1_000 : undefined,
		};
	},
});

watch(
	() => config.item.value?.id,
	() => {
		const settings = config.item.value?.settings;
		if (settings) {
			draftSettings.value = {
				...settings,
				connectionTimeoutMs: settings.connectionTimeoutMs ?? initialConnectionTimeoutMs,
			};
		}
	},
	{ immediate: true },
);

watch(title, (value) => emit('update:title', value), { immediate: true });

const normalizedTitle = computed(() => title.value.trim());
const titleError = computed(() => {
	if (!submitted.value) return '';
	if (!normalizedTitle.value) {
		return i18n.baseText('agents.toolConfig.name.validation.required' as BaseTextKey);
	}
	if (props.data.existingToolNames?.includes(normalizedTitle.value)) {
		return i18n.baseText('agents.toolConfig.name.validation.duplicate' as BaseTextKey);
	}
	return '';
});
const parsedTimeout = computed(() => {
	const timeout = draftSettings.value.connectionTimeoutMs;
	return timeout !== undefined &&
		Number.isInteger(timeout) &&
		timeout % 1_000 === 0 &&
		timeout >= MIN_AGENT_MCP_CONNECTION_TIMEOUT_MS &&
		timeout <= MAX_AGENT_MCP_CONNECTION_TIMEOUT_MS
		? timeout
		: null;
});
const timeoutError = computed(() =>
	submitted.value && parsedTimeout.value === null
		? i18n.baseText('agents.toolConfig.mcp.timeout.validation', {
				interpolate: {
					min: MIN_AGENT_MCP_CONNECTION_TIMEOUT_MS / 1_000,
					max: MAX_AGENT_MCP_CONNECTION_TIMEOUT_MS / 1_000,
				},
			})
		: '',
);
const saveDisabled = computed(() => item.value?.status !== 'connected');
const showTimeout = computed(() => props.data.supportsConnectionTimeout !== false);

function confirm(): boolean {
	submitted.value = true;
	if (showTimeout.value && parsedTimeout.value === null) return false;
	return config.save(draftSettings.value, approvalRoute.value);
}

async function remove(): Promise<boolean> {
	if (!props.data.onRemove) return false;
	const confirmed = await openAgentConfirmationModal({
		title: i18n.baseText('tools.connection.settings.removeConfirm.title', {
			interpolate: { name: title.value },
		}),
		description: i18n.baseText('agents.toolConfig.mcp.removeConfirm.description'),
		descriptionEmphasis: i18n.baseText('agents.toolConfig.mcp.removeConfirm.credentialNotice', {
			interpolate: { service: title.value },
		}),
		isDestructive: true,
		confirmButtonText: i18n.baseText('tools.connection.settings.removeConfirm.confirmButton', {
			interpolate: { item: 'tool' },
		}),
		cancelButtonText: i18n.baseText('generic.cancel'),
	});
	if (confirmed !== MODAL_CONFIRM) return false;
	props.data.onRemove();
	return true;
}

function changeTitle(title: string) {
	config.changeTitle(title);
}

defineExpose({
	changeTitle,
	confirm,
	credentialAdapter: config.credentialAdapter,
	headerItem: item,
	remove,
	saveDisabled,
	selectCredential: config.selectCredential,
	title,
	titleError,
});
</script>

<template>
	<div v-if="!item" :class="$style.loading">
		<N8nSpinner />
	</div>
	<div v-else :class="$style.content">
		<McpDetailBody :item="item" />
		<!-- The Connect button of the header selects the account. -->
		<N8nCallout v-if="item.status === 'none'" theme="info" data-testid="agent-mcp-sign-in">
			{{
				i18n.baseText('tools.connection.signIn.description', {
					interpolate: { service: item.title },
				})
			}}
		</N8nCallout>
		<McpConnectionStatusCallout
			v-if="item.status === 'disconnected'"
			:failure-reason="item.connectionFailureReason"
			@reconnect="emit('request-credential-picker')"
			@retry="config.discover()"
		/>
		<div :class="$style.settings">
			<McpToolPermissionsEditor
				v-model="draftPermissions"
				actor="agent"
				:available-tools="item.availableTools"
				:server-title="title"
				:status="item.status"
				:exclude-permissions="data.supportsToolApproval === false ? ['require_approval'] : []"
			>
				<template
					v-if="
						data.approvalContext &&
						data.supportsToolApproval !== false &&
						approvalDestinationsEnabled
					"
					#after-permissions="{ disabled }"
				>
					<AgentApprovalRouteSelect
						v-model="approvalRoute"
						:disabled="disabled"
						embedded
						:tool-key="hitlMcpServerKey(data.mcpServer.name)"
						:context="data.approvalContext"
						:project-id="data.projectId"
					/>
				</template>
			</McpToolPermissionsEditor>
			<div v-if="showTimeout" :class="$style.timeoutSection">
				<N8nText tag="label" for="agent-mcp-connection-timeout" size="medium" bold>
					{{ i18n.baseText('agents.toolConfig.mcp.timeout.label') }}
				</N8nText>
				<N8nInput
					id="agent-mcp-connection-timeout"
					:model-value="timeoutInputSeconds"
					type="number"
					:min="MIN_AGENT_MCP_CONNECTION_TIMEOUT_MS / 1_000"
					:max="MAX_AGENT_MCP_CONNECTION_TIMEOUT_MS / 1_000"
					:step="1"
					:disabled="item.status !== 'connected'"
					:aria-invalid="Boolean(timeoutError)"
					:aria-describedby="
						timeoutError
							? 'agent-mcp-connection-timeout-help agent-mcp-connection-timeout-error'
							: 'agent-mcp-connection-timeout-help'
					"
					data-testid="agent-mcp-connection-timeout"
					@update:model-value="timeoutInputSeconds = $event"
				>
					<template #suffix>
						<N8nText size="small" color="text-light">
							{{ i18n.baseText('agents.toolConfig.mcp.timeout.unit') }}
						</N8nText>
					</template>
				</N8nInput>
				<N8nText id="agent-mcp-connection-timeout-help" size="small" color="text-light">
					{{ i18n.baseText('agents.toolConfig.mcp.timeout.help') }}
				</N8nText>
				<N8nText
					v-if="timeoutError"
					id="agent-mcp-connection-timeout-error"
					size="small"
					color="danger"
					data-testid="agent-mcp-timeout-error"
				>
					{{ timeoutError }}
				</N8nText>
			</div>
		</div>
	</div>
</template>

<style lang="scss" module>
.loading {
	display: flex;
	align-items: center;
	justify-content: center;
	min-height: calc(var(--height--5xl) * 3);
}

.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	min-height: 0;
	overflow-x: hidden;
}

.settings,
.timeoutSection {
	display: flex;
	flex-direction: column;
}

.settings {
	gap: var(--spacing--lg);
}

.timeoutSection {
	gap: var(--spacing--2xs);
}
</style>
