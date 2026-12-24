import type { AgentJsonConfig } from '@n8n/api-types';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { TelemetryHelpers } from 'n8n-workflow';

import { createKnowledgeTelemetryHmac } from '@/modules/knowledge/telemetry/helpers';

import { buildVectorStoreFingerprints } from '../agent-knowledge-telemetry';
import { buildAgentGraph } from '../agent-graph-telemetry';

const secret = 'graph-secret';
const skillVersionId = '11111111-1111-4111-8111-111111111111';

const oauthUrl = 'https://mcp.example.com/sse';
const headerUrl = 'https://api.github.com/mcp';
const expressionUrl = '=SENTINEL_URL';

const vectorStore = {
	provider: 'pinecone' as const,
	name: 'docs',
	credential: 'SENTINEL_CREDENTIAL_store',
	useWhen: 'SENTINEL_USEWHEN',
	indexName: 'SENTINEL_INDEX',
	embedding: {
		model: 'openai/text-embedding-3-small',
		credential: 'SENTINEL_CREDENTIAL_embedding',
	},
};

const config: AgentJsonConfig = {
	name: 'SENTINEL_NAME',
	description: 'SENTINEL_DESCRIPTION',
	model: 'anthropic/claude-sonnet-5-5',
	credential: 'SENTINEL_CREDENTIAL_model',
	instructions: 'SENTINEL_INSTRUCTION',
	memory: {
		enabled: true,
		storage: 'n8n',
		observationalMemory: {
			enabled: true,
			observerModel: { model: 'openai/gpt-4.1-mini', credential: 'SENTINEL_CREDENTIAL_memory' },
			observerThresholdTokens: 9000,
		},
	},
	config: {
		reasoning: 'medium',
		promptCaching: { enabled: true, anthropic: { ttl: '1h' } },
		webSearch: { enabled: true, provider: 'brave', credential: 'SENTINEL_CREDENTIAL_search' },
		maxIterations: 12,
		toolCallConcurrency: 3,
		responsesApiEnabled: true,
		sandboxEgress: false,
		guardrails: {
			budget: {
				enabled: true,
				monthlyBudgetUsd: 42,
				sessionCostCapUsd: 1.5,
				alertThresholdPercent: 80,
			},
			tools: [
				{
					id: 'keywords-1',
					kind: 'keywords',
					name: 'SENTINEL_NAME_guardrail',
					keywords: ['SENTINEL_KEYWORD'],
					tools: [{ type: 'node', name: 'SENTINEL_TOOL_REF' }],
				},
				{
					id: 'pii-1',
					kind: 'pii',
					type: 'selected',
					stage: 'before',
					entities: ['EMAIL_ADDRESS'],
				},
				{
					id: 'urls-1',
					kind: 'urls',
					blockUserinfo: true,
					allowSubdomains: false,
					allowedUrls: ['https://SENTINEL_URL_allow.example'],
				},
			],
			main: [
				{ id: 'secrets-1', kind: 'secretKeys', permissiveness: 'balanced', stage: 'after' },
				{ id: 'jailbreak-1', kind: 'jailbreak', prompt: 'SENTINEL_PROMPT', threshold: 0.4 },
				{ id: 'workflow-1', kind: 'workflow', workflowId: 'SENTINEL_GUARDRAIL_WORKFLOW' },
			],
		},
	},
	tools: [
		{
			type: 'node',
			name: 'SENTINEL_TOOL_NAME',
			description: 'SENTINEL_DESCRIPTION_tool',
			node: {
				nodeType: 'n8n-nodes-base.gmail',
				nodeTypeVersion: 2.1,
				nodeParameters: { resource: 'message', operation: '=SENTINEL_EXPRESSION' },
				credentials: {
					gmailOAuth2: { id: 'SENTINEL_CREDENTIAL_gmail', name: 'SENTINEL_NAME_gmail' },
				},
			},
		},
		{
			type: 'node',
			name: 'Gateway',
			requireApproval: true,
			node: {
				nodeType: 'n8n-nodes-base.openAi',
				nodeTypeVersion: 1,
				nodeParameters: {},
				credentials: {
					openAiApi: { id: null, name: 'Gateway', __aiGatewayManaged: true },
				},
			},
		},
		{
			type: 'node',
			name: 'Slack',
			node: {
				nodeType: 'n8n-nodes-base.slack',
				nodeTypeVersion: 2,
				nodeParameters: {},
				credentials: {
					slackApi: { id: 'SENTINEL_CREDENTIAL_slack', name: 'one' },
					slackOAuth2Api: { id: 'SENTINEL_CREDENTIAL_slack_oauth', name: 'two' },
				},
			},
		},
		{
			type: 'workflow',
			workflow: 'SENTINEL_WORKFLOW_NAME',
			workflowId: 'workflow-1',
			enabled: false,
			requireApproval: true,
			allOutputs: true,
		},
		{ type: 'custom', id: 'SENTINEL_CUSTOM', enabled: true },
	],
	providerTools: { web_search: { query: 'SENTINEL_PROMPT_provider' }, calendar: {} },
	integrations: [{ type: 'n8n_chat', credentialId: '' }],
	mcpServers: [
		{
			name: 'SENTINEL_NAME_oauth',
			url: oauthUrl,
			transport: 'sse',
			authentication: 'mcpOAuth2Api',
			credential: 'SENTINEL_CREDENTIAL_mcp',
		},
		{
			name: 'SENTINEL_NAME_header',
			url: headerUrl,
			transport: 'streamableHttp',
			authentication: 'headerAuth',
			credential: 'SENTINEL_CREDENTIAL_header',
			metadata: { nodeTypeName: '@n8n/mcp-registry.github' },
		},
		{
			name: 'SENTINEL_NAME_expression',
			url: expressionUrl,
			transport: 'streamableHttp',
			authentication: 'none',
		},
		{
			name: 'SENTINEL_NAME_empty',
			url: '',
			transport: 'streamableHttp',
			authentication: 'bearerAuth',
		},
	],
	skills: [{ type: 'skill', id: 'billing', versionId: skillVersionId }],
	tasks: [{ type: 'task', id: 'triage', enabled: false }],
	subAgents: {
		maxChildren: 4,
		agents: [
			{ agentId: 'child-1', enabled: false, useWhen: 'SENTINEL_USEWHEN' },
			{ agentId: 'child-2' },
		],
		modelsByDifficulty: {
			low: { model: 'openai/gpt-4.1-mini', credential: 'SENTINEL_CREDENTIAL_sub' },
			high: { model: 'anthropic/claude-sonnet-5-5', credential: 'SENTINEL_CREDENTIAL_sub_high' },
		},
	},
	vectorStores: [vectorStore],
};

