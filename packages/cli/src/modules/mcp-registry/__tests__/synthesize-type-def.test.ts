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
		expect(content).toContain('export');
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
		expect(content).toContain('export');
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

			expect(content).toContain('export');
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

			expect(content).toContain('export');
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

	describe('multi-version nodes with @version conditions', () => {
		const multiVersionDescription: INodeTypeDescription = {
			displayName: 'Demo',
			name: 'CUSTOM.demoNode',
			group: ['transform'],
			description: 'demo',
			version: [1, 1.1],
			defaultVersion: 1.1,
			defaults: { name: 'Demo' },
			inputs: ['main'],
			outputs: ['main'],
			credentials: [],
			properties: [
				{
					displayName: 'Enable Masking',
					name: 'enableMasking',
					type: 'boolean',
					default: false,
					displayOptions: { show: { '@version': [1] } },
				},
				{
					displayName: 'History Mode',
					name: 'historyMode',
					type: 'options',
					default: 'fields',
					options: [
						{ name: 'Fields', value: 'fields' },
						{ name: 'JSON', value: 'json' },
					],
					displayOptions: { show: { '@version': [{ _cnd: { gte: 1.1 } }] } },
				},
				{
					displayName: 'Entities',
					name: 'entities',
					type: 'string',
					default: '',
					displayOptions: { show: { '@version': [1] } },
				},
				{
					displayName: 'Entities',
					name: 'entities',
					type: 'multiOptions',
					default: [],
					options: [
						{ name: 'Person', value: 'person' },
						{ name: 'Email', value: 'email' },
					],
					displayOptions: { show: { '@version': [{ _cnd: { gte: 1.1 } }] } },
				},
			],
		};

		it('generates version-specific fields when an explicit version is requested', () => {
			const v1 = synthesizeNodeTypeDef(multiVersionDescription, 1);
			expect(v1).toContain('enableMasking?: boolean');
			expect(v1).toContain('entities?: string');
			expect(v1).not.toContain('historyMode');

			const v11 = synthesizeNodeTypeDef(multiVersionDescription, 1.1);
			expect(v11).toContain('historyMode?:');
			expect(v11).toContain("'person'");
			expect(v11).toContain("'email'");
			expect(v11).not.toContain('enableMasking');
		});

		it('uses defaultVersion when no explicit version is provided, and falls back to max version', () => {
			const defaulted = synthesizeNodeTypeDef(multiVersionDescription);
			expect(defaulted).toContain('Version 1.1');
			expect(defaulted).toContain('historyMode?:');
			expect(defaulted).not.toContain('enableMasking');

			const withoutDefault: INodeTypeDescription = {
				...multiVersionDescription,
				defaultVersion: undefined,
			};
			const maxed = synthesizeNodeTypeDef(withoutDefault);
			expect(maxed).toContain('Version 1.1');
			expect(maxed).toContain('historyMode?:');
			expect(maxed).not.toContain('enableMasking');
		});
	});
});
