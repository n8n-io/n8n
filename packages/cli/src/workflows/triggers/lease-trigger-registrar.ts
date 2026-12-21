import { Logger } from '@n8n/backend-common';
import { DurableLeaseService } from '@n8n/backend-module-durable-leases';
import {
	TransactionRunner,
	WorkflowRepository,
	WorkflowTriggerRegistrationRepository,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { UnknownLeaseKindError } from '@n8n/leases';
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
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('workflow-activation');
	}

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
		await this.announceChange(
			workflowId,
			rows.map(({ nodeId }) => nodeId),
		);
	}

	async deregister(workflowId: string, nodeIds: string[]): Promise<void> {
		if (nodeIds.length === 0) return;
		await this.txRunner.run(
			{},
			async (ctx) =>
				await this.registrationRepository.deleteRegistrations(workflowId, nodeIds, ctx),
		);
		// Every requested node, deleted now or by an earlier attempt whose announcement failed.
		await this.announceChange(workflowId, [...new Set(nodeIds)]);
	}

	async registeredNodeIds(workflowId: string): Promise<Set<string>> {
		return new Set(await this.registrationRepository.findNodeIds(workflowId));
	}

	private async announceChange(workflowId: string, nodeIds: string[]): Promise<void> {
		const keys = nodeIds.map((nodeId) => ({ workflowId, nodeId }));
		try {
			await this.leaseService.changed(WORKFLOW_TRIGGER_LEASE_KIND, keys);
		} catch (error) {
			if (!(error instanceof UnknownLeaseKindError)) throw error;
			// The rows are committed, and the first sync after the kind registers reads them.
			this.logger.warn('Workflow trigger lease kind is not registered', { workflowId, nodeIds });
		}
	}
}
