import {
	AgentJsonConfigSchema,
	NodeToolJsonConfigSchema,
	RunnableAgentJsonConfigSchema,
	findToolGuardrailRefIssues,
	findAgentToolNameCollisions,
	getVectorStoreToolName,
	findReservedToolCatalogNameCollisions,
	findVectorStoreToolNameCollisions,
	formatAgentConfigZodError,
	McpOAuth2CredentialTypeSchema,
	TOOL_GUARDRAIL_RESPONSES,
	resolveAgentSandboxEgressEnabled,
} from '../agent-json-config.schema';

const minimalConfig = {
	name: 'test-agent',
	model: 'anthropic/claude-sonnet-5-5',
	instructions: 'Help the user.',
};

describe('AgentJsonConfigSchema — capability activation', () => {
	it.each([undefined, true, false])('preserves enabled=%s on capability references', (enabled) => {
		const activation = enabled === undefined ? {} : { enabled };
		const config = {
			...minimalConfig,
			skills: [{ type: 'skill', id: 'notes' }],
			tools: [
				{ type: 'custom', id: 'search', requireApproval: true, ...activation },
				{ type: 'workflow', workflow: 'My Workflow', workflowId: 'wf-1', ...activation },
				{
					type: 'node',
					name: 'read_file',
					...activation,
					node: {
						nodeType: 'n8n-nodes-base.readBinaryFile',
						nodeTypeVersion: 1,
						nodeParameters: {},
					},
				},
			],
			subAgents: { agents: [{ agentId: 'agent-2', useWhen: 'Review notes', ...activation }] },
		};

		expect(AgentJsonConfigSchema.parse(config)).toMatchObject(config);
	});

	it('rejects a non-boolean activation flag', () => {
		expect(
			AgentJsonConfigSchema.safeParse({
				...minimalConfig,
				tools: [{ type: 'custom', id: 'search', enabled: 'false' }],
			}).success,
		).toBe(false);
	});
});

describe('AgentJsonConfigSchema — model', () => {
	it.each(['aws-bedrock/anthropic.claude-sonnet-4-5-v1:0', 'google-vertex/claude-fable-5@default'])(
		'accepts the versioned model ID %s',
		(model) => {
			const result = AgentJsonConfigSchema.safeParse({
				...minimalConfig,
				model,
			});

			expect(result.success).toBe(true);
		},
	);

	it('accepts gateway model IDs containing @ after the provider', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			model: 'openai/@OpenAI/gpt-5-mini',
		});

		expect(result.success).toBe(true);
	});

	it('rejects @ in the provider segment', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			model: '@openai/gpt-5-mini',
		});

		expect(result.success).toBe(false);
	});

	it.each(['openai/gpt-4.1', 'google/gemini-3...preview', 'openrouter/amazon/nova-micro-v1'])(
		'accepts the dotted model id %s',
		(model) => {
			expect(AgentJsonConfigSchema.safeParse({ ...minimalConfig, model }).success).toBe(true);
		},
	);

	it.each(['community/Llama 3 70B', 'community/gpt-4o+tools', 'community/Modèle français'])(
		'accepts the model id %s that an installed chat model node returns',
		(model) => {
			expect(AgentJsonConfigSchema.safeParse({ ...minimalConfig, model }).success).toBe(true);
		},
	);

	it.each([
		{ model: 'openai/Llama 3 70B', reason: 'other providers keep the strict format' },
		{ model: 'google/../files', reason: 'some SDKs put the model id into the request path' },
		{ model: 'google/./gemini-3', reason: 'some SDKs put the model id into the request path' },
		{ model: 'openrouter/amazon/..', reason: 'some SDKs put the model id into the request path' },
		{ model: 'community/', reason: 'the model id is empty' },
		{ model: 'community/ Llama', reason: 'the model id starts with whitespace' },
		{ model: 'community/Llama ', reason: 'the model id ends with whitespace' },
	])('rejects $model because $reason', ({ model }) => {
		expect(AgentJsonConfigSchema.safeParse({ ...minimalConfig, model }).success).toBe(false);
	});

	it('rejects a model without a provider', () => {
		const result = AgentJsonConfigSchema.safeParse({ ...minimalConfig, model: 'gpt-5-mini' });

		expect(result.success).toBe(false);
	});
});

describe('AgentJsonConfigSchema — reasoning', () => {
	it.each(['low', 'medium', 'high'] as const)(
		'preserves generic %s reasoning effort',
		(reasoning) => {
			const result = AgentJsonConfigSchema.safeParse({
				...minimalConfig,
				config: { reasoning },
			});

			expect(result.success).toBe(true);
			if (!result.success) return;
			expect(result.data.config?.reasoning).toBe(reasoning);
		},
	);

	it('rejects reasoning levels outside the agent config options', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: { reasoning: 'max' },
		});

		expect(result.success).toBe(false);
	});
});

describe('McpOAuth2CredentialTypeSchema', () => {
	it.each(['oAuth2Api', 'githubOAuth2Api', 'gmailOAuth2'])(
		'accepts the OAuth2 credential type %s',
		(credentialType) => {
			expect(McpOAuth2CredentialTypeSchema.safeParse(credentialType).success).toBe(true);
		},
	);

	it('rejects a non-OAuth2 credential type', () => {
		expect(McpOAuth2CredentialTypeSchema.safeParse('httpBearerAuth').success).toBe(false);
	});
});

