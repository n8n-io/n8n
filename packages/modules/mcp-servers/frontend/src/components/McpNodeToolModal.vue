<script setup lang="ts">
import {
	isAgentToolNodeType,
	isMcpServerNodeToolUrlExpression,
	isMcpServerNodeToolVariableRoute,
	MCP_SERVER_HTTP_REQUEST_NODE_TYPES,
	type McpServerNodeTool,
	type McpServerToolResponse,
} from '@n8n/api-types';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import { N8nButton, N8nCallout, N8nIcon, N8nText } from '@n8n/design-system';
import {
	capabilities,
	capabilityRegistry,
	componentRegistry,
	type SlotNodeConnectionItem,
	type SlotNodeToolSettingsInstance,
	type SlotNodeToolSettingsProps,
	type SlotNodeTypeIconProps,
	type SlotToolConnectionItem,
} from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { computed, ref, watch } from 'vue';

import { addNodeTool, updateNodeTool } from '../mcp-servers.api';
import { brokenReasonText } from '../utils/tool-broken-reason';
import McpServerAddModal from './McpServerAddModal.vue';

type INode = SlotNodeToolSettingsProps['initialNode'];
type NodeParameters = INode['parameters'];
type NodeCredentials = NonNullable<INode['credentials']>;
type ToolCredential = NonNullable<McpServerNodeTool['credentials']>[string];
type NodeTypeDescription = NonNullable<SlotNodeTypeIconProps['nodeType']>;

const props = defineProps<{
	projectId: string;
	serverId: string;
	tool: McpServerToolResponse | null;
	node: McpServerNodeTool | null;
	existingNodeNames: string[];
	canUpdate: boolean;
	removing?: boolean;
}>();

const open = defineModel<boolean>('open', { required: true });

const emit = defineEmits<{
	saved: [tool: McpServerToolResponse];
	remove: [];
}>();

const i18n = useI18n();
const toast = useToast();
const telemetry = useTelemetry();
const rootStore = useRootStore();
const typeDescriptions = () => capabilityRegistry.use(capabilities.typeDescriptions);

const NodeToolSettings = computed(() => componentRegistry.get('node-tool-settings'));
const NodeTypeIcon = computed(() => componentRegistry.get('node-type-icon'));
const settings = ref<SlotNodeToolSettingsInstance | null>(null);

const nodeTypes = ref<NodeTypeDescription[]>([]);
const loading = ref(false);
const initialNode = ref<INode | null>(null);
const draftNode = ref<INode | null>(null);
const nodeName = ref('');
const valid = ref(false);
const restricted = ref(false);
const nestedDialogOpen = ref(false);
const submitCount = ref(0);
const saving = ref(false);
const latestNodeTypesFetch = useLatestFetch();

const isEdit = computed(() => props.tool !== null);
const busy = computed(() => saving.value || props.removing === true);
const title = computed(() => {
	if (initialNode.value) return nodeName.value;
	return props.tool?.toolName ?? i18n.baseText('mcpServers.tools.addTool');
});
const brokenText = computed(() => (props.tool ? brokenReasonText(props.tool) : null));
const titleNodeType = computed(() => {
	const node = initialNode.value;
	if (!node) return null;
	return (
		typeDescriptions()
			.nodeTypes()
			.find(
				({ name, version }) =>
					name === node.type &&
					(Array.isArray(version)
						? version.includes(node.typeVersion)
						: version === node.typeVersion),
			) ?? null
	);
});
const showSettings = computed(
	() =>
		initialNode.value !== null &&
		(props.tool?.brokenReason !== 'node_unavailable' || titleNodeType.value !== null),
);
const items = computed<SlotNodeConnectionItem[]>(() =>
	nodeTypes.value.map((nodeType) => ({
		id: `nodeType:${nodeType.name}`,
		kind: 'node',
		nodeTypeName: nodeType.name,
		title: nodeType.displayName.replace(/ Tool$/, ''),
		description: nodeType.description,
		status: 'none',
		category: 'app-action',
	})),
);
const isHttpRequest = computed(() =>
	MCP_SERVER_HTTP_REQUEST_NODE_TYPES.includes(initialNode.value?.type ?? ''),
);
const fromAiDisabledParameters = computed(() => (isHttpRequest.value ? ['url', 'baseUrl'] : []));
const hasLegacyUrlIssue = computed(() =>
	isMcpServerNodeToolUrlExpression(draftNode.value?.type ?? '', draftNode.value?.parameters.url),
);
const hasBaseUrlIssue = computed(() =>
	isMcpServerNodeToolUrlExpression(
		draftNode.value?.type ?? '',
		draftNode.value?.parameters.baseUrl,
	),
);
const hasUrlIssue = computed(() => hasLegacyUrlIssue.value || hasBaseUrlIssue.value);
const hasRouteIssue = computed(() =>
	isMcpServerNodeToolVariableRoute(
		draftNode.value?.type ?? '',
		draftNode.value?.parameters.options,
	),
);
const parameterIssues = computed(() => {
	const issues: Record<string, string[]> = {};
	if (submitCount.value === 0) return issues;
	if (hasLegacyUrlIssue.value) {
		issues.url = [i18n.baseText('mcpServers.tools.node.urlExpression')];
	}
	if (hasBaseUrlIssue.value) {
		issues.baseUrl = [i18n.baseText('mcpServers.tools.node.urlExpression')];
	}
	if (hasRouteIssue.value) {
		issues.options = [i18n.baseText('mcpServers.tools.node.variableRoute')];
	}
	return issues;
});
const canSave = computed(() => valid.value && !hasUrlIssue.value && !hasRouteIssue.value);

