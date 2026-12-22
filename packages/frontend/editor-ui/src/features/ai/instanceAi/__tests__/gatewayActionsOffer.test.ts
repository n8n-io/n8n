import { describe, expect, it } from 'vitest';
import type { McpRegistryServerResponse } from '@n8n/api-types';

import {
	agentChangeOf,
	agentToOfferNodes,
	isDismissedOffer,
	getGatewayActionsOffer,
	matchGatewayActions,
	toGatewayActionAttachment,
	toGatewayActionChips,
	type GatewayActionChip,
	type GatewayActionsOfferInput,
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
const readEntireWebsite: GatewayActionChip = {
	slug: 'n8n-connect-read-entire-website',
	nodeTypeName: '@n8n/mcp-registry.n8nConnectReadEntireWebsite',
	title: 'Read entire website',
	tags: ['website', 'docs'],
};

function input(overrides: Partial<GatewayActionsOfferInput> = {}): GatewayActionsOfferInput {
	return {
		isRunSettled: true,
		latestBuildId: 'wf-1',
		lastRunSucceeded: true,
		isAiGatewayEnabled: true,
		balance: 5,
		actions: [searchTheWeb, readWebPage],
		requestText:
			'Every morning, send me the news about our competitors and the article behind each url',
		builtNodes: [
			{ type: 'n8n-nodes-base.scheduleTrigger', name: 'Every morning' },
			{ type: 'n8n-nodes-base.slack', name: 'Send digest' },
		],
		attachedSlugs: [],
		hiddenSlugs: [],
		replyBuilt: true,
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

describe('agentChangeOf', () => {
	const toolCall = (result: unknown, toolName = 'agent_builder_patch_config') => ({
		toolCallId: 'tc-1',
		toolName,
		args: {},
		result,
		isLoading: false,
	});

	it('reads the Agent that a builder call changed', () => {
		expect(
			agentChangeOf(toolCall({ configMutated: true, agentId: 'agent-1', projectId: 'p-1' })),
		).toEqual({ agentId: 'agent-1', projectId: 'p-1' });
	});

	it.each([
		['a call that changed nothing', { agentId: 'agent-1', projectId: 'p-1' }],
		['a result without a project', { configMutated: true, agentId: 'agent-1' }],
		['a call that has no result yet', undefined],
	])('ignores %s', (_case, result) => {
		expect(agentChangeOf(toolCall(result))).toBeUndefined();
	});
});

describe('agentToOfferNodes', () => {
	it('gives the config as text, and each MCP server as a node of its type', () => {
		// A real config has more fields than the offer reads, as an Agent from the API does.
		const config = {
			instructions: 'Find news about each competitor',
			mcpServers: [
				{ name: 'Read web page', metadata: { nodeTypeName: readWebPage.nodeTypeName } },
				{ name: 'Own server' },
			],
		};
		const nodes = agentToOfferNodes({ name: 'Research assistant', config });

		expect(nodes.map(({ type }) => type)).toContain(readWebPage.nodeTypeName);
		expect(matchGatewayActions([searchTheWeb], JSON.stringify(nodes))).toEqual([searchTheWeb]);
	});

	it('works for an Agent without config', () => {
		expect(agentToOfferNodes({ name: 'New agent' })).toEqual([
			{ type: 'agent', name: 'New agent', parameters: undefined },
		]);
	});
});

describe('matchGatewayActions', () => {
	const actions = [searchTheWeb, readWebPage, readEntireWebsite];

	it('keeps the actions that have a tag in the text, most matched tags first', () => {
		expect(matchGatewayActions(actions, 'Read the article at this URL and the news')).toEqual([
			readWebPage,
			searchTheWeb,
		]);
	});

	it('reads a tag with "-" as words, and also matches its plural', () => {
		expect(matchGatewayActions(actions, 'Summarize the web pages')).toEqual([readWebPage]);
	});

	// A tag matches whole words only: "url" in "curl" or "docs" in "docstring" is noise.
	it('does not match a tag inside a longer word', () => {
		expect(matchGatewayActions(actions, 'Run the curl command and fix the docstring')).toEqual([]);
	});

	it('matches field names and expressions, as the text of a built node has them', () => {
		expect(matchGatewayActions(actions, '={{ $json.url.trim() }}')).toEqual([readWebPage]);
	});

	it('keeps the catalog order between actions with the same number of matches', () => {
		expect(matchGatewayActions(actions, 'news about a website')).toEqual([
			searchTheWeb,
			readEntireWebsite,
		]);
	});
});

describe('getGatewayActionsOffer', () => {
	it('offers the actions that fit the build, after its test run worked', () => {
		expect(getGatewayActionsOffer(input())).toEqual({
			targetId: 'wf-1',
			chips: [searchTheWeb, readWebPage],
		});
	});

	// The contact-form case: nothing in it needs the web, so no offer.
	it('offers nothing when no action fits the request or the workflow', () => {
		const offer = getGatewayActionsOffer(
			input({
				requestText: 'When someone fills in my contact form, add them to a sheet',
				builtNodes: [{ type: 'n8n-nodes-base.formTrigger', name: 'Contact form' }],
			}),
		);

		expect(offer).toBeNull();
	});

	it('finds a fit in the node names and parameters of the built workflow', () => {
		const offer = getGatewayActionsOffer(
			input({
				requestText: 'Summarize what people send in my form',
				builtNodes: [
					{
						type: 'n8n-nodes-base.formTrigger',
						name: 'Form',
						parameters: { formFields: { values: [{ fieldLabel: 'URL' }] } },
					},
				],
			}),
		);

		expect(offer?.chips).toEqual([readWebPage]);
	});

	describe('under a reply that only answers a question', () => {
		// The built nodes would match under every answer, and the offer would stick.
		it('ignores the text of the built nodes', () => {
			const offer = getGatewayActionsOffer(
				input({
					replyBuilt: false,
					requestText: 'How do I post the result to Teams instead?',
					builtNodes: [
						{
							type: 'n8n-nodes-base.set',
							name: 'Shape article',
							parameters: { url: '={{ $json.url }}' },
						},
					],
				}),
			);

			expect(offer).toBeNull();
		});

		it('offers the actions that the question names', () => {
			const offer = getGatewayActionsOffer(
				input({
					replyBuilt: false,
					actions: [searchTheWeb, readWebPage, readEntireWebsite],
					requestText: 'What is the best way to also read their entire website?',
				}),
			);

			expect(offer?.chips).toEqual([readEntireWebsite]);
		});
	});

	it('offers at most five actions', () => {
		const extra = Array.from({ length: 5 }, (_, i) => ({
			...searchTheWeb,
			slug: `extra-${i}`,
			nodeTypeName: `extra-${i}`,
		}));

		const offer = getGatewayActionsOffer(input({ actions: [searchTheWeb, readWebPage, ...extra] }));

		expect(offer?.chips).toHaveLength(5);
	});

	it.each<[string, Partial<GatewayActionsOfferInput>]>([
		['while the run is still going', { isRunSettled: false }],
		['without a build in the thread', { latestBuildId: null }],
		['when the test run did not work', { lastRunSucceeded: false }],
		['when Gateway credits are off', { isAiGatewayEnabled: false }],
		['when the balance is empty', { balance: 0 }],
		['before the balance is known', { balance: undefined }],
		['before the workflow nodes are known', { builtNodes: undefined }],
		['when there are no actions', { actions: [] }],
	])('offers nothing %s', (_case, overrides) => {
		expect(getGatewayActionsOffer(input(overrides))).toBeNull();
	});

	it('leaves out an action that the workflow already has', () => {
		const offer = getGatewayActionsOffer(
			input({
				builtNodes: [{ type: searchTheWeb.nodeTypeName, name: 'Search the web' }],
			}),
		);

		expect(offer?.chips).toEqual([readWebPage]);
	});

	it('offers nothing when the workflow has every action', () => {
		const offer = getGatewayActionsOffer(
			input({
				builtNodes: [
					{ type: searchTheWeb.nodeTypeName, name: 'Search the web' },
					{ type: readWebPage.nodeTypeName, name: 'Read web page' },
				],
			}),
		);

		expect(offer).toBeNull();
	});

	// The send of the draft adds it, so the card does not offer it twice.
	it('leaves out an action that is attached to the input', () => {
		const offer = getGatewayActionsOffer(input({ attachedSlugs: [searchTheWeb.slug] }));

		expect(offer?.chips).toEqual([readWebPage]);
	});

	it('offers nothing while every offered action is attached', () => {
		const offer = getGatewayActionsOffer(
			input({ attachedSlugs: [searchTheWeb.slug, readWebPage.slug] }),
		);

		expect(offer).toBeNull();
	});

	// An action picked in the @ menu was not taken from the row, so removing its
	// pill must not put it there.
	it('leaves out a hidden action, also when no pill holds it', () => {
		const offer = getGatewayActionsOffer(input({ hiddenSlugs: [searchTheWeb.slug] }));

		expect(offer?.chips).toEqual([readWebPage]);
	});

	it('offers nothing when every fitting action is hidden', () => {
		const offer = getGatewayActionsOffer(
			input({ hiddenSlugs: [searchTheWeb.slug, readWebPage.slug] }),
		);

		expect(offer).toBeNull();
	});

	// Attaching a chip must not pull a sixth action into the card.
	it('does not refill the card from the actions past the limit', () => {
		const extra = Array.from({ length: 4 }, (_, i) => ({
			...searchTheWeb,
			slug: `extra-${i}`,
			nodeTypeName: `extra-${i}`,
		}));

		const offer = getGatewayActionsOffer(
			input({ actions: [searchTheWeb, readWebPage, ...extra], attachedSlugs: [searchTheWeb.slug] }),
		);

		expect(offer?.chips.map(({ slug }) => slug)).toEqual([
			readWebPage.slug,
			'extra-0',
			'extra-1',
			'extra-2',
		]);
	});

	it('keeps a dismissed offer hidden until a new tool or target appears', () => {
		const dismissed = { targetId: 'wf-1', chips: [searchTheWeb, readWebPage] };
		const remaining = { targetId: 'wf-1', chips: [readWebPage] };
		expect(isDismissedOffer(remaining, dismissed)).toBe(true);
		expect(isDismissedOffer(dismissed, remaining)).toBe(false);
		expect(isDismissedOffer({ ...remaining, targetId: 'wf-2' }, dismissed)).toBe(false);
	});
});
