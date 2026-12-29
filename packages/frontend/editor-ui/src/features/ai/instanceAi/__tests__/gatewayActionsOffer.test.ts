import { describe, expect, it } from 'vitest';
import type { McpRegistryServerResponse } from '@n8n/api-types';

import {
	toGatewayActionAttachment,
	toGatewayActionChips,
	type GatewayActionChip,
} from '@/features/ai/instanceAi/gatewayActionsOffer';

const searchTheWeb: GatewayActionChip = {
	slug: 'n8n-connect-search-the-web',
	nodeTypeName: '@n8n/mcp-registry.n8nConnectSearchTheWeb',
	title: 'Search the web',
	description: 'Search the web',
	iconUrl: 'https://example.com/search.svg',
	tags: ['web-search', 'news', 'competitors'],
};
const readWebPage: GatewayActionChip = {
	slug: 'n8n-connect-read-web-page',
	nodeTypeName: '@n8n/mcp-registry.n8nConnectReadWebPage',
	title: 'Read web page',
	iconUrl: 'https://example.com/file-text.svg',
	tags: ['web-page', 'url', 'article'],
};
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
		tags: ['web-search', 'news', 'competitors'],
		...overrides,
	};
}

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

	it('gives an action without tags an empty list, so it never matches', () => {
		expect(toGatewayActionChips([server({ tags: undefined })])[0].tags).toEqual([]);
	});

	it('keeps the description, for the hover text', () => {
		expect(
			toGatewayActionChips([server({ description: 'Search the web for facts' })])[0].description,
		).toBe('Search the web for facts');
	});
});

describe('toGatewayActionAttachment', () => {
	it('keeps what the message needs and drops the offer fields', () => {
		expect(toGatewayActionAttachment(readWebPage)).toEqual({
			type: 'gateway-action',
			slug: readWebPage.slug,
			nodeTypeName: readWebPage.nodeTypeName,
			title: 'Read web page',
		});
	});
});
