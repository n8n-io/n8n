import type { McpServerNodeTool, McpServerToolResponse } from '@n8n/api-types';
import {
	capabilities,
	capabilityRegistry,
	componentRegistry,
	type SlotNodeToolSettingsProps,
	type SlotToolConnectionItem,
	type TypeDescriptions,
} from '@n8n/frontend-module-sdk';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { fireEvent, waitFor } from '@testing-library/vue';
import { defineComponent, ref } from 'vue';

import McpNodeToolModal from './McpNodeToolModal.vue';

type INode = SlotNodeToolSettingsProps['initialNode'];
type NodeTypeDescription = Awaited<ReturnType<TypeDescriptions['toolNodeTypes']>>[number];

const api = vi.hoisted(() => ({ addNodeTool: vi.fn(), updateNodeTool: vi.fn() }));
vi.mock('../mcp-servers.api', () => api);

const toast = vi.hoisted(() => ({ showError: vi.fn(), showMessage: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));

const track = vi.hoisted(() => vi.fn());
vi.mock('@n8n/composables/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

const panel = {
	props: ref<Partial<SlotNodeToolSettingsProps>>({}),
	node: ref<INode | null>(null),
};

function nodeType(name: string, displayName: string, version: number | number[]) {
	return {
		name,
		displayName,
		version,
		description: `${displayName} actions`,
	} as NodeTypeDescription;
}

const SLACK = nodeType('n8n-nodes-base.slackTool', 'Slack Tool', [2.2, 2.3]);
const HTTP = nodeType('n8n-nodes-base.httpRequestTool', 'HTTP Request Tool', 4.2);
const MCP_CLIENT = nodeType('@n8n/n8n-nodes-langchain.mcpClientTool', 'MCP Client Tool', 1);
const NOT_INSTALLED = nodeType('n8n-nodes-acme.acmeTool', 'Acme Tool', 1);

const AgentModalMultiStepStub = defineComponent({
	props: {
		open: { type: Boolean, default: false },
		step: { type: String, default: 'select' },
		title: { type: String, default: '' },
		showBack: { type: Boolean, default: false },
		showFooter: { type: Boolean, default: false },
		editableTitle: { type: Boolean, default: false },
	},
	emits: ['update:open', 'update:title', 'back'],
	template: `<div v-if="open" :data-step="step">
		<button v-if="showBack" data-test-id="back" @click="$emit('back')">Back</button>
		<slot name="titlePrefix" />
		<h2 data-test-id="title" :data-editable="editableTitle">{{ title }}</h2>
		<button data-test-id="rename" @click="$emit('update:title', 'Ping the team')">Rename</button>
		<slot />
		<footer v-if="showFooter"><slot name="footerLeft" /><slot name="footerActions" /></footer>
	</div>`,
});

const ToolsConnectionModalStub = defineComponent({
	props: { items: { type: Array as () => SlotToolConnectionItem[], default: () => [] } },
	emits: ['connect', 'open-detail'],
	template: `<div>
		<button
			v-for="item in items"
			:key="item.id"
			data-test-id="row"
			@click="$emit('connect', item)"
		>{{ item.title }}</button>
	</div>`,
});

const NodeToolSettingsStub = defineComponent({
	props: [
		'initialNode',
		'existingToolNames',
		'projectId',
		'fromAiDisabledParameters',
		'parameterIssues',
		'readOnly',
	],
	emits: ['update:valid', 'update:node-name', 'update:node', 'update:restricted'],
	setup(props, { expose }) {
		panel.props.value = props;
		panel.node.value = props.initialNode;
		expose({ getNode: () => panel.node.value, handleChangeName: vi.fn() });
		return { currentNode: () => panel.node.value };
	},
	template: `<div data-test-id="panel">
		<button data-test-id="make-valid" @click="$emit('update:valid', true)" />
		<button data-test-id="send-node" @click="$emit('update:node', currentNode())" />
		<span data-test-id="url-issue">{{ parameterIssues?.url?.[0] }}</span>
	</div>`,
});

const NodeTypeIconStub = defineComponent({
	props: ['nodeType', 'circle'],
	template: '<span data-test-id="title-icon" :data-circle="circle">{{ nodeType?.name }}</span>',
});

const typeDescriptions: TypeDescriptions = {
	load: vi.fn(async () => {}),
	nodeTypes: () => [SLACK, HTTP, MCP_CLIENT],
	toolNodeTypes: vi.fn(async () => [SLACK, HTTP, MCP_CLIENT, NOT_INSTALLED]),
	credentialTypeDisplayName: () => undefined,
};

const renderComponent = createComponentRenderer(McpNodeToolModal);

const SAVED_TOOL = {
	id: 'tool-1',
	kind: 'node',
	toolName: 'post_message',
} as McpServerToolResponse;

function render(props: Partial<InstanceType<typeof McpNodeToolModal>['$props']> = {}) {
	return renderComponent({
		props: {
			open: true,
			projectId: 'project-1',
			serverId: 'server-1',
			tool: null,
			node: null,
			existingNodeNames: ['Slack'],
			canUpdate: true,
			...props,
		},
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	panel.node.value = null;
	componentRegistry.register('agent-modal-multi-step', AgentModalMultiStepStub);
	componentRegistry.register('tools-connection-modal', ToolsConnectionModalStub);
	componentRegistry.register('node-tool-settings', NodeToolSettingsStub);
	componentRegistry.register('node-type-icon', NodeTypeIconStub);
	capabilityRegistry.provide(capabilities.typeDescriptions, typeDescriptions);
	api.addNodeTool.mockResolvedValue(SAVED_TOOL);
	api.updateNodeTool.mockResolvedValue(SAVED_TOOL);
});

afterEach(() => {
	componentRegistry.clear();
	capabilityRegistry.clear();
});

describe('McpNodeToolModal', () => {
	it('lists the installed tool nodes of the agent catalog, without the MCP Client node', async () => {
		const { findAllByTestId, getByTestId } = render();

		const rows = await findAllByTestId('row');

		expect(rows.map((row) => row.textContent)).toEqual(['Slack', 'HTTP Request']);
		expect(getByTestId('title')).toHaveTextContent('Add tool');
	});

	it('opens the agent node panel on Set up, as the agent builder does', async () => {
		const { findAllByTestId, findByTestId, getByTestId } = render();

		await fireEvent.click((await findAllByTestId('row'))[0]);

		await findByTestId('panel');
		expect(panel.props.value).toMatchObject({
			initialNode: { name: 'Slack', type: 'n8n-nodes-base.slackTool', typeVersion: 2.3 },
			existingToolNames: ['Slack'],
			projectId: 'project-1',
			fromAiDisabledParameters: [],
		});
		expect(getByTestId('title')).toHaveTextContent('Slack');
		expect(getByTestId('title')).toHaveAttribute('data-editable', 'true');
		expect(getByTestId('title-icon')).toHaveTextContent('n8n-nodes-base.slackTool');
		expect(getByTestId('back')).toBeInTheDocument();
		expect(track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_STARTED_ADDING_TOOL_TO_CUSTOM_MCP_SERVER,
			{ server_id: 'server-1', tool_kind: 'node', method: 'setup' },
		);
	});

	it('asks to fix the fields on Save while the panel is not valid, and saves nothing', async () => {
		const { findAllByTestId, findByTestId, getByTestId, queryByTestId } = render();
		await fireEvent.click((await findAllByTestId('row'))[0]);
		await findByTestId('panel');
		expect(queryByTestId('mcp-node-tool-validation-error')).not.toBeInTheDocument();

		await fireEvent.click(getByTestId('mcp-node-tool-save'));

		expect(getByTestId('mcp-node-tool-validation-error')).toHaveTextContent(
			'Fix the highlighted fields before saving.',
		);
		expect(api.addNodeTool).not.toHaveBeenCalled();
	});

	it('adds the node with its credentials, also Gateway credits, and closes', async () => {
		const { findAllByTestId, findByTestId, getByTestId, emitted } = render();
		await fireEvent.click((await findAllByTestId('row'))[0]);
		await findByTestId('panel');
		await fireEvent.click(getByTestId('make-valid'));
		panel.node.value = {
			id: 'n1',
			name: 'Send a message in Slack',
			type: 'n8n-nodes-base.slackTool',
			typeVersion: 2.3,
			position: [0, 0],
			parameters: { resource: 'message' },
			credentials: {
				slackApi: { id: 'cred-1', name: 'Team Slack' },
				openAiApi: { id: null, name: '', __aiGatewayManaged: true },
				unsetApi: { id: null, name: '' },
			},
		};

		await fireEvent.click(getByTestId('mcp-node-tool-save'));

		await waitFor(() => expect(emitted().saved).toEqual([[SAVED_TOOL]]));
		expect(api.addNodeTool).toHaveBeenCalledWith(expect.anything(), 'project-1', 'server-1', {
			node: {
				name: 'Send a message in Slack',
				nodeType: 'n8n-nodes-base.slackTool',
				nodeTypeVersion: 2.3,
				nodeParameters: { resource: 'message' },
				credentials: {
					slackApi: { id: 'cred-1', name: 'Team Slack' },
					openAiApi: { id: null, name: '', __aiGatewayManaged: true },
				},
			},
		});
		expect(emitted()['update:open']).toEqual([[false]]);
	});

	it('locks the URL of an HTTP Request tool, and shows the URL issue on Save', async () => {
		const { findAllByTestId, findByTestId, getByTestId } = render();
		await fireEvent.click((await findAllByTestId('row'))[1]);
		await findByTestId('panel');
		expect(panel.props.value.fromAiDisabledParameters).toEqual(['url', 'baseUrl']);
		await fireEvent.click(getByTestId('make-valid'));
		panel.node.value = {
			...(panel.node.value as INode),
			parameters: { url: "={{ $fromAI('url') }}" },
		};
		await fireEvent.click(getByTestId('send-node'));

		await fireEvent.click(getByTestId('mcp-node-tool-save'));

		expect(getByTestId('url-issue')).toHaveTextContent('Enter a fixed URL.');
		expect(api.addNodeTool).not.toHaveBeenCalled();
	});

	it('removes a saved node tool, and edits it without the picker', async () => {
		const node: McpServerNodeTool = {
			name: 'Post message',
			nodeType: 'n8n-nodes-base.slackTool',
			nodeTypeVersion: 2.3,
			nodeParameters: { resource: 'message' },
		};
		const { findByTestId, getByTestId, queryByTestId, emitted } = render({
			tool: SAVED_TOOL,
			node,
			existingNodeNames: [],
		});

		await findByTestId('panel');
		expect(queryByTestId('back')).not.toBeInTheDocument();
		expect(getByTestId('title')).toHaveTextContent('Post message');
		expect(typeDescriptions.toolNodeTypes).not.toHaveBeenCalled();

		await fireEvent.click(getByTestId('mcp-node-tool-remove'));
		expect(emitted().remove).toEqual([[]]);

		await fireEvent.click(getByTestId('make-valid'));
		await fireEvent.click(getByTestId('mcp-node-tool-save'));
		await waitFor(() =>
			expect(api.updateNodeTool).toHaveBeenCalledWith(
				expect.anything(),
				'project-1',
				'server-1',
				'tool-1',
				{
					node: {
						name: 'Post message',
						nodeType: 'n8n-nodes-base.slackTool',
						nodeTypeVersion: 2.3,
						nodeParameters: { resource: 'message' },
						credentials: undefined,
					},
				},
			),
		);
	});

	it('shows the reason and Remove for a saved node tool whose node cannot be read', async () => {
		const broken = { ...SAVED_TOOL, brokenReason: 'node_unavailable' } as McpServerToolResponse;
		const { findByTestId, getByTestId, queryByTestId, emitted } = render({
			tool: broken,
			node: null,
		});

		expect(await findByTestId('mcp-node-tool-broken')).toHaveTextContent(
			'The node cannot run as a tool.',
		);
		expect(getByTestId('title')).toHaveTextContent('post_message');
		expect(queryByTestId('mcp-node-tool-save')).not.toBeInTheDocument();
		await fireEvent.click(getByTestId('mcp-node-tool-remove'));
		expect(emitted().remove).toEqual([[]]);
		expect(typeDescriptions.toolNodeTypes).not.toHaveBeenCalled();
	});

	it.each([
		['credential_unavailable', 'n8n-nodes-base.slackTool', 'The selected credential was deleted'],
		['node_unavailable', 'n8n-nodes-base.slackTool', 'The node cannot run as a tool.'],
	])(
		'shows the %s reason above the node panel of a readable node',
		async (brokenReason, nodeType, text) => {
			const broken = { ...SAVED_TOOL, brokenReason } as McpServerToolResponse;
			const { findByTestId, getByTestId } = render({
				tool: broken,
				node: { name: 'Post message', nodeType, nodeTypeVersion: 2.3, nodeParameters: {} },
			});

			const callout = await findByTestId('mcp-node-tool-broken');
			expect(callout).toHaveTextContent(text);
			expect(
				callout.compareDocumentPosition(getByTestId('panel')) & Node.DOCUMENT_POSITION_FOLLOWING,
			).toBeTruthy();
			expect(getByTestId('mcp-node-tool-save')).toBeInTheDocument();
		},
	);

	it('shows only the reason and Remove when the node type of a broken tool is not installed', async () => {
		const broken = { ...SAVED_TOOL, brokenReason: 'node_unavailable' } as McpServerToolResponse;
		const { findByTestId, getByTestId, queryByTestId } = render({
			tool: broken,
			node: {
				name: 'Acme',
				nodeType: 'n8n-nodes-acme.acmeTool',
				nodeTypeVersion: 1,
				nodeParameters: {},
			},
		});

		expect(await findByTestId('mcp-node-tool-broken')).toHaveTextContent(
			'The node cannot run as a tool.',
		);
		expect(queryByTestId('panel')).not.toBeInTheDocument();
		expect(queryByTestId('mcp-node-tool-save')).not.toBeInTheDocument();
		expect(getByTestId('title')).toHaveAttribute('data-editable', 'false');
		expect(getByTestId('mcp-node-tool-remove')).toBeInTheDocument();
	});
});
