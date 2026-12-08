<script setup lang="ts">
import type {
	McpServerConnectorConnection,
	McpServerConnectorTool,
	McpServerToolResponse,
	McpToolPermission,
	McpToolPermissions,
} from '@n8n/api-types';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { useToast } from '@n8n/composables/useToast';
import { N8nButton, N8nCallout, N8nCollapsiblePanel, N8nIcon, N8nText } from '@n8n/design-system';
import {
	capabilities,
	capabilityRegistry,
	componentRegistry,
	type SlotNodeToolSettingsInstance,
	type SlotNodeToolSettingsProps,
	type SlotNodeTypeIconProps,
	type SlotToolConnectionItem,
} from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, watch } from 'vue';

import { addConnector, discoverConnector, updateConnector } from '../mcp-servers.api';
import {
	connectionToNode,
	connectorName,
	connectorTitle,
	isConnectionComplete,
	MCP_CLIENT_HIDDEN_PARAMETERS,
	MCP_CLIENT_NODE_TYPE,
	NEW_CONNECTOR_PERMISSIONS,
	nodeToConnection,
	sameConnection,
	titleFromUrl,
	toPermissionTools,
} from '../utils/connector-config';
import { brokenReasonText } from '../utils/tool-broken-reason';
import McpServerAddModal from './McpServerAddModal.vue';

type INode = SlotNodeToolSettingsProps['initialNode'];
type NodeTypeDescription = NonNullable<SlotNodeTypeIconProps['nodeType']>;

/** The last time n8n connected to the server, for the connection that the form had then. */
type Discovery =
	| { status: 'none' }
	| { status: 'connecting'; connection: McpServerConnectorConnection }
	| {
			status: 'connected';
			connection: McpServerConnectorConnection;
			tools: McpServerConnectorTool[];
			instructions?: string;
	  }
	| { status: 'disconnected'; connection: McpServerConnectorConnection; message: string };

// A connector to an MCP server that is not in the MCP registry. The form of the MCP Client node
// sets the URL and the sign-in. n8n then lists the tools of the server, so that the user can
// allow or block each tool. AI clients cannot approve a call in n8n, so there is no "Ask first".
// A saved connector shows the tools of its last save at once, and the live tools after n8n
// connects. On Save, n8n saves the tools that the MCP server has then.
const props = defineProps<{
	projectId: string;
	serverId: string;
	/** The connector to change. Without it, the modal adds a connector. */
	tool: McpServerToolResponse | null;
	/** The tool names of the server. A new connector takes a name that is free. */
	takenNames: ReadonlySet<string>;
	canUpdate: boolean;
	removing?: boolean;
}>();

const open = defineModel<boolean>('open', { required: true });

const emit = defineEmits<{
	saved: [tool: McpServerToolResponse];
	remove: [];
}>();

const NO_DISCOVERY: Discovery = { status: 'none' };
// The modal has no select step and the form has no other tools, so these stay empty.
const NO_ITEMS: SlotToolConnectionItem[] = [];
const NO_NAMES: string[] = [];
const EXCLUDED_PERMISSIONS: McpToolPermission[] = ['require_approval'];
const CHANGED_NAMES_SHOWN = 5;

const i18n = useI18n();
const toast = useToast();
const rootStore = useRootStore();
const typeDescriptions = () => capabilityRegistry.use(capabilities.typeDescriptions);

const NodeToolSettings = computed(() => componentRegistry.get('node-tool-settings'));
const NodeTypeIcon = computed(() => componentRegistry.get('node-type-icon'));
const ToolPermissions = computed(() => componentRegistry.get('mcp-tool-permissions'));
const settings = ref<SlotNodeToolSettingsInstance | null>(null);

const clientNodeType = ref<NodeTypeDescription | null>(null);
const initialNode = ref<INode | null>(null);
const draftNode = ref<INode | null>(null);
const unavailable = ref(false);
const restricted = ref(false);
const nestedDialogOpen = ref(false);
const title = ref('');
const titleEdited = ref(false);
const permissions = ref<McpToolPermissions>(NEW_CONNECTOR_PERMISSIONS);
const discovery = ref<Discovery>(NO_DISCOVERY);
const saving = ref(false);
const instructionsOpen = ref(false);
const latestLoad = useLatestFetch();
const latestDiscovery = useLatestFetch();

