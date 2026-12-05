import { TOOL_NODE_ICON_RESOLVER_KEY, type NodeConnectionItem } from '@n8n/design-system';
import {
	N8nToolConnectionDetailView,
	N8nToolConnectionRow,
} from '@n8n/design-system/tools-connection';
import { createTestingPinia } from '@pinia/testing';
import type { INodeTypeDescription } from 'n8n-workflow';

import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { getNodeIconSourceByName } from '@/app/utils/nodeIcon';

const slackRow: NodeConnectionItem = {
	id: 'nodeType:n8n-nodes-base.slackTool',
	kind: 'node',
	title: 'Slack',
	status: 'none',
	nodeTypeName: 'n8n-nodes-base.slackTool',
};

describe('tool connection icons', () => {
	const global = { provide: { [TOOL_NODE_ICON_RESOLVER_KEY]: getNodeIconSourceByName } };
	const renderRow = createComponentRenderer(N8nToolConnectionRow, { global });
	const renderDetail = createComponentRenderer(N8nToolConnectionDetailView, { global });
	let pinia: ReturnType<typeof createTestingPinia>;

	beforeEach(() => {
		pinia = createTestingPinia();
		mockedStore(useNodeTypesStore).getNodeType = vi.fn((name: string) =>
			name === slackRow.nodeTypeName
				? ({ name, iconUrl: 'icons/slack.svg' } as unknown as INodeTypeDescription)
				: null,
		);
	});

	it('keeps the icon that the row gives', () => {
		const iconSource = { type: 'file', src: 'icons/custom.svg' } as const;
		const { container } = renderRow({ pinia, props: { item: { ...slackRow, iconSource } } });
		expect(container.querySelector('img')).toHaveAttribute('src', iconSource.src);
	});

	it('takes the icon of the node type for a node row without an icon', () => {
		const { container } = renderRow({ pinia, props: { item: slackRow } });
		expect(container.querySelector('img')).toHaveAttribute(
			'src',
			expect.stringContaining('icons/slack.svg'),
		);
	});

	it('takes the icon of a community node type that is not installed', () => {
		mockedStore(useNodeTypesStore).communityNodeType = vi.fn((name: string) =>
			name === 'n8n-nodes-acme.greetTool'
				? ({ nodeDescription: { iconUrl: 'icons/acme.svg' } } as never)
				: undefined,
		);

		const { container } = renderRow({
			pinia,
			props: { item: { ...slackRow, nodeTypeName: 'n8n-nodes-acme.greetTool' } },
		});
		expect(container.querySelector('img')).toHaveAttribute('src', 'icons/acme.svg');
	});

	it('gives no icon for an unknown node type', () => {
		const { container } = renderRow({
			pinia,
			props: { item: { ...slackRow, nodeTypeName: 'n8n-nodes-base.unknownTool' } },
		});
		expect(container.querySelector('img')).toBeNull();
	});

	it('gives the node panel the icon of the node type for a node row without an icon', () => {
		const { container } = renderDetail({ pinia, props: { item: slackRow } });
		expect(container.querySelector('img')).toHaveAttribute(
			'src',
			expect.stringContaining('icons/slack.svg'),
		);
	});
});
