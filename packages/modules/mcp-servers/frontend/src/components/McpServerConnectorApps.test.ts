import {
	capabilities,
	capabilityRegistry,
	componentRegistry,
	type TypeDescriptions,
} from '@n8n/frontend-module-sdk';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { defineComponent } from 'vue';

import McpServerConnectorApps from './McpServerConnectorApps.vue';

type NodeTypeDescription = ReturnType<TypeDescriptions['nodeTypes']>[number];

const renderComponent = createComponentRenderer(McpServerConnectorApps);
const load = vi.fn(async () => {});

beforeEach(() => {
	load.mockClear();
	componentRegistry.register(
		'node-type-icon',
		defineComponent({
			props: ['nodeType'],
			template: '<span data-test-id="app-icon">{{ nodeType.name }}</span>',
		}),
	);
	capabilityRegistry.provide(capabilities.typeDescriptions, {
		load,
		nodeTypes: () => [
			{ name: '@n8n/mcp-registry.notion' } as NodeTypeDescription,
			{ name: '@n8n/mcp-registry.linear' } as NodeTypeDescription,
		],
		toolNodeTypes: vi.fn(async () => []),
		credentialTypeDisplayName: () => undefined,
	});
});

afterEach(() => {
	componentRegistry.clear();
	capabilityRegistry.clear();
});

describe('McpServerConnectorApps', () => {
	it('shows the first four apps with their icons, the rest as a count, and every name', () => {
		const apps = [
			{ nodeTypeName: '@n8n/mcp-registry.notion', title: 'Notion' },
			{ nodeTypeName: '@n8n/mcp-registry.linear', title: 'Linear' },
			{ title: 'Team wiki' },
			{ title: 'Tracker' },
			{ title: 'Docs' },
		];

		const { getAllByTestId, getByTestId } = renderComponent({ props: { apps } });

		expect(getAllByTestId('app-icon').map((icon) => icon.textContent)).toEqual([
			'@n8n/mcp-registry.notion',
			'@n8n/mcp-registry.linear',
		]);
		expect(getByTestId('mcp-server-card-apps')).toHaveTextContent('+1');
		expect(getByTestId('mcp-server-card-apps')).toHaveAttribute(
			'aria-label',
			'Notion, Linear, Team wiki, Tracker, Docs',
		);
		expect(load).toHaveBeenCalled();
	});

	it('loads no node types for apps added by URL only', () => {
		renderComponent({ props: { apps: [{ title: 'Team wiki' }] } });

		expect(load).not.toHaveBeenCalled();
	});
});