describe('AgentJsonConfigSchema — tools', () => {
	describe('custom tool id field', () => {
		it('accepts a valid alphanumeric id', () => {
			const result = AgentJsonConfigSchema.safeParse({
				...minimalConfig,
				tools: [{ type: 'custom', id: 'my_tool' }],
			});
			expect(result.success).toBe(true);
		});

		it('accepts an id with underscores', () => {
			const result = AgentJsonConfigSchema.safeParse({
				...minimalConfig,
				tools: [{ type: 'custom', id: 'my_tool_v2' }],
			});
			expect(result.success).toBe(true);
		});

		it('rejects an id with hyphens', () => {
			const result = AgentJsonConfigSchema.safeParse({
				...minimalConfig,
				tools: [{ type: 'custom', id: 'my-tool' }],
			});
			expect(result.success).toBe(false);
		});

		it('rejects an id with spaces', () => {
			const result = AgentJsonConfigSchema.safeParse({
				...minimalConfig,
				tools: [{ type: 'custom', id: 'my tool' }],
			});
			expect(result.success).toBe(false);
		});

		it('rejects an id with special characters', () => {
			const result = AgentJsonConfigSchema.safeParse({
				...minimalConfig,
				tools: [{ type: 'custom', id: 'tool!' }],
			});
			expect(result.success).toBe(false);
		});

		it('rejects an empty id', () => {
			const result = AgentJsonConfigSchema.safeParse({
				...minimalConfig,
				tools: [{ type: 'custom', id: '' }],
			});
			expect(result.success).toBe(false);
		});
	});

	describe('custom tool id uniqueness refine', () => {
		it('accepts multiple custom tools with distinct ids', () => {
			const result = AgentJsonConfigSchema.safeParse({
				...minimalConfig,
				tools: [
					{ type: 'custom', id: 'tool_a' },
					{ type: 'custom', id: 'tool_b' },
				],
			});
			expect(result.success).toBe(true);
		});

		it('rejects multiple custom tools with the same id', () => {
			const result = AgentJsonConfigSchema.safeParse({
				...minimalConfig,
				tools: [
					{ type: 'custom', id: 'duplicate' },
					{ type: 'custom', id: 'duplicate' },
				],
			});
			expect(result.success).toBe(false);
			if (!result.success) {
				expect(result.error.issues[0].message).toBe('Duplicate custom tool id: "duplicate"');
			}
		});

		it('does not apply the uniqueness check to non-custom tool types', () => {
			const result = AgentJsonConfigSchema.safeParse({
				...minimalConfig,
				tools: [
					{ type: 'custom', id: 'unique_custom' },
					{ type: 'workflow', workflow: 'My Workflow' },
					{ type: 'workflow', workflow: 'My Workflow' },
				],
			});
			expect(result.success).toBe(true);
		});

		it('accepts an empty tools array', () => {
			const result = AgentJsonConfigSchema.safeParse({ ...minimalConfig, tools: [] });
			expect(result.success).toBe(true);
		});
	});
});

describe('AgentJsonConfigSchema — personalisation', () => {
	it('accepts an icon with a persisted gradient', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			personalisation: {
				icon: 'bot',
				gradient: {
					from: '#FF1500',
					to: '#FF6900',
					angle: 42,
					fromStop: 12,
					toStop: 88,
				},
			},
		});

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.personalisation).toEqual({
				icon: 'bot',
				gradient: {
					from: '#FF1500',
					to: '#FF6900',
					angle: 42,
					fromStop: 12,
					toStop: 88,
				},
			});
		}
	});

	it('adds the default gradient when only the icon is provided', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			personalisation: {
				icon: 'mail',
			},
		});

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.personalisation).toEqual({
				icon: 'mail',
				gradient: {
					from: '#FF1500',
					to: '#FF6900',
					angle: 135,
					fromStop: 0,
					toStop: 100,
				},
			});
		}
	});

	it('rejects invalid gradient colors', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			personalisation: {
				icon: 'bot',
				gradient: {
					from: 'red',
					to: '#FF6900',
				},
			},
		});

		expect(result.success).toBe(false);
	});
});

describe('AgentJsonConfigSchema — config.promptCaching', () => {
	it.each([true, false])('accepts promptCaching with enabled=%s', (enabled) => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: { promptCaching: { enabled } },
		});
		expect(result.success).toBe(true);
	});

	it('rejects promptCaching without an enabled field', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: { promptCaching: {} },
		});
		expect(result.success).toBe(false);
	});

	it.each(['5m', '1h'] as const)('accepts an Anthropic ttl of %s', (ttl) => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: { promptCaching: { enabled: true, anthropic: { ttl } } },
		});
		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.config?.promptCaching).toEqual({ enabled: true, anthropic: { ttl } });
		}
	});

	it('accepts an anthropic sub-object with no ttl', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: { promptCaching: { enabled: true, anthropic: {} } },
		});
		expect(result.success).toBe(true);
	});

	it('rejects an invalid Anthropic ttl value', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: { promptCaching: { enabled: true, anthropic: { ttl: '1d' } } },
		});
		expect(result.success).toBe(false);
	});

	it('strips unknown keys (e.g. legacy openai sub-config) from promptCaching', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: {
				promptCaching: { enabled: true, anthropic: { ttl: '1h' }, openai: { promptCacheKey: 'x' } },
			},
		});
		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.config?.promptCaching).toEqual({
				enabled: true,
				anthropic: { ttl: '1h' },
			});
		}
	});
});

describe('AgentJsonConfigSchema — config.responsesApiEnabled', () => {
	it.each([true, false])('accepts boolean responsesApiEnabled=%s', (responsesApiEnabled) => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: { responsesApiEnabled },
		});

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.config?.responsesApiEnabled).toBe(responsesApiEnabled);
		}
	});

	it('rejects a non-boolean responsesApiEnabled', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: { responsesApiEnabled: 'yes' },
		});

		expect(result.success).toBe(false);
	});

	it('omits responsesApiEnabled when the key is absent', () => {
		const result = AgentJsonConfigSchema.safeParse(minimalConfig);

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.config?.responsesApiEnabled).toBeUndefined();
		}
	});
});

describe('AgentJsonConfigSchema — config.sandboxEgress', () => {
	it.each([true, false])('accepts boolean sandboxEgress=%s', (sandboxEgress) => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: { sandboxEgress },
		});

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.config?.sandboxEgress).toBe(sandboxEgress);
		}
	});

	it('rejects non-boolean sandboxEgress values', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: { sandboxEgress: 'public' },
		});

		expect(result.success).toBe(false);
	});
});

