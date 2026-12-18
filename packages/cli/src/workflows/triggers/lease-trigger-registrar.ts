import { DurableLeaseService } from '@n8n/backend-module-durable-leases';
import {
	TransactionRunner,
	WorkflowRepository,
	WorkflowTriggerRegistrationRepository,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { randomUUID } from 'node:crypto';
import type { INode } from 'n8n-workflow';

import type { AsyncTriggerRegistrar } from './async-trigger-registrar';
import { LeasedTriggerPolicy } from './leased-trigger-policy';
import { WORKFLOW_TRIGGER_LEASE_KIND } from './workflow-trigger-lease-kind';

@Service()
export class LeaseTriggerRegistrar implements AsyncTriggerRegistrar {
	constructor(
		private readonly policy: LeasedTriggerPolicy,
		private readonly txRunner: TransactionRunner,
		private readonly workflowRepository: WorkflowRepository,
		private readonly registrationRepository: WorkflowTriggerRegistrationRepository,
		private readonly leaseService: DurableLeaseService,
	) {}

	handles(node: Pick<INode, 'type' | 'typeVersion'>): boolean {
		return this.policy.isLeased(node);
	}

	async register(workflowId: string, nodes: INode[]): Promise<void> {
		const rows = await this.txRunner.run({}, async (ctx) => {
			const published = await this.workflowRepository.lockPublishedNodeIds(workflowId, ctx);
			const nodeIds = [...new Set(nodes.map((node) => node.id))].filter(
				(nodeId) => published?.nodeIds.has(nodeId) === true,
			);
			if (!published || nodeIds.length === 0) return [];
			return await this.registrationRepository.upsertRegistrations(
				workflowId,
				published.versionId,
				nodeIds.map((nodeId) => ({ nodeId, registrationId: randomUUID() })),
				ctx,
			);
		});
		if (rows.length === 0) return;
		const keys = rows.map(({ workflowId, nodeId }) => ({ workflowId, nodeId }));
		await this.leaseService.changed(WORKFLOW_TRIGGER_LEASE_KIND, keys);
	}

	async deregister(workflowId: string, nodeIds: string[]): Promise<void> {
		if (nodeIds.length === 0) return;
		await this.txRunner.run(
			{},
			async (ctx) =>
				await this.registrationRepository.deleteRegistrations(workflowId, nodeIds, ctx),
		);
		// Every requested node, deleted now or by an earlier attempt whose announcement failed.
		const keys = [...new Set(nodeIds)].map((nodeId) => ({ workflowId, nodeId }));
		await this.leaseService.changed(WORKFLOW_TRIGGER_LEASE_KIND, keys);
	}

	async registeredNodeIds(workflowId: string): Promise<Set<string>> {
		return new Set(await this.registrationRepository.findNodeIds(workflowId));
	}
}
