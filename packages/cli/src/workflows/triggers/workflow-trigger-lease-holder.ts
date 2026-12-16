import { WorkflowPublishedDataService } from '@n8n/backend-services';
import { Logger } from '@n8n/backend-common';
import type { LeaseTransaction } from '@n8n/backend-module-durable-leases';
import { WorkflowTriggerRegistrationRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import type { Lease, LeaseHandler } from '@n8n/leases';
import { LeasedTriggerRegistry } from 'n8n-core';

import { LeasedTriggerStartRefusedError } from '@/errors/leased-trigger-start-refused.error';
import { NodeTypes } from '@/node-types';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import { WorkflowExecutionService } from '@/workflows/workflow-execution.service';
import { WorkflowStaticDataService } from '@/workflows/workflow-static-data.service';

import { LeasedTriggerPolicy } from './leased-trigger-policy';
import { parseWorkflowTriggerLeaseKey } from './workflow-trigger-lease-kind';
import { NonWebhookTriggerRegistrar } from './non-webhook-trigger-registrar';
import {
	TriggerExecutionContextFactory,
	type TriggerRunWorkflow,
} from './trigger-execution-context.factory';
import { createTriggerWorkflow } from './trigger-workflow';

/** Arms the trigger node of a claimed lease and disarms it when the lease ends or the trigger fails. */
@Service()
export class WorkflowTriggerLeaseHolder implements LeaseHandler<LeaseTransaction> {
	// A share must see every node of the workflow that is still arming, so arming runs one node at a time per workflow.
	private readonly armingTurns = new Map<string, Promise<void>>();

	constructor(
		private readonly logger: Logger,
		private readonly repository: WorkflowTriggerRegistrationRepository,
		private readonly publishedDataService: WorkflowPublishedDataService,
		private readonly policy: LeasedTriggerPolicy,
		private readonly registry: LeasedTriggerRegistry,
		private readonly registrar: NonWebhookTriggerRegistrar,
		private readonly contextFactory: TriggerExecutionContextFactory,
		private readonly workflowExecutionService: WorkflowExecutionService,
		private readonly nodeTypes: NodeTypes,
		private readonly workflowStaticDataService: WorkflowStaticDataService,
	) {
		this.logger = this.logger.scoped('workflow-activation');
	}

	async hold(lease: Lease<LeaseTransaction>): Promise<void> {
		const position = parseWorkflowTriggerLeaseKey(lease.key);
		if (!position) {
			throw new UnexpectedError('Workflow trigger lease key is malformed', {
				extra: { key: lease.key },
			});
		}

		const [row] = await this.repository.findByPositions([position]);
		if (!row) {
			throw new UnexpectedError('Workflow trigger registration no longer exists', {
				extra: { ...position },
			});
		}
		if (row.registrationId !== lease.data.registrationId) {
			throw new UnexpectedError('Workflow trigger registration was replaced', {
				extra: { ...position },
			});
		}
		// The row's versionId is not read: a republish that leaves the node unchanged keeps it stale.
		const { workflowId, nodeId } = row;
		const extra = { workflowId, nodeId };

		const published = await this.publishedDataService.getPublishedWorkflowData(workflowId);
		if (!published) {
			throw new UnexpectedError('Workflow has no published version', { extra });
		}
		const { workflow: dbWorkflow, publishedVersion } = published;
		const workflow = createTriggerWorkflow(dbWorkflow, publishedVersion, this.nodeTypes);

		const node = dbWorkflow.nodes.find((candidate) => candidate.id === nodeId);
		if (!node) {
			throw new UnexpectedError('Published version has no such trigger node', { extra });
		}
		if (node.disabled) {
			throw new UnexpectedError('Trigger node is disabled in the published version', { extra });
		}
		if (!this.policy.isLeased(node)) {
			throw new UnexpectedError('Trigger node is no longer a leased trigger', { extra });
		}

		let startRefused = false;
		let refuseStart: () => void = () => {};
		const refused = new Promise<void>((resolve) => {
			refuseStart = () => {
				startRefused = true;
				resolve();
			};
		});

		const runWorkflow: TriggerRunWorkflow = async (...args) => {
			try {
				return await this.workflowExecutionService.runFencedWorkflow(lease, ...args);
			} catch (error) {
				if (error instanceof LeasedTriggerStartRefusedError) refuseStart();
				throw error;
			}
		};

		let firstFailure: Error | undefined;
		let failRuntime: (error: Error) => void = () => {};
		const failed = new Promise<never>((_, reject) => {
			failRuntime = (error) => {
				firstFailure ??= error;
				reject(error);
			};
		});
		// A failure reported while arming rejects before the race below listens.
		failed.catch(() => {});

		const additionalData = await WorkflowExecuteAdditionalData.getBase({
			workflowId,
			workflowSettings: dbWorkflow.settings,
		});
		const { getTriggerFunctions, getPollFunctions } = this.registrar.createRegistrationContext(
			dbWorkflow,
			{
				activationMode: 'activate',
				executionMode: 'trigger',
				additionalData,
				resolveWorkflowData: async () =>
					await this.contextFactory.loadPublishedWorkflowData(workflowId),
				onTriggerFailure: ({ error }) => failRuntime(error),
				runWorkflow,
			},
		);

		if (lease.signal.aborted) return;

		await this.inArmingTurn(workflowId, async () => {
			await workflow.expression.acquireIsolate();
			try {
				this.registry.shareStaticData(workflow, new Set([nodeId]));
				await this.registry.addTriggers(
					workflowId,
					workflow,
					[nodeId],
					additionalData,
					'trigger',
					'activate',
					getTriggerFunctions,
					getPollFunctions,
				);
			} finally {
				await workflow.expression.releaseIsolate();
			}
		});
		await this.workflowStaticDataService.saveStaticData(workflow);

		try {
			// A failure reported while arming throws here, so the lease never becomes ready.
			if (firstFailure) throw firstFailure;
			if (!startRefused) {
				await lease.ready();
				await Promise.race([this.aborted(lease.signal), refused, failed]);
			}
		} finally {
			try {
				// Only this node: other nodes of the workflow can be held by other leases.
				await this.registry.removeTriggers(workflowId, new Set([nodeId]));
			} catch (error) {
				// Logged, not thrown, so it does not replace the error from the try block.
				this.logger.error('Failed to disarm a leased workflow trigger', { error, ...extra });
			}
			await this.workflowStaticDataService.saveStaticData(workflow);
		}
	}

	private async inArmingTurn(workflowId: string, arm: () => Promise<void>): Promise<void> {
		const previous = this.armingTurns.get(workflowId);
		const turn = (async () => {
			await previous;
			await arm();
		})();
		const settled = turn.then(
			() => {},
			() => {},
		);
		this.armingTurns.set(workflowId, settled);
		try {
			await turn;
		} finally {
			if (this.armingTurns.get(workflowId) === settled) this.armingTurns.delete(workflowId);
		}
	}

	private async aborted(signal: AbortSignal): Promise<void> {
		if (signal.aborted) return;
		await new Promise<void>((resolve) => {
			signal.addEventListener('abort', () => resolve(), { once: true });
		});
	}
}