describe('AgentJsonConfigSchema — config.errorHandling', () => {
	it('accepts enabled error handling without a workflow id', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: { errorHandling: { enabled: true } },
		});

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.config?.errorHandling).toEqual({ enabled: true });
		}
	});

	it('accepts enabled error handling with a workflow id', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: { errorHandling: { enabled: true, workflowId: 'wf-error' } },
		});

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.config?.errorHandling).toEqual({
				enabled: true,
				workflowId: 'wf-error',
			});
		}
	});

	it('rejects a non-boolean enabled flag', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: { errorHandling: { enabled: 'yes' } },
		});

		expect(result.success).toBe(false);
	});

	it('rejects an empty workflow id', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: { errorHandling: { enabled: true, workflowId: '   ' } },
		});

		expect(result.success).toBe(false);
	});
});

describe('resolveAgentSandboxEgressEnabled', () => {
	it.each([
		['disabled', undefined, false],
		['disabled', false, false],
		['disabled', true, false],
		['opt-in', undefined, false],
		['opt-in', false, false],
		['opt-in', true, true],
		['opt-out', undefined, true],
		['opt-out', false, false],
		['opt-out', true, true],
	] as const)('resolves policy=%s with agentSetting=%s to %s', (policy, agentSetting, expected) => {
		expect(resolveAgentSandboxEgressEnabled(policy, agentSetting)).toBe(expected);
	});
});

describe('AgentJsonConfigSchema — vectorStores', () => {
	const embedding = { model: 'openai/text-embedding-3-small', credential: 'embed-cred' };

	it('accepts a valid pinecone connection', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			vectorStores: [
				{
					provider: 'pinecone',
					name: 'product_docs',
					credential: 'pinecone-cred',
					useWhen: 'Search when the user asks about product documentation.',
					embedding,
					indexName: 'product-docs',
					namespace: 'prod',
				},
			],
		});
		expect(result.success).toBe(true);
	});

	it('accepts a valid qdrant connection', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			vectorStores: [
				{
					provider: 'qdrant',
					name: 'product_docs',
					credential: 'qdrant-cred',
					useWhen: 'Search when the user asks about product documentation.',
					embedding,
					collectionName: 'product-docs',
				},
			],
		});
		expect(result.success).toBe(true);
	});

	it('accepts a valid supabase connection', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			vectorStores: [
				{
					provider: 'supabase',
					name: 'product_docs',
					credential: 'supabase-cred',
					useWhen: 'Search when the user asks about product documentation.',
					embedding,
					tableName: 'documents',
					queryName: 'match_documents',
				},
			],
		});
		expect(result.success).toBe(true);
	});

	it('accepts a valid postgres connection', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			vectorStores: [
				{
					provider: 'postgres',
					name: 'product_docs',
					credential: 'postgres-cred',
					useWhen: 'Search when the user asks about product documentation.',
					embedding,
					tableName: 'documents',
				},
			],
		});
		expect(result.success).toBe(true);
	});

	it('rejects multiple vector stores with the same name', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			vectorStores: [
				{
					provider: 'qdrant',
					name: 'duplicate',
					credential: 'qdrant-cred',
					useWhen: 'Use A',
					embedding,
					collectionName: 'a',
				},
				{
					provider: 'postgres',
					name: 'duplicate',
					credential: 'postgres-cred',
					useWhen: 'Use B',
					embedding,
					tableName: 'b',
				},
			],
		});
		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error.issues[0].message).toBe(
				'Vector store names must be unique within an agent',
			);
		}
	});

	const twoVectorStores = (nameA: string, nameB: string) => ({
		...minimalConfig,
		vectorStores: [
			{
				provider: 'qdrant',
				name: nameA,
				credential: 'qdrant-cred',
				useWhen: 'Use A',
				embedding,
				collectionName: 'a',
			},
			{
				provider: 'postgres',
				name: nameB,
				credential: 'postgres-cred',
				useWhen: 'Use B',
				embedding,
				tableName: 'b',
			},
		],
	});

	it('accepts vector store names that differ only in - and _, as their tool names differ', () => {
		expect(AgentJsonConfigSchema.safeParse(twoVectorStores('docs-a', 'docs_a')).success).toBe(true);
	});

	it('rejects vector store names whose tool names are the same after truncation', () => {
		const result = AgentJsonConfigSchema.safeParse(
			twoVectorStores(`${'a'.repeat(57)}-one`, `${'a'.repeat(57)}-two`),
		);
		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error.issues[0].message).toBe(
				'Vector store names must be unique within an agent',
			);
		}
	});

	it('rejects a useWhen longer than the max length', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			vectorStores: [
				{
					provider: 'qdrant',
					name: 'product_docs',
					credential: 'qdrant-cred',
					useWhen: 'a'.repeat(513),
					embedding,
					collectionName: 'product-docs',
				},
			],
		});
		expect(result.success).toBe(false);
	});

	it('rejects an empty useWhen', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			vectorStores: [
				{
					provider: 'qdrant',
					name: 'product_docs',
					credential: 'qdrant-cred',
					useWhen: '',
					embedding,
					collectionName: 'product-docs',
				},
			],
		});
		expect(result.success).toBe(false);
	});

	it('rejects a pinecone connection missing indexName', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			vectorStores: [
				{
					provider: 'pinecone',
					name: 'product_docs',
					credential: 'pinecone-cred',
					useWhen: 'Search when the user asks about product documentation.',
					embedding,
				},
			],
		});
		expect(result.success).toBe(false);
	});

	it('rejects an unknown provider', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			vectorStores: [
				{
					provider: 'weaviate',
					name: 'product_docs',
					credential: 'cred',
					useWhen: 'Use it',
					embedding,
				},
			],
		});
		expect(result.success).toBe(false);
	});

	it('accepts an empty vectorStores array', () => {
		const result = AgentJsonConfigSchema.safeParse({ ...minimalConfig, vectorStores: [] });
		expect(result.success).toBe(true);
	});

	describe('findVectorStoreToolNameCollisions', () => {
		const vectorStore = {
			provider: 'qdrant' as const,
			name: 'product_docs',
			credential: 'qdrant-cred',
			useWhen: 'Search product docs',
			embedding,
			collectionName: 'product-docs',
		};

		it.each([undefined, true, false])(
			'checks active custom tool collisions with enabled=%s',
			(enabled) => {
				const collisions = findVectorStoreToolNameCollisions({
					tools: [{ type: 'custom', id: 'search_product_docs', enabled }],
					vectorStores: [vectorStore],
				});
				expect(collisions).toEqual(enabled === false ? [] : ['search_product_docs']);
			},
		);

		it('compares the runtime name of a node tool', () => {
			const collisions = findVectorStoreToolNameCollisions({
				tools: [
					{
						type: 'node',
						name: 'search docs',
						node: {
							nodeType: 'n8n-nodes-base.httpRequest',
							nodeTypeVersion: 1,
							nodeParameters: {},
						},
					},
				],
				vectorStores: [{ ...vectorStore, name: 'docs' }],
			});
			expect(collisions).toEqual(['search_docs']);
		});

		it('flags a collision with an explicit workflow tool name', () => {
			const collisions = findVectorStoreToolNameCollisions({
				tools: [{ type: 'workflow', workflow: 'wf-1', name: 'search_product_docs' }],
				vectorStores: [vectorStore],
			});
			expect(collisions).toEqual(['search_product_docs']);
		});

		it('keeps hyphens in the derived tool name, as the SDK does', () => {
			expect(
				findVectorStoreToolNameCollisions({
					tools: [{ type: 'workflow', workflow: 'wf-1', name: 'search_docs-a' }],
					vectorStores: [{ ...vectorStore, name: 'docs-a' }],
				}),
			).toEqual(['search_docs-a']);
			expect(
				findVectorStoreToolNameCollisions({
					tools: [{ type: 'custom', id: 'search_docs_a' }],
					vectorStores: [{ ...vectorStore, name: 'docs-a' }],
				}),
			).toEqual([]);
		});

		it('returns no collisions when tool names differ', () => {
			const collisions = findVectorStoreToolNameCollisions({
				tools: [{ type: 'custom', id: 'unrelated_tool' }],
				vectorStores: [vectorStore],
			});
			expect(collisions).toEqual([]);
		});

		it('returns no collisions when there are no vector stores', () => {
			expect(
				findVectorStoreToolNameCollisions({
					tools: [{ type: 'custom', id: 'search_product_docs' }],
				}),
			).toEqual([]);
		});
	});

	describe('findReservedToolCatalogNameCollisions', () => {
		it('flags enabled custom, workflow, and node tools named find_tools or call_tool', () => {
			const collisions = findReservedToolCatalogNameCollisions({
				tools: [
					{ type: 'custom', id: 'find_tools' },
					{ type: 'workflow', workflow: 'call_tool' },
					{
						type: 'node',
						name: 'call_tool',
						node: {
							nodeType: 'n8n-nodes-base.httpRequest',
							nodeTypeVersion: 1,
							nodeParameters: {},
						},
					},
					{
						type: 'node',
						name: 'find tools',
						node: {
							nodeType: 'n8n-nodes-base.httpRequest',
							nodeTypeVersion: 1,
							nodeParameters: {},
						},
					},
					{ type: 'custom', id: 'call_tool', enabled: false },
					{ type: 'custom', id: 'safe_tool' },
				],
			});
			expect(collisions).toEqual([
				{ index: 0, toolType: 'custom', name: 'find_tools' },
				{ index: 1, toolType: 'workflow', name: 'call_tool' },
				{ index: 2, toolType: 'node', name: 'call_tool' },
				{ index: 3, toolType: 'node', name: 'find_tools' },
			]);
		});
	});

	describe('findAgentToolNameCollisions', () => {
		const nodeTool = (name: string) => ({
			type: 'node' as const,
			name,
			node: { nodeType: 'n8n-nodes-base.httpRequest', nodeTypeVersion: 1, nodeParameters: {} },
		});

		it('maps custom, node, and workflow tools to runtime names and ignores disabled tools', () => {
			const reserved = new Set(['read_file', 'write_todos', 'search_text']);
			const collisions = findAgentToolNameCollisions(
				{
					tools: [
						{ type: 'custom', id: 'read_file' },
						nodeTool('read file'),
						{ type: 'workflow', workflow: 'write_todos' },
						{ type: 'custom', id: 'search_text', enabled: false },
						{ type: 'custom', id: 'safe_tool' },
					],
				},
				(name) => reserved.has(name),
			);
			expect(collisions).toEqual([
				{ index: 0, toolType: 'custom', name: 'read_file' },
				{ index: 1, toolType: 'node', name: 'read_file' },
				{ index: 2, toolType: 'workflow', name: 'write_todos' },
			]);
		});
	});

	describe('getVectorStoreToolName', () => {
		it('prefixes with search_ and keeps dashes, as the SDK does', () => {
			expect(getVectorStoreToolName('docs-a')).toBe('search_docs-a');
		});

		it('truncates the name to 64 characters, as the SDK does', () => {
			expect(getVectorStoreToolName('a'.repeat(80))).toBe(`search_${'a'.repeat(57)}`);
		});
	});
});