function mcpFingerprint(url: string, transport: string, authentication: string): string {
	return createKnowledgeTelemetryHmac(secret)
		.update(JSON.stringify([url, transport, authentication]))
		.digest('hex');
}

describe('buildAgentGraph', () => {
	it('reports the committed configuration without its content', () => {
		const graph = buildAgentGraph(
			config,
			[{ type: 'slack', credentialId: 'SENTINEL_CREDENTIAL_channel' }],
			{ hmacSecret: () => secret, modelCredentialType: 'anthropicApi' },
		);

		expect(graph).toEqual({
			graph_version: '1',
			model: 'anthropic/claude-sonnet-5-5',
			model_credential: { type: 'anthropicApi', is_set: true, ai_gateway_managed: false },
			settings: {
				reasoning: 'medium',
				prompt_caching: { enabled: true, ttl: '1h' },
				web_search: { enabled: true, provider: 'brave' },
				max_iterations: 12,
				tool_call_concurrency: 3,
				responses_api_enabled: true,
				sandbox_egress: false,
				budget: {
					enabled: true,
					session_cap_set: true,
					monthly_budget_set: true,
				},
				tool_guardrails: [
					{ kind: 'keywords', response: 'block' },
					{ kind: 'pii', response: 'redact', type: 'selected', stage: 'before' },
					{ kind: 'urls', response: 'block', block_userinfo: true, allow_subdomains: false },
				],
				model_guardrails: [
					{ kind: 'secretKeys', response: 'redact', permissiveness: 'balanced', stage: 'after' },
					{ kind: 'jailbreak', response: 'block' },
					{ kind: 'workflow', response: 'block' },
				],
			},
			memory: {
				enabled: true,
				storage: 'n8n',
				observational: true,
				episodic: false,
				observer_model: 'openai/gpt-4.1-mini',
				reflector_model: null,
			},
			tools: [
				{
					type: 'node',
					node_type: 'n8n-nodes-base.gmail',
					node_type_version: 2.1,
					resource: 'message',
					credential_type: 'gmailOAuth2',
					ai_gateway_managed: false,
					enabled: true,
					require_approval: false,
				},
				{
					type: 'node',
					node_type: 'n8n-nodes-base.openAi',
					node_type_version: 1,
					credential_type: 'openAiApi',
					ai_gateway_managed: true,
					enabled: true,
					require_approval: true,
				},
				{
					type: 'node',
					node_type: 'n8n-nodes-base.slack',
					node_type_version: 2,
					ai_gateway_managed: false,
					enabled: true,
					require_approval: false,
				},
				{
					type: 'workflow',
					workflow_id: 'workflow-1',
					enabled: false,
					require_approval: true,
					all_outputs: true,
				},
				{ type: 'custom', enabled: true, require_approval: false },
			],
			provider_tools: ['calendar', 'web_search'],
			mcp_servers: [
				{
					fingerprint: mcpFingerprint(oauthUrl, 'sse', 'mcpOAuth2Api'),
					transport: 'sse',
					authentication: 'mcpOAuth2Api',
					is_configured: true,
					domain_base: TelemetryHelpers.getDomainBase(oauthUrl),
				},
				{
					fingerprint: mcpFingerprint(headerUrl, 'streamableHttp', 'headerAuth'),
					transport: 'streamableHttp',
					authentication: 'headerAuth',
					node_type_name: '@n8n/mcp-registry.github',
					is_configured: true,
					domain_base: TelemetryHelpers.getDomainBase(headerUrl),
				},
				{
					fingerprint: mcpFingerprint(expressionUrl, 'streamableHttp', 'none'),
					transport: 'streamableHttp',
					authentication: 'none',
					is_configured: true,
				},
				{
					fingerprint: mcpFingerprint('', 'streamableHttp', 'bearerAuth'),
					transport: 'streamableHttp',
					authentication: 'bearerAuth',
					is_configured: false,
				},
			],
			integrations: [{ type: 'n8n_chat' }, { type: 'slack' }],
			skills: [{ id: 'billing', version_id: skillVersionId }],
			tasks: [{ id: 'triage', enabled: false }],
			sub_agents: {
				max_children: 4,
				agents: [
					{ agent_id: 'child-1', enabled: false },
					{ agent_id: 'child-2', enabled: true },
				],
				models_by_difficulty: {
					low: 'openai/gpt-4.1-mini',
					medium: null,
					high: 'anthropic/claude-sonnet-5-5',
				},
			},
			vector_stores: [
				{
					fingerprint: buildVectorStoreFingerprints([vectorStore], secret)[0],
					provider: 'pinecone',
					embedding_model: 'openai/text-embedding-3-small',
				},
			],
		});

		const serialized = JSON.stringify(graph);
		for (const sentinel of [
			'SENTINEL_INSTRUCTION',
			'SENTINEL_NAME',
			'SENTINEL_DESCRIPTION',
			'SENTINEL_URL',
			'SENTINEL_CREDENTIAL',
			'SENTINEL_KEYWORD',
			'SENTINEL_PROMPT',
			'SENTINEL_USEWHEN',
			'SENTINEL_INDEX',
			'SENTINEL_WORKFLOW_NAME',
			'SENTINEL_TOOL_NAME',
			'SENTINEL_CUSTOM',
			'SENTINEL_EXPRESSION',
			'SENTINEL_GUARDRAIL_WORKFLOW',
			'SENTINEL_TOOL_REF',
			'monthly_budget_usd',
			'session_cost_cap_usd',
			'alert_threshold_percent',
		]) {
			expect(serialized).not.toContain(sentinel);
		}

		expect(
			TELEMETRY_EVENT.AGENTS.USER_CREATED_AGENT.getValidationError({
				agent_id: 'agent-1',
				project_id: 'project-1',
				user_id: 'user-1',
				changed_parts: ['config'],
				capability_kinds: [],
				capability_count: 0,
				tool_count: 0,
				skill_count: 0,
				sub_agent_count: 0,
				mcp_server_count: 0,
				vector_store_count: 0,
				task_count: 0,
				trigger_count: 0,
				model: graph.model,
				tool_types: [],
				has_published_version: false,
				event_version: '4',
				agent_graph: graph,
			}),
		).toBeNull();
	});

	it('keeps the MCP domain and drops login data from the URL', () => {
		const withLogin = 'https://user:SENTINEL_USERINFO@mcp.example.com/sse';
		const unparsed = 'https://user:SENTINEL_USERINFO@example.com:abc/sse';
		const graph = buildAgentGraph(
			{
				name: 'agent',
				model: 'anthropic/claude-sonnet-5-5',
				instructions: '',
				mcpServers: [
					{ name: 'parsed', url: withLogin, transport: 'streamableHttp', authentication: 'none' },
					{
						name: 'unparsed',
						url: unparsed,
						transport: 'streamableHttp',
						authentication: 'none',
					},
				],
			},
			[],
			{ hmacSecret: () => secret },
		);

		expect(graph.mcp_servers).toEqual([
			{
				fingerprint: mcpFingerprint(withLogin, 'streamableHttp', 'none'),
				transport: 'streamableHttp',
				authentication: 'none',
				is_configured: true,
				domain_base: 'example.com',
			},
			{
				fingerprint: mcpFingerprint(unparsed, 'streamableHttp', 'none'),
				transport: 'streamableHttp',
				authentication: 'none',
				is_configured: true,
			},
		]);
		expect(JSON.stringify(graph.mcp_servers)).not.toContain('SENTINEL_USERINFO');
	});
});
