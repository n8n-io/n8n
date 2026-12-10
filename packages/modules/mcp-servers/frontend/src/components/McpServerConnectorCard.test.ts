import { AI_GATEWAY_MANAGED_TAG, type McpServerToolResponse } from '@n8n/api-types';
import {
	capabilities,
	capabilityRegistry,
	componentRegistry,
	type TypeDescriptions,
} from '@n8n/frontend-module-sdk';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { fireEvent } from '@testing-library/vue';
import { defineComponent } from 'vue';

import McpServerConnectorCard from './McpServerConnectorCard.vue';

type NodeTypeDescription = ReturnType<TypeDescriptions['nodeTypes']>[number];

const renderComponent = createComponentRenderer(McpServerConnectorCard);

function connectorTool(overrides: Partial<McpServerToolResponse> = {}): McpServerToolResponse {
	return {
		id: 'tool-1',
		kind: 'connector',
		toolName: 'notion_team',
		brokenReason: null,
		connector: {
			name: 'notion_team',
			url: 'https://mcp.notion.com/mcp',
			transport: 'streamableHttp',
			authentication: 'notionMcpOAuth2Api',
			credential: 'cred-1',
			metadata: { nodeTypeName: '@n8n/mcp-registry.notion' },
			toolPermissions: { categories: { read: 'always_allow', write: 'blocked' } },
		},
		connectorTools: [
			{ name: 'notion-search', description: '', category: 'read' },
			{ name: 'notion-create-pages', description: '', category: 'write' },
		],
		connectorCredentialName: 'Acme workspace',
		...overrides,
	} as McpServerToolResponse;
}

beforeEach(() => {
	componentRegistry.register(
		'node-type-icon',
		defineComponent({ props: ['nodeType'], template: '<span data-test-id="app-icon" />' }),
	);
	capabilityRegistry.provide(capabilities.typeDescriptions, {
		load: vi.fn(async () => {}),
		nodeTypes: () => [
			{ name: '@n8n/mcp-registry.notion', displayName: 'Notion MCP' } as NodeTypeDescription,
		],
		toolNodeTypes: vi.fn(async () => []),
		credentialTypeDisplayName: () => undefined,
	});
});

afterEach(() => {
	componentRegistry.clear();
	capabilityRegistry.clear();
});

describe('McpServerConnectorCard', () => {
	it('shows the app, the prefix, the account, and how many tools AI clients get', () => {
		const { getByTestId, getByText } = renderComponent({ props: { tool: connectorTool() } });

		expect(getByText('Notion')).toBeInTheDocument();
		expect(getByTestId('mcp-connector-card')).toHaveTextContent(
			'notion_team_ · Runs as Acme workspace',
		);
		expect(getByTestId('mcp-connector-card-count')).toHaveTextContent('1 of 2 tools on');
		expect(getByTestId('app-icon')).toBeInTheDocument();
	});

	it.each([
		[
			'a connector without sign-in',
			{ credential: undefined, authentication: 'none' },
			'No sign-in',
		],
		[
			'a connector on Gateway credits',
			{ credential: AI_GATEWAY_MANAGED_TAG },
			'Runs on Gateway credits',
		],
	])('names how %s runs', (_name, change, text) => {
		const base = connectorTool();
		const tool = connectorTool({ connector: { ...base.connector!, ...change } });

		const { getByTestId } = renderComponent({ props: { tool } });

		expect(getByTestId('mcp-connector-card')).toHaveTextContent(text);
	});

	it('shows the title that the builder gave the connector', () => {
		const base = connectorTool();
		const tool = connectorTool({
			connector: {
				...base.connector!,
				metadata: { ...base.connector!.metadata, title: 'Team wiki' },
			},
		});

		const { getByText } = renderComponent({ props: { tool } });

		expect(getByText('Team wiki')).toBeInTheDocument();
	});

	it('titles a connector by URL after the host of its URL', () => {
		const base = connectorTool();
		const tool = connectorTool({
			toolName: 'tracker',
			connector: { ...base.connector!, url: 'https://mcp.linear.app/mcp', metadata: undefined },
		});

		const { getByText } = renderComponent({ props: { tool } });

		expect(getByText('Linear')).toBeInTheDocument();
	});

	it.each([
		[
			'a credential that the project cannot use',
			{ brokenReason: 'credential_unavailable' as const },
			'credential',
		],
		['no saved tools', { connectorTools: [] }, 'No saved tools. Open it to connect again.'],
		[
			'a last call that could not connect',
			{ connectorDisconnectedAt: '2026-12-08T11:00:00.000Z' },
			'The last call could not connect. Open it to check the sign-in.',
		],
	])('shows a problem for %s instead of the tool count', (_name, overrides, text) => {
		const { getByTestId, queryByTestId } = renderComponent({
			props: { tool: connectorTool(overrides) },
		});

		expect(getByTestId('mcp-connector-card-problem')).toHaveTextContent(text);
		expect(queryByTestId('mcp-connector-card-count')).not.toBeInTheDocument();
	});

	it('opens on click', async () => {
		const { getByTestId, emitted } = renderComponent({ props: { tool: connectorTool() } });

		await fireEvent.click(getByTestId('mcp-connector-card'));

		expect(emitted('click')).toHaveLength(1);
	});
});
