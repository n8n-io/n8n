import { DurableLeaseService } from '@n8n/backend-module-durable-leases';
import { Logger } from '@n8n/backend-common';
import {
	TransactionRunner,
	WorkflowRepository,
	WorkflowTriggerRegistrationRepository,
} from '@n8n/db';
import type { WorkflowTriggerRegistrationRow } from '@n8n/db';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { randomUUID } from 'node:crypto';
import type { INode } from 'n8n-workflow';

import type { AsyncTriggerRegistrar } from './async-trigger-registrar';
import { LeasedTriggerPolicy } from './leased-trigger-policy';
import { WORKFLOW_TRIGGER_LEASE_KIND } from './workflow-trigger-lease-kind';

@Service()
export class LeaseTriggerRegistrar implements AsyncTriggerRegistrar {
	constructor(
		private readonly logger: Logger,
		private readonly policy: LeasedTriggerPolicy,
		private readonly txRunner: TransactionRunner,
		private readonly workflowRepository: WorkflowRepository,
		private readonly registrationRepository: WorkflowTriggerRegistrationRepository,
		private readonly leaseService: DurableLeaseService,
	) {
		this.logger = this.logger.scoped('workflow-activation');
	}

	handles(node: Pick<INode, 'type' | 'typeVersion'>): boolean {
		return this.policy.isLeased(node);
	}

	async register(workflowId: string, nodes: INode[]): Promise<void> {
		const nodeIds = [...new Set(nodes.map((node) => node.id))];
		const rows = await this.txRunner.run({}, async (ctx) => {
			const versionId = (await this.workflowRepository.findActiveVersionIds([workflowId], ctx)).get(
				workflowId,
			);
			// An unpublished workflow gets no registration and no error.
			if (!versionId) return [];
			return await this.registrationRepository.upsertRegistrations(
				workflowId,
				versionId,
				nodeIds.map((nodeId) => ({ nodeId, registrationId: randomUUID() })),
				ctx,
			);
		});
		await this.notifyChanged(rows);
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
		try {
			await this.leaseService.changed(WORKFLOW_TRIGGER_LEASE_KIND, keys);
		} catch (error) {
			throw new UnexpectedError('Failed to announce removed workflow trigger leases', {
				cause: error,
			});
		}
	}

	async registeredNodeIds(workflowId: string): Promise<Set<string>> {
		return new Set(await this.registrationRepository.findNodeIds(workflowId));
	}

	private async notifyChanged(rows: WorkflowTriggerRegistrationRow[]): Promise<void> {
		if (rows.length === 0) return;
		const keys = rows.map(({ workflowId, nodeId }) => ({ workflowId, nodeId }));
		try {
			await this.leaseService.changed(WORKFLOW_TRIGGER_LEASE_KIND, keys);
		} catch (error) {
			// The rows are already committed, so a failed announcement is logged and not rethrown.
			this.logger.warn('Failed to announce a change of workflow trigger leases', {
				kind: WORKFLOW_TRIGGER_LEASE_KIND,
				keyCount: keys.length,
				error: ensureError(error),
			});
		}
	}
}