const isEdit = computed(() => props.tool !== null);
const busy = computed(() => saving.value || props.removing === true);
const brokenText = computed(() => (props.tool ? brokenReasonText(props.tool) : null));
const connection = computed(() => (draftNode.value ? nodeToConnection(draftNode.value) : null));
/** A change of the connection in the form needs a new connection to the server. */
const current = computed<Discovery>(() => {
	const last = discovery.value;
	if (last.status === 'none' || !connection.value) return NO_DISCOVERY;
	return sameConnection(last.connection, connection.value) ? last : NO_DISCOVERY;
});
/** Whether the form still has the connection of the saved connector. */
const usesSavedConnection = computed(() => {
	const saved = props.tool?.connector;
	return Boolean(saved && connection.value && sameConnection(saved, connection.value));
});
/** The tools of the last connection, or else the tools of the last save. */
const listedTools = computed(() => {
	if (current.value.status === 'connected') return current.value.tools;
	return usesSavedConnection.value ? (props.tool?.connectorTools ?? []) : null;
});
const tools = computed(() => toPermissionTools(listedTools.value ?? []));
const instructions = computed(() => {
	if (current.value.status === 'connected') return current.value.instructions;
	return usesSavedConnection.value ? props.tool?.connectorInstructions : undefined;
});
/** What the MCP server changed since the last save, once n8n lists its tools again. */
const changes = computed(() => {
	const saved = props.tool?.connectorTools;
	const live = current.value.status === 'connected' ? current.value.tools : null;
	if (!saved || !live || !usesSavedConnection.value) return null;
	const savedNames = new Set(saved.map(({ name }) => name));
	const liveNames = new Set(live.map(({ name }) => name));
	const added = live.filter(({ name }) => !savedNames.has(name)).map(({ name }) => name);
	const removed = saved.filter(({ name }) => !liveNames.has(name)).map(({ name }) => name);
	return added.length > 0 || removed.length > 0 ? { added, removed } : null;
});

/** The first names of a list, for a sentence. */
function nameList(names: string[]): string {
	const shown = names.slice(0, CHANGED_NAMES_SHOWN).join(', ');
	return names.length > CHANGED_NAMES_SHOWN ? `${shown}, …` : shown;
}

function changeSentence(
	key:
		| 'mcpServers.connectors.custom.changes.added'
		| 'mcpServers.connectors.custom.changes.removed',
	names: string[],
): string[] {
	if (names.length === 0) return [];
	return [
		i18n.baseText(key, {
			adjustToNumber: names.length,
			interpolate: { count: String(names.length), names: nameList(names) },
		}),
	];
}

const changesText = computed(() => {
	if (!changes.value) return null;
	return [
		...changeSentence('mcpServers.connectors.custom.changes.added', changes.value.added),
		...changeSentence('mcpServers.connectors.custom.changes.removed', changes.value.removed),
		i18n.baseText('mcpServers.connectors.custom.changes.save'),
	].join(' ');
});

/** The editor works on a known tool list, also while n8n connects again. */
const editorStatus = computed(() =>
	listedTools.value !== null ? 'connected' : current.value.status,
);
const connectError = computed(() => {
	if (current.value.status !== 'disconnected') return null;
	const message = current.value.message || i18n.baseText('mcpServers.connectors.custom.noDetails');
	return i18n.baseText(
		usesSavedConnection.value
			? 'mcpServers.connectors.custom.connectErrorSaved'
			: 'mcpServers.connectors.custom.connectError',
		{ interpolate: { message } },
	);
});
const hasUrlExpression = computed(() => connection.value?.url.startsWith('=') === true);
// An empty endpoint is not an error yet: List tools and Save wait for it anyway.
const hiddenIssuesParameters = computed(() => (connection.value?.url ? [] : ['endpointUrl']));
const parameterIssues = computed((): Record<string, string[]> => {
	if (!hasUrlExpression.value) return {};
	return { endpointUrl: [i18n.baseText('mcpServers.tools.node.urlExpression')] };
});
const canConnect = computed(
	() =>
		connection.value !== null &&
		isConnectionComplete(connection.value) &&
		current.value.status !== 'connecting' &&
		!busy.value,
);
const canSave = computed(
	() =>
		listedTools.value !== null &&
		current.value.status !== 'connecting' &&
		!restricted.value &&
		!nestedDialogOpen.value &&
		!busy.value,
);

function defaultTitle() {
	return i18n.baseText('mcpServers.connectors.custom.title');
}

function latestVersion(version: number | number[]) {
	return Array.isArray(version) ? Math.max(...version) : version;
}

