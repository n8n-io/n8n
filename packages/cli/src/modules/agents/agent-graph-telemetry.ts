import {
	AI_GATEWAY_MANAGED_TAG,
	MANAGED_CREDENTIAL_TOKEN,
	SUB_AGENT_MAX_CHILDREN_DEFAULT,
	TOOL_GUARDRAIL_RESPONSES,
	getAgentModelProviderCredentialTypes,
	type AgentJsonConfig,
	type AgentModelGuardrailConfig,
	type AgentToolGuardrailConfig,
} from '@n8n/api-types';
import { TELEMETRY_EVENT, type InferTelemetryProps } from '@n8n/telemetry';
import { isExpression, TelemetryHelpers } from 'n8n-workflow';

import { createKnowledgeTelemetryHmac } from '@/modules/knowledge/telemetry/helpers';

import { buildVectorStoreFingerprints } from './agent-knowledge-telemetry';

export type AgentGraph = NonNullable<
	InferTelemetryProps<typeof TELEMETRY_EVENT.AGENTS.USER_CREATED_AGENT>['agent_graph']
>;

type AgentGraphGuardrail = AgentGraph['settings']['tool_guardrails'][number];
type AgentGraphTool = AgentGraph['tools'][number];

/** Room for the instance id, version and context that `Telemetry.track` adds. */
const TRACK_ENVELOPE_HEADROOM_BYTES = 1024;
const TELEMETRY_PAYLOAD_LIMIT_BYTES = 32 << 10;

const MANAGED_CREDENTIALS = new Set<string>([MANAGED_CREDENTIAL_TOKEN, AI_GATEWAY_MANAGED_TAG]);

export type ModelCredentialTypeResolution =
	| { status: 'resolved'; type?: string }
	| { status: 'lookup'; credentialId: string };

/**
 * The model credential type when the provider has one type. Azure OpenAI has
 * two, so a stored credential id has to be looked up. A managed Azure
 * credential has no row, and an empty credential has no type.
 */
export function resolveModelCredentialType(
	model: string | undefined,
	credential: string | undefined,
): ModelCredentialTypeResolution {
	const provider = model?.split('/')[0] ?? '';
	const types = getAgentModelProviderCredentialTypes(provider);
	if (!credential) return { status: 'resolved' };
	if (types.length === 1) return { status: 'resolved', type: types[0] };
	if (types.length > 1 && !MANAGED_CREDENTIALS.has(credential)) {
		return { status: 'lookup', credentialId: credential };
	}
	return { status: 'resolved' };
}

/** Drop the graph when adding it would make `Telemetry.track` discard the event. */
export function propertiesWithAgentGraph<T extends object>(
	properties: T,
	graph: AgentGraph,
): T & { agent_graph?: AgentGraph } {
	const withGraph = { ...properties, agent_graph: graph };
	const size = Buffer.byteLength(JSON.stringify(withGraph), 'utf8');
	if (size + TRACK_ENVELOPE_HEADROOM_BYTES > TELEMETRY_PAYLOAD_LIMIT_BYTES) return properties;
	return withGraph;
}

/** Build the graph and keep the event when the build fails or the payload would be too large. */
export function attachAgentGraph<T extends object>(
	properties: T,
	source: {
		config: AgentJsonConfig | null;
		integrations: AgentJsonConfig['integrations'];
		modelCredentialType?: string;
		hmacSecret: () => string;
	},
): T & { agent_graph?: AgentGraph } {
	try {
		const graph = buildAgentGraph(source.config, source.integrations, {
			hmacSecret: source.hmacSecret(),
			modelCredentialType: source.modelCredentialType,
		});
		return propertiesWithAgentGraph(properties, graph);
	} catch {
		return properties;
	}
}

