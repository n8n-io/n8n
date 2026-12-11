import type { INodeTypeDescription } from 'n8n-workflow';

import { serverToNodeDescription } from '../node-description-transform';
import { notionMockServer, linearMockServer } from '../registry/mock-servers';
import { synthesizeNodeTypeDef } from '../synthesize-type-def';

const baseDescription: INodeTypeDescription = {
	displayName: 'MCP Registry Client Tool',
	name: 'mcpRegistryClientTool',
	icon: 'fa:server',
	group: ['output'],
	version: 1,
	description: 'Connect to a registry-backed MCP server',
	defaults: { name: 'MCP Registry Client Tool' },
	inputs: [],
	outputs: [],
	codex: {
		alias: ['MCP', 'Model Context Protocol'],
		categories: ['AI'],
		subcategories: { AI: ['Model Context Protocol'] },
	},
	credentials: [],
	properties: [
		{
			displayName: 'Endpoint URL',
			name: 'endpointUrl',
			type: 'hidden',
			default: '',
		},
		{
			displayName: 'Server Transport',
			name: 'serverTransport',
			type: 'hidden',
			default: 'httpStreamable',
		},
		{
			displayName: 'Tools to Include',
			name: 'include',
			type: 'options',
			default: 'all',
			options: [],
		},
	],
};

// oauth2 servers never consult the predicate; this stub keeps those calls type-correct.
const isKnownCredentialType = () => true;

describe('synthesizeNodeTypeDef', () => {
	it('produces TypeScript content for the Notion registry node', () => {
		const description = serverToNodeDescription(
			notionMockServer,
			baseDescription,
			isKnownCredentialType,
		);
		expect(description).not.toBeNull();

		const content = synthesizeNodeTypeDef(description!);

		expect(content).toContain('notionMcpOAuth2Api');
		expect(content).toContain("node('notion', name, params");
		expect(content).toContain('type Params = {');
		// Hidden fields should not leak into the agent-facing schema.
		expect(content).not.toContain('endpointUrl');
		expect(content).not.toContain('serverTransport');
	});

	it('produces TypeScript content for the Linear registry node', () => {
		const description = serverToNodeDescription(
			linearMockServer,
			baseDescription,
			isKnownCredentialType,
		);
		expect(description).not.toBeNull();

		const content = synthesizeNodeTypeDef(description!);

		expect(content).toContain('linearMcpOAuth2Api');
		expect(content).toContain("node('linear', name, params");
		expect(content).toContain('type Params = {');
	});

	describe('expression (dynamic) connections', () => {
		it('synthesizes a community node with constant expression connections', () => {
			const description: INodeTypeDescription = {
				...baseDescription,
				name: 'n8n-nodes-firecrawl.firecrawl',
				displayName: 'Firecrawl',
				inputs: '={{["main"]}}',
				outputs: '={{["main"]}}',
				properties: [{ displayName: 'URL', name: 'url', type: 'string', default: '' }],
			};

			const content = synthesizeNodeTypeDef(description);

			expect(content).toContain("node('n8n-nodes-firecrawl.firecrawl', name, params");
			expect(content).toContain('type Params = {');
			expect(content).toContain('url');
		});

		it('synthesizes a node with parameter-dependent expression inputs', () => {
			const description: INodeTypeDescription = {
				...baseDescription,
				name: 'n8n-nodes-custom.customAgent',
				displayName: 'Custom Agent',
				inputs: '={{ [{ type: "main" }, { type: "ai_languageModel", required: true }] }}',
				outputs: ['main'],
				properties: [{ displayName: 'Prompt', name: 'prompt', type: 'string', default: '' }],
			};

			const content = synthesizeNodeTypeDef(description);

			expect(content).toContain("node('n8n-nodes-custom.customAgent', name, params");
			expect(content).toContain('type Params = {');
			expect(content).toContain('prompt');
		});

		it('throws for a malformed description', () => {
			const description = {
				...baseDescription,
				group: 'transform',
			} as unknown as INodeTypeDescription;

			expect(() => synthesizeNodeTypeDef(description)).toThrow('Cannot synthesize type definition');
		});
	});
});
