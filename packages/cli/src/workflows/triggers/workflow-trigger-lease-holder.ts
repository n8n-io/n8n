import { WorkflowPublishedDataService } from '@n8n/backend-services';
import { Logger } from '@n8n/backend-common';
import type { LeaseTransaction } from '@n8n/backend-module-durable-leases';
import { WorkflowTriggerRegistrationRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import type { Lease, LeaseHandler } from '@n8n/leases';
import { LeasedTriggerRegistry } from 'n8n-core';
import type { Workflow } from 'n8n-workflow';

import { LeasedTriggerStartRefusedError } from '@/errors/leased-trigger-start-refused.error';
import { NodeTypes } from '@/node-types';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import { WorkflowExecutionService } from '@/workflows/workflow-execution.service';
import { WorkflowStaticDataService } from '@/workflows/workflow-static-data.service';

import { LeasedTriggerPolicy } from './leased-trigger-policy';
import type { WORKFLOW_TRIGGER_LEASE_KIND } from './workflow-trigger-lease-kind';
import { NonWebhookTriggerRegistrar } from './non-webhook-trigger-registrar';
import {
	TriggerExecutionContextFactory,
	type TriggerRunWorkflow,
} from './trigger-execution-context.factory';
import { createTriggerWorkflow } from './trigger-workflow';

const DISARM_TURN_TIMEOUT_MS = 10_000;

const lateStartKey = (workflowId: string, nodeId: string) => `${workflowId}\u0000${nodeId}`;

/** Arms the trigger node of a claimed lease and disarms it when the lease ends or the trigger fails. */
@Service()
export class WorkflowTriggerLeaseHolder
	implements LeaseHandler<LeaseTransaction, typeof WORKFLOW_TRIGGER_LEASE_KIND>
{
	// A share must see every node of the workflow that is still arming, and no disarm may save between a share's load and its arm, so both run one at a time per workflow.
	private readonly workflowTurns = new Map<string, Promise<void>>();

	// A late disarm acts on the node id, so no new start of the node may run before it.
	private readonly lateStartDisarms = new Map<string, Promise<void>>();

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

	async hold(lease: Lease<LeaseTransaction, typeof WORKFLOW_TRIGGER_LEASE_KIND>): Promise<void> {
		const { dbWorkflow, workflow, workflowId, nodeId } = await this.loadLeasedTrigger(lease);
		// Aborted with what ends the hold first: a refused execution start or a trigger failure.
		const stop = new AbortController();

		const runWorkflow: TriggerRunWorkflow = async (...args) => {
			try {
				return await this.workflowExecutionService.runFencedWorkflow(lease, ...args);
			} catch (error) {
				if (error instanceof LeasedTriggerStartRefusedError) stop.abort(error);
				throw error;
			}
		};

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
				onTriggerFailure: ({ error }) => stop.abort(error),
				runWorkflow,
			},
		);

		if (lease.signal.aborted) return;

		const armed = await this.arm(lease.signal, workflow, nodeId, async () => {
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
		});
		if (!armed) return;

		try {
			// A stop while arming skips ready, so the lease never becomes ready.
			if (!stop.signal.aborted) {
				await lease.ready();
				await this.aborted(AbortSignal.any([lease.signal, stop.signal]));
			}
			const reason: unknown = stop.signal.reason;
			if (reason instanceof Error && !(reason instanceof LeasedTriggerStartRefusedError)) {
				throw reason;
			}
		} finally {
			await this.disarm(workflow, nodeId);
		}
	}

	/**
	 * Arms the node in the turn of its workflow. Returns `false` when `signal` aborts before the
	 * turn comes or before the trigger starts. A start that ends after the abort is disarmed then,
	 * and the node does not start again until that disarm is done.
	 */
	private async arm(
		signal: AbortSignal,
		workflow: Workflow,
		nodeId: string,
		addTriggers: () => Promise<void>,
	): Promise<boolean> {
		const workflowId = workflow.id;
		const lateStartDisarm = this.lateStartDisarms.get(lateStartKey(workflowId, nodeId));
		if (lateStartDisarm) {
			await Promise.race([lateStartDisarm, this.aborted(signal)]);
			if (signal.aborted) return false;
		}
		let armed = false;
		await this.inWorkflowTurn(workflowId, signal, async () => {
			workflow.overrideStaticData(
				await this.workflowStaticDataService.getStaticDataById(workflowId),
			);
			workflow.staticData.__dataChanged = false;
			await workflow.expression.acquireIsolate();
			const start = (async () => {
				try {
					this.registry.shareStaticData(workflow, new Set([nodeId]));
					await addTriggers();
				} finally {
					await workflow.expression.releaseIsolate();
				}
			})();
			// A trigger that never starts must not keep the lease or the turn of the workflow.
			const started = await Promise.race([
				start.then(() => true),
				this.aborted(signal).then(() => false),
			]);
			if (!started) {
				this.disarmLateStart(start, workflowId, nodeId);
				return;
			}
			await this.workflowStaticDataService.saveStaticData(workflow);
			armed = true;
		});
		return armed;
	}

	/** Disarms the node once a start abandoned on a lease abort ends. Saves no static data, since no run of the node was allowed. */
	private disarmLateStart(start: Promise<void>, workflowId: string, nodeId: string) {
		const extra = { workflowId, nodeId };
		const key = lateStartKey(workflowId, nodeId);
		this.logger.warn('Leased workflow trigger did not start before its lease ended', extra);
		const disarmed: Promise<void> = start
			.then(
				async () => await this.registry.removeTriggers(workflowId, new Set([nodeId])),
				() => {},
			)
			.catch((error: unknown) => {
				this.logger.error('Failed to disarm a leased workflow trigger that started late', {
					error,
					...extra,
				});
			})
			.finally(() => {
				if (this.lateStartDisarms.get(key) === disarmed) this.lateStartDisarms.delete(key);
			});
		this.lateStartDisarms.set(key, disarmed);
	}

	/** Disarms only this node, in the turn of its workflow or after the turn timeout, and saves the static data. */
	private async disarm(workflow: Workflow, nodeId: string): Promise<void> {
		const workflowId = workflow.id;
		const run = async () => {
			try {
				// Other nodes of the workflow can be held by other leases.
				await this.registry.removeTriggers(workflowId, new Set([nodeId]));
			} catch (error) {
				// Logged, not thrown, so it does not replace the error that ended the hold.
				this.logger.error('Failed to disarm a leased workflow trigger', {
					error,
					workflowId,
					nodeId,
				});
			}
			await this.workflowStaticDataService.saveStaticData(workflow);
		};
		// A hanging arm of another node must not keep this node armed, so the disarm stops waiting for its turn.
		const turnTimeout = new AbortController();
		const timer = setTimeout(() => turnTimeout.abort(), DISARM_TURN_TIMEOUT_MS);
		try {
			const disarmedInTurn = await this.inWorkflowTurn(workflowId, turnTimeout.signal, run);
			if (!disarmedInTurn) await run();
		} finally {
			clearTimeout(timer);
		}
	}

	/** Loads the published workflow of the lease and checks that its node is still a leased trigger. */
	private async loadLeasedTrigger(
		lease: Lease<LeaseTransaction, typeof WORKFLOW_TRIGGER_LEASE_KIND>,
	) {
		const [row] = await this.repository.findByPositions([lease.key]);
		if (!row) {
			throw new UnexpectedError('Workflow trigger registration no longer exists', {
				extra: { ...lease.key },
			});
		}
		if (row.registrationId !== lease.data.registrationId) {
			throw new UnexpectedError('Workflow trigger registration was replaced', {
				extra: { ...lease.key },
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

		return { dbWorkflow, workflow, workflowId, nodeId };
	}

	/** Returns `false` when `signal` aborts before the turn of the workflow comes, without running `run`. */
	private async inWorkflowTurn(
		workflowId: string,
		signal: AbortSignal,
		run: () => Promise<void>,
	): Promise<boolean> {
		const previous = this.workflowTurns.get(workflowId);
		let runStarted = false;
		const turn = (async () => {
			await previous;
			if (signal.aborted) return;
			runStarted = true;
			await run();
		})();
		const settled: Promise<void> = turn.then(
			() => {},
			() => {},
		);
		this.workflowTurns.set(workflowId, settled);
		// The entry stays until the turn ends, also after an abort, so a later hold still waits for `previous`.
		void settled.then(() => {
			if (this.workflowTurns.get(workflowId) === settled) this.workflowTurns.delete(workflowId);
		});
		await Promise.race([turn, this.aborted(signal)]);
		// A run that already started must finish, so that the disarm comes after it.
		if (runStarted) await turn;
		return runStarted;
	}

	private async aborted(signal: AbortSignal): Promise<void> {
		if (signal.aborted) return;
		await new Promise<void>((resolve) => {
			signal.addEventListener('abort', () => resolve(), { once: true });
		});
	}
}