export function buildAgentGraph(
	config: AgentJsonConfig | null,
	integrations: AgentJsonConfig['integrations'],
	options: { hmacSecret: string; modelCredentialType?: string },
): AgentGraph {
	const credential = config?.credential;
	const modelCredential: AgentGraph['model_credential'] = {
		is_set: Boolean(credential),
		ai_gateway_managed: credential !== undefined && MANAGED_CREDENTIALS.has(credential),
	};
	if (options.modelCredentialType) modelCredential.type = options.modelCredentialType;

	return {
		graph_version: '1',
		model: config?.model?.trim() ? config.model : null,
		model_credential: modelCredential,
		settings: settingsGraph(config),
		memory: memoryGraph(config),
		tools: (config?.tools ?? []).map(toolGraph),
		provider_tools: Object.keys(config?.providerTools ?? {}).sort(),
		mcp_servers: (config?.mcpServers ?? []).map((server) =>
			mcpServerGraph(server, options.hmacSecret),
		),
		integrations: integrationTypes(config, integrations),
		skills: (config?.skills ?? []).map((skill) => ({
			id: skill.id,
			...(skill.versionId ? { version_id: skill.versionId } : {}),
		})),
		tasks: (config?.tasks ?? []).map((task) => ({ id: task.id, enabled: task.enabled })),
		sub_agents: subAgentGraph(config),
		vector_stores: (config?.vectorStores ?? []).map((store) => ({
			fingerprint: buildVectorStoreFingerprints([store], options.hmacSecret)[0] ?? '',
			provider: store.provider,
			embedding_model: store.embedding.model,
		})),
	};
}

function settingsGraph(config: AgentJsonConfig | null): AgentGraph['settings'] {
	const feature = config?.config;
	const settings: AgentGraph['settings'] = {
		tool_guardrails: (feature?.guardrails?.tools ?? []).map(guardrailGraph),
		model_guardrails: (feature?.guardrails?.main ?? []).map(guardrailGraph),
	};
	if (feature?.reasoning) settings.reasoning = feature.reasoning;
	if (feature?.promptCaching) {
		const ttl = feature.promptCaching.anthropic?.ttl;
		settings.prompt_caching = {
			enabled: feature.promptCaching.enabled,
			...(ttl ? { ttl } : {}),
		};
	}
	if (feature?.webSearch) {
		settings.web_search = {
			enabled: feature.webSearch.enabled,
			...(feature.webSearch.provider ? { provider: feature.webSearch.provider } : {}),
		};
	}
	if (feature?.maxIterations !== undefined) settings.max_iterations = feature.maxIterations;
	if (feature?.toolCallConcurrency !== undefined) {
		settings.tool_call_concurrency = feature.toolCallConcurrency;
	}
	if (feature?.responsesApiEnabled !== undefined) {
		settings.responses_api_enabled = feature.responsesApiEnabled;
	}
	if (feature?.sandboxEgress !== undefined) settings.sandbox_egress = feature.sandboxEgress;
	const budget = feature?.guardrails?.budget;
	if (budget) {
		settings.budget = {
			enabled: budget.enabled,
			session_cap_set: budget.sessionCostCapUsd !== undefined,
			monthly_budget_set: budget.monthlyBudgetUsd !== undefined,
			...(budget.monthlyBudgetUsd !== undefined
				? { monthly_budget_usd: budget.monthlyBudgetUsd }
				: {}),
			...(budget.sessionCostCapUsd !== undefined
				? { session_cost_cap_usd: budget.sessionCostCapUsd }
				: {}),
			...(budget.alertThresholdPercent !== undefined
				? { alert_threshold_percent: budget.alertThresholdPercent }
				: {}),
		};
	}
	return settings;
}

function guardrailGraph(
	guardrail: AgentToolGuardrailConfig | AgentModelGuardrailConfig,
): AgentGraphGuardrail {
	const graph: AgentGraphGuardrail = {
		kind: guardrail.kind,
		response: guardrail.response ?? TOOL_GUARDRAIL_RESPONSES[guardrail.kind].default,
	};
	if (guardrail.stage) graph.stage = guardrail.stage;
	if (guardrail.kind === 'pii') graph.type = guardrail.type;
	if (guardrail.kind === 'secretKeys') graph.permissiveness = guardrail.permissiveness;
	if (guardrail.kind === 'urls') {
		if (guardrail.blockUserinfo !== undefined) graph.block_userinfo = guardrail.blockUserinfo;
		if (guardrail.allowSubdomains !== undefined) graph.allow_subdomains = guardrail.allowSubdomains;
	}
	return graph;
}