function isListedToolNode({ name }: NodeTypeDescription, installed: Set<string>) {
	return installed.has(name) && isAgentToolNodeType(name);
}

function latestVersion(version: number | number[]) {
	return Array.isArray(version) ? Math.max(...version) : version;
}

function resetConfigure() {
	initialNode.value = null;
	draftNode.value = null;
	nodeName.value = '';
	valid.value = false;
	restricted.value = false;
	nestedDialogOpen.value = false;
	submitCount.value = 0;
}

function isNodeParameters(value: Record<string, unknown>): value is NodeParameters {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toNode(node: McpServerNodeTool): INode {
	return {
		id: props.tool?.id ?? node.name,
		name: node.name,
		type: node.nodeType,
		typeVersion: node.nodeTypeVersion,
		position: [0, 0],
		parameters: isNodeParameters(node.nodeParameters) ? node.nodeParameters : {},
		credentials: node.credentials,
	};
}

function toToolCredentials(credentials: NodeCredentials | undefined) {
	const entries = Object.entries(credentials ?? {}).flatMap(
		([type, credential]): Array<[string, ToolCredential]> => {
			if (credential.__aiGatewayManaged) {
				return [[type, { id: null, name: credential.name, __aiGatewayManaged: true }]];
			}
			return credential.id ? [[type, { id: credential.id, name: credential.name }]] : [];
		},
	);
	return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

async function loadNodeTypes() {
	const isLatest = latestNodeTypesFetch.next();
	loading.value = true;
	try {
		const types = typeDescriptions();
		await types.load();
		const installed = new Set(types.nodeTypes().map(({ name }) => name));
		const listed = (await types.toolNodeTypes()).filter((nodeType) =>
			isListedToolNode(nodeType, installed),
		);
		if (isLatest()) nodeTypes.value = listed;
	} catch (error) {
		if (!isLatest()) return;
		open.value = false;
		toast.showError(error, i18n.baseText('mcpServers.picker.nodesLoadError'));
	} finally {
		if (isLatest()) loading.value = false;
	}
}

watch(
	open,
	(isOpen) => {
		resetConfigure();
		latestNodeTypesFetch.invalidate();
		if (!isOpen) return;
		if (props.node) {
			initialNode.value = toNode(props.node);
			nodeName.value = props.node.name;
			return;
		}
		if (!isEdit.value) void loadNodeTypes();
	},
	{ immediate: true },
);

function onSelect(item: SlotToolConnectionItem) {
	if (item.kind !== 'node') return;
	const nodeType = nodeTypes.value.find(({ name }) => name === item.nodeTypeName);
	if (!nodeType) return;
	telemetry.track(
		TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_STARTED_ADDING_TOOL_TO_CUSTOM_MCP_SERVER,
		{ server_id: props.serverId, tool_kind: 'node', method: 'setup' },
	);
	initialNode.value = {
		id: nodeType.name,
		name: item.title,
		type: nodeType.name,
		typeVersion: latestVersion(nodeType.version),
		position: [0, 0],
		parameters: {},
	};
	nodeName.value = item.title;
}

function onTitle(name: string) {
	nodeName.value = name;
	settings.value?.handleChangeName(name);
}

async function onSave() {
	submitCount.value++;
	const node = settings.value?.getNode();
	if (!canSave.value || !node || saving.value) return;
	const body = {
		node: {
			name: node.name,
			nodeType: node.type,
			nodeTypeVersion: node.typeVersion,
			nodeParameters: node.parameters,
			credentials: toToolCredentials(node.credentials),
		},
	};
	saving.value = true;
	try {
		const saved = props.tool
			? await updateNodeTool(
					rootStore.restApiContext,
					props.projectId,
					props.serverId,
					props.tool.id,
					body,
				)
			: await addNodeTool(rootStore.restApiContext, props.projectId, props.serverId, body);
		emit('saved', saved);
		open.value = false;
	} catch (error) {
		toast.showError(
			error,
			i18n.baseText(props.tool ? 'mcpServers.tools.saveError' : 'mcpServers.tools.addError'),
		);
	} finally {
		saving.value = false;
	}
}
</script>

<template>
	<McpServerAddModal
		v-model:open="open"
		:step="initialNode || isEdit ? 'configure' : 'select'"
		:title="title"
		:items="items"
		:categories="['app-action']"
		:loading="loading"
		:busy="busy"
		:show-back="!isEdit && Boolean(initialNode)"
		:show-footer="Boolean(initialNode) || isEdit"
		:editable-title="showSettings && canUpdate && !restricted"
		:trap-focus="!nestedDialogOpen"
		:stable-height="false"
		:connect-label="() => i18n.baseText('tools.connection.action.setup')"
		data-test-id="mcp-node-tool-modal"
		@select="onSelect"
		@back="resetConfigure"
		@update:title="onTitle"
	>
		<template v-if="initialNode" #titlePrefix>
			<span :class="$style.icon" aria-hidden="true">
				<component
					:is="NodeTypeIcon"
					v-if="NodeTypeIcon && titleNodeType"
					:node-type="titleNodeType"
					:size="24"
					circle
				/>
			</span>
		</template>

		<template #configure>
			<div
				v-if="showSettings || brokenText"
				:class="$style.content"
				data-test-id="mcp-node-tool-content"
			>
				<N8nCallout v-if="brokenText" theme="warning" data-test-id="mcp-node-tool-broken">
					{{ brokenText }}
				</N8nCallout>
				<N8nText
					v-if="showSettings && submitCount > 0 && !canSave"
					size="small"
					color="danger"
					data-test-id="mcp-node-tool-validation-error"
				>
					{{ i18n.baseText('mcpServers.tools.node.fixFields') }}
				</N8nText>
				<component
					:is="NodeToolSettings"
					v-if="showSettings && NodeToolSettings"
					ref="settings"
					:initial-node="initialNode"
					:existing-tool-names="existingNodeNames"
					:project-id="projectId"
					:from-ai-disabled-parameters="fromAiDisabledParameters"
					:parameter-issues="parameterIssues"
					:read-only="!canUpdate"
					@update:valid="valid = $event"
					@update:node-name="nodeName = $event"
					@update:node="draftNode = $event"
					@update:nested-dialog-open="nestedDialogOpen = $event"
					@update:restricted="restricted = $event"
				/>
			</div>
		</template>

		<template v-if="isEdit && canUpdate" #footerLeft>
			<N8nButton
				variant="ghost"
				:disabled="busy"
				data-test-id="mcp-node-tool-remove"
				@click="emit('remove')"
			>
				<template #icon><N8nIcon icon="trash-2" :size="16" /></template>
				{{ i18n.baseText('mcpServers.tools.row.remove') }}
			</N8nButton>
		</template>
		<template v-if="showSettings && canUpdate" #footerActions>
			<N8nButton
				variant="solid"
				:disabled="nestedDialogOpen || restricted || busy"
				data-test-id="mcp-node-tool-save"
				@click="onSave"
			>
				{{ i18n.baseText('generic.save') }}
			</N8nButton>
		</template>
	</McpServerAddModal>
</template>

<style lang="scss" module>
.icon {
	display: flex;
	flex-shrink: 0;
	align-items: center;
	justify-content: center;
	color: var(--color--primary);
}

.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}
</style>
