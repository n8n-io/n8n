import type {
	AgentJsonMcpServerConfig,
	McpRegistryServerResponse,
	McpServerToolResponse,
} from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { ref } from 'vue';

import {
	addConnector,
	getMcpRegistryServers,
	removeTool,
	updateConnector,
} from '../mcp-servers.api';
import {
	connectorName,
	defaultAuthentication,
	NEW_CONNECTOR_PERMISSIONS,
	toConnector,
} from '../utils/connector-config';

/**
 * The connector setup of the agent builder, a modal of the shell. It signs in, lists the tools of
 * the MCP server, and sets Allow or Block for each tool. It offers no "Ask first", because an AI
 * client cannot approve a call in n8n.
 */
export const CONNECTOR_SETUP_MODAL = 'agentToolConfigModal';

export interface ConnectorSetupOptions {
	projectId: () => string;
	serverId: () => string;
	/** The tool names of the server. A new connector takes a name that is free. */
	takenNames: () => ReadonlySet<string>;
	onAdded: (tool: McpServerToolResponse) => void;
	onUpdated: (tool: McpServerToolResponse) => void;
	onRemoved: (tool: McpServerToolResponse) => void;
}

export function useMcpServerConnectorSetup(options: ConnectorSetupOptions) {
	const i18n = useI18n();
	const toast = useToast();
	const rootStore = useRootStore();
	const modals = capabilityRegistry.tryUse(capabilities.modalOpeners);

	const registryServers = ref<McpRegistryServerResponse[]>([]);
	const registryLoading = ref(false);

	/** With `quiet`, a failed load shows no error, for a load that the user did not ask for. */
	async function loadRegistry({ quiet = false }: { quiet?: boolean } = {}) {
		registryLoading.value = true;
		try {
			const servers = await getMcpRegistryServers(rootStore.restApiContext);
			registryServers.value = servers.filter((server) => server.status === 'active');
		} catch (error) {
			if (!quiet) toast.showError(error, i18n.baseText('mcpServers.connectors.registryError'));
		} finally {
			registryLoading.value = false;
		}
	}

	function openSetup(data: Record<string, unknown>) {
		modals?.openModalWithData({ name: CONNECTOR_SETUP_MODAL, data });
	}

	function add(server: McpRegistryServerResponse) {
		openSetup({
			kind: 'registryMcpServer',
			mcpServer: {
				name: server.title,
				description: server.description,
				authentication: defaultAuthentication(server),
				metadata: { nodeTypeName: server.nodeTypeName },
				toolPermissions: NEW_CONNECTOR_PERMISSIONS,
			},
			projectId: options.projectId(),
			isNew: true,
			supportsToolApproval: false,
			// A connector keeps no timeout of its own.
			supportsConnectionTimeout: false,
			onConfirm: async (config: AgentJsonMcpServerConfig) => await saveNew(config),
		});
	}

	function edit(tool: McpServerToolResponse) {
		const connector = tool.connector;
		if (!connector) return;
		const registryTitle = registryServers.value.find(
			(server) => server.nodeTypeName === connector.metadata?.nodeTypeName,
		)?.title;
		openSetup({
			kind: 'registryMcpServer',
			mcpServer: {
				name: connector.metadata?.title ?? registryTitle ?? connector.name,
				authentication: connector.authentication,
				...(connector.credential && { credential: connector.credential }),
				...(connector.metadata && { metadata: connector.metadata }),
				toolPermissions: connector.toolPermissions,
			},
			projectId: options.projectId(),
			supportsToolApproval: false,
			supportsConnectionTimeout: false,
			onConfirm: async (config: AgentJsonMcpServerConfig) => await saveChanges(tool, config),
			onRemove: async () => await remove(tool),
		});
	}

	async function saveNew(config: AgentJsonMcpServerConfig) {
		const connector = toConnector(connectorName(config.name, options.takenNames()), config);
		try {
			const tool = await addConnector(
				rootStore.restApiContext,
				options.projectId(),
				options.serverId(),
				{ connector },
			);
			options.onAdded(tool);
		} catch (error) {
			toast.showError(error, i18n.baseText('mcpServers.connectors.addError'));
		}
	}

	async function saveChanges(tool: McpServerToolResponse, config: AgentJsonMcpServerConfig) {
		if (!tool.connector) return;
		// The name stays, because AI clients know the tools of the connector by it.
		const { name: _name, ...connector } = toConnector(tool.connector.name, config);
		try {
			const updated = await updateConnector(
				rootStore.restApiContext,
				options.projectId(),
				options.serverId(),
				tool.id,
				{ connector },
			);
			options.onUpdated(updated);
		} catch (error) {
			toast.showError(error, i18n.baseText('mcpServers.connectors.saveError'));
		}
	}

	async function remove(tool: McpServerToolResponse) {
		try {
			await removeTool(rootStore.restApiContext, options.projectId(), options.serverId(), tool.id);
			options.onRemoved(tool);
		} catch (error) {
			toast.showError(error, i18n.baseText('mcpServers.tools.removeError'));
		}
	}

	return {
		/** Whether the shell can open the connector setup. */
		available: modals !== undefined,
		registryServers,
		registryLoading,
		loadRegistry,
		add,
		edit,
	};
}
