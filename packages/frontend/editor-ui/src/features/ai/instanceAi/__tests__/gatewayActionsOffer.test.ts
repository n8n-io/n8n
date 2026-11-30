import { describe, expect, it } from 'vitest';
import type { McpRegistryServerResponse } from '@n8n/api-types';

import {
	gatewayActionsOfferKey,
	getGatewayActionsOffer,
	toGatewayActionChips,
	type GatewayActionChip,
	type GatewayActionsOfferInput,
} from '../gatewayActionsOffer';

const searchTheWeb: GatewayActionChip = {
	slug: 'n8n-connect-search-the-web',
	nodeTypeName: '@n8n/mcp-registry.n8nConnectSearchTheWeb',
	title: 'Search the web',
	iconUrl: 'https://example.com/search.svg',
};
const readWebPage: GatewayActionChip = {
	slug: 'n8n-connect-read-web-page',
	nodeTypeName: '@n8n/mcp-registry.n8nConnectReadWebPage',
	title: 'Read web page',
	iconUrl: 'https://example.com/file-text.svg',
};

function input(overrides: Partial<GatewayActionsOfferInput> = {}): GatewayActionsOfferInput {
	return {
		isRunSettled: true,
		latestBuildWorkflowId: 'wf-1',
		lastRunSucceeded: true,
		isAiGatewayEnabled: true,
		balance: 5,
		actions: [searchTheWeb, readWebPage],
		workflowNodeTypes: ['n8n-nodes-base.formTrigger', 'n8n-nodes-base.slack'],
		attachedSlugs: [],
		dismissedKeys: [],
		...overrides,
	};
}

function server(overrides: Partial<McpRegistryServerResponse>): McpRegistryServerResponse {
	return {
		slug: 'n8n-connect-search-the-web',
		nodeTypeName: '@n8n/mcp-registry.n8nConnectSearchTheWeb',
		name: 'com.n8n/gateway-action-search-the-web',
		title: 'Search the web',
		description: 'Search the web',
		tagline: 'Search the web',
		version: '1.0.0',
		updatedAt: '2026-11-30T10:00:00.000Z',
		icons: [{ src: 'https://example.com/search.svg' }],
		credentials: [],
		tools: [],
		isTemplated: false,
		isOfficial: false,
		status: 'active',
		aiGatewayKind: 'action',
		...overrides,
	};
}

describe('gatewayActionsOfferKey', () => {
	it('scopes the dismissal to the workflow', () => {
		expect(gatewayActionsOfferKey('wf-1')).toBe('gateway-actions:wf-1');
	});
});

describe('toGatewayActionChips', () => {
	it('keeps only active actions, with their title and first icon', () => {
		const chips = toGatewayActionChips([
			server({}),
			server({ slug: 'n8n-connect-brave-search', aiGatewayKind: undefined }),
			server({ slug: 'n8n-connect-old-action', status: 'deprecated' }),
		]);

		expect(chips).toEqual([searchTheWeb]);
	});

	it('leaves the icon out when the server has none', () => {
		expect(toGatewayActionChips([server({ icons: [] })])).toEqual([
			{ ...searchTheWeb, iconUrl: undefined },
		]);
	});
});

describe('getGatewayActionsOffer', () => {
	it('offers every action after a build whose test run worked', () => {
		expect(getGatewayActionsOffer(input())).toEqual({
			workflowId: 'wf-1',
			chips: [searchTheWeb, readWebPage],
		});
	});

	it.each<[string, Partial<GatewayActionsOfferInput>]>([
		['while the run is still going', { isRunSettled: false }],
		['without a build in the thread', { latestBuildWorkflowId: null }],
		['when the test run did not work', { lastRunSucceeded: false }],
		['when Gateway credits are off', { isAiGatewayEnabled: false }],
		['when the balance is empty', { balance: 0 }],
		['before the balance is known', { balance: undefined }],
		['before the workflow nodes are known', { workflowNodeTypes: undefined }],
		['when the user dismissed it for this workflow', { dismissedKeys: ['gateway-actions:wf-1'] }],
		['when there are no actions', { actions: [] }],
	])('offers nothing %s', (_case, overrides) => {
		expect(getGatewayActionsOffer(input(overrides))).toBeNull();
	});

	it('leaves out an action that the workflow already has', () => {
		const offer = getGatewayActionsOffer(
			input({ workflowNodeTypes: ['n8n-nodes-base.slack', searchTheWeb.nodeTypeName] }),
		);

		expect(offer?.chips).toEqual([readWebPage]);
	});

	it('offers nothing when the workflow has every action', () => {
		const offer = getGatewayActionsOffer(
			input({ workflowNodeTypes: [searchTheWeb.nodeTypeName, readWebPage.nodeTypeName] }),
		);

		expect(offer).toBeNull();
	});

	// The chip moves to the input; removing it there puts it back in the row.
	it('leaves out an action that is attached to the input', () => {
		const offer = getGatewayActionsOffer(input({ attachedSlugs: [searchTheWeb.slug] }));

		expect(offer?.chips).toEqual([readWebPage]);
	});

	it('keeps the offer with no chips while every action is attached', () => {
		const offer = getGatewayActionsOffer(
			input({ attachedSlugs: [searchTheWeb.slug, readWebPage.slug] }),
		);

		expect(offer).toEqual({ workflowId: 'wf-1', chips: [] });
	});

	it('still offers for a workflow whose offer was dismissed elsewhere', () => {
		expect(
			getGatewayActionsOffer(input({ dismissedKeys: ['gateway-actions:wf-other'] })),
		).not.toBeNull();
	});
});
