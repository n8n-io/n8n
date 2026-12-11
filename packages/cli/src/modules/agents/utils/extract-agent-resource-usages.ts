import {
	AI_GATEWAY_MANAGED_TAG,
	ANY_RESOURCE_ID,
	MANAGED_CREDENTIAL_TOKEN,
	type AgentJsonConfig,
	type AgentSkill,
} from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import get from 'lodash/get';
import {
	DATA_TABLE_NODE_TYPES,
	getStaticSubworkflowId,
	isNodeWithWorkflowSelector,
	isResourceLocatorValue,
} from 'n8n-workflow';

import type { AgentResourceUsage } from '../repositories/agent-connection.repository';
import {
	extractAgentWorkflowRefs,
	extractGuardrailCheckWorkflowIds,
} from './extract-agent-workflow-refs';
import { findSkillWorkflowTools } from './skill-workflow-tools';
import { visitAgentCredentialReferences } from './visit-agent-credential-references';

const MANAGED_CREDENTIAL_IDS = new Set<string>([MANAGED_CREDENTIAL_TOKEN, AI_GATEWAY_MANAGED_TAG]);

/** The usage key of a node tool. Run-time checks use the same key. */
export const nodeToolUsageKey = (toolName: string) => `tool:${toolName}`;

/** The usage key of a workflow tool. Run-time checks use the same key. */
export const workflowToolUsageKey = (workflowId: string) => `workflowTool:${workflowId}`;

/** The usage key of a human review configuration. Run-time checks use the same key. */
export const hitlUsageKey = (configurationId: string) => `hitl:${configurationId}`;

/** The usage key of a guardrail check workflow. Run-time checks use the same key. */
export const guardrailUsageKey = (workflowId: string) => `guardrail:${workflowId}`;

/** The usage key of a sub-agent that the agent delegates to. Run-time checks use the same key. */
export const subAgentUsageKey = (agentId: string) => `subAgent:${agentId}`;

/** The usage key of an integration channel. Its credential and its capabilities share it. */
export const integrationUsageKey = (type: string) => `integration:${type}`;

/**
 * The resource id of one capability of an integration channel: a context query
 * (`search_users`) or an action (`send_dm`). The grant names the capability, so
 * a channel credential does not carry the power to run every capability.
 */
export const integrationCapabilityId = (type: string, capability: string) =>
	`${type}:${capability}`;

/** A data table that a node names by its name. The connection service resolves it to an id. */
export const DATA_TABLE_NAME_PREFIX = 'name:';

/**
 * The resources that the parameters of a node tool name. A value that is an
 * expression (including `$fromAI`) is `dynamic`: only a wildcard connection,
 * which the builder opts into per tool, can cover it.
 */
export function nodeToolResourceRefs(node: { type: string; parameters: Record<string, unknown> }): {
	workflowIds: string[];
	dataTableRefs: string[];
	dynamic: Array<'workflow' | 'dataTable'>;
} {
	const workflowIds: string[] = [];
	const dataTableRefs: string[] = [];
	const dynamic: Array<'workflow' | 'dataTable'> = [];

	if (isNodeWithWorkflowSelector(node)) {
		const id = getStaticSubworkflowId(node);
		const { source = 'database' } = node.parameters;
		if (id) workflowIds.push(id);
		else if (source === 'database') dynamic.push('workflow');
	}

	if ((DATA_TABLE_NODE_TYPES as readonly string[]).includes(node.type)) {
		const locator: unknown = node.parameters.dataTableId;
		const value = isResourceLocatorValue(locator) ? locator.value : locator;
		const mode = isResourceLocatorValue(locator) ? locator.mode : 'id';
		if (typeof value !== 'string' || value.trim() === '' || value.trim().startsWith('=')) {
			// No table selected yet is not dynamic: the node fails on its own.
			if (typeof value === 'string' && value.trim().startsWith('=')) dynamic.push('dataTable');
		} else {
			dataTableRefs.push(
				mode === 'name' ? `${DATA_TABLE_NAME_PREFIX}${value.trim()}` : value.trim(),
			);
		}
	}

	return { workflowIds, dataTableRefs, dynamic };
}

function nameAt(config: unknown, path: string[]): string | undefined {
	const entry: unknown = get(config, path);
	return isRecord(entry) && typeof entry.name === 'string' ? entry.name : undefined;
}

/**
 * The config entry that uses a credential. A list entry is named by its `name`
 * (a tool or an MCP server), so a tool keeps its connection when the list order changes.
 */
