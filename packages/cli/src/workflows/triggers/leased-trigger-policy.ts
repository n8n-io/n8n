import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { WorkflowsConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import type { INode } from 'n8n-workflow';

import { NodeTypes } from '@/node-types';

import { PSEUDO_TRIGGER_NODE_TYPES } from './workflow-trigger-activator';

const REFUSED_NODE_TYPES = new Set<string>([
	'n8n-nodes-base.n8nTrigger',
	'n8n-nodes-base.workflowTrigger',
	'n8n-nodes-base.scheduleTrigger',
	'n8n-nodes-base.cron',
]);

@Service()
export class LeasedTriggerPolicy {
	private moduleActive?: boolean;

	constructor(
		private readonly logger: Logger,
		private readonly workflowsConfig: WorkflowsConfig,
		private readonly moduleRegistry: ModuleRegistry,
		private readonly nodeTypes: NodeTypes,
	) {
		this.logger = this.logger.scoped('workflow-activation');
	}

	isLeased(node: INode): boolean {
		const list = this.workflowsConfig.leasedTriggerNodeTypes;
		if (list.length === 0) return false;
		if (!this.isModuleActive()) return false;
		if (REFUSED_NODE_TYPES.has(node.type) || PSEUDO_TRIGGER_NODE_TYPES.has(node.type)) return false;

		const entry = list.find((candidate) => candidate.nodeType === node.type);
		if (!entry || node.typeVersion < entry.minVersion) return false;

		try {
			const { trigger, poll, webhook } = this.nodeTypes.getByNameAndVersion(
				node.type,
				node.typeVersion,
			);
			return !!trigger && !poll && !webhook;
		} catch {
			return false;
		}
	}

	partition(nodes: INode[]): { leased: INode[]; leaderOwned: INode[] } {
		const leased: INode[] = [];
		const leaderOwned: INode[] = [];
		for (const node of nodes) (this.isLeased(node) ? leased : leaderOwned).push(node);
		return { leased, leaderOwned };
	}

	private isModuleActive(): boolean {
		if (this.moduleActive === undefined) {
			this.moduleActive = this.moduleRegistry.isActive('durable-leases');
			if (!this.moduleActive) {
				this.logger.warn(
					'N8N_WORKFLOW_LEASED_TRIGGER_NODE_TYPES is set but the durable-leases module is inactive. The leader keeps all triggers.',
				);
			}
		}
		return this.moduleActive;
	}
}