function reset() {
	latestLoad.invalidate();
	latestDiscovery.invalidate();
	clientNodeType.value = null;
	initialNode.value = null;
	draftNode.value = null;
	unavailable.value = false;
	restricted.value = false;
	nestedDialogOpen.value = false;
	title.value = props.tool?.connector?.metadata?.title ?? props.tool?.toolName ?? defaultTitle();
	titleEdited.value = false;
	permissions.value = props.tool?.connector?.toolPermissions ?? NEW_CONNECTOR_PERMISSIONS;
	discovery.value = NO_DISCOVERY;
	instructionsOpen.value = false;
}

/** The form needs the MCP Client node type, which the shell loads on first use. */
async function prepare() {
	const isLatest = latestLoad.next();
	try {
		const types = typeDescriptions();
		await types.load();
		if (!isLatest()) return;
		const nodeType = types.nodeTypes().find(({ name }) => name === MCP_CLIENT_NODE_TYPE);
		if (!nodeType) {
			unavailable.value = true;
			return;
		}
		clientNodeType.value = nodeType;
		const start: McpServerConnectorConnection = props.tool?.connector ?? {
			url: '',
			transport: 'streamableHttp',
			authentication: 'none',
		};
		initialNode.value = connectionToNode(start, title.value, latestVersion(nodeType.version));
	} catch (error) {
		if (!isLatest()) return;
		open.value = false;
		toast.showError(error, i18n.baseText('mcpServers.picker.nodesLoadError'));
	}
}

watch(
	open,
	(isOpen) => {
		reset();
		if (isOpen) void prepare();
	},
	{ immediate: true },
);

// n8n lists the tools at once when the form shows a saved connector, and when the user picks
// an account: both mean "use this connection".
watch(connection, (value, previous) => {
	if (!value || !isConnectionComplete(value)) return;
	const savedConnectorShown = isEdit.value && !previous;
	const accountPicked = previous !== null && value.credential !== previous.credential;
	if (savedConnectorShown || accountPicked) void discover();
});

// The title of a new connector follows the URL until the user changes it.
watch(
	() => connection.value?.url,
	(url) => {
		if (isEdit.value || titleEdited.value || url === undefined) return;
		title.value = titleFromUrl(url) || defaultTitle();
	},
);

function onTitle(value: string) {
	title.value = value;
	titleEdited.value = true;
}

async function discover() {
	const target = connection.value;
	if (!target || !isConnectionComplete(target)) return;
	const isLatest = latestDiscovery.next();
	discovery.value = { status: 'connecting', connection: target };
	try {
		const result = await discoverConnector(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			{ connection: target },
		);
		if (!isLatest()) return;
		discovery.value =
			result.status === 'connected'
				? {
						status: 'connected',
						connection: target,
						tools: result.tools,
						instructions: result.instructions,
					}
				: { status: 'disconnected', connection: target, message: result.message };
	} catch (error) {
		if (!isLatest()) return;
		const message = error instanceof Error ? error.message : '';
		discovery.value = { status: 'disconnected', connection: target, message };
	}
}

async function onSave() {
	const node = settings.value?.getNode() ?? draftNode.value;
	if (!node || !canSave.value) return;
	const target = nodeToConnection(node);
	const toolPermissions = permissions.value;
	// The title is for people. AI clients see the name, which a saved connector keeps.
	const given = connectorTitle(title.value);
	const metadata = given ? { metadata: { title: given } } : {};
	saving.value = true;
	try {
		const saved = props.tool
			? await updateConnector(
					rootStore.restApiContext,
					props.projectId,
					props.serverId,
					props.tool.id,
					{ connector: { ...target, ...metadata, toolPermissions } },
				)
			: await addConnector(rootStore.restApiContext, props.projectId, props.serverId, {
					connector: {
						name: connectorName(title.value, props.takenNames),
						...target,
						...metadata,
						toolPermissions,
					},
				});
		emit('saved', saved);
		open.value = false;
	} catch (error) {
		toast.showError(
			error,
			i18n.baseText(
				props.tool ? 'mcpServers.connectors.saveError' : 'mcpServers.connectors.addError',
			),
		);
	} finally {
		saving.value = false;
	}
}
</script>