function credentialUsageKey(config: unknown, path: string[]): string {
	const [head, index] = path;
	if (index !== undefined && /^\d+$/.test(index)) {
		const name = nameAt(config, [head, index]);
		if (head === 'tools' && name) return nodeToolUsageKey(name);
		if (head === 'mcpServers' && name) return `mcp:${name}`;
		if (head === 'vectorStores' && name) return `vectorStore:${name}`;
		const type: unknown = get(config, [head, index, 'type']);
		if (head === 'integrations' && typeof type === 'string') return `integration:${type}`;
		const id: unknown = get(config, [head, index, 'id']);
		if (head === 'hitlConfigurations' && typeof id === 'string') return hitlUsageKey(id);
		return `${head}:${index}`;
	}
	// Single slots: `credential` is the model, the rest name their own path.
	return path.length === 1 ? 'model' : path.slice(0, -1).join('.');
}

/**
 * Every credential, workflow, data table and sub-agent that an agent config
 * uses, one entry for each config entry that uses it. `config` is the composed document:
 * the schema with its integrations. `skills` are the skill bodies the config
 * runs: a workflow that a skill names becomes a workflow tool at run time.
 */
export function extractAgentResourceUsages(
	config: unknown,
	skills: Record<string, AgentSkill> = {},
): AgentResourceUsage[] {
	const usages: AgentResourceUsage[] = [];
	if (!isRecord(config)) return usages;

	visitAgentCredentialReferences(config, ({ id, path }) => {
		if (id === '' || MANAGED_CREDENTIAL_IDS.has(id)) return;
		usages.push({
			resourceType: 'credential',
			resourceId: id,
			usageKey: credentialUsageKey(config, path),
			access: 'use',
		});
	});

	for (const tool of extractAgentWorkflowRefs(config)) {
		if (!tool.workflowId) continue;
		usages.push({
			resourceType: 'workflow',
			resourceId: tool.workflowId,
			usageKey: workflowToolUsageKey(tool.workflowId),
			access: 'use',
		});
	}

	for (const workflowId of extractGuardrailCheckWorkflowIds(config)) {
		usages.push({
			resourceType: 'workflow',
			resourceId: workflowId,
			usageKey: guardrailUsageKey(workflowId),
			access: 'use',
		});
	}

	const agentConfig = config as AgentJsonConfig;
	for (const { tool } of findSkillWorkflowTools(agentConfig, skills)) {
		usages.push({
			resourceType: 'workflow',
			resourceId: tool.workflowId,
			usageKey: workflowToolUsageKey(tool.workflowId),
			access: 'use',
		});
	}

	for (const interaction of agentConfig.hitlConfigurations ?? []) {
		if (interaction.method !== 'workflow') continue;
		usages.push({
			resourceType: 'workflow',
			resourceId: interaction.workflowId,
			usageKey: hitlUsageKey(interaction.id),
			access: 'use',
		});
	}

	for (const subAgent of agentConfig.subAgents?.agents ?? []) {
		if (subAgent.enabled === false) continue;
		usages.push({
			resourceType: 'agent',
			resourceId: subAgent.agentId,
			usageKey: subAgentUsageKey(subAgent.agentId),
			access: 'use',
		});
	}

	// A channel grants its credential the power to reach n8n, but each Slack-style
	// capability (search_users, send_dm) is a separate reach into the platform. A
	// builder who lists `enabledCapabilities` grants only those; the run refuses the
	// rest. No list keeps every capability, so existing channels do not change.
	for (const integration of agentConfig.integrations ?? []) {
		if (!isRecord(integration) || typeof integration.type !== 'string') continue;
		const capabilities: unknown = get(integration, 'enabledCapabilities');
		if (!Array.isArray(capabilities)) continue;
		const usageKey = integrationUsageKey(integration.type);
		for (const capability of capabilities) {
			if (typeof capability !== 'string' || capability === '') continue;
			usages.push({
				resourceType: 'integration',
				resourceId: integrationCapabilityId(integration.type, capability),
				usageKey,
				access: 'use',
			});
		}
	}

	for (const tool of agentConfig.tools ?? []) {
		if (tool.type !== 'node') continue;
		const refs = nodeToolResourceRefs({
			type: tool.node.nodeType,
			parameters: tool.node.nodeParameters ?? {},
		});
		const usageKey = nodeToolUsageKey(tool.name);
		for (const workflowId of refs.workflowIds) {
			usages.push({ resourceType: 'workflow', resourceId: workflowId, usageKey, access: 'use' });
		}
		for (const ref of refs.dataTableRefs) {
			usages.push({ resourceType: 'dataTable', resourceId: ref, usageKey, access: 'use' });
		}
		// An expression picks the resource at run time. The builder can allow any
		// resource of the project for this tool; that becomes a wildcard row.
		if (refs.dynamic.includes('workflow') && tool.allowAnyWorkflow) {
			usages.push({
				resourceType: 'workflow',
				resourceId: ANY_RESOURCE_ID,
				usageKey,
				access: 'use',
			});
		}
		if (refs.dynamic.includes('dataTable') && tool.allowAnyDataTable) {
			usages.push({
				resourceType: 'dataTable',
				resourceId: ANY_RESOURCE_ID,
				usageKey,
				access: 'use',
			});
		}
	}

	return usages;
}
