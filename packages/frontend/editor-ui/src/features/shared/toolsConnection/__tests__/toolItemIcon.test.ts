import { createTestingPinia } from '@pinia/testing';
import type { INodeTypeDescription } from 'n8n-workflow';

import { mockedStore } from '@/__tests__/utils';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';

import {
	resolveToolItemIcon,
	resolveToolItemNodeIcon,
} from '@/features/shared/toolsConnection/toolItemIcon';
import type { NodeConnectionItem } from '@/features/shared/toolsConnection/types';

const slackRow: NodeConnectionItem = {
	id: 'nodeType:n8n-nodes-base.slackTool',
	kind: 'node',
	title: 'Slack',
	status: 'none',
	nodeTypeName: 'n8n-nodes-base.slackTool',
};

describe('resolveToolItemIcon', () => {
	beforeEach(() => {
		createTestingPinia();
		mockedStore(useNodeTypesStore).getNodeType = vi.fn((name: string) =>
			name === slackRow.nodeTypeName
				? ({ name, iconUrl: 'icons/slack.svg' } as unknown as INodeTypeDescription)
				: null,
		);
	});

	it('keeps the icon that the row gives', () => {
		const iconSource = { type: 'icon', name: 'bolt' } as const;

		expect(resolveToolItemIcon({ ...slackRow, iconSource })).toBe(iconSource);
	});

	it('takes the icon of the node type for a node row without an icon', () => {
		expect(resolveToolItemIcon(slackRow)).toMatchObject({
			type: 'file',
			src: expect.stringContaining('icons/slack.svg'),
		});
	});

	it('gives no icon for an unknown node type', () => {
		expect(
			resolveToolItemIcon({ ...slackRow, nodeTypeName: 'n8n-nodes-base.unknownTool' }),
		).toBeNull();
	});

	it('gives the node panel the icon of the node type for a node row without an icon', () => {
		expect(resolveToolItemNodeIcon(slackRow)).toMatchObject({
			type: 'file',
			src: expect.stringContaining('icons/slack.svg'),
		});
	});
});
