import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { WorkflowsConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { CRON_NODE_TYPE, SCHEDULE_TRIGGER_NODE_TYPE } from 'n8n-workflow';
import type { INode, IWorkflowSettings } from 'n8n-workflow';

import { NodeTypes } from '@/node-types';

import { PSEUDO_TRIGGER_NODE_TYPES } from './workflow-trigger-activator';

const REFUSED_NODE_TYPES = new Set<string>([
	'n8n-nodes-base.n8nTrigger',
	'n8n-nodes-base.workflowTrigger',
	SCHEDULE_TRIGGER_NODE_TYPE,
	CRON_NODE_TYPE,
]);

export function isEngineV2Workflow(settings: IWorkflowSettings | undefined): boolean {
	return settings?.engineType === 'v2';
}

@Service()
export class LeasedTriggerPolicy {
	private warnedModuleInactive = false;

	constructor(
		private readonly logger: Logger,
		private readonly workflowsConfig: WorkflowsConfig,
		private readonly moduleRegistry: ModuleRegistry,
		private readonly nodeTypes: NodeTypes,
	) {
		this.logger = this.logger.scoped('workflow-activation');
	}

	/** Whether a lease arms this trigger node instead of the leader. */
	isLeased(node: INode, workflowSettings: IWorkflowSettings | undefined): boolean {
		if (isEngineV2Workflow(workflowSettings)) return false;
		const list = this.workflowsConfig.leasedTriggerNodeTypes;
		if (list.length === 0) return false;
		if (!this.isModuleActive()) return false;
		if (REFUSED_NODE_TYPES.has(node.type) || PSEUDO_TRIGGER_NODE_TYPES.has(node.type)) return false;

		const entry = list.find((candidate) => candidate.nodeType === node.type);
		// A node without a type version fails this check.
		if (!entry || !(node.typeVersion >= entry.minVersion)) return false;

		// Poll and webhook nodes are armed by their own paths.
		try {
			const { trigger, poll, webhook } = this.nodeTypes.getByNameAndVersion(
				node.type,
				node.typeVersion,
			);
			return !!trigger && !poll && !webhook;
		} catch {
			// An unknown node type or version stays with the leader.
			return false;
		}
	}

	partition(
		nodes: INode[],
		workflowSettings: IWorkflowSettings | undefined,
	): { leased: INode[]; leaderOwned: INode[] } {
		const leased: INode[] = [];
		const leaderOwned: INode[] = [];
		for (const node of nodes)
			(this.isLeased(node, workflowSettings) ? leased : leaderOwned).push(node);
		return { leased, leaderOwned };
	}

	private isModuleActive(): boolean {
		const active = this.moduleRegistry.isActive('durable-leases');
		if (!active && !this.warnedModuleInactive) {
			this.warnedModuleInactive = true;
			this.logger.warn(
				'N8N_WORKFLOW_LEASED_TRIGGER_NODE_TYPES is set but the durable-leases module is inactive. The leader keeps all triggers.',
			);
		}
		return active;
	}
}