describe('AgentJsonConfigSchema — skills', () => {
	it('rejects multiple skill refs with the same id', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			skills: [
				{ type: 'skill', id: 'summarize_notes' },
				{ type: 'skill', id: 'summarize_notes' },
			],
		});

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error.issues[0].message).toBe('Duplicate skill id: "summarize_notes"');
		}
	});
});

describe('AgentJsonConfigSchema — model/credential coupling', () => {
	it('rejects a credential without a model', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			model: '',
			credential: 'cred-id',
		});

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error.issues[0].path).toEqual(['credential']);
		}
	});

	it('accepts a model without a credential', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			credential: undefined,
		});

		expect(result.success).toBe(true);
	});

	it('accepts a fully cleared draft', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			model: '',
			credential: '',
		});

		expect(result.success).toBe(true);
	});
});

describe('AgentJsonConfigSchema — MCP permissions', () => {
	it('accepts category defaults and exact tool overrides', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			mcpServers: [
				{
					name: 'github',
					url: 'https://mcp.example.com',
					toolPermissions: {
						categories: { read: 'always_allow', write: 'require_approval' },
						tools: { delete_repository: 'blocked' },
					},
				},
			],
		});

		expect(result.success).toBe(true);
	});

	it.each([
		{ toolFilter: { mode: 'exclude', tools: ['delete_repository'] } },
		{ approval: { mode: 'global' } },
	])('rejects migrated legacy MCP settings: %o', (legacySettings) => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			mcpServers: [{ name: 'github', url: 'https://mcp.example.com', ...legacySettings }],
		});

		expect(result.success).toBe(false);
	});
});

