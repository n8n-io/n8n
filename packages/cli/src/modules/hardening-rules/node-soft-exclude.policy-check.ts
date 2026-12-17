import type { PolicyViolation } from '@n8n/api-types';
import {
	POLICY_VIOLATION_KIND,
	POLICY_VIOLATION_MANAGED_BY,
	POLICY_VIOLATION_SUBJECT_TYPE,
} from '@n8n/api-types';
import { WorkflowHistoryRepository, WorkflowRepository } from '@n8n/db';
import type {
	ContentImportContext,
	PolicedWorkflow,
	PolicyCheckResult,
	RegisteredPolicyCheck,
	WorkflowPublishContext,
	WorkflowSaveContext,
} from '@n8n/decorators';
import { PolicyCheck } from '@n8n/decorators';
import { Container } from '@n8n/di';
import isEqual from 'lodash/isEqual';
import type { INode, INodeTypeDescription } from 'n8n-workflow';

import { NodeTypes } from '@/node-types';
import { withInlineAgentToolNodes } from '@/policy/policed-agent-nodes';
import { frozenNodeFields } from '@/workflows/node-frozen-fields';

import { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';
import type {
	SoftExcludeMode,
	SoftExcludeReason,
} from '@/node-soft-exclude/node-soft-exclude.types';

type Nodes = PolicedWorkflow['nodes'];

/**
 * Refuses adding or changing a soft-excluded node. An excluded node does not load, and a blocked
 * node keeps running where it is, so a node of either kind may stay only as it is stored. Moving
 * it on the canvas is not a change.
 *
 * This check is the one place that enforces soft exclude on content. It reads the in-memory
 * entries of `NodeSoftExcludeService`, so it does not depend on `N8N_DEPRECATED_NODES_BLOCK`.
 */
@PolicyCheck()
export class SoftExcludePolicyCheck implements RegisteredPolicyCheck {
	readonly id = 'node-soft-exclude';

	constructor(
		private readonly nodeSoftExclude: NodeSoftExcludeService,
		private readonly nodeTypes: NodeTypes,
		private readonly workflowRepository: WorkflowRepository,
		private readonly workflowHistoryRepository: WorkflowHistoryRepository,
	) {}

	async onWorkflowSave({
		workflow,
		storedWorkflow,
	}: WorkflowSaveContext): Promise<PolicyCheckResult> {
		return { violations: this.violationsFor(workflow.nodes, [storedWorkflow?.nodes ?? []]) };
	}

	/**
	 * The draft passed this check when it was saved, and the live version already runs. So a
	 * published version passes when its soft-excluded nodes are unchanged from one of them. This
	 * also covers publishing an older version from the history.
	 */
	async onWorkflowPublish({ workflow }: WorkflowPublishContext): Promise<PolicyCheckResult> {
		if (!this.hasSoftExcludedNode(workflow.nodes)) return { violations: [] };
		return { violations: this.violationsFor(workflow.nodes, await this.storedNodes(workflow)) };
	}

	/** An import may keep the soft-excluded nodes of the workflow it replaces, unchanged. */
	async onContentImport(ctx: ContentImportContext): Promise<PolicyCheckResult> {
		if (!('workflow' in ctx) || !this.hasSoftExcludedNode(ctx.workflow.nodes)) {
			return { violations: [] };
		}
		const { workflow } = ctx;
		return { violations: this.violationsFor(workflow.nodes, await this.storedNodes(workflow)) };
	}

	private hasSoftExcludedNode(nodes: Nodes) {
		return nodes.some((node) => this.nodeSoftExclude.getEntry(node.type, node.typeVersion));
	}

	/**
	 * The nodes of the stored draft and of the live version. Empty for a new workflow or agent.
	 * With the tools of inline agents, as the enforcement adds them to the incoming workflow.
	 */
	private async storedNodes(workflow: PolicedWorkflow): Promise<Nodes[]> {
		const baselines = await this.readStoredNodes(workflow);
		return baselines.map((nodes) => withInlineAgentToolNodes(nodes));
	}

	private async readStoredNodes({ id, artifactKind }: PolicedWorkflow): Promise<Nodes[]> {
		if (!id) return [[]];
		if (artifactKind === 'agent') return await this.storedAgentNodes(id);

		const stored = await this.workflowRepository.findDraftNodesAndLiveVersionId(id);
		if (!stored) return [[]];

		const baselines: Nodes[] = [stored.nodes];
		if (stored.activeVersionId) {
			const [live] = await this.workflowHistoryRepository.findNodesByVersionIds([
				stored.activeVersionId,
			]);
			if (live) baselines.push(live.nodes);
		}
		return baselines;
	}

	/** An agent is policed as a workflow of its tools, so its id is not a workflow id. */
	private async storedAgentNodes(agentId: string): Promise<Nodes[]> {
		// Imported lazily: only an agent publish or import needs the agents module.
		const { AgentPolicyService } = await import('@/modules/agents/agent-policy.service.js');
		const stored = await Container.get(AgentPolicyService).findStoredNodes(agentId);
		return stored.length > 0 ? stored : [[]];
	}

	/** A soft-excluded node passes when one baseline has the same node, unchanged. */
	private violationsFor(nodes: Nodes, baselines: Nodes[]): PolicyViolation[] {
		const baselinesById = baselines.map((baseline) => new Map(baseline.map((n) => [n.id, n])));

		return nodes.flatMap((node): PolicyViolation[] => {
			const entry = this.nodeSoftExclude.getEntry(node.type, node.typeVersion);
			if (!entry) return [];

			const description = this.descriptionFor(node, entry.mode);
			const unchanged = baselinesById.some((byId) => {
				const before = byId.get(node.id);
				return (
					before?.type === node.type &&
					before.typeVersion === node.typeVersion &&
					isEqual(frozenNodeFields(before, description), frozenNodeFields(node, description))
				);
			});
			return unchanged ? [] : [this.toViolation(node, entry.mode, entry.reason)];
		});
	}

	/** An excluded node has no description, so its parameters compare as stored. */
	private descriptionFor(node: INode, mode: SoftExcludeMode): INodeTypeDescription | undefined {
		if (mode === 'excluded') return undefined;
		try {
			return this.nodeTypes.getByNameAndVersion(node.type, node.typeVersion).description;
		} catch {
			return undefined;
		}
	}

	private toViolation(node: INode, mode: SoftExcludeMode, reason: SoftExcludeReason) {
		const link = reason.link ? ` See ${reason.link}.` : '';
		return {
			kind:
				mode === 'excluded'
					? POLICY_VIOLATION_KIND.nodeTypeUnavailable
					: POLICY_VIOLATION_KIND.nodeTypeDeprecated,
			checkId: this.id,
			message: `Cannot add or change the "${node.type}" node ("${node.name}"): ${reason.message}${link} Remove it from the workflow.`,
			subject: node.type,
			subjectType: POLICY_VIOLATION_SUBJECT_TYPE.nodeType,
			scope: 'instance',
			managedBy: POLICY_VIOLATION_MANAGED_BY.n8n,
		};
	}
}