<template>
	<McpServerAddModal
		v-model:open="open"
		step="configure"
		:title="title"
		:items="NO_ITEMS"
		:categories="['mcp']"
		:busy="busy"
		show-footer
		:editable-title="canUpdate"
		:trap-focus="!nestedDialogOpen"
		:stable-height="false"
		data-test-id="mcp-custom-connector-modal"
		@update:title="onTitle"
	>
		<template #titlePrefix>
			<span :class="$style.icon" aria-hidden="true">
				<component
					:is="NodeTypeIcon"
					v-if="NodeTypeIcon && clientNodeType"
					:node-type="clientNodeType"
					:size="24"
					circle
				/>
			</span>
		</template>

		<template #configure>
			<div :class="$style.content" data-test-id="mcp-custom-connector-content">
				<N8nCallout v-if="brokenText" theme="warning" data-test-id="mcp-custom-connector-broken">
					{{ brokenText }}
				</N8nCallout>
				<N8nCallout
					v-if="unavailable"
					theme="danger"
					data-test-id="mcp-custom-connector-unavailable"
				>
					{{ i18n.baseText('mcpServers.connectors.custom.unavailable') }}
				</N8nCallout>
				<component
					:is="NodeToolSettings"
					v-if="initialNode && NodeToolSettings"
					ref="settings"
					:initial-node="initialNode"
					:existing-tool-names="NO_NAMES"
					:project-id="projectId"
					:hidden-parameters="MCP_CLIENT_HIDDEN_PARAMETERS"
					:hidden-issues-parameters="hiddenIssuesParameters"
					:parameter-issues="parameterIssues"
					:read-only="!canUpdate"
					@update:node="draftNode = $event"
					@update:nested-dialog-open="nestedDialogOpen = $event"
					@update:restricted="restricted = $event"
				/>
				<div v-if="initialNode && canUpdate" :class="$style.connect">
					<N8nButton
						variant="outline"
						:loading="current.status === 'connecting'"
						:disabled="!canConnect"
						data-test-id="mcp-custom-connector-connect"
						data-attr="mcp-custom-connector-connect"
						@click="discover"
					>
						{{
							i18n.baseText(
								current.status === 'connected'
									? 'mcpServers.connectors.custom.refresh'
									: 'mcpServers.connectors.custom.connect',
							)
						}}
					</N8nButton>
					<N8nText v-if="current.status === 'none'" size="small" color="text-light">
						{{ i18n.baseText('mcpServers.connectors.custom.connectHint') }}
					</N8nText>
				</div>
				<N8nCallout
					v-if="connectError !== null"
					theme="danger"
					data-test-id="mcp-custom-connector-error"
				>
					{{ connectError }}
				</N8nCallout>
				<N8nCallout v-if="changesText" theme="info" data-test-id="mcp-custom-connector-changes">
					{{ changesText }}
				</N8nCallout>
				<component
					:is="ToolPermissions"
					v-if="initialNode && ToolPermissions"
					v-model="permissions"
					actor="agent"
					:available-tools="tools"
					:server-title="title"
					:status="editorStatus"
					:exclude-permissions="EXCLUDED_PERMISSIONS"
					:new-tool-ids="changes?.added ?? NO_NAMES"
					data-test-id="mcp-custom-connector-permissions"
				/>
				<N8nCollapsiblePanel
					v-if="instructions"
					v-model="instructionsOpen"
					:title="i18n.baseText('mcpServers.connectors.custom.instructions')"
					data-test-id="mcp-custom-connector-instructions"
				>
					<div :class="$style.instructions">
						<N8nText size="small" color="text-light">
							{{ i18n.baseText('mcpServers.connectors.custom.instructionsHint') }}
						</N8nText>
						<N8nText tag="p" size="small" :class="$style.instructionsText">
							{{ instructions }}
						</N8nText>
					</div>
				</N8nCollapsiblePanel>
			</div>
		</template>

		<template v-if="isEdit && canUpdate" #footerLeft>
			<N8nButton
				variant="ghost"
				:disabled="busy"
				data-test-id="mcp-custom-connector-remove"
				@click="emit('remove')"
			>
				<template #icon><N8nIcon icon="trash-2" :size="16" /></template>
				{{ i18n.baseText('mcpServers.tools.row.remove') }}
			</N8nButton>
		</template>
		<template v-if="canUpdate" #footerActions>
			<N8nButton
				variant="solid"
				:disabled="!canSave"
				:loading="saving"
				data-test-id="mcp-custom-connector-save"
				data-attr="mcp-custom-connector-save"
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

.connect {
	display: flex;
	align-items: center;
	gap: var(--spacing--sm);
}

.instructions {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.instructionsText {
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}
</style>