describe('formatAgentConfigZodError', () => {
	it('formats an invalid MCP server name as path: message without a Zod JSON dump', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			mcpServers: [
				{
					name: '   ',
					url: 'https://example.com/mcp',
					transport: 'streamableHttp',
					authentication: 'none',
				},
			],
		});

		expect(result.success).toBe(false);
		if (result.success) return;

		const formatted = formatAgentConfigZodError(result.error);
		expect(formatted).toContain('mcpServers.0.name');
		expect(formatted).toContain('MCP server name cannot be blank');
		expect(formatted).not.toContain('"validation": "regex"');
		expect(result.error.issues[0]?.message).toBe('MCP server name cannot be blank');
	});
});

describe('WorkflowToolJsonConfigSchema — inputs', () => {
	it('round-trips workflow input bindings', () => {
		const inputs = {
			chatId: { mode: 'ai' },
			query: { mode: 'ai', description: 'Input guidance' },
			shoppingListId: { mode: 'fixed', value: 'OySx3QNU0BcCs8yz' },
			label: { mode: 'fixed', value: '={{ literal }}' },
			count: { mode: 'expression', value: '={{ 1 + 2 }}' },
		};
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			tools: [
				{
					type: 'workflow',
					workflow: 'Show Shopping List',
					inputs,
				},
			],
		});

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.tools?.[0]).toMatchObject({
				type: 'workflow',
				inputs,
			});
		}
	});

	it.each([
		{ mode: 'fixed' },
		{ mode: 'expression' },
		{ mode: 'expression', value: '{{ 1 }}' },
		{ mode: 'expression', value: '=   ' },
	])('rejects an invalid binding: %j', (binding) => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			tools: [
				{
					type: 'workflow',
					workflow: 'Show Shopping List',
					inputs: {
						botName: binding,
					},
				},
			],
		});

		expect(result.success).toBe(false);
	});

	it('accepts nested JSON arrays and objects as fixed values', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			tools: [
				{
					type: 'workflow',
					workflow: 'Show Shopping List',
					inputs: {
						tags: { mode: 'fixed', value: ['a', 'b', { nested: [1, 2, null] }] },
						meta: { mode: 'fixed', value: { count: 3, flag: true, items: ['x'] } },
					},
				},
			],
		});

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.tools?.[0]).toMatchObject({
				inputs: {
					tags: { mode: 'fixed', value: ['a', 'b', { nested: [1, 2, null] }] },
					meta: { mode: 'fixed', value: { count: 3, flag: true, items: ['x'] } },
				},
			});
		}
	});

	it('rejects non-JSON values inside fixed arrays and objects', () => {
		const cases: Array<[string, unknown]> = [
			['array with undefined', { mode: 'fixed', value: ['a', undefined, 'b'] }],
			['object with undefined', { mode: 'fixed', value: { ok: undefined } }],
			['array with function', { mode: 'fixed', value: [() => 1] }],
			['object with Date', { mode: 'fixed', value: { when: new Date() } }],
		];

		for (const [, value] of cases) {
			const result = AgentJsonConfigSchema.safeParse({
				...minimalConfig,
				tools: [
					{
						type: 'workflow',
						workflow: 'Show Shopping List',
						inputs: { field: value },
					},
				],
			});

			expect(result.success).toBe(false);
		}
	});
});

describe('AgentJsonConfigSchema — config.guardrails.budget', () => {
	it('keeps the saved amounts when the guardrail is off', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: {
				guardrails: {
					budget: {
						enabled: false,
						monthlyBudgetUsd: 20,
						alertThresholdPercent: 80,
						sessionCostCapUsd: 2,
					},
				},
			},
		});

		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.data.config?.guardrails?.budget).toEqual({
			enabled: false,
			monthlyBudgetUsd: 20,
			alertThresholdPercent: 80,
			sessionCostCapUsd: 2,
		});
	});

	it.each(['sessionCostCapUsd', 'monthlyBudgetUsd'] as const)('rejects a %s of 0', (field) => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: { guardrails: { budget: { enabled: true, [field]: 0 } } },
		});

		expect(result.success).toBe(false);
	});

	it('rejects a negative amount', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: { guardrails: { budget: { enabled: true, sessionCostCapUsd: -1 } } },
		});

		expect(result.success).toBe(false);
	});

	it('rejects a percent outside 1–100', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: {
				guardrails: {
					budget: { enabled: true, monthlyBudgetUsd: 10, alertThresholdPercent: 0 },
				},
			},
		});

		expect(result.success).toBe(false);
	});

	it('rejects a percent without a monthly budget', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: { guardrails: { budget: { enabled: true, alertThresholdPercent: 80 } } },
		});

		expect(result.success).toBe(false);
	});

	it('accepts an alert review with a threshold and a monthly budget', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: {
				guardrails: {
					budget: {
						enabled: true,
						monthlyBudgetUsd: 20,
						alertThresholdPercent: 80,
						alertConfigurationId: 'rev-1',
					},
				},
			},
		});

		expect(result.success).toBe(true);
	});

	it('rejects an alert review without a threshold', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: {
				guardrails: {
					budget: {
						enabled: true,
						monthlyBudgetUsd: 20,
						alertConfigurationId: 'rev-1',
					},
				},
			},
		});

		expect(result.success).toBe(false);
	});

	it('rejects an empty alert review id', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: {
				guardrails: {
					budget: {
						enabled: true,
						monthlyBudgetUsd: 20,
						alertThresholdPercent: 80,
						alertConfigurationId: '',
					},
				},
			},
		});

		expect(result.success).toBe(false);
	});
});