function memoryGraph(config: AgentJsonConfig | null): AgentGraph['memory'] {
	const memory = config?.memory;
	if (!memory?.enabled) {
		return {
			enabled: false,
			storage: null,
			observational: false,
			episodic: false,
			observer_model: null,
			reflector_model: null,
		};
	}
	const episodicMemory =
		memory.episodicMemory?.enabled === true ? memory.episodicMemory : undefined;
	return {
		enabled: true,
		storage: memory.storage,
		observational: memory.observationalMemory?.enabled !== false,
		episodic: episodicMemory !== undefined,
		observer_model: memory.observationalMemory?.observerModel?.model ?? null,
		reflector_model:
			memory.observationalMemory?.reflectorModel?.model ??
			episodicMemory?.reflectorModel?.model ??
			null,
	};
}

function toolGraph(tool: NonNullable<AgentJsonConfig['tools']>[number]): AgentGraphTool {
	if (tool.type === 'node') {
		const credentials = Object.entries(tool.node.credentials ?? {});
		const only = credentials.length === 1 ? credentials[0] : undefined;
		const resource = plainSetting(tool.node.nodeParameters?.resource);
		const operation = plainSetting(tool.node.nodeParameters?.operation);
		return {
			type: 'node',
			node_type: tool.node.nodeType,
			node_type_version: tool.node.nodeTypeVersion,
			...(resource ? { resource } : {}),
			...(operation ? { operation } : {}),
			...(only ? { credential_type: only[0] } : {}),
			ai_gateway_managed: credentials.some(([, ref]) => '__aiGatewayManaged' in ref),
			enabled: tool.enabled !== false,
			require_approval: tool.requireApproval === true,
		};
	}
	if (tool.type === 'workflow') {
		return {
			type: 'workflow',
			...(tool.workflowId ? { workflow_id: tool.workflowId } : {}),
			enabled: tool.enabled !== false,
			require_approval: tool.requireApproval === true,
			all_outputs: tool.allOutputs === true,
		};
	}
	return {
		type: 'custom',
		enabled: tool.enabled !== false,
		require_approval: tool.requireApproval === true,
	};
}

function plainSetting(value: unknown): string | undefined {
	if (typeof value !== 'string' || value.length === 0 || isExpression(value)) return undefined;
	return value;
}

function mcpServerGraph(
	server: NonNullable<AgentJsonConfig['mcpServers']>[number],
	hmacSecret: string,
): AgentGraph['mcp_servers'][number] {
	const transport = server.transport ?? 'streamableHttp';
	const authentication = server.authentication ?? 'none';
	const graph: AgentGraph['mcp_servers'][number] = {
		fingerprint: createKnowledgeTelemetryHmac(hmacSecret)
			.update(JSON.stringify([server.url, transport, authentication]))
			.digest('hex'),
		transport,
		authentication,
		is_configured: server.url.length > 0,
	};
	const nodeTypeName = server.metadata?.nodeTypeName;
	if (nodeTypeName) graph.node_type_name = nodeTypeName;
	if (server.url.length > 0 && !isExpression(server.url)) {
		const domainBase = TelemetryHelpers.getDomainBase(server.url);
		if (domainBase) graph.domain_base = domainBase;
	}
	return graph;
}

function integrationTypes(
	config: AgentJsonConfig | null,
	integrations: AgentJsonConfig['integrations'],
): AgentGraph['integrations'] {
	const types = [
		...(integrations ?? []).map((integration) => integration.type),
		...(config?.integrations ?? []).map((integration) => integration.type),
	];
	return [...new Set(types)].sort().map((type) => ({ type }));
}

function subAgentGraph(config: AgentJsonConfig | null): AgentGraph['sub_agents'] {
	const subAgents = config?.subAgents;
	const models = subAgents?.modelsByDifficulty;
	return {
		max_children: subAgents?.maxChildren ?? SUB_AGENT_MAX_CHILDREN_DEFAULT,
		agents: (subAgents?.agents ?? []).map((agent) => ({
			agent_id: agent.agentId,
			enabled: agent.enabled !== false,
		})),
		models_by_difficulty: {
			low: models?.low?.model ?? null,
			medium: models?.medium?.model ?? null,
			high: models?.high?.model ?? null,
		},
	};
}
