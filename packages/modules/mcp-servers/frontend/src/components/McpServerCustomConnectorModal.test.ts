import type {
	McpServerConnector,
	McpServerConnectorDiscovery,
	McpServerToolResponse,
	McpToolPermissions,
} from '@n8n/api-types';
import {
	capabilities,
	capabilityRegistry,
	componentRegistry,
	type SlotMcpToolPermissionsProps,
	type SlotNodeToolSettingsProps,
	type TypeDescriptions,
} from '@n8n/frontend-module-sdk';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { fireEvent, waitFor } from '@testing-library/vue';
import { defineComponent, nextTick, ref } from 'vue';

import McpServerCustomConnectorModal from './McpServerCustomConnectorModal.vue';

type INode = SlotNodeToolSettingsProps['initialNode'];
type NodeTypeDescription = ReturnType<TypeDescriptions['nodeTypes']>[number];

const api = vi.hoisted(() => ({
	addConnector: vi.fn(),
	updateConnector: vi.fn(),
	discoverConnector: vi.fn(),
}));
vi.mock('../mcp-servers.api', () => api);

const toast = vi.hoisted(() => ({ showError: vi.fn(), showMessage: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));

const panel = {
	props: ref<Partial<SlotNodeToolSettingsProps>>({}),
	emit: (_node: INode) => {},
};
const editor = {
	props: ref<Partial<SlotMcpToolPermissionsProps>>({}),
	emit: (_permissions: McpToolPermissions) => {},
};

const MCP_CLIENT = {
	name: '@n8n/n8n-nodes-langchain.mcpClientTool',
	displayName: 'MCP Client Tool',
	version: [1, 1.4],
} as NodeTypeDescription;

const AgentModalMultiStepStub = defineComponent({
	props: {
		open: { type: Boolean, default: false },
		title: { type: String, default: '' },
		showFooter: { type: Boolean, default: false },
		editableTitle: { type: Boolean, default: false },
	},
	emits: ['update:open', 'update:title'],
	template: `<div v-if="open">
		<h2 data-test-id="title" :data-editable="editableTitle">{{ title }}</h2>
		<button data-test-id="rename" @click="$emit('update:title', 'Tracker')">Rename</button>
		<slot />
		<footer v-if="showFooter"><slot name="footerLeft" /><slot name="footerActions" /></footer>
	</div>`,
});

const NodeToolSettingsStub = defineComponent({
	props: [
		'initialNode',
		'projectId',
		'hiddenParameters',
		'hiddenIssuesParameters',
		'parameterIssues',
		'readOnly',
	],
	emits: ['update:node'],
	setup(props, { emit, expose }) {
		panel.props.value = props;
		const node = ref<INode>(props.initialNode);
		panel.emit = (next) => {
			node.value = next;
			emit('update:node', next);
		};
		emit('update:node', node.value);
		expose({ getNode: () => node.value, handleChangeName: vi.fn() });
		return {};
	},
	template: '<div data-test-id="panel">{{ parameterIssues?.endpointUrl?.[0] }}</div>',
});

const ToolPermissionsStub = defineComponent({
	props: [
		'modelValue',
		'availableTools',
		'serverTitle',
		'status',
		'excludePermissions',
		'newToolIds',
	],
	emits: ['update:modelValue'],
	setup(props, { emit }) {
		editor.props.value = props;
		editor.emit = (permissions) => emit('update:modelValue', permissions);
		return {};
	},
	template: '<div :data-status="status" />',
});

const typeDescriptions: TypeDescriptions = {
	load: vi.fn(async () => {}),
	nodeTypes: () => [MCP_CLIENT],
	toolNodeTypes: vi.fn(async () => []),
	credentialTypeDisplayName: () => undefined,
};

const LINEAR: McpServerConnectorDiscovery = {
	status: 'connected',
	tools: [
		{ name: 'list_issues', description: 'List issues', category: 'read' },
		{ name: 'create_issue', description: 'Create an issue', category: 'write' },
	],
};

const CONNECTOR: McpServerConnector = {
	name: 'linear',
	url: 'https://mcp.linear.app/mcp',
	transport: 'streamableHttp',
	authentication: 'bearerAuth',
	credential: 'cred-1',
	toolPermissions: { categories: { read: 'always_allow', write: 'blocked' } },
};

const SAVED = { id: 'tool-1', kind: 'connector', toolName: 'linear' } as McpServerToolResponse;

const renderComponent = createComponentRenderer(McpServerCustomConnectorModal);

function render(tool: McpServerToolResponse | null = null) {
	return renderComponent({
		props: {
			open: true,
			projectId: 'project-1',
			serverId: 'server-1',
			tool,
			takenNames: new Set(['search_docs']),
			canUpdate: true,
		},
	});
}

/** The form after the user enters a URL and selects a credential, if any. */
function enterConnection(url: string, credential: string | null = 'cred-1') {
	const node = panel.props.value.initialNode;
	if (!node) throw new Error('The form is not open');
	panel.emit({
		...node,
		parameters: { ...node.parameters, endpointUrl: url, authentication: 'bearerAuth' },
		...(credential && { credentials: { httpBearerAuth: { id: credential, name: 'Linear key' } } }),
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	componentRegistry.register('agent-modal-multi-step', AgentModalMultiStepStub);
	componentRegistry.register('tools-connection-modal', defineComponent({ template: '<div />' }));
	componentRegistry.register('node-tool-settings', NodeToolSettingsStub);
	componentRegistry.register('mcp-tool-permissions', ToolPermissionsStub);
	capabilityRegistry.provide(capabilities.typeDescriptions, typeDescriptions);
	api.discoverConnector.mockResolvedValue(LINEAR);
	api.addConnector.mockResolvedValue(SAVED);
	api.updateConnector.mockResolvedValue(SAVED);
});

afterEach(() => {
	componentRegistry.clear();
	capabilityRegistry.clear();
});

describe('McpServerCustomConnectorModal', () => {
	it('connects with the connection of the form, then adds a connector named after the URL', async () => {
		const { findByTestId, getByTestId, emitted } = render();
		await findByTestId('panel');
		expect(panel.props.value).toMatchObject({
			initialNode: {
				type: '@n8n/n8n-nodes-langchain.mcpClientTool',
				typeVersion: 1.4,
				parameters: { endpointUrl: '', authentication: 'none' },
			},
			hiddenParameters: ['include', 'includeTools', 'excludeTools', 'options'],
			// The empty endpoint shows no warning before the user types.
			hiddenIssuesParameters: ['endpointUrl'],
		});

		// The account first, then the URL: n8n waits for List tools.
		enterConnection('', 'cred-1');
		await nextTick();
		enterConnection('https://mcp.linear.app/mcp');
		await waitFor(() => expect(getByTestId('title')).toHaveTextContent('Linear'));
		expect(panel.props.value.hiddenIssuesParameters).toEqual([]);
		expect(getByTestId('mcp-custom-connector-save')).toBeDisabled();
		expect(api.discoverConnector).not.toHaveBeenCalled();

		await fireEvent.click(getByTestId('mcp-custom-connector-connect'));

		await waitFor(() =>
			expect(getByTestId('mcp-custom-connector-permissions')).toHaveAttribute(
				'data-status',
				'connected',
			),
		);
		expect(api.discoverConnector).toHaveBeenCalledWith(expect.anything(), 'project-1', 'server-1', {
			connection: {
				url: 'https://mcp.linear.app/mcp',
				transport: 'streamableHttp',
				authentication: 'bearerAuth',
				credential: 'cred-1',
			},
		});
		expect(editor.props.value).toMatchObject({
			availableTools: [
				{ id: 'list_issues', name: 'list_issues', category: 'read' },
				{ id: 'create_issue', name: 'create_issue', category: 'write' },
			],
			excludePermissions: ['require_approval'],
		});

		const allowAll: McpToolPermissions = {
			categories: { read: 'always_allow', write: 'blocked' },
			tools: { create_issue: 'always_allow' },
		};
		editor.emit(allowAll);
		await fireEvent.click(getByTestId('mcp-custom-connector-save'));

		await waitFor(() => expect(emitted('saved')).toEqual([[SAVED]]));
		expect(api.addConnector).toHaveBeenCalledWith(expect.anything(), 'project-1', 'server-1', {
			connector: {
				name: 'linear',
				url: 'https://mcp.linear.app/mcp',
				transport: 'streamableHttp',
				authentication: 'bearerAuth',
				credential: 'cred-1',
				metadata: { title: 'Linear' },
				toolPermissions: allowAll,
			},
		});
		expect(emitted('update:open')).toEqual([[false]]);
	});

	it('names the connector after a title that the user changed', async () => {
		const { findByTestId, getByTestId } = render();
		await findByTestId('panel');
		await fireEvent.click(getByTestId('rename'));
		enterConnection('https://mcp.linear.app/mcp');
		await fireEvent.click(getByTestId('mcp-custom-connector-connect'));
		await waitFor(() => expect(getByTestId('mcp-custom-connector-save')).toBeEnabled());
		expect(getByTestId('title')).toHaveTextContent('Tracker');

		await fireEvent.click(getByTestId('mcp-custom-connector-save'));

		await waitFor(() =>
			expect(api.addConnector).toHaveBeenCalledWith(expect.anything(), 'project-1', 'server-1', {
				connector: expect.objectContaining({ name: 'tracker' }),
			}),
		);
	});

	it('needs a new connection before Save when the connection changes', async () => {
		const { findByTestId, getByTestId } = render();
		await findByTestId('panel');
		enterConnection('https://mcp.linear.app/mcp');
		await fireEvent.click(getByTestId('mcp-custom-connector-connect'));
		await waitFor(() => expect(getByTestId('mcp-custom-connector-save')).toBeEnabled());

		enterConnection('https://mcp.linear.app/v2/mcp');

		await waitFor(() => expect(getByTestId('mcp-custom-connector-save')).toBeDisabled());
		expect(getByTestId('mcp-custom-connector-permissions')).toHaveAttribute('data-status', 'none');
		expect(getByTestId('mcp-custom-connector-connect')).toHaveTextContent('List tools');
	});

	it('lists the tools at once when the user picks an account', async () => {
		const { findByTestId, getByTestId } = render();
		await findByTestId('panel');
		enterConnection('https://mcp.linear.app/mcp', null);
		await nextTick();
		expect(api.discoverConnector).not.toHaveBeenCalled();

		enterConnection('https://mcp.linear.app/mcp');

		await waitFor(() =>
			expect(getByTestId('mcp-custom-connector-permissions')).toHaveAttribute(
				'data-status',
				'connected',
			),
		);
		expect(api.discoverConnector).toHaveBeenCalledTimes(1);
	});

	it('shows why n8n could not connect, and keeps Save disabled', async () => {
		api.discoverConnector.mockResolvedValue({ status: 'disconnected', message: 'HTTP 401' });
		const { findByTestId, getByTestId } = render();
		await findByTestId('panel');
		enterConnection('https://mcp.linear.app/mcp');

		await fireEvent.click(getByTestId('mcp-custom-connector-connect'));

		expect(await findByTestId('mcp-custom-connector-error')).toHaveTextContent(
			'Could not connect to the MCP server: HTTP 401',
		);
		expect(getByTestId('mcp-custom-connector-save')).toBeDisabled();
	});

	it('does not connect to a URL from an expression', async () => {
		const { findByTestId, getByTestId } = render();
		await findByTestId('panel');

		enterConnection('={{ $json.url }}');

		await waitFor(() =>
			expect(getByTestId('panel')).toHaveTextContent('Enter a fixed URL.', {
				normalizeWhitespace: true,
			}),
		);
		expect(getByTestId('mcp-custom-connector-connect')).toBeDisabled();
	});

	it('shows the saved tools at once, keeps them when n8n cannot connect, and still saves', async () => {
		api.discoverConnector.mockResolvedValue({ status: 'disconnected', message: 'timeout' });
		const tool = {
			...SAVED,
			connector: CONNECTOR,
			connectorTools: [{ name: 'list_issues', description: 'List issues', category: 'read' }],
		} as McpServerToolResponse;
		const { findByTestId, getByTestId } = render(tool);

		expect(await findByTestId('mcp-custom-connector-error')).toHaveTextContent(
			'Could not connect to the MCP server: timeout. The list shows the tools from the last save. You can still change their permissions.',
		);
		expect(getByTestId('mcp-custom-connector-permissions')).toHaveAttribute(
			'data-status',
			'connected',
		);
		expect(editor.props.value.availableTools).toEqual([
			{ id: 'list_issues', name: 'list_issues', description: 'List issues', category: 'read' },
		]);
		const blockAll: McpToolPermissions = { categories: { read: 'blocked', write: 'blocked' } };
		editor.emit(blockAll);
		await fireEvent.click(getByTestId('mcp-custom-connector-save'));

		await waitFor(() =>
			expect(api.updateConnector).toHaveBeenCalledWith(
				expect.anything(),
				'project-1',
				'server-1',
				'tool-1',
				{ connector: expect.objectContaining({ toolPermissions: blockAll }) },
			),
		);
	});

	it('hides the saved tools after a change of the connection, until n8n connects', async () => {
		api.discoverConnector.mockResolvedValue({ status: 'disconnected', message: 'timeout' });
		const tool = {
			...SAVED,
			connector: CONNECTOR,
			connectorTools: [{ name: 'list_issues', description: 'List issues', category: 'read' }],
		} as McpServerToolResponse;
		const { findByTestId, getByTestId } = render(tool);
		await findByTestId('mcp-custom-connector-error');

		enterConnection('https://mcp.linear.app/v2/mcp');

		await waitFor(() =>
			expect(getByTestId('mcp-custom-connector-permissions')).toHaveAttribute(
				'data-status',
				'none',
			),
		);
		expect(getByTestId('mcp-custom-connector-save')).toBeDisabled();
	});

	it('shows the instructions that the MCP server sends to AI clients', async () => {
		api.discoverConnector.mockResolvedValue({
			...LINEAR,
			instructions: 'Search before you create an issue.',
		});
		const { findByTestId, getByTestId } = render();
		await findByTestId('panel');
		enterConnection('https://mcp.linear.app/mcp');

		await fireEvent.click(getByTestId('mcp-custom-connector-connect'));

		const panel = await findByTestId('mcp-custom-connector-instructions');
		expect(panel).toHaveTextContent('Instructions for AI clients');
		expect(panel).toHaveTextContent('Search before you create an issue.');
	});

	it('shows what the MCP server changed since the last save, and marks the new tools', async () => {
		const tool = {
			...SAVED,
			connector: CONNECTOR,
			connectorTools: [
				{ name: 'list_issues', description: 'List issues', category: 'read' },
				{ name: 'archive_issue', description: 'Archive an issue', category: 'write' },
			],
		} as McpServerToolResponse;
		const { findByTestId } = render(tool);

		const changes = await findByTestId('mcp-custom-connector-changes');

		expect(changes).toHaveTextContent(
			'The MCP server added 1 tool since the last save: create_issue. The MCP server removed 1 tool since the last save: archive_issue. AI clients see the change after you save.',
		);
		expect(editor.props.value.newToolIds).toEqual(['create_issue']);
	});

	it('lists the tools of a saved connector on open, and keeps its name on Save', async () => {
		const tool = { ...SAVED, connector: CONNECTOR } as McpServerToolResponse;
		const { findByTestId, getByTestId } = render(tool);

		await waitFor(() =>
			expect(getByTestId('mcp-custom-connector-permissions')).toHaveAttribute(
				'data-status',
				'connected',
			),
		);
		expect(getByTestId('title')).toHaveTextContent('linear');
		expect(getByTestId('title')).toHaveAttribute('data-editable', 'true');
		expect(editor.props.value.modelValue).toEqual(CONNECTOR.toolPermissions);

		const blockAll: McpToolPermissions = { categories: { read: 'blocked', write: 'blocked' } };
		editor.emit(blockAll);
		await fireEvent.click(await findByTestId('mcp-custom-connector-save'));

		await waitFor(() =>
			expect(api.updateConnector).toHaveBeenCalledWith(
				expect.anything(),
				'project-1',
				'server-1',
				'tool-1',
				{
					connector: {
						url: 'https://mcp.linear.app/mcp',
						transport: 'streamableHttp',
						authentication: 'bearerAuth',
						credential: 'cred-1',
						metadata: { title: 'linear' },
						toolPermissions: blockAll,
					},
				},
			),
		);
		expect(api.addConnector).not.toHaveBeenCalled();
	});
});