describe('AgentJsonConfigSchema — config.guardrails.tools', () => {
	const baseGuardrail = {
		id: 'guardrail_1',
		stage: 'before' as const,
		tools: [{ type: 'workflow' as const, workflowId: 'wf-1' }],
	};

	const parseGuardrails = (tools: unknown[]) =>
		AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: { guardrails: { tools } },
		});

	it.each([
		{ kind: 'keywords', keywords: ['secret', 'internal'] },
		{ kind: 'pii', type: 'all' },
		{ kind: 'pii', type: 'selected', entities: ['EMAIL_ADDRESS', 'US_SSN'] },
		{ kind: 'secretKeys', permissiveness: 'balanced' },
		{
			kind: 'urls',
			allowedUrls: ['https://example.com'],
			allowedSchemes: ['https'],
			blockUserinfo: true,
			allowSubdomains: false,
		},
		{ kind: 'jailbreak', stage: 'after' },
		{ kind: 'jailbreak', stage: 'after', prompt: 'Detect jailbreaks', threshold: 0.7 },
		{ kind: 'nsfw', stage: 'after', threshold: 0 },
		{ kind: 'topicalAlignment', prompt: 'Stay on topic', threshold: 1 },
		{ kind: 'workflow', workflowId: 'wf-1' },
	])('accepts a valid %s guardrail', (guardrail) => {
		expect(parseGuardrails([{ ...baseGuardrail, ...guardrail }]).success).toBe(true);
	});

	it('accepts an optional name', () => {
		expect(
			parseGuardrails([{ ...baseGuardrail, kind: 'keywords', keywords: ['a'], name: 'My guard' }])
				.success,
		).toBe(true);
	});

	it('rejects an unknown kind', () => {
		expect(parseGuardrails([{ ...baseGuardrail, kind: 'profanity' }]).success).toBe(false);
	});

	it('accepts a missing stage: it then runs at every stage the kind supports', () => {
		const { stage: _, ...noStage } = { ...baseGuardrail, kind: 'keywords', keywords: ['a'] };
		expect(parseGuardrails([noStage]).success).toBe(true);
	});

	it('accepts missing tools: it then covers every tool', () => {
		const { tools: _, ...noTools } = { ...baseGuardrail, kind: 'keywords', keywords: ['a'] };
		expect(parseGuardrails([noTools]).success).toBe(true);
	});

	it('accepts a guardrail with neither stage nor tools', () => {
		const {
			stage: _,
			tools: __,
			...bare
		} = {
			...baseGuardrail,
			kind: 'keywords',
			keywords: ['a'],
		};
		expect(parseGuardrails([bare]).success).toBe(true);
	});

	it.each([
		{ kind: 'keywords', keywords: ['a'] },
		{ kind: 'pii', type: 'all' },
		{ kind: 'secretKeys', permissiveness: 'balanced' },
		{ kind: 'urls' },
		{ kind: 'jailbreak' },
		{ kind: 'nsfw' },
		{ kind: 'topicalAlignment' },
		{ kind: 'workflow', workflowId: 'wf-1' },
	])('accepts a %s guardrail with no stage, response, or tools', (guardrail) => {
		expect(parseGuardrails([{ id: 'guardrail_1', ...guardrail }]).success).toBe(true);
	});

	it('rejects an empty tools array', () => {
		expect(
			parseGuardrails([{ ...baseGuardrail, kind: 'keywords', keywords: ['a'], tools: [] }]).success,
		).toBe(false);
	});

	it('rejects duplicate guardrail ids', () => {
		const result = parseGuardrails([
			{ ...baseGuardrail, kind: 'keywords', keywords: ['a'] },
			{ ...baseGuardrail, kind: 'nsfw' },
		]);

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error.issues[0].message).toBe('Duplicate tool guardrail id: "guardrail_1"');
		}
	});

	it('rejects pii with type "selected" and no entities', () => {
		expect(parseGuardrails([{ ...baseGuardrail, kind: 'pii', type: 'selected' }]).success).toBe(
			false,
		);
	});

	it.each([-0.1, 1.1])('rejects a threshold of %s', (threshold) => {
		expect(parseGuardrails([{ ...baseGuardrail, kind: 'jailbreak', threshold }]).success).toBe(
			false,
		);
	});

	it('rejects an unknown PII entity', () => {
		expect(
			parseGuardrails([
				{ ...baseGuardrail, kind: 'pii', type: 'selected', entities: ['BLOOD_TYPE'] },
			]).success,
		).toBe(false);
	});

	it('rejects the discarded customRegex kind', () => {
		expect(
			parseGuardrails([
				{ ...baseGuardrail, kind: 'customRegex', regex: [{ name: 'r', value: 'a+' }] },
			]).success,
		).toBe(false);
	});

	it('rejects a workflow guardrail without a check workflow id', () => {
		expect(parseGuardrails([{ ...baseGuardrail, kind: 'workflow' }]).success).toBe(false);
	});

	it.each(['after', 'both'] as const)('accepts a workflow guardrail at the %s stage', (stage) => {
		const result = parseGuardrails([
			{ ...baseGuardrail, kind: 'workflow', workflowId: 'wf-1', stage },
		]);
		expect(result.success).toBe(true);
	});

	it('accepts an explicit stage outside the kind preset: an older config keeps working', () => {
		const result = parseGuardrails([
			{ ...baseGuardrail, kind: 'pii', type: 'all', stage: 'after' },
			{ ...baseGuardrail, kind: 'jailbreak', stage: 'before', id: 'guardrail_2' },
		]);
		expect(result.success).toBe(true);
	});

	it('accepts an absent response and presets it from the kind table', () => {
		const result = parseGuardrails([
			{ ...baseGuardrail, kind: 'pii', type: 'all' },
			{ ...baseGuardrail, kind: 'jailbreak', stage: 'after', id: 'guardrail_2' },
		]);
		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.config?.guardrails?.tools?.[0]?.response).toBeUndefined();
		}
		// The runtime and the modal resolve an absent response from the preset.
		expect(TOOL_GUARDRAIL_RESPONSES.pii.default).toBe('redact');
		expect(TOOL_GUARDRAIL_RESPONSES.keywords.default).toBe('block');
		expect(TOOL_GUARDRAIL_RESPONSES.jailbreak.default).toBe('block');
	});

	it('rejects a response the kind does not allow', () => {
		expect(
			parseGuardrails([{ ...baseGuardrail, kind: 'jailbreak', stage: 'after', response: 'redact' }])
				.success,
		).toBe(false);
		expect(
			parseGuardrails([{ ...baseGuardrail, kind: 'keywords', keywords: ['a'], response: 'warn' }])
				.success,
		).toBe(false);
	});

	it('rejects review without a configuration and a configuration without review', () => {
		const reviewless = parseGuardrails([
			{ ...baseGuardrail, kind: 'keywords', keywords: ['a'], response: 'approval' },
		]);
		expect(reviewless.success).toBe(false);
		if (!reviewless.success) {
			expect(reviewless.error.issues[0].message).toBe(
				'Send to review requires a human-review configuration',
			);
		}

		const misconfigured = parseGuardrails([
			{
				...baseGuardrail,
				kind: 'keywords',
				keywords: ['a'],
				response: 'block',
				approvalConfigurationId: 'config-1',
			},
		]);
		expect(misconfigured.success).toBe(false);
		if (!misconfigured.success) {
			expect(misconfigured.error.issues[0].message).toBe(
				'A human-review configuration only applies to send to review',
			);
		}
	});

	it('rejects a review configuration that is not one of the agent configurations', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			hitlConfigurations: [
				{ id: 'config-1', name: 'Review', method: 'workflow', workflowId: 'wf-9' },
			],
			config: {
				guardrails: {
					tools: [
						{
							...baseGuardrail,
							kind: 'keywords',
							keywords: ['a'],
							response: 'approval',
							approvalConfigurationId: 'config-missing',
						},
					],
				},
			},
		});
		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error.issues[0].message).toBe(
				'Select a human-review configuration of this agent',
			);
		}
	});

	it('accepts a review guardrail pointing at an agent configuration', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			hitlConfigurations: [
				{ id: 'config-1', name: 'Review', method: 'workflow', workflowId: 'wf-9' },
			],
			config: {
				guardrails: {
					tools: [
						{
							...baseGuardrail,
							kind: 'keywords',
							keywords: ['a'],
							response: 'approval',
							approvalConfigurationId: 'config-1',
						},
					],
				},
			},
		});
		expect(result.success).toBe(true);
	});

	it('rejects a review guardrail pointing at a channel configuration', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			hitlConfigurations: [
				{
					id: 'config-1',
					name: 'Slack approval',
					method: 'channel',
					channel: 'slack',
					credentialId: 'cred-1',
					recipient: { kind: 'channel', id: 'C1', name: '#security' },
				},
			],
			config: {
				guardrails: {
					tools: [
						{
							...baseGuardrail,
							kind: 'keywords',
							keywords: ['a'],
							response: 'approval',
							approvalConfigurationId: 'config-1',
						},
					],
				},
			},
		});
		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error.issues[0].message).toBe(
				'Send to review requires a workflow review; a channel review cannot receive guardrail flags',
			);
		}
	});

	it('rejects a dangling review reference on a runnable config too', () => {
		const result = RunnableAgentJsonConfigSchema.safeParse({
			...minimalConfig,
			credential: 'cred-1',
			config: {
				guardrails: {
					tools: [
						{
							...baseGuardrail,
							kind: 'keywords',
							keywords: ['a'],
							response: 'approval',
							approvalConfigurationId: 'config-missing',
						},
					],
				},
			},
		});
		expect(result.success).toBe(false);
	});
});

