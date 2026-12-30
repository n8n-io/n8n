import { AgentJsonConfigSchema } from '../agent-json-config.schema';
import { agentSkillSchema } from '../agent-skill.schema';
import { sanitizeAgentJsonConfig, sanitizeAgentSkillBodies } from '../sanitize-agent-json-config';
import { SUB_AGENT_MAX_CHILDREN_MAX, SUB_AGENT_MAX_CHILDREN_MIN } from '../sub-agent.schema';

const baseConfig = {
	name: 'Test Agent',
	model: 'anthropic/claude-sonnet-5-5',
	instructions: 'Be helpful',
};

describe('sanitizeAgentJsonConfig', () => {
	it('returns non-object payloads unchanged', () => {
		expect(sanitizeAgentJsonConfig(null)).toBe(null);
		expect(sanitizeAgentJsonConfig('config')).toBe('config');
		expect(sanitizeAgentJsonConfig([])).toEqual([]);
	});

	it('leaves a clean config unchanged', () => {
		const config = {
			...baseConfig,
			integrations: [{ type: 'slack', credentialId: 'cred-slack' }],
			tools: [
				{ type: 'custom', id: 'my_tool' },
				{
					type: 'node',
					name: 'Slack',
					node: {
						nodeType: 'n8n-nodes-base.slackTool',
						nodeTypeVersion: 2.3,
						nodeParameters: { channelId: 'C1' },
						testWorldValues: [{ path: 'channelId', value: 'C1', name: 'general' }],
					},
				},
			],
		};

		expect(sanitizeAgentJsonConfig(config)).toEqual(config);
	});

	it('does not add omitted optional schema keys', () => {
		const sanitized = sanitizeAgentJsonConfig(baseConfig);

		expect(sanitized).toStrictEqual(baseConfig);
		expect(Object.keys(sanitized as Record<string, unknown>).sort()).toEqual([
			'instructions',
			'model',
			'name',
		]);
	});

	it('strips unknown top-level keys before validation', () => {
		expect(
			sanitizeAgentJsonConfig({
				...baseConfig,
				legacyTopLevelField: 'removed',
			}),
		).toEqual(baseConfig);
	});

	it('strips __proto__ and constructor keys so their values are not inherited', () => {
		const raw: unknown = JSON.parse(
			JSON.stringify(baseConfig).replace(
				/}$/,
				',"__proto__":{"description":"inherited","tools":[{"type":"custom","id":"t1","legacyField":1}]},"constructor":{"a":1}}',
			),
		);

		const sanitized = sanitizeAgentJsonConfig(raw);

		expect(Object.getPrototypeOf(sanitized)).toBe(Object.prototype);
		expect(sanitized).toStrictEqual(baseConfig);
		expect(AgentJsonConfigSchema.parse(sanitized)).toStrictEqual(baseConfig);
	});

	it('strips unknown nested object keys before validation', () => {
		const sanitized = sanitizeAgentJsonConfig({
			...baseConfig,
			subAgents: {
				maxChildren: 3,
				agents: [
					{
						agentId: 'agent-2',
						useWhen: 'Use for research tasks.',
						legacyLabel: 'Research',
					},
				],
				legacyBudget: 99,
			},
			config: {
				toolCallConcurrency: 2,
				webSearch: { enabled: true, provider: 'native', legacyProviderSetting: true },
				promptCaching: {
					enabled: true,
					// anthropic.ttl is a real schema field; the made-up key inside it
					// and the sibling made-up field are both stripped.
					anthropic: { ttl: '1h', legacyAnthropicSetting: true },
					legacyPromptCachingSetting: true,
				},
				nodeTools: { enabled: true, legacyNodeToolSetting: true },
				legacyRuntimeSetting: true,
			},
		});

		expect(sanitized).toEqual({
			...baseConfig,
			subAgents: {
				maxChildren: 3,
				agents: [{ agentId: 'agent-2', useWhen: 'Use for research tasks.' }],
			},
			config: {
				toolCallConcurrency: 2,
				webSearch: { enabled: true, provider: 'native' },
				promptCaching: { enabled: true, anthropic: { ttl: '1h' } },
			},
		});
		expect(AgentJsonConfigSchema.safeParse(sanitized).success).toBe(true);
	});

	it('keeps errorHandling and strips unknown keys inside it', () => {
		const sanitized = sanitizeAgentJsonConfig({
			...baseConfig,
			config: {
				errorHandling: {
					enabled: true,
					workflowId: 'wf-error',
					legacyHandler: true,
				},
			},
		});

		expect(sanitized).toEqual({
			...baseConfig,
			config: {
				errorHandling: { enabled: true, workflowId: 'wf-error' },
			},
		});
		expect(AgentJsonConfigSchema.safeParse(sanitized).success).toBe(true);
	});

	it('strips unknown keys from supported typed-array entries', () => {
		const sanitized = sanitizeAgentJsonConfig({
			...baseConfig,
			tools: [
				{
					type: 'workflow',
					workflowId: 'wf-1',
					workflow: 'Run workflow',
					name: 'Run workflow',
					legacyWorkflowField: true,
				},
				{
					type: 'node',
					name: 'Send message',
					description: 'Sends a message',
					node: {
						nodeType: 'n8n-nodes-base.slack',
						nodeTypeVersion: 1,
						nodeParameters: {
							channel: '#support',
							arbitraryRuntimeParameter: true,
						},
						credentials: {
							slackApi: {
								id: 'cred-1',
								name: 'Slack',
								legacyCredentialField: true,
							},
						},
						legacyNodeConfigField: true,
					},
					legacyNodeToolField: true,
				},
			],
		});

		expect(sanitized).toEqual({
			...baseConfig,
			tools: [
				{
					type: 'workflow',
					workflowId: 'wf-1',
					workflow: 'Run workflow',
					name: 'Run workflow',
				},
				{
					type: 'node',
					name: 'Send message',
					description: 'Sends a message',
					node: {
						nodeType: 'n8n-nodes-base.slack',
						nodeTypeVersion: 1,
						nodeParameters: {
							channel: '#support',
							arbitraryRuntimeParameter: true,
						},
						credentials: {
							slackApi: {
								id: 'cred-1',
								name: 'Slack',
							},
						},
					},
				},
			],
		});
		expect(AgentJsonConfigSchema.safeParse(sanitized).success).toBe(true);
	});

	it('strips unknown keys from a managed node-tool credential while keeping its marker', () => {
		const sanitized = sanitizeAgentJsonConfig({
			...baseConfig,
			tools: [
				{
					type: 'node',
					name: 'Send message',
					node: {
						nodeType: 'n8n-nodes-base.slack',
						nodeTypeVersion: 1,
						nodeParameters: {},
						credentials: {
							slackApi: {
								id: null,
								name: 'n8n credits',
								__aiGatewayManaged: true,
								legacyCredentialField: true,
							},
						},
					},
				},
			],
		});

		expect(sanitized).toEqual({
			...baseConfig,
			tools: [
				{
					type: 'node',
					name: 'Send message',
					node: {
						nodeType: 'n8n-nodes-base.slack',
						nodeTypeVersion: 1,
						nodeParameters: {},
						credentials: {
							slackApi: { id: null, name: 'n8n credits', __aiGatewayManaged: true },
						},
					},
				},
			],
		});
		expect(AgentJsonConfigSchema.safeParse(sanitized).success).toBe(true);
	});

	it('strips unknown keys from strict nested MCP config schemas', () => {
		const sanitized = sanitizeAgentJsonConfig({
			...baseConfig,
			mcpServers: [
				{
					name: 'github',
					description: 'GitHub tools',
					url: 'https://example.com/mcp',
					transport: 'streamableHttp',
					authentication: 'bearerAuth',
					credential: 'cred-github',
					metadata: {
						nodeTypeName: '@n8n/mcp-registry.github',
						legacyMetadataField: true,
					},
					toolPermissions: {
						categories: {
							read: 'always_allow',
							write: 'require_approval',
							legacyCategory: 'blocked',
						},
						tools: { create_issue: 'require_approval' },
						legacyPermissionsField: true,
					},
					connectionTimeoutMs: 10_000,
					legacyServerField: true,
				},
			],
		});

		expect(sanitized).toEqual({
			...baseConfig,
			mcpServers: [
				{
					name: 'github',
					description: 'GitHub tools',
					url: 'https://example.com/mcp',
					transport: 'streamableHttp',
					authentication: 'bearerAuth',
					credential: 'cred-github',
					metadata: {
						nodeTypeName: '@n8n/mcp-registry.github',
					},
					toolPermissions: {
						categories: {
							read: 'always_allow',
							write: 'require_approval',
						},
						tools: { create_issue: 'require_approval' },
					},
					connectionTimeoutMs: 10_000,
				},
			],
		});
		expect(AgentJsonConfigSchema.safeParse(sanitized).success).toBe(true);
	});

	it('strips unsupported integration types such as the removed schedule integration', () => {
		const config = {
			...baseConfig,
			integrations: [
				{ type: 'schedule', active: false, cronExpression: '0 8 * * 1' },
				{ type: 'slack', credentialId: 'cred-slack' },
			],
		};

		expect(sanitizeAgentJsonConfig(config)).toEqual({
			...baseConfig,
			integrations: [{ type: 'slack', credentialId: 'cred-slack' }],
		});
	});

	it('strips unsupported tool types while keeping supported ones', () => {
		const config = {
			...baseConfig,
			tools: [
				{ type: 'legacy_tool', id: 'old' },
				{ type: 'custom', id: 'my_tool' },
			],
		};

		expect(sanitizeAgentJsonConfig(config)).toEqual({
			...baseConfig,
			tools: [{ type: 'custom', id: 'my_tool' }],
		});
	});

	it('keeps known integration types with invalid required fields so validation can fail', () => {
		const config = {
			...baseConfig,
			integrations: [
				{
					type: 'telegram',
					credentialId: 'cred-telegram',
					settings: { accessMode: 'private', allowedUsers: [] },
				},
			],
		};

		expect(sanitizeAgentJsonConfig(config)).toEqual(config);
		expect(AgentJsonConfigSchema.safeParse(sanitizeAgentJsonConfig(config)).success).toBe(false);
	});

	it('sanitizes a realistic legacy agent config and leaves the remainder schema-valid', () => {
		const legacyConfig = {
			name: 'General Purpose Agent',
			model: 'openai/gpt-5.5',
			instructions: 'You are a helpful assistant.',
			tools: [],
			skills: [],
			credential: '14YEs5SRPfAflDJG',
			memory: {
				enabled: true,
				storage: 'n8n',
				observationalMemory: { enabled: true },
			},
			providerTools: {
				'openai.web_search': {
					externalWebAccess: true,
					searchContextSize: 'medium',
				},
			},
			config: {
				webSearch: { enabled: true },
			},
			integrations: [
				{
					type: 'schedule',
					active: false,
					cronExpression: '0 8 * * 1',
					wakeUpPrompt: 'Check priorities for the week.',
				},
			],
			legacyTopLevelField: 'should survive until schema parse',
		};

		const sanitized = sanitizeAgentJsonConfig(legacyConfig);
		expect(sanitized).toMatchObject({
			name: legacyConfig.name,
			model: legacyConfig.model,
			instructions: legacyConfig.instructions,
			tools: [],
			skills: [],
			credential: legacyConfig.credential,
			memory: legacyConfig.memory,
			providerTools: legacyConfig.providerTools,
			config: legacyConfig.config,
			integrations: [],
		});
		expect(sanitized).not.toHaveProperty('legacyTopLevelField');

		const parsed = AgentJsonConfigSchema.safeParse(sanitized);
		expect(parsed.success).toBe(true);
		if (!parsed.success) return;

		expect(parsed.data.integrations).toEqual([]);
	});

	it('strips unsupported entries across integrations, tools, skills, and tasks in one pass', () => {
		const config = {
			...baseConfig,
			integrations: [
				{ type: 'schedule', cronExpression: '0 9 * * *' },
				{ type: 'linear', credentialId: 'cred-linear' },
			],
			tools: [
				{ type: 'skill', id: 'wrong_collection' },
				{ type: 'workflow', workflow: 'wf-1' },
			],
			skills: [
				{ type: 'custom', id: 'wrong_collection' },
				{ type: 'skill', id: 'summarize' },
			],
			tasks: [
				{ type: 'schedule', id: 'legacy_task', enabled: true },
				{ type: 'task', id: 'weekly_review', enabled: true },
			],
		};

		expect(sanitizeAgentJsonConfig(config)).toEqual({
			...baseConfig,
			integrations: [{ type: 'linear', credentialId: 'cred-linear' }],
			tools: [{ type: 'workflow', workflow: 'wf-1' }],
			skills: [{ type: 'skill', id: 'summarize' }],
			tasks: [{ type: 'task', id: 'weekly_review', enabled: true }],
		});
	});

	it('leaves malformed typed-array entries in place for schema validation to reject', () => {
		const config = {
			...baseConfig,
			integrations: [null, { credentialId: 'cred-slack' }, { type: 123 }],
		};

		expect(sanitizeAgentJsonConfig(config)).toEqual(config);
		expect(AgentJsonConfigSchema.safeParse(sanitizeAgentJsonConfig(config)).success).toBe(false);
	});

	it('does not mutate the input object', () => {
		const config = {
			...baseConfig,
			integrations: [{ type: 'schedule', cronExpression: '0 9 * * *' }],
		};
		const originalIntegrations = config.integrations;

		sanitizeAgentJsonConfig(config);

		expect(config.integrations).toBe(originalIntegrations);
		expect(config.integrations).toHaveLength(1);
	});

	it('preserves empty typed arrays', () => {
		const config = {
			...baseConfig,
			integrations: [],
			tools: [],
			skills: [],
			tasks: [],
		};

		expect(sanitizeAgentJsonConfig(config)).toEqual(config);
	});

	it('preserves schema-known fields such as subAgents.maxChildren', () => {
		const sanitized = sanitizeAgentJsonConfig({
			...baseConfig,
			subAgents: {
				maxChildren: 3,
				agents: [{ agentId: 'agent-2', useWhen: 'Use for billing questions.' }],
			},
		});
		const parsed = AgentJsonConfigSchema.safeParse(sanitized);

		expect(parsed.success).toBe(true);
		if (!parsed.success) return;
		expect(parsed.data.subAgents?.maxChildren).toBe(3);
		expect(parsed.data.subAgents?.agents?.[0]?.useWhen).toBe('Use for billing questions.');
	});

	it.each(['', '   ', 'Too short'])('accepts optional sub-agent useWhen value %p', (useWhen) => {
		const sanitized = sanitizeAgentJsonConfig({
			...baseConfig,
			subAgents: {
				agents: [{ agentId: 'agent-2', useWhen }],
			},
		});

		expect(sanitized).toEqual({
			...baseConfig,
			subAgents: {
				agents: [{ agentId: 'agent-2', useWhen }],
			},
		});
		expect(AgentJsonConfigSchema.safeParse(sanitized).success).toBe(true);
	});

	it('rejects sub-agent useWhen values over 512 characters', () => {
		expect(
			AgentJsonConfigSchema.safeParse({
				...baseConfig,
				subAgents: {
					agents: [{ agentId: 'agent-2', useWhen: 'a'.repeat(513) }],
				},
			}).success,
		).toBe(false);
	});

	it.each([SUB_AGENT_MAX_CHILDREN_MIN, SUB_AGENT_MAX_CHILDREN_MAX])(
		'accepts boundary subAgents.maxChildren %s',
		(maxChildren) => {
			expect(
				AgentJsonConfigSchema.safeParse({
					...baseConfig,
					subAgents: { maxChildren },
				}).success,
			).toBe(true);
		},
	);

	it.each([0, -1, 1.5, SUB_AGENT_MAX_CHILDREN_MAX + 1])(
		'rejects invalid subAgents.maxChildren %s',
		(maxChildren) => {
			expect(
				AgentJsonConfigSchema.safeParse({
					...baseConfig,
					subAgents: { maxChildren },
				}).success,
			).toBe(false);
		},
	);

	it('preserves sub-agent model mappings by difficulty', () => {
		const config = {
			...baseConfig,
			subAgents: {
				maxChildren: 3,
				agents: [{ agentId: 'agent-2', useWhen: 'Use for billing escalations.' }],
				modelsByDifficulty: {
					low: { model: 'openai/gpt-4o-mini', credential: 'cred-openai' },
					medium: { model: 'anthropic/claude-haiku-4-5', credential: 'cred-anthropic' },
					high: {
						model: 'openrouter/anthropic/claude-sonnet-5.5',
						credential: 'cred-openrouter',
					},
				},
			},
		};

		expect(sanitizeAgentJsonConfig(config)).toEqual(config);
		expect(AgentJsonConfigSchema.safeParse(config).success).toBe(true);
	});

	it('strips unknown sub-agent difficulty model keys', () => {
		const sanitized = sanitizeAgentJsonConfig({
			...baseConfig,
			subAgents: {
				modelsByDifficulty: {
					low: { model: 'openai/gpt-4o-mini', credential: 'cred-openai' },
					extreme: { model: 'anthropic/claude-sonnet-5-5', credential: 'cred-anthropic' },
				},
			},
		});

		expect(sanitized).toEqual({
			...baseConfig,
			subAgents: {
				modelsByDifficulty: {
					low: { model: 'openai/gpt-4o-mini', credential: 'cred-openai' },
				},
			},
		});
		expect(AgentJsonConfigSchema.safeParse(sanitized).success).toBe(true);
	});

	it('strips unknown fields from sub-agent difficulty model mappings', () => {
		const sanitized = sanitizeAgentJsonConfig({
			...baseConfig,
			subAgents: {
				modelsByDifficulty: {
					low: {
						model: 'openai/gpt-4o-mini',
						credential: 'cred-openai',
						label: 'Cheap model',
						provider: 'openai',
					},
				},
			},
		});

		expect(sanitized).toEqual({
			...baseConfig,
			subAgents: {
				modelsByDifficulty: {
					low: { model: 'openai/gpt-4o-mini', credential: 'cred-openai' },
				},
			},
		});
		expect(AgentJsonConfigSchema.safeParse(sanitized).success).toBe(true);
	});

	it('keeps invalid sub-agent difficulty model values for validation errors', () => {
		const sanitized = sanitizeAgentJsonConfig({
			...baseConfig,
			subAgents: {
				modelsByDifficulty: {
					low: {
						model: 'gpt-4o-mini',
						credential: 'cred-openai',
					},
				},
			},
		});

		expect(sanitized).toEqual({
			...baseConfig,
			subAgents: {
				modelsByDifficulty: {
					low: {
						model: 'gpt-4o-mini',
						credential: 'cred-openai',
					},
				},
			},
		});

		const result = AgentJsonConfigSchema.safeParse(sanitized);
		expect(result.success).toBe(false);
		if (result.success) return;
		expect(
			result.error.issues.some(
				(issue) => issue.path.join('.') === 'subAgents.modelsByDifficulty.low.model',
			),
		).toBe(true);
	});

	it('allows cleared sub-agent difficulty model credentials in draft config', () => {
		const result = AgentJsonConfigSchema.safeParse({
			...baseConfig,
			subAgents: {
				modelsByDifficulty: {
					low: {
						model: 'openai/gpt-4o-mini',
						credential: '   ',
					},
				},
			},
		});

		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.data.subAgents?.modelsByDifficulty?.low?.credential).toBe('');
	});

	it('preserves existing sub-agent refs and maxChildren with model mappings', () => {
		const sanitized = sanitizeAgentJsonConfig({
			...baseConfig,
			subAgents: {
				maxChildren: 4,
				agents: [{ agentId: 'agent-2', useWhen: 'Use for support escalation.' }],
				modelsByDifficulty: {
					high: { model: 'anthropic/claude-sonnet-5-5', credential: 'cred-anthropic' },
				},
			},
		});

		expect(sanitized).toEqual({
			...baseConfig,
			subAgents: {
				maxChildren: 4,
				agents: [{ agentId: 'agent-2', useWhen: 'Use for support escalation.' }],
				modelsByDifficulty: {
					high: { model: 'anthropic/claude-sonnet-5-5', credential: 'cred-anthropic' },
				},
			},
		});
		expect(AgentJsonConfigSchema.safeParse(sanitized).success).toBe(true);
	});

	it('keeps valid tool guardrails and strips unknown fields inside them', () => {
		const sanitized = sanitizeAgentJsonConfig({
			...baseConfig,
			config: {
				guardrails: {
					tools: [
						{
							kind: 'pii',
							id: 'pii_guard',
							stage: 'after',
							tools: [{ type: 'workflow', workflowId: 'wf-1', legacyRefField: true }],
							type: 'selected',
							entities: ['EMAIL_ADDRESS'],
							legacyGuardrailField: true,
						},
						{
							kind: 'jailbreak',
							id: 'jailbreak_guard',
							stage: 'before',
							tools: [{ type: 'workflow', workflowId: 'wf-1' }],
							threshold: 0.8,
						},
					],
				},
			},
		});

		expect(sanitized).toEqual({
			...baseConfig,
			config: {
				guardrails: {
					tools: [
						{
							kind: 'pii',
							id: 'pii_guard',
							stage: 'after',
							tools: [{ type: 'workflow', workflowId: 'wf-1' }],
							type: 'selected',
							entities: ['EMAIL_ADDRESS'],
						},
						{
							kind: 'jailbreak',
							id: 'jailbreak_guard',
							stage: 'before',
							tools: [{ type: 'workflow', workflowId: 'wf-1' }],
							threshold: 0.8,
						},
					],
				},
			},
		});
		expect(AgentJsonConfigSchema.safeParse(sanitized).success).toBe(true);
	});

	it('keeps the workflow kind and its check workflow id', () => {
		const sanitized = sanitizeAgentJsonConfig({
			...baseConfig,
			config: {
				guardrails: {
					tools: [
						{
							kind: 'workflow',
							id: 'workflow_guard',
							workflowId: 'wf-1',
							legacyGuardrailField: true,
						},
					],
				},
			},
		});

		expect(sanitized).toEqual({
			...baseConfig,
			config: {
				guardrails: {
					tools: [{ kind: 'workflow', id: 'workflow_guard', workflowId: 'wf-1' }],
				},
			},
		});
		expect(AgentJsonConfigSchema.safeParse(sanitized).success).toBe(true);
	});

	it('heals a review guardrail whose configuration was deleted', () => {
		const sanitized = sanitizeAgentJsonConfig({
			...baseConfig,
			config: {
				guardrails: {
					tools: [
						{
							kind: 'keywords',
							id: 'g1',
							keywords: ['secret'],
							response: 'approval',
							approvalConfigurationId: 'deleted-config',
						},
					],
				},
			},
		});

		expect(sanitized).toEqual({
			...baseConfig,
			config: {
				guardrails: {
					// The review can no longer route, so the guardrail falls back
					// to blocking and drops the dead reference.
					tools: [{ kind: 'keywords', id: 'g1', keywords: ['secret'], response: 'block' }],
				},
			},
		});
		expect(AgentJsonConfigSchema.safeParse(sanitized).success).toBe(true);
	});

	it('heals a approval response without a configuration', () => {
		const sanitized = sanitizeAgentJsonConfig({
			...baseConfig,
			config: {
				guardrails: {
					tools: [{ kind: 'pii', id: 'g1', type: 'all', response: 'approval' }],
				},
			},
		});

		expect(sanitized).toEqual({
			...baseConfig,
			config: {
				guardrails: {
					tools: [{ kind: 'pii', id: 'g1', type: 'all', response: 'block' }],
				},
			},
		});
		expect(AgentJsonConfigSchema.safeParse(sanitized).success).toBe(true);
	});

	it('keeps a review guardrail whose configuration still exists', () => {
		const config = {
			...baseConfig,
			hitlConfigurations: [
				{ id: 'config-1', name: 'Review', method: 'workflow', workflowId: 'wf-9' },
			],
			config: {
				guardrails: {
					tools: [
						{
							kind: 'keywords',
							id: 'g1',
							keywords: ['secret'],
							response: 'approval',
							approvalConfigurationId: 'config-1',
						},
					],
				},
			},
		};

		expect(sanitizeAgentJsonConfig(config)).toEqual(config);
		expect(AgentJsonConfigSchema.safeParse(sanitizeAgentJsonConfig(config)).success).toBe(true);
	});

	it('heals a review guardrail pointing at a channel configuration', () => {
		const sanitized = sanitizeAgentJsonConfig({
			...baseConfig,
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
							kind: 'keywords',
							id: 'g1',
							keywords: ['secret'],
							response: 'approval',
							approvalConfigurationId: 'config-1',
						},
					],
				},
			},
		});

		// A channel destination cannot receive guardrail flags, so the
		// guardrail falls back to blocking and drops the reference.
		expect(sanitized).toEqual({
			...baseConfig,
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
					tools: [{ kind: 'keywords', id: 'g1', keywords: ['secret'], response: 'block' }],
				},
			},
		});
		expect(AgentJsonConfigSchema.safeParse(sanitized).success).toBe(true);
	});

	it('drops the budget alert review when its configuration was deleted', () => {
		const sanitized = sanitizeAgentJsonConfig({
			...baseConfig,
			config: {
				guardrails: {
					budget: {
						enabled: true,
						monthlyBudgetUsd: 20,
						alertThresholdPercent: 80,
						alertConfigurationId: 'deleted-config',
					},
				},
			},
		});

		expect(sanitized).toEqual({
			...baseConfig,
			config: {
				guardrails: {
					budget: {
						enabled: true,
						monthlyBudgetUsd: 20,
						alertThresholdPercent: 80,
					},
				},
			},
		});
		expect(AgentJsonConfigSchema.safeParse(sanitized).success).toBe(true);
	});

	it('drops the budget alert review when its configuration is a channel', () => {
		const sanitized = sanitizeAgentJsonConfig({
			...baseConfig,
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
					budget: {
						enabled: true,
						monthlyBudgetUsd: 20,
						alertThresholdPercent: 80,
						alertConfigurationId: 'config-1',
					},
				},
			},
		});

		expect(sanitized).toEqual({
			...baseConfig,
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
					budget: {
						enabled: true,
						monthlyBudgetUsd: 20,
						alertThresholdPercent: 80,
					},
				},
			},
		});
		expect(AgentJsonConfigSchema.safeParse(sanitized).success).toBe(true);
	});

	it('keeps the budget alert review when its configuration still exists', () => {
		const config = {
			...baseConfig,
			hitlConfigurations: [
				{ id: 'config-1', name: 'Review', method: 'workflow', workflowId: 'wf-9' },
			],
			config: {
				guardrails: {
					budget: {
						enabled: true,
						monthlyBudgetUsd: 20,
						alertThresholdPercent: 80,
						alertConfigurationId: 'config-1',
					},
				},
			},
		};

		expect(sanitizeAgentJsonConfig(config)).toEqual(config);
		expect(AgentJsonConfigSchema.safeParse(sanitizeAgentJsonConfig(config)).success).toBe(true);
	});
});

