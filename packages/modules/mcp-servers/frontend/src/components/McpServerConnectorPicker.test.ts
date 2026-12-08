import type { McpRegistryServerResponse } from '@n8n/api-types';
import {
	componentRegistry,
	type SlotToolConnectionItem,
	type SlotToolsConnectionModalProps,
} from '@n8n/frontend-module-sdk';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { defineComponent, ref } from 'vue';

import McpServerConnectorPicker from './McpServerConnectorPicker.vue';

const picker = ref<Partial<SlotToolsConnectionModalProps>>({});

const AgentModalMultiStepStub = defineComponent({
	props: { open: { type: Boolean, default: false } },
	template: '<div v-if="open"><slot /></div>',
});

const ToolsConnectionModalStub = defineComponent({
	props: ['items', 'connectLabel', 'connectedLabel', 'keepItemOrder', 'createAction'],
	setup(props) {
		picker.value = props;
		return {};
	},
	template: '<div data-test-id="picker" />',
});

const server = (slug: string, title: string) =>
	({
		slug,
		title,
		nodeTypeName: `@n8n/mcp-registry.${slug}`,
		tagline: `Connect to ${title}`,
		status: 'active',
	}) as McpRegistryServerResponse;

const renderComponent = createComponentRenderer(McpServerConnectorPicker);

beforeEach(() => {
	componentRegistry.register('agent-modal-multi-step', AgentModalMultiStepStub);
	componentRegistry.register('tools-connection-modal', ToolsConnectionModalStub);
});

afterEach(() => {
	componentRegistry.clear();
});

describe('McpServerConnectorPicker', () => {
	it('lists the popular apps first, and shows an app that the server has as added', async () => {
		const { findByTestId } = renderComponent({
			props: {
				open: true,
				loading: false,
				servers: [
					server('airtable', 'Airtable'),
					server('apify', 'Apify'),
					server('notion', 'Notion'),
				],
				addedNodeTypes: ['@n8n/mcp-registry.notion'],
			},
		});
		await findByTestId('picker');

		const items = (picker.value.items ?? []) as SlotToolConnectionItem[];
		expect(items.map((item) => [item.title, item.status])).toEqual([
			['Notion', 'connected'],
			['Airtable', 'none'],
			['Apify', 'none'],
		]);
		expect(picker.value.keepItemOrder).toBe(true);
		expect(picker.value.connectedLabel?.(items[0])).toBe('Added');
	});
});