describe('AgentJsonConfigSchema — config.guardrails.main', () => {
	const parseMain = (main: unknown[]) =>
		AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: { guardrails: { main } },
		});

	it('accepts a keywords model guardrail with stage before and no tools', () => {
		expect(
			parseMain([
				{ kind: 'keywords', id: 'g1', stage: 'before', response: 'block', keywords: ['secret'] },
			]).success,
		).toBe(true);
	});

	it('accepts a keywords model guardrail with stage after', () => {
		expect(
			parseMain([
				{ kind: 'keywords', id: 'g1', stage: 'after', response: 'redact', keywords: ['secret'] },
			]).success,
		).toBe(true);
	});

	it('accepts a model guardrail with absent stage: it runs at both', () => {
		expect(
			parseMain([{ kind: 'keywords', id: 'g1', response: 'block', keywords: ['secret'] }]).success,
		).toBe(true);
	});

	it.each([
		{ kind: 'keywords', keywords: ['secret'] },
		{ kind: 'pii', type: 'all' },
		{ kind: 'pii', type: 'selected', entities: ['EMAIL_ADDRESS'] },
		{ kind: 'secretKeys', permissiveness: 'balanced' },
		{
			kind: 'urls',
			allowedUrls: ['https://example.com'],
			allowedSchemes: ['https'],
			blockUserinfo: true,
			allowSubdomains: false,
		},
		{ kind: 'jailbreak', stage: 'after', threshold: 0.7 },
		{ kind: 'nsfw', stage: 'after', threshold: 0 },
		{ kind: 'topicalAlignment', prompt: 'Stay on topic', threshold: 1 },
		{ kind: 'workflow', workflowId: 'wf-1' },
	])('accepts a valid %s model guardrail', (guardrail) => {
		expect(
			parseMain([{ id: 'g1', stage: 'before', response: 'block', ...guardrail }]).success,
		).toBe(true);
	});

	it('rejects a model guardrail that includes a tools array', () => {
		expect(
			parseMain([
				{
					kind: 'keywords',
					id: 'g1',
					stage: 'before',
					response: 'block',
					keywords: ['secret'],
					tools: [{ type: 'workflow', workflowId: 'wf-1' }],
				},
			]).success,
		).toBe(false);
	});

	it('rejects a model guardrail with an unknown kind', () => {
		expect(
			parseMain([{ id: 'g1', stage: 'before', response: 'block', kind: 'profanity' }]).success,
		).toBe(false);
	});

	it('accepts a config with only guardrails.tools and no main (backward compat)', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: {
				guardrails: {
					tools: [
						{
							kind: 'keywords',
							id: 'g1',
							stage: 'before',
							response: 'block',
							keywords: ['secret'],
							tools: [{ type: 'workflow', workflowId: 'wf-1' }],
						},
					],
				},
			},
		});
		expect(result.success).toBe(true);
		expect(result.data?.config?.guardrails?.main).toBeUndefined();
	});

	it('accepts a config with both guardrails.tools and guardrails.main', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: {
				guardrails: {
					tools: [
						{
							kind: 'keywords',
							id: 'tool_g1',
							stage: 'before',
							response: 'block',
							keywords: ['secret'],
							tools: [{ type: 'workflow', workflowId: 'wf-1' }],
						},
					],
					main: [
						{
							kind: 'keywords',
							id: 'model_g1',
							stage: 'before',
							response: 'redact',
							keywords: ['secret'],
						},
					],
				},
			},
		});
		expect(result.success).toBe(true);
	});

	it('rejects a model review guardrail whose configuration is not on the agent', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			hitlConfigurations: [
				{ id: 'config-1', name: 'Review', method: 'workflow', workflowId: 'wf-9' },
			],
			config: {
				guardrails: {
					main: [
						{
							kind: 'keywords',
							id: 'g1',
							stage: 'before',
							response: 'approval',
							keywords: ['secret'],
							approvalConfigurationId: 'config-missing',
						},
					],
				},
			},
		});
		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error.issues[0].message).toBe(
				'Select a human-review configuration of this agent',
			);
		}
	});

	it('rejects a model review guardrail that points at a channel configuration', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			hitlConfigurations: [
				{
					id: 'config-1',
					name: 'Slack approval',
					method: 'channel',
					channel: 'slack',
					credentialId: 'cred-1',
					recipient: { kind: 'channel', id: 'C1', name: '#security' },
				},
			],
			config: {
				guardrails: {
					main: [
						{
							kind: 'keywords',
							id: 'g1',
							stage: 'before',
							response: 'approval',
							keywords: ['secret'],
							approvalConfigurationId: 'config-1',
						},
					],
				},
			},
		});
		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error.issues[0].message).toBe(
				'Send to review requires a workflow review; a channel review cannot receive guardrail flags',
			);
		}
	});

	it('accepts a model review guardrail that points at a workflow configuration', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			hitlConfigurations: [
				{ id: 'config-1', name: 'Review', method: 'workflow', workflowId: 'wf-9' },
			],
			config: {
				guardrails: {
					main: [
						{
							kind: 'keywords',
							id: 'g1',
							stage: 'before',
							response: 'approval',
							keywords: ['secret'],
							approvalConfigurationId: 'config-1',
						},
					],
				},
			},
		});
		expect(result.success).toBe(true);
	});

	it('rejects a duplicate id within guardrails.main', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...minimalConfig,
			config: {
				guardrails: {
					main: [
						{
							kind: 'keywords',
							id: 'dup',
							stage: 'before',
							response: 'block',
							keywords: ['secret'],
						},
						{
							kind: 'keywords',
							id: 'dup',
							stage: 'after',
							response: 'block',
							keywords: ['secret'],
						},
					],
				},
			},
		});
		expect(result.success).toBe(false);
	});
});

