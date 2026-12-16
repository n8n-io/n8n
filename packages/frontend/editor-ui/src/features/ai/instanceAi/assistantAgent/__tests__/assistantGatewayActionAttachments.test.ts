import { describe, expect, it } from 'vitest';

import type { GatewayActionChip } from '@/features/ai/instanceAi/gatewayActionsOffer';

import {
	stagedGatewayActions,
	toGatewayActionComposerAttachment,
} from '@/features/ai/instanceAi/assistantAgent/assistantGatewayActionAttachments';

const readWebPage: GatewayActionChip = {
	slug: 'n8n-connect-read-web-page',
	nodeTypeName: '@n8n/mcp-registry.n8nConnectReadWebPage',
	title: 'Read web page',
	tags: ['url'],
};

describe('toGatewayActionComposerAttachment', () => {
	it('stages the action as a chip that sends its attachment', () => {
		expect(toGatewayActionComposerAttachment(readWebPage)).toEqual({
			chip: {
				id: 'gateway-action:n8n-connect-read-web-page',
				label: 'Read web page',
				icon: 'wallet',
				hostRendered: true,
			},
			clientContextPatch: {
				attachments: [
					{
						type: 'gateway-action',
						slug: 'n8n-connect-read-web-page',
						nodeTypeName: '@n8n/mcp-registry.n8nConnectReadWebPage',
						title: 'Read web page',
					},
				],
			},
		});
	});
});

describe('stagedGatewayActions', () => {
	it('reads the actions from the staged chips, with their chip ids, and skips the other chips', () => {
		const staged = [
			toGatewayActionComposerAttachment(readWebPage),
			{
				chip: { id: 'workflow:w1' },
				clientContextPatch: { attachments: [{ type: 'workflow', id: 'w1' }] },
			},
			{ chip: { id: 'no-patch' } },
		];

		expect(stagedGatewayActions(staged)).toEqual([
			{
				id: 'gateway-action:n8n-connect-read-web-page',
				attachment: {
					type: 'gateway-action',
					slug: 'n8n-connect-read-web-page',
					nodeTypeName: '@n8n/mcp-registry.n8nConnectReadWebPage',
					title: 'Read web page',
				},
			},
		]);
	});
});
