import type { AgentJsonConfig } from '@n8n/api-types';
import type { PolicedWorkflow, PolicyDecision } from '@n8n/decorators';
import { Service } from '@n8n/di';
import type { INode } from 'n8n-workflow';

import { toPolicedNodes } from '@/policy/policed-agent-nodes';
import type { PolicyActor } from '@/policy/policy-enforcement-backend';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';

import type { Agent } from './entities/agent.entity';
import { AgentRepository } from './repositories/agent.repository';

/** The part of an agent config the policy reads. */
export type PolicedAgentContent = Pick<AgentJsonConfig, 'name' | 'tools' | 'mcpServers'>;

/** Agents reuse the workflow policy points, so an agent is policed as a workflow of its node tools. */
function policedWorkflowForAgent(
	agentId: string | null,
	content: PolicedAgentContent,
): PolicedWorkflow {
	return {
		id: agentId,
		name: content.name,
		nodes: toPolicedNodes(content.tools, content.mcpServers),
		artifactKind: 'agent',
	};
}

/** The policed nodes of the draft and, when there is one, of the published version. */
function storedNodesOf(agent: Pick<Agent, 'schema' | 'activeVersion'>): Array<readonly INode[]> {
	const stored = [toPolicedNodes(agent.schema?.tools, agent.schema?.mcpServers)];
	const published = agent.activeVersion?.schema;
	if (published) stored.push(toPolicedNodes(published.tools, published.mcpServers));
	return stored;
}

/**
 * Polices an agent at the workflow points, with one node for each node tool and each MCP
 * server, so every workflow check covers agents too. Call it outside a transaction: checks
 * read on their own.
 */
@Service()
export class AgentPolicyService {
	constructor(
		private readonly policyEnforcementService: PolicyEnforcementService,
		private readonly agentRepository: AgentRepository,
	) {}

	/**
	 * The policed nodes of the stored draft and of the published version, for checks that
	 * compare new content with what is stored. Empty when the agent does not exist.
	 */
	async findStoredNodes(agentId: string): Promise<Array<readonly INode[]>> {
		const agent = await this.agentRepository.findById(agentId);
		return agent ? storedNodesOf(agent) : [];
	}

	/**
	 * One page of agents, keyset-paged by id, each with the policed nodes of its draft and of its
	 * published version. For scans that must see every node type that an agent can run.
	 */
	async findStoredNodesPage(
		afterId: string | undefined,
		limit: number,
	): Promise<Array<{ id: string; stored: Array<readonly INode[]> }>> {
		const agents = await this.agentRepository.findHardeningScanPage(afterId, limit);
		return agents.map((agent) => ({ id: agent.id, stored: storedNodesOf(agent) }));
	}

	async evaluateSave(
		projectId: string,
		agentId: string | null,
		content: PolicedAgentContent,
		stored: PolicedAgentContent | null,
	) {
		return await this.policyEnforcementService.evaluateWorkflowSave({
			workflow: policedWorkflowForAgent(agentId, content),
			storedWorkflow: stored === null ? null : policedWorkflowForAgent(agentId, stored),
			projectId,
		});
	}

	/** `stored` is the draft this write replaces, loaded by the caller; `null` for a create. */
	async enforceSave(
		projectId: string,
		agentId: string | null,
		content: PolicedAgentContent,
		stored: PolicedAgentContent | null,
		actor: PolicyActor,
	): Promise<void> {
		await this.policyEnforcementService.enforceWorkflowSave(
			{
				workflow: policedWorkflowForAgent(agentId, content),
				storedWorkflow: stored === null ? null : policedWorkflowForAgent(agentId, stored),
				projectId,
			},
			actor,
		);
	}

	async enforcePublish(
		projectId: string,
		agentId: string,
		content: PolicedAgentContent,
		actor: PolicyActor,
	): Promise<void> {
		await this.policyEnforcementService.enforceWorkflowPublish(
			{ workflow: policedWorkflowForAgent(agentId, content), projectId },
			actor,
		);
	}

	/**
	 * Advisory twin of {@link enforcePublish}: same checks and the same policed nodes, but it
	 * returns the decision instead of throwing, and writes no audit line. Validation uses it to
	 * report what a publish would reject. {@link enforcePublish} stays the gate.
	 */
	async evaluatePublish(
		projectId: string,
		agentId: string | null,
		content: PolicedAgentContent,
	): Promise<PolicyDecision> {
		return await this.policyEnforcementService.evaluateWorkflowPublish({
			workflow: policedWorkflowForAgent(agentId, content),
			projectId,
		});
	}
}
