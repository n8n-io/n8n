import { Logger } from '@n8n/backend-common';
import { WorkflowsConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import {
	WorkflowPublishedVersionRepository,
	WorkflowTriggerRegistrationRepository,
	type WorkflowTriggerRegistrationRow,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { InstanceSettings } from 'n8n-core';
import type { WorkflowId } from 'n8n-workflow';

import { WorkflowPublicationLifecycleLock } from '@/workflows/publication/workflow-publication-lifecycle-lock';

import { leaseRefusalReason } from './leased-trigger-policy';
import { WorkflowTriggerActivator } from './workflow-trigger-activator';

const PAGE_SIZE = 100;

/** Finds and removes the stored trigger registrations that the current config no longer leases. */
@Service()
export class UncoveredTriggerRegistrations {
	private readonly pendingWorkflowIds = new Set<WorkflowId>();

	constructor(
		private readonly logger: Logger,
		private readonly activator: WorkflowTriggerActivator,
		private readonly registrationRepository: WorkflowTriggerRegistrationRepository,
		private readonly publishedVersionRepository: WorkflowPublishedVersionRepository,
		private readonly lifecycleLock: WorkflowPublicationLifecycleLock,
		private readonly instanceSettings: InstanceSettings,
		private readonly workflowsConfig: WorkflowsConfig,
	) {
		this.logger = this.logger.scoped('workflow-activation');
	}

	async findWorkflowIds(): Promise<WorkflowId[]> {
		const workflowIds = new Set<WorkflowId>();
		let after: WorkflowTriggerRegistrationRow | undefined;
		do {
			const page = await this.registrationRepository.pageAfter(after, PAGE_SIZE);
			const uncovered = await this.findUncovered(page);
			for (const { workflowId } of uncovered) workflowIds.add(workflowId);
			after = page.length === PAGE_SIZE ? page.at(-1) : undefined;
		} while (after);

		return [...workflowIds];
	}

	/** Never throws: a workflow that is locked or fails stays pending for `removePending`. */
	async remove(workflowIds: readonly WorkflowId[]): Promise<void> {
		for (const workflowId of workflowIds) this.pendingWorkflowIds.add(workflowId);
		await this.removePending();
	}

	async removePending(): Promise<void> {
		const keptWorkflowIds: WorkflowId[] = [];
		let firstError: Error | undefined;
		for (const workflowId of [...this.pendingWorkflowIds]) {
			try {
				const removed = await this.tryRemove(workflowId);
				if (removed) this.pendingWorkflowIds.delete(workflowId);
				else keptWorkflowIds.push(workflowId);
			} catch (error) {
				keptWorkflowIds.push(workflowId);
				firstError ??= ensureError(error);
			}
		}

		if (firstError) {
			this.logger.warn('Could not finish the removal of uncovered trigger registrations', {
				workflowIds: keptWorkflowIds,
				error: firstError,
			});
		} else if (keptWorkflowIds.length > 0) {
			this.logger.debug(
				'Skipped the removal of uncovered trigger registrations: workflow publication lock is held',
				{ workflowIds: keptWorkflowIds },
			);
		}
	}

	private async tryRemove(workflowId: WorkflowId): Promise<boolean> {
		// A lock holder that never releases must not block the reconciliation pass.
		if (this.lifecycleLock.isLocked(workflowId)) return false;

		const leaseMs =
			this.workflowsConfig.publicationOutboxLeaseSeconds * Time.seconds.toMilliseconds;
		await this.lifecycleLock.runExclusive({
			workflowId,
			fn: async () => await this.removeUnderLock(workflowId),
			signal: AbortSignal.timeout(leaseMs),
		});
		return true;
	}

	private async removeUnderLock(workflowId: WorkflowId): Promise<void> {
		if (!this.instanceSettings.isLeader) return;

		const rows = await this.registrationRepository.findByWorkflowIds([workflowId]);
		const uncovered = await this.findUncovered(rows);
		if (uncovered.length === 0) return;

		const nodeIds = uncovered.map(({ nodeId }) => nodeId);
		const registrar = this.activator.getAsyncTriggerRegistrar();
		if (registrar) {
			await registrar.deregister(workflowId, nodeIds);
		} else {
			await this.registrationRepository.deleteRegistrations(workflowId, nodeIds, {});
		}
	}

	private async findUncovered(
		rows: readonly WorkflowTriggerRegistrationRow[],
	): Promise<readonly WorkflowTriggerRegistrationRow[]> {
		const registrar = this.activator.getAsyncTriggerRegistrar();
		if (!registrar) return rows;

		const workflowIds = [...new Set(rows.map(({ workflowId }) => workflowId))];
		const published =
			await this.publishedVersionRepository.findPublishedVersionContents(workflowIds);

		return rows.filter(({ workflowId, nodeId }) => {
			const node = published.get(workflowId)?.nodes.find(({ id }) => id === nodeId);
			return leaseRefusalReason(node, (candidate) => registrar.handles(candidate)) !== undefined;
		});
	}
}