describe('findToolGuardrailRefIssues', () => {
	const configuredTools = [
		{ type: 'workflow' as const, workflow: 'My Workflow', workflowId: 'wf-1' },
		{ type: 'workflow' as const, workflow: 'Disabled', workflowId: 'wf-disabled', enabled: false },
		{
			type: 'node' as const,
			name: 'read_file',
			node: { nodeType: 'n8n-nodes-base.readBinaryFile', nodeTypeVersion: 1, nodeParameters: {} },
		},
	];

	it('returns no issues when guardrails.tools is unset', () => {
		expect(findToolGuardrailRefIssues({ tools: configuredTools })).toEqual([]);
	});

	it('returns no issues when every ref resolves', () => {
		const issues = findToolGuardrailRefIssues({
			tools: configuredTools,
			config: {
				guardrails: {
					tools: [
						{
							kind: 'keywords',
							id: 'g1',
							stage: 'before',
							response: 'block',
							keywords: ['a'],
							tools: [
								{ type: 'workflow', workflowId: 'wf-1' },
								{ type: 'workflow', workflowId: 'wf-disabled' },
								{ type: 'node', name: 'read_file' },
							],
						},
					],
				},
			},
		});

		expect(issues).toEqual([]);
	});

	it('returns no issues when a guardrail omits tools', () => {
		const issues = findToolGuardrailRefIssues({
			tools: configuredTools,
			config: {
				guardrails: {
					tools: [
						{ kind: 'keywords', id: 'g1', stage: 'before', response: 'block', keywords: ['a'] },
					],
				},
			},
		});

		expect(issues).toEqual([]);
	});

	it('returns every dangling ref with its position', () => {
		const issues = findToolGuardrailRefIssues({
			tools: configuredTools,
			config: {
				guardrails: {
					tools: [
						{
							kind: 'nsfw',
							id: 'g1',
							stage: 'after',
							response: 'block',
							tools: [
								{ type: 'workflow', workflowId: 'wf-1' },
								{ type: 'workflow', workflowId: 'wf-missing' },
								{ type: 'node', name: 'missing_node' },
							],
						},
					],
				},
			},
		});

		expect(issues).toEqual([
			{ guardrailIndex: 0, toolIndex: 1, ref: { type: 'workflow', workflowId: 'wf-missing' } },
			{ guardrailIndex: 0, toolIndex: 2, ref: { type: 'node', name: 'missing_node' } },
		]);
	});
});

describe('testWorldValues of a node tool', () => {
	it.each([
		['of the wrong shape', [{ path: 'channelId', value: 'C1', name: null }]],
		['no list', 'x'],
	])('accepts the tool without its marks when they are %s', (_case, testWorldValues) => {
		const node = {
			nodeType: 'slackTool',
			nodeTypeVersion: 2.3,
			nodeParameters: { channelId: 'C1' },
		};

		const tool = NodeToolJsonConfigSchema.parse({
			type: 'node',
			name: 'Slack',
			node: { ...node, testWorldValues },
		});

		expect(tool.node).toEqual({ ...node, testWorldValues: [] });
	});
});