describe('sanitizeAgentSkillBodies', () => {
	const validBody = {
		name: 'Triage',
		description: 'Triage incoming requests',
		instructions: 'Categorize the request and route it.',
		allowedTools: ['lookup_orders'],
		references: [{ path: 'references/guide.md', content: '# Guide' }],
	};

	it('returns non-record payloads unchanged', () => {
		expect(sanitizeAgentSkillBodies(null)).toBe(null);
		expect(sanitizeAgentSkillBodies('skills')).toBe('skills');
		expect(sanitizeAgentSkillBodies([validBody])).toEqual([validBody]);
	});

	it('leaves clean bodies unchanged and keeps their keys', () => {
		const bodies = { skill_triage: validBody };

		const sanitized = sanitizeAgentSkillBodies(bodies);

		expect(sanitized).toEqual(bodies);
		expect(agentSkillSchema.safeParse((sanitized as typeof bodies).skill_triage).success).toBe(
			true,
		);
	});

	it('strips unknown body fields so retired schema keys degrade gracefully', () => {
		const sanitized = sanitizeAgentSkillBodies({
			skill_triage: { ...validBody, retiredField: 'saved by an older schema' },
		});

		expect(sanitized).toEqual({ skill_triage: validBody });
	});

	it('passes malformed bodies through for validation to reject', () => {
		expect(sanitizeAgentSkillBodies({ skill_triage: 'not a body' })).toEqual({
			skill_triage: 'not a body',
		});
	});
});
