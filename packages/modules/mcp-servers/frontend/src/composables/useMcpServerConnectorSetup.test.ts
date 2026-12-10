import type {
	AgentJsonMcpServerConfig,
	McpRegistryServerResponse,
	McpServerToolResponse,
} from '@n8n/api-types';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';

import { CONNECTOR_SETUP_MODAL, useMcpServerConnectorSetup } from './useMcpServerConnectorSetup';

const api = vi.hoisted(() => ({
	addConnector: vi.fn(),
	updateConnector: vi.fn(),
	removeTool: vi.fn(),
	getMcpRegistryServers: vi.fn(),
}));
vi.mock('../mcp-servers.api', () => api);
vi.mock('@n8n/stores/useRootStore', () => ({ useRootStore: () => ({ restApiContext: {} }) }));
const toast = vi.hoisted(() => ({ showError: vi.fn(), showMessage: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));

const notion = {
	slug: 'notion',
	nodeTypeName: '@n8n/mcp-registry.notion',
	title: 'Notion',
	description: 'Pages and databases',
	tagline: 'Connect to Notion',
	credentials: [{ credentialType: 'notionMcpOAuth2Api', name: 'Notion MCP OAuth2', value: 'x' }],
	status: 'active',
} as McpRegistryServerResponse;

function confirmed(overrides: Partial<AgentJsonMcpServerConfig> = {}): AgentJsonMcpServerConfig {
	return {
		name: 'Notion',
		description: 'Pages and databases',
		url: 'https://mcp.notion.com/mcp',
		transport: 'streamableHttp',
		authentication: 'notionMcpOAuth2Api',
		credential: 'cred-1',
		metadata: { nodeTypeName: '@n8n/mcp-registry.notion' },
		toolPermissions: { categories: { read: 'always_allow', write: 'blocked' } },
		connectionTimeoutMs: 60_000,
		...overrides,
	};
}

const connectorTool = {
	id: 'tool-1',
	kind: 'connector',
	toolName: 'notion',
	connector: {
		name: 'notion',
		url: 'https://mcp.notion.com/mcp',
		transport: 'streamableHttp',
		authentication: 'notionMcpOAuth2Api',
		credential: 'cred-1',
		metadata: { nodeTypeName: '@n8n/mcp-registry.notion' },
		toolPermissions: { categories: { read: 'always_allow', write: 'blocked' } },
	},
} as McpServerToolResponse;

type SetupData = {
	kind: string;
	mcpServer: Record<string, unknown>;
	isNew?: boolean;
	supportsToolApproval?: boolean;
	onConfirm: (config: AgentJsonMcpServerConfig) => Promise<void>;
	onRemove?: () => Promise<void>;
};

function setup(taken: string[] = []) {
	const openModalWithData = vi.fn();
	capabilityRegistry.provide(capabilities.modalOpeners, {
		openModal: vi.fn(),
		openModalWithData,
	});
	const callbacks = { onAdded: vi.fn(), onUpdated: vi.fn(), onRemoved: vi.fn() };
	const connectorSetup = useMcpServerConnectorSetup({
		projectId: () => 'project-1',
		serverId: () => 'server-1',
		takenNames: () => new Set(taken),
		...callbacks,
	});
	const lastSetup = () => {
		const [payload] = openModalWithData.mock.lastCall as [{ name: string; data: SetupData }];
		return payload;
	};
	return { connectorSetup, openModalWithData, lastSetup, ...callbacks };
}

afterEach(() => {
	capabilityRegistry.clear();
	vi.clearAllMocks();
});

describe('useMcpServerConnectorSetup', () => {
	it('opens the connector setup of the agent builder with read-only tools on and no approvals', () => {
		const { connectorSetup, lastSetup } = setup();

		connectorSetup.add(notion);

		const { name, data } = lastSetup();
		expect(name).toBe(CONNECTOR_SETUP_MODAL);
		expect(data).toMatchObject({
			kind: 'registryMcpServer',
			isNew: true,
			supportsToolApproval: false,
			supportsConnectionTimeout: false,
			mcpServer: {
				name: 'Notion',
				metadata: { nodeTypeName: '@n8n/mcp-registry.notion' },
				toolPermissions: { categories: { read: 'always_allow', write: 'blocked' } },
			},
		});
	});

	it('saves the setup as a connector with a free name and without the fields of an agent', async () => {
		const { connectorSetup, lastSetup, onAdded } = setup(['notion']);
		api.addConnector.mockResolvedValue(connectorTool);
		connectorSetup.add(notion);

		await lastSetup().data.onConfirm(confirmed());

		expect(api.addConnector).toHaveBeenCalledWith({}, 'project-1', 'server-1', {
			connector: {
				name: 'notion_2',
				url: 'https://mcp.notion.com/mcp',
				transport: 'streamableHttp',
				authentication: 'notionMcpOAuth2Api',
				credential: 'cred-1',
				metadata: { nodeTypeName: '@n8n/mcp-registry.notion', title: 'Notion' },
				toolPermissions: { categories: { read: 'always_allow', write: 'blocked' } },
			},
		});
		expect(onAdded).toHaveBeenCalledWith(connectorTool);
	});

	it('shows an error and adds nothing when the server refuses the connector', async () => {
		const { connectorSetup, lastSetup, onAdded } = setup();
		api.addConnector.mockRejectedValue(new Error('The credential is missing.'));
		connectorSetup.add(notion);

		await lastSetup().data.onConfirm(confirmed());

		expect(toast.showError).toHaveBeenCalledTimes(1);
		expect(onAdded).not.toHaveBeenCalled();
	});

	it('keeps the name of a connector when its setup changes the account', async () => {
		const { connectorSetup, lastSetup, onUpdated } = setup();
		api.updateConnector.mockResolvedValue(connectorTool);
		connectorSetup.edit(connectorTool);

		await lastSetup().data.onConfirm(confirmed({ name: 'Team Notion', credential: 'cred-2' }));

		const [, , , toolId, body] = api.updateConnector.mock.lastCall as unknown[];
		expect(toolId).toBe('tool-1');
		expect(body).toEqual({
			connector: expect.objectContaining({
				credential: 'cred-2',
				metadata: { nodeTypeName: '@n8n/mcp-registry.notion', title: 'Team Notion' },
			}),
		});
		expect(body).not.toHaveProperty('connector.name');
		expect(onUpdated).toHaveBeenCalledWith(connectorTool);
	});

	it('removes a connector from its setup', async () => {
		const { connectorSetup, lastSetup, onRemoved } = setup();
		api.removeTool.mockResolvedValue(undefined);
		connectorSetup.edit(connectorTool);

		await lastSetup().data.onRemove?.();

		expect(api.removeTool).toHaveBeenCalledWith({}, 'project-1', 'server-1', 'tool-1');
		expect(onRemoved).toHaveBeenCalledWith(connectorTool);
	});
});
