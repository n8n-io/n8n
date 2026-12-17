import { beforeEach, describe, it, expect } from 'vitest';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import type { INode } from 'n8n-workflow';
import { inject } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';
import {
	ResourceMapperRefreshEmptySchemaKey,
	ResourceMapperSchemaAutoRefreshKey,
} from '@/app/constants';
import AgentToolConfigNodeContent from '../components/AgentToolConfigNodeContent.vue';

const renderComponent = createComponentRenderer(AgentToolConfigNodeContent, {
	global: {
		stubs: {
			NodeToolSettingsContent: {
				template:
					'<div data-test-id="node-tool-settings" :data-refresh-empty-schema="refreshEmptySchemaEnabled" :data-schema-auto-refresh="schemaAutoRefreshEnabled" :data-sync-node-to-ndv="syncNodeToNdv" :data-read-only="readOnly">{{ JSON.stringify(hiddenOperations) }}</div>',
				props: [
					'initialNode',
					'existingToolNames',
					'projectId',
					'hiddenOperations',
					'syncNodeToNdv',
					'readOnly',
				],
				setup() {
					return {
						refreshEmptySchemaEnabled: inject(ResourceMapperRefreshEmptySchemaKey, false),
						schemaAutoRefreshEnabled: inject(ResourceMapperSchemaAutoRefreshKey, true),
					};
				},
			},
		},
	},
});

const node: INode = {
	id: 'node-1',
	name: 'Slack',
	type: 'n8n-nodes-base.slackTool',
	typeVersion: 2.2,
	position: [0, 0],
	parameters: {},
};

describe('AgentToolConfigNodeContent', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia());
	});

	it('hides waiting operations and Custom API Call from inline agent tool execution', () => {
		const { container } = renderComponent({ props: { initialNode: node } });

		const hiddenOperations = container.textContent ?? '';
		expect(hiddenOperations).toContain('sendAndWait');
		expect(hiddenOperations).toContain('dispatchAndWait');
		expect(hiddenOperations).toContain('__CUSTOM_API_CALL__');
	});

	it('configures resource mapper schema refreshes', () => {
		const { container } = renderComponent({ props: { initialNode: node } });

		expect(container.querySelector('[data-schema-auto-refresh]')).toHaveAttribute(
			'data-schema-auto-refresh',
			'false',
		);
		expect(container.querySelector('[data-refresh-empty-schema]')).toHaveAttribute(
			'data-refresh-empty-schema',
			'true',
		);
	});

	it('syncs the tool node to the scoped NDV', () => {
		const { getByTestId } = renderComponent({
			props: { initialNode: node, contentTestId: 'node-tool-settings' },
		});

		expect(getByTestId('node-tool-settings')).toHaveAttribute('data-sync-node-to-ndv', 'true');
	});

	it('forwards the read-only state', () => {
		const { getByTestId } = renderComponent({
			props: { initialNode: node, contentTestId: 'node-tool-settings', readOnly: true },
		});

		expect(getByTestId('node-tool-settings')).toHaveAttribute('data-read-only', 'true');
	});
});
