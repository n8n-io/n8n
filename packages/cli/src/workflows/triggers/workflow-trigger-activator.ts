import { EventService } from '@n8n/backend-services';
import assert from 'node:assert/strict';

import { Logger } from '@n8n/backend-common';
import { WorkflowsConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import type {
	IWorkflowDb,
	WebhookEntity,
	WorkflowEntity,
	WorkflowPublicationTriggerKind,
} from '@n8n/db';
import { WorkflowRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { ErrorReporter, SpanStatus, Tracing } from 'n8n-core';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { withTimeout } from '@n8n/utils/promise/with-timeout';
import { createResultError, createResultOk, type Result } from '@n8n/utils/result';
import { sleep } from '@n8n/utils/sleep';
import type {
	INode,
	IWebhookData,
	IWorkflowBase,
	IWorkflowExecuteAdditionalData,
	WorkflowActivateMode,
	WorkflowExecuteMode,
	WorkflowId,
} from 'n8n-workflow';
import {
	ERROR_TRIGGER_NODE_TYPE,
	EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
	MANUAL_TRIGGER_NODE_TYPE,
	WEBHOOK_NODE_TYPE,
	Workflow,
	WorkflowActivationError,
} from 'n8n-workflow';
import { OperationalError, UserError } from '@n8n/errors';

import { ActivationErrorsService } from '@/activation-errors.service';
import {
	TRIGGER_ACTIVATION_MAX_ATTEMPTS,
	TRIGGER_TEARDOWN_MAX_ATTEMPTS,
	TRIGGER_TEARDOWN_RETRY_INITIAL_DELAY_MS,
} from '@/constants';
import type {
	PublicationOperationResult,
	PublicationTriggerOperation,
} from '@/events/maps/workflow-publication-metrics.event-map';
import { NodeTypes } from '@/node-types';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import { WorkflowPublicationLifecycleLock } from '@/workflows/publication/workflow-publication-lifecycle-lock';
import type { AsyncTriggerRegistrar } from '@/workflows/triggers/async-trigger-registrar';
import type { WorkflowTriggerVersion } from '@/workflows/triggers/enabled-trigger-nodes';
import { getEnabledTriggerNodes } from '@/workflows/triggers/enabled-trigger-nodes';
import { NonWebhookTriggerRegistrar } from '@/workflows/triggers/non-webhook-trigger-registrar';
import { retryTriggerActivation } from '@/workflows/triggers/trigger-activation-retry';
import { TriggerCountService } from '@/workflows/triggers/trigger-count.service';
import { TriggerExecutionContextFactory } from '@/workflows/triggers/trigger-execution-context.factory';
import { createTriggerWorkflow } from '@/workflows/triggers/trigger-workflow';
import { WebhookTriggerRegistrar } from '@/workflows/triggers/webhook-trigger-registrar';
import { WorkflowStaticDataService } from '@/workflows/workflow-static-data.service';

export type { WorkflowTriggerVersion };

/**
 * How callers request that trigger (de)activation be abortable. Node
 * registration and teardown code cannot be cancelled, only abandoned, and an
 * abandoned operation may still mutate this workflow's registrations when it
 * eventually settles. `onDetached` hands every such orphan back to the caller,
 * which must not release the workflow's lifecycle lock until they settle.
 */
export interface TriggerOperationAbort {
	signal: AbortSignal;
	onDetached: (work: Promise<unknown>) => void;
}

/** A trigger on the retry schedule gets one try, because the schedule already spaces its attempts. */
function maxActivationAttempts(
	nodeId: INode['id'],
	retriedNodeIds: ReadonlySet<INode['id']>,
): number {
	return retriedNodeIds.has(nodeId) ? 1 : TRIGGER_ACTIVATION_MAX_ATTEMPTS;
}

/** Resolves with `promise`, or rejects with the abort reason once the signal fires. */
async function raceSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	let onAbort!: () => void;
	const aborted = new Promise<never>((_resolve, reject) => {
		onAbort = () => reject(ensureError(signal.reason));
		if (signal.aborted) onAbort();
		else signal.addEventListener('abort', onAbort, { once: true });
	});
	try {
		// `aborted` goes first, so a signal that already fired wins over a settled promise.
		return await Promise.race([aborted, promise]);
	} finally {
		signal.removeEventListener('abort', onAbort);
	}
}

/**
 * Resolves with `promise`, or rejects with the abort reason once the signal
 * fires — reporting the abandoned promise through `onDetached`.
 */
async function raceAbort<T>(promise: Promise<T>, abort: TriggerOperationAbort): Promise<T> {
	try {
		return await raceSignal(promise, abort.signal);
	} catch (error) {
		// Reporting a promise that lost to its own rejection is harmless.
		if (abort.signal.aborted) abort.onDetached(promise);
		throw error;
	}
}

/** How long runtime recovery waits under the workflow lock for the activation error to be recorded. */
const ACTIVATION_ERROR_LOCK_HOLD_MS = 5 * Time.seconds.toMilliseconds;

// Their trigger() is a no-op — fired by the execution engine, never the
// registry — so reconciling them against the registry would re-enqueue forever.
export const PSEUDO_TRIGGER_NODE_TYPES = new Set<string>([
	MANUAL_TRIGGER_NODE_TYPE,
	EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
	ERROR_TRIGGER_NODE_TYPE,
]);

/** A single trigger node that failed to (de)register during activation. */
export type TriggerActivationFailure = {
	nodeId: INode['id'];
	nodeName: string;
	error: Error;
};

/**
 * A webhook node whose external deregistration kept failing during teardown.
 * Local routing has already stopped (the node's `webhook_entity` rows are
 * deleted before any external call), so this only means an orphaned
 * third-party subscription may remain — the caller surfaces it instead of
 * failing the operation.
 */
export type TriggerTeardownFailure = {
	nodeName: string;
	error: Error;
};

/** The result of deactivating a set of trigger nodes. */
export type TriggerDeactivationOutcome = {
	externalTeardownFailures: TriggerTeardownFailure[];
};

/**
 * The per-node result of activating a set of trigger nodes. Activation is
 * resilient: a failing node is recorded in `failures` and the remaining nodes
 * are still attempted, so surviving triggers keep running. The applier turns
 * this into a `completed`, `partial`, or `failed` publication result.
 */
export type TriggerActivationOutcome = {
	/** Trigger node IDs that were successfully (re)registered. */
	activated: Array<INode['id']>;
	/** Trigger nodes that failed to register. */
	failures: TriggerActivationFailure[];
};

/**
 * Publication-facing facade for trigger activation, deactivation, and counts.
 */
@Service()
export class WorkflowTriggerActivator {
	private asyncTriggerRegistrar: AsyncTriggerRegistrar | undefined;

	constructor(
		private readonly logger: Logger,
		private readonly errorReporter: ErrorReporter,
		private readonly nodeTypes: NodeTypes,
		private readonly workflowRepository: WorkflowRepository,
		private readonly workflowStaticDataService: WorkflowStaticDataService,
		private readonly workflowsConfig: WorkflowsConfig,
		private readonly triggerExecutionContextFactory: TriggerExecutionContextFactory,
		private readonly webhookTriggerRegistrar: WebhookTriggerRegistrar,
		private readonly nonWebhookTriggerRegistrar: NonWebhookTriggerRegistrar,
		private readonly triggerCountService: TriggerCountService,
		private readonly activationErrorsService: ActivationErrorsService,
		private readonly tracing: Tracing,
		private readonly eventService: EventService,
		private readonly lifecycleLock: WorkflowPublicationLifecycleLock,
	) {
		assert(
			this.workflowsConfig.useWorkflowPublicationService,
			'WorkflowTriggerActivator requires workflow publication service to be enabled',
		);
		this.logger = this.logger.scoped(['workflow-activation']);
	}

	/** Sets the registrar for the trigger types it handles. With none set, every trigger registers on the leader. */
	setAsyncTriggerRegistrar(registrar: AsyncTriggerRegistrar): void {
		this.asyncTriggerRegistrar = registrar;
	}

	getAsyncTriggerRegistrar(): AsyncTriggerRegistrar | undefined {
		return this.asyncTriggerRegistrar;
	}

	private isHandledByAsyncRegistrar(node: INode): boolean {
		return this.asyncTriggerRegistrar?.handles(node) ?? false;
	}

	/** Only replace routes that need no remote subscription or in-memory registration. */
	isLocalWebhook(node: INode) {
		if (node.type !== WEBHOOK_NODE_TYPE || this.isHandledByAsyncRegistrar(node)) return false;
		const type = this.nodeTypes.getByNameAndVersion(node.type, node.typeVersion);
		return !type.webhookMethods && !type.trigger && !type.poll;
	}

	async replaceLocalWebhooks(
		dbWorkflow: WorkflowEntity,
		version: WorkflowTriggerVersion,
		{ remove: removedNodes, add: addedNodes }: { remove: INode[]; add: INode[] },
		retriedNodeIds: ReadonlySet<INode['id']>,
		signal: AbortSignal,
		publish: (changes: {
			remove: string[];
			insert: WebhookEntity[][];
			refresh?: WebhookEntity[];
			triggerCount: number;
		}) => Promise<Map<string, Error> | null>,
	) {
		const startedAt = Date.now();
		const workflow = createTriggerWorkflow(dbWorkflow, version, this.nodeTypes);
		const additionalData = await WorkflowExecuteAdditionalData.getBase({
			workflowId: workflow.id,
			workflowSettings: dbWorkflow.settings,
		});
		const remove = removedNodes.map((node) => node.name);
		// Resolve expressions before the transaction. No node code runs while we hold locks.
		const ownsIsolate = await workflow.expression.acquireIsolate();
		let routes;
		let triggerCount: number;
		try {
			routes = await this.webhookTriggerRegistrar.prepareReplacement(
				workflow,
				additionalData,
				remove,
				addedNodes,
			);
			triggerCount = this.triggerCountService.count(workflow, additionalData);
		} finally {
			if (ownsIsolate) await workflow.expression.releaseIsolate();
		}

		const attempts = Math.min(
			...addedNodes.map((node) => maxActivationAttempts(node.id, retriedNodeIds)),
		);
		await routes.invalidate();
		try {
			// Retry the whole transaction. Each failure leaves all previous routes in place.
			const conflicts = await retryTriggerActivation(
				async () =>
					await publish({ remove, insert: routes.insert, refresh: routes.refresh, triggerCount }),
				attempts,
				signal,
			);
			if (!conflicts) return null;
			const failures: TriggerActivationFailure[] = [];
			for (const node of addedNodes) {
				const error = conflicts.get(node.name);
				if (error) failures.push({ nodeId: node.id, nodeName: node.name, error });
			}
			this.emitTriggerOperation('deactivate', 'success', startedAt);
			this.emitTriggerNodeOperations('deactivate', removedNodes.length, 0);
			this.emitTriggerOperation('activate', failures.length ? 'failure' : 'success', startedAt);
			this.emitTriggerNodeOperations(
				'activate',
				addedNodes.length - failures.length,
				failures.length,
			);
			return failures;
		} catch (error) {
			this.emitTriggerOperation('activate', 'failure', startedAt);
			this.emitTriggerNodeOperations('activate', 0, addedNodes.length);
			throw error;
		} finally {
			// A reader can fill the cache with an old route before the commit.
			await routes.invalidate();
		}
	}

	private splitAsyncTriggerNodes(nodes: INode[], nodeIds: Set<INode['id']>) {
		const asyncNodes = nodes.filter(
			(node) => nodeIds.has(node.id) && this.isHandledByAsyncRegistrar(node),
		);
		const leaderNodeIds = new Set(nodeIds);
		for (const node of asyncNodes) leaderNodeIds.delete(node.id);
		return { asyncNodes, leaderNodeIds };
	}

	/**
	 * The enabled trigger-like nodes of a workflow version, used to compute the
	 * trigger-level diff during publication. See `getEnabledTriggerNodes`, shared
	 * with the publish-time node id check.
	 */
	getEnabledTriggerNodes(version: WorkflowTriggerVersion | null): INode[] {
		return getEnabledTriggerNodes(version, this.nodeTypes);
	}

	/**
	 * Maps each node to where it lives once activated, decided by which functions
	 * its node type implements: nodes with a `poll` or `trigger` function register
	 * `in-memory`, nodes with only a `webhook` function are `persisted` rows in
	 * `webhook_entity`. The pseudo triggers (manual, executeWorkflow, error) are
	 * `persisted` despite their `trigger` function: it is a no-op fired by the
	 * execution engine, so the registry holds nothing worth reconciling for them.
	 * Nodes that the `AsyncTriggerRegistrar` handles are `persisted` too.
	 * Used by reconciliation to tell which triggers should be in the in-memory
	 * registry.
	 */
	getTriggerKinds(nodes: INode[]): Map<INode['id'], WorkflowPublicationTriggerKind> {
		const workflow = new Workflow({
			id: 'trigger-diff',
			name: 'trigger-diff',
			nodes,
			connections: {},
			active: false,
			nodeTypes: this.nodeTypes,
		});

		const inMemoryNodeIds = new Set(
			[...workflow.getPollNodes(), ...workflow.getTriggerNodes()]
				.filter(
					(node) =>
						!PSEUDO_TRIGGER_NODE_TYPES.has(node.type) && !this.isHandledByAsyncRegistrar(node),
				)
				.map((node) => node.id),
		);

		const kinds = new Map<INode['id'], WorkflowPublicationTriggerKind>();
		for (const node of nodes) {
			kinds.set(node.id, inMemoryNodeIds.has(node.id) ? 'in-memory' : 'persisted');
		}

		return kinds;
	}

	/**
	 * Returns the desired non-webhook trigger nodes (active, schedule and poll
	 * triggers) that are not currently registered in memory for the workflow.
	 * Webhook triggers are excluded because they live in the `webhook_entity`
	 * table rather than the in-memory registry. Nodes that the
	 * `AsyncTriggerRegistrar` handles are excluded too. `desiredNodes` are the enabled
	 * trigger-like nodes of the version being published.
	 *
	 * This is how publication reconciles a record ("be at version X") against
	 * actual local state: a re-enqueued version whose non-webhook triggers were
	 * never (or only partly) registered yields exactly the missing nodes to add.
	 */
	getUnregisteredNonWebhookTriggerNodeIds(
		workflowId: WorkflowId,
		desiredNodes: INode[],
	): Set<INode['id']> {
		const registered = this.nonWebhookTriggerRegistrar.getRegisteredTriggerNodeIds(workflowId);

		const unregistered = new Set<INode['id']>();
		for (const nodeId of this.getNonWebhookTriggerNodeIds(desiredNodes)) {
			if (!registered.has(nodeId)) unregistered.add(nodeId);
		}

		return unregistered;
	}

	/**
	 * Returns the desired webhook trigger nodes of the given version whose webhooks
	 * are not all registered in storage (the `webhook_entity` table). The webhook
	 * counterpart to {@link getUnregisteredNonWebhookTriggerNodeIds}: it lets
	 * publication reconcile a re-enqueued version whose webhooks were never (or only
	 * partly) registered, e.g. after a crash that advanced the published version.
	 * It leaves out nodes that the `AsyncTriggerRegistrar` handles.
	 */
	async getNodesWithUnregisteredWebhooks(
		dbWorkflow: WorkflowEntity,
		version: WorkflowTriggerVersion,
		enabledTriggers = this.getEnabledTriggerNodes(version),
	): Promise<Set<INode['id']>> {
		const desiredNodes = new Set(
			enabledTriggers
				.filter((node) => !this.isHandledByAsyncRegistrar(node))
				.map((node) => node.id),
		);
		if (desiredNodes.size === 0) return new Set();

		// Webhook expressions can use other nodes. Build the full workflow only if a webhook exists.
		const hasWebhooks = version.nodes.some((node) => {
			if (node.disabled === true) return false;
			const type = this.nodeTypes.getByNameAndVersion(node.type, node.typeVersion);
			return type?.description.webhooks !== undefined || !!type?.webhook;
		});
		if (!hasWebhooks) return new Set();

		const workflow = createTriggerWorkflow(dbWorkflow, version, this.nodeTypes);

		const additionalData = await WorkflowExecuteAdditionalData.getBase({
			workflowId: workflow.id,
			workflowSettings: dbWorkflow.settings,
		});

		return await this.webhookTriggerRegistrar.getNodesWithUnregisteredWebhooks(
			workflow,
			additionalData,
			desiredNodes,
		);
	}

	/** Returns the enabled handled nodes of the version that the registrar does not list in `registeredNodeIds`. */
	async getUnregisteredAsyncTriggerNodeIds(
		workflowId: WorkflowId,
		enabledTriggers: INode[],
		abort: TriggerOperationAbort,
	): Promise<Set<INode['id']>> {
		const registrar = this.asyncTriggerRegistrar;
		if (!registrar) return new Set();
		const asyncNodeIds = this.getEnabledAsyncTriggerNodeIds(enabledTriggers);
		if (asyncNodeIds.length === 0) return new Set();

		const registered = await raceSignal(registrar.registeredNodeIds(workflowId), abort.signal);
		return new Set(asyncNodeIds.filter((nodeId) => !registered.has(nodeId)));
	}

	/** Returns the handled nodes to register again: every enabled one when the registrar cannot list its registrations. */
	async getAsyncTriggerNodeIdsToRegister(
		workflowId: WorkflowId,
		enabledTriggers: INode[],
		abort: TriggerOperationAbort,
	): Promise<Set<INode['id']>> {
		try {
			return await this.getUnregisteredAsyncTriggerNodeIds(workflowId, enabledTriggers, abort);
		} catch (error) {
			if (abort.signal.aborted) throw error;
			this.logger.warn(
				'Could not read registered async triggers, so every handled trigger registers again',
				{ workflowId, error: ensureError(error).message },
			);
			return new Set(this.getEnabledAsyncTriggerNodeIds(enabledTriggers));
		}
	}

	private getEnabledAsyncTriggerNodeIds(enabledTriggers: INode[]): INode['id'][] {
		return enabledTriggers
			.filter((node) => this.isHandledByAsyncRegistrar(node))
			.map((node) => node.id);
	}

	/**
	 * Filters the given nodes to the non-webhook trigger nodes (active, schedule
	 * and poll triggers), matching the registration logic in
	 * `NonWebhookTriggerRegistrar`, leaving out nodes that the
	 * `AsyncTriggerRegistrar` handles.
	 */
	private getNonWebhookTriggerNodeIds(nodes: INode[]): string[] {
		const workflow = new Workflow({
			id: 'trigger-diff',
			name: 'trigger-diff',
			nodes,
			connections: {},
			active: false,
			nodeTypes: this.nodeTypes,
		});

		return [...workflow.getTriggerNodes(), ...workflow.getPollNodes()]
			.filter((node) => !this.isHandledByAsyncRegistrar(node))
			.map((node) => node.id);
	}

	/**
	 * Registers only the given trigger nodes (webhook, non-webhook and async) of the
	 * given workflow version, leaving any other already-active triggers
	 * untouched. The "add" side of a publication trigger diff; runs on the leader
	 * after the published version has been advanced.
	 *
	 * Activation is per-node resilient: a node that fails to register is recorded
	 * in the returned outcome's `failures` and the remaining nodes are still
	 * attempted, so a single broken trigger does not prevent the others from
	 * running. Nodes that the `AsyncTriggerRegistrar` handles register in one call
	 * and fail together. The caller decides whether the result is a full or partial success.
	 * A node in `retriedNodeIds` gets a single in-process try.
	 */
	async activate(
		dbWorkflow: WorkflowEntity,
		version: WorkflowTriggerVersion,
		nodeIds: Set<INode['id']>,
		activationMode: WorkflowActivateMode,
		abort: TriggerOperationAbort,
		retriedNodeIds: ReadonlySet<INode['id']> = new Set(),
	): Promise<TriggerActivationOutcome> {
		const startedAt = Date.now();
		try {
			const outcome = await this.activateInternal(
				dbWorkflow,
				version,
				nodeIds,
				activationMode,
				abort,
				retriedNodeIds,
			);
			this.emitTriggerOperation(
				'activate',
				outcome.failures.length === 0 ? 'success' : 'failure',
				startedAt,
			);
			this.emitTriggerNodeOperations('activate', outcome.activated.length, outcome.failures.length);
			return outcome;
		} catch (error) {
			this.emitTriggerOperation('activate', 'failure', startedAt);
			throw error;
		}
	}

	private async activateInternal(
		dbWorkflow: WorkflowEntity,
		version: WorkflowTriggerVersion,
		nodeIds: Set<INode['id']>,
		activationMode: WorkflowActivateMode,
		abort: TriggerOperationAbort,
		retriedNodeIds: ReadonlySet<INode['id']>,
	): Promise<TriggerActivationOutcome> {
		return await this.tracing.startSpan(
			{
				name: 'Trigger activation',
				op: 'publication.trigger.activate',
				attributes: {
					...this.tracing.pickWorkflowAttributes(dbWorkflow),
					'n8n.publication.nodes_requested': nodeIds.size,
				},
			},
			async (span) => {
				const workflow = createTriggerWorkflow(dbWorkflow, version, this.nodeTypes);
				// Registered triggers share one static data object, kept by the trigger registry.
				// Swap it in before both phases: webhook setup also writes to it (for example a webhook ID).
				this.nonWebhookTriggerRegistrar.shareStaticData(workflow, nodeIds);

				const additionalData = await WorkflowExecuteAdditionalData.getBase({
					workflowId: workflow.id,
					workflowSettings: dbWorkflow.settings,
				});

				const outcome: TriggerActivationOutcome = { activated: [], failures: [] };
				const { asyncNodes, leaderNodeIds } = this.splitAsyncTriggerNodes(version.nodes, nodeIds);

				let triggerCount = 0;
				await workflow.expression.acquireIsolate();
				try {
					const resolveWorkflowData = this.createWorkflowDataResolver(dbWorkflow);

					// The phases share the single isolate acquired here and mutate
					// `outcome` via synchronous pushes, so overlapping them is safe.
					const phaseResults = await Promise.allSettled([
						this.registerWebhookTriggers(
							workflow,
							additionalData,
							leaderNodeIds,
							outcome,
							activationMode,
							abort,
							retriedNodeIds,
						),
						this.registerNonWebhookTriggers(
							dbWorkflow,
							workflow,
							additionalData,
							resolveWorkflowData,
							leaderNodeIds,
							outcome,
							activationMode,
							abort,
							retriedNodeIds,
						),
						this.registerAsyncTriggers(workflow.id, asyncNodes, outcome, abort),
					]);
					this.throwRejectedPhaseError(phaseResults);

					triggerCount = this.triggerCountService.count(workflow, additionalData);
				} finally {
					await workflow.expression.releaseIsolate();
				}

				await Promise.all([
					this.workflowRepository.updateWorkflowTriggerCount(workflow.id, triggerCount),
					this.workflowStaticDataService.saveStaticData(workflow),
				]);

				span.setAttributes({
					'n8n.publication.nodes_activated': outcome.activated.length,
					'n8n.publication.nodes_failed': outcome.failures.length,
					'n8n.publication.trigger_count': triggerCount,
				});
				span.setStatus({ code: SpanStatus.ok });

				return outcome;
			},
		);
	}

	/**
	 * Deregisters only the given trigger nodes (webhook, non-webhook and async) of the
	 * given workflow version, leaving the rest active. The caller passes the
	 * currently published version so the right webhooks are deregistered.
	 *
	 * The two teardown surfaces fail differently, because they differ in what
	 * a failure leaves live:
	 *
	 * - A non-webhook trigger whose close fails stays tracked and possibly live
	 *   in memory, so its failure rejects — the record must be retried until
	 *   the local state is truly down.
	 * - A webhook's external deregistration failure leaves only third-party
	 *   garbage: local routing already stopped when the node's rows were
	 *   deleted (before any external call). Such failures resolve into
	 *   `externalTeardownFailures` for the caller to surface — retrying the
	 *   operation forever would block the publication on a third party.
	 *
	 * An `AsyncTriggerRegistrar` teardown failure other than a `UserError` rejects
	 * deactivation for retry, like a non-webhook teardown failure.
	 */
	async deactivate(
		dbWorkflow: WorkflowEntity,
		version: WorkflowTriggerVersion,
		nodeIds: Set<INode['id']>,
		abort: TriggerOperationAbort,
	): Promise<TriggerDeactivationOutcome> {
		if (nodeIds.size === 0) return { externalTeardownFailures: [] };

		const startedAt = Date.now();
		try {
			const outcome = await this.deactivateInternal(dbWorkflow, version, nodeIds, abort);
			const failed = outcome.externalTeardownFailures.length;
			this.emitTriggerOperation('deactivate', 'success', startedAt);
			this.emitTriggerNodeOperations('deactivate', nodeIds.size - failed, failed);
			return outcome;
		} catch (error) {
			this.emitTriggerOperation('deactivate', 'failure', startedAt);
			this.emitTriggerNodeOperations('deactivate', 0, nodeIds.size);
			throw error;
		}
	}

	/**
	 * Tears down the local state of nodes whose type this instance cannot load.
	 * Both registrars key on workflow and node id or name, not on type, so the
	 * webhook rows, in-memory registrations and durable jobs go even though no
	 * `Workflow` can be built around these nodes. External webhook
	 * deregistration needs the node type and is left behind, as an abandoned
	 * teardown would be. Nodes that the `AsyncTriggerRegistrar` handles, matched
	 * by type and version alone, are also deregistered there. Both teardowns are
	 * needed: a listed poll type is armed on the leader, and counts as leased only
	 * once its type fails to load.
	 */
	async deregisterUnresolvableNodes(
		workflowId: WorkflowId,
		nodes: INode[],
		abort: TriggerOperationAbort,
	): Promise<void> {
		if (nodes.length === 0) return;

		await this.webhookTriggerRegistrar.clearWorkflowWebhooksForNodes(
			workflowId,
			nodes.map((node) => node.name),
		);
		const asyncNodeIds = new Set(
			nodes.filter((node) => this.isHandledByAsyncRegistrar(node)).map((node) => node.id),
		);
		// Settle every node before rethrowing: the caller releases the workflow
		// lock on a throw, and a sibling still tearing down must not outlive it.
		const results = await Promise.allSettled([
			...nodes.map(
				async (node) =>
					await raceAbort(
						this.nonWebhookTriggerRegistrar.deregister(workflowId, node.id, abort.onDetached),
						abort,
					),
			),
			this.deregisterAsyncTriggers(workflowId, [...asyncNodeIds], abort),
		]);
		this.throwRejectedPhaseError(results);
	}

	private async deactivateInternal(
		dbWorkflow: WorkflowEntity,
		version: WorkflowTriggerVersion,
		nodeIds: Set<INode['id']>,
		abort: TriggerOperationAbort,
	): Promise<TriggerDeactivationOutcome> {
		return await this.tracing.startSpan(
			{
				name: 'Trigger deactivation',
				op: 'publication.trigger.deactivate',
				attributes: {
					...this.tracing.pickWorkflowAttributes(dbWorkflow),
					'n8n.publication.nodes_requested': nodeIds.size,
				},
			},
			async (span) => {
				const workflow = createTriggerWorkflow(dbWorkflow, version, this.nodeTypes);

				const additionalData = await WorkflowExecuteAdditionalData.getBase({
					workflowId: workflow.id,
					workflowSettings: dbWorkflow.settings,
				});

				const { asyncNodes, leaderNodeIds } = this.splitAsyncTriggerNodes(version.nodes, nodeIds);

				// The non-webhook phase doesn't touch the expression isolate that the
				// webhook deregister acquires, so the two phases can overlap.
				const [webhookPhase, nonWebhookPhase, asyncPhase] = await Promise.allSettled([
					this.deregisterWebhookTriggers(workflow, additionalData, leaderNodeIds, abort),
					this.deregisterNonWebhookTriggers(dbWorkflow.id, workflow, leaderNodeIds, abort),
					this.deregisterAsyncTriggers(
						dbWorkflow.id,
						asyncNodes.map((node) => node.id),
						abort,
					),
				]);
				this.throwRejectedPhaseError([webhookPhase, nonWebhookPhase, asyncPhase]);

				span.setStatus({ code: SpanStatus.ok });

				return {
					externalTeardownFailures: webhookPhase.status === 'fulfilled' ? webhookPhase.value : [],
				};
			},
		);
	}

	/**
	 * Recomputes the persisted trigger count for a workflow version without
	 * registering any triggers. Used when publication only removes triggers.
	 */
	async updateTriggerCount(dbWorkflow: WorkflowEntity, version: WorkflowTriggerVersion) {
		await this.tracing.startSpan(
			{
				name: 'Trigger count update',
				op: 'publication.trigger.update_count',
				attributes: this.tracing.pickWorkflowAttributes(dbWorkflow),
			},
			async (span) => {
				const workflow = createTriggerWorkflow(dbWorkflow, version, this.nodeTypes);

				const additionalData = await WorkflowExecuteAdditionalData.getBase({
					workflowId: workflow.id,
					workflowSettings: dbWorkflow.settings,
				});

				let triggerCount = 0;
				await workflow.expression.acquireIsolate();
				try {
					triggerCount = this.triggerCountService.count(workflow, additionalData);
				} finally {
					await workflow.expression.releaseIsolate();
				}

				await this.workflowRepository.updateWorkflowTriggerCount(workflow.id, triggerCount);

				span.setAttribute('n8n.publication.trigger_count', triggerCount);
				span.setStatus({ code: SpanStatus.ok });
			},
		);
	}

	/**
	 * Registers an activation error for a node of the published version and runs the error workflow.
	 * The registrar reports only for its current registration of the node, in order with its recoveries.
	 */
	async reportAsyncTriggerFailure(workflowId: string, nodeId: string, error: Error): Promise<void> {
		const workflowData =
			await this.triggerExecutionContextFactory.findPublishedWorkflowData(workflowId);
		const node = workflowData?.nodes.find((candidate) => candidate.id === nodeId);

		if (workflowData && node) {
			const mode = 'trigger';
			const activationError = this.createRuntimeFailureError(node, error);
			this.errorReporter.warn(activationError, {
				extra: { workflowId, nodeId, nodeName: node.name, mode },
				shouldBeLogged: true,
			});
			this.triggerExecutionContextFactory.executeErrorWorkflow(activationError, workflowData, mode);
			try {
				await this.activationErrorsService.register(workflowId, error.message);
			} catch (e) {
				this.logger.error('Failed to record the activation error of an async trigger node', {
					workflowId,
					nodeId,
					error: ensureError(e),
				});
			}
		}
	}

	/**
	 * Clears the activation error of a published workflow.
	 * The registrar calls it only when none of its nodes of the workflow fail.
	 */
	async reportAsyncTriggerRecovered(workflowId: string): Promise<void> {
		const workflowData =
			await this.triggerExecutionContextFactory.findPublishedWorkflowData(workflowId);

		if (workflowData) await this.activationErrorsService.deregister(workflowId);
	}

	private emitTriggerOperation(
		operation: PublicationTriggerOperation,
		result: PublicationOperationResult,
		startedAt: number,
	) {
		this.eventService.emit('workflow-publication-trigger-operation', {
			operation,
			result,
			durationMs: Date.now() - startedAt,
		});
	}

	private emitTriggerNodeOperations(
		operation: 'activate' | 'deactivate',
		successCount: number,
		failureCount: number,
	) {
		if (successCount > 0) {
			this.eventService.emit('workflow-publication-trigger-node-operations', {
				operation,
				result: 'success',
				count: successCount,
			});
		}
		if (failureCount > 0) {
			this.eventService.emit('workflow-publication-trigger-node-operations', {
				operation,
				result: 'failure',
				count: failureCount,
			});
		}
	}

	/**
	 * Registers the webhook triggers of the given node set, fanning out across
	 * nodes. Each node's own webhooks are registered sequentially (retrying
	 * transient failures per webhook); a node that fails to register one of its
	 * webhooks is recorded as a failure with any already-registered webhooks left
	 * in place, and the other nodes are unaffected. Successful nodes are added to
	 * `outcome.activated`.
	 */
	private async registerWebhookTriggers(
		workflow: Workflow,
		additionalData: IWorkflowExecuteAdditionalData,
		nodeIds: Set<INode['id']>,
		outcome: TriggerActivationOutcome,
		activationMode: WorkflowActivateMode,
		abort: TriggerOperationAbort,
		retriedNodeIds: ReadonlySet<INode['id']>,
	) {
		const webhooksByNode = this.groupWebhookTriggersByNode(workflow, additionalData, nodeIds);

		const tasks = [...webhooksByNode].map(
			async ([nodeId, { nodeName, webhooks }]) =>
				await this.registerWebhookTriggersForNode(
					workflow,
					nodeId,
					nodeName,
					webhooks,
					activationMode,
					abort,
					maxActivationAttempts(nodeId, retriedNodeIds),
				),
		);

		for (const result of await Promise.all(tasks)) {
			if (result.ok) outcome.activated.push(result.result.nodeId);
			else outcome.failures.push(result.error);
		}
	}

	/**
	 * Registers a single node's webhooks sequentially, retrying transient failures
	 * per webhook, and returns a discriminated result so the parallel fan-out can
	 * partition nodes into successes and failures.
	 */
	private async registerWebhookTriggersForNode(
		workflow: Workflow,
		nodeId: INode['id'],
		nodeName: string,
		webhooks: IWebhookData[],
		activationMode: WorkflowActivateMode,
		abort: TriggerOperationAbort,
		maxAttempts: number,
	): Promise<Result<{ nodeId: INode['id'] }, TriggerActivationFailure>> {
		try {
			for (const webhookData of webhooks) {
				await raceAbort(
					retryTriggerActivation(
						async () =>
							await this.webhookTriggerRegistrar.register({
								workflow,
								webhookData,
								mode: 'trigger',
								activation: activationMode,
							}),
						maxAttempts,
						abort.signal,
					),
					abort,
				);
			}
			return createResultOk({ nodeId });
		} catch (error) {
			return createResultError({ nodeId, nodeName, error: ensureError(error) });
		}
	}

	/**
	 * Groups the webhook triggers of the given node set by node, so each node's
	 * webhooks can be registered (and rolled back) atomically. Keyed by node id;
	 * the node name is captured for failure reporting.
	 */
	private groupWebhookTriggersByNode(
		workflow: Workflow,
		additionalData: IWorkflowExecuteAdditionalData,
		nodeIds: Set<INode['id']>,
	) {
		const grouped = new Map<INode['id'], { nodeName: string; webhooks: IWebhookData[] }>();

		for (const webhookData of this.getWebhookTriggersForNodeIds(
			workflow,
			additionalData,
			nodeIds,
		)) {
			const nodeId = workflow.getNode(webhookData.node)?.id;
			if (!nodeId) continue;

			const entry = grouped.get(nodeId) ?? { nodeName: webhookData.node, webhooks: [] };
			entry.webhooks.push(webhookData);
			grouped.set(nodeId, entry);
		}

		return grouped;
	}

	private async deregisterWebhookTriggers(
		workflow: Workflow,
		additionalData: IWorkflowExecuteAdditionalData,
		nodeIds: Set<INode['id']>,
		abort: TriggerOperationAbort,
	): Promise<TriggerTeardownFailure[]> {
		// Keyed by node: a node can expose several webhooks, but failures are
		// reported (and counted against the node metrics) per node, keeping the
		// first error.
		const failuresByNode = new Map<string, TriggerTeardownFailure>();

		// We remove the local routing so executions stop firing, and THEN attempt to deregister any
		// external state.
		const targetNodeNames = Object.values(workflow.nodes)
			.filter((node) => nodeIds.has(node.id))
			.map((node) => node.name);
		await this.webhookTriggerRegistrar.clearWorkflowWebhooksForNodes(workflow.id, targetNodeNames);

		await workflow.expression.acquireIsolate();
		try {
			const webhooks = this.getNodeWebhooks(workflow, nodeIds, additionalData, failuresByNode);

			const deregistrationResults = await Promise.allSettled(
				webhooks.map(
					async (webhookData) =>
						await this.deregisterExternalWebhookWithRetry(workflow, webhookData, abort),
				),
			);

			for (const [index, result] of deregistrationResults.entries()) {
				if (result.status !== 'rejected') continue;
				const error = ensureError(result.reason);
				// An abort is not a teardown outcome: it must fail the operation so
				// the record is retried for the external cleanup it interrupted. Throw
				// the abort reason itself — this iteration's error may be an earlier,
				// unrelated failure (e.g. an abandoned UserError), and blaming it
				// would mark the record failed with an error the policy ignores.
				if (abort.signal.aborted) throw ensureError(abort.signal.reason);
				const nodeName = webhooks[index].node;
				// We don't add these to failuresByNode because we don't intend to retry them.
				if (this.shouldAbandonFailedTeardown(error)) {
					this.logger.warn('Abandoned webhook whose deregistration can never succeed', {
						workflowId: workflow.id,
						nodeName,
						error: error.message,
					});
				} else {
					this.logger.warn('Abandoned webhook whose external deregistration kept failing', {
						workflowId: workflow.id,
						nodeName,
						error: error.message,
					});
					if (!failuresByNode.has(nodeName)) failuresByNode.set(nodeName, { nodeName, error });
				}
			}
		} finally {
			await workflow.expression.releaseIsolate();
		}

		await this.workflowStaticDataService.saveStaticData(workflow);

		return [...failuresByNode.values()];
	}

	// NOTE: acquire the expression evaluation isolate before calling this.
	private getNodeWebhooks(
		workflow: Workflow,
		nodeIds: Set<INode['id']>,
		additionalData: IWorkflowExecuteAdditionalData,
		failuresByNode: Map<string, TriggerTeardownFailure>,
	): IWebhookData[] {
		const webhooks: IWebhookData[] = [];
		for (const targetNode of Object.values(workflow.nodes)) {
			if (!nodeIds.has(targetNode.id)) continue;
			try {
				webhooks.push(
					...this.webhookTriggerRegistrar.getNodeWebhookTriggers(
						workflow,
						targetNode,
						additionalData,
					),
				);
			} catch (discoveryError) {
				// NOTE: hitting an error can happen if the node's webhook expressions are invalid,
				// but this is pretty rare. We still log but tolerate it and continue with teardown.
				const error = ensureError(discoveryError);
				this.logger.warn('Abandoned external webhook cleanup after failed discovery', {
					workflowId: workflow.id,
					nodeName: targetNode.name,
					error: error.message,
				});
				failuresByNode.set(targetNode.name, { nodeName: targetNode.name, error });
			}
		}
		return webhooks;
	}

	/**
	 * Externally deregisters one webhook, retrying a plausibly transient
	 * failure (e.g. an unreachable third party) with short exponential backoff
	 * before giving up. A failure that can never succeed (see
	 * {@link shouldAbandonFailedTeardown}) and an abort are not retried. The
	 * `sleep` rejects with the abort reason as soon as the signal fires, so an
	 * abandoned retry never sleeps out its backoff.
	 *
	 * Everything else is deliberately treated as retryable, including failures
	 * that may turn out permanent: node `delete()` errors are heterogeneous
	 * across integrations and carry no reliable transient/permanent signal
	 * (e.g. a 429 is retryable while a 403 is not, and many errors carry no
	 * status at all). Misclassifying a transient failure as permanent orphans
	 * an external subscription that one retry would have cleaned up, while the
	 * cost of retrying a permanent failure is a few bounded seconds inside the
	 * record's abort deadline.
	 */
	private async deregisterExternalWebhookWithRetry(
		workflow: Workflow,
		webhookData: IWebhookData,
		abort: TriggerOperationAbort,
	): Promise<void> {
		for (let attempt = 0; ; attempt++) {
			try {
				await raceAbort(this.webhookTriggerRegistrar.deregister({ workflow, webhookData }), abort);
				return;
			} catch (error) {
				const isLastAttempt = attempt >= TRIGGER_TEARDOWN_MAX_ATTEMPTS - 1;
				if (this.shouldAbandonFailedTeardown(error) || isLastAttempt || abort.signal.aborted) {
					throw error;
				}

				await sleep(TRIGGER_TEARDOWN_RETRY_INITIAL_DELAY_MS * 2 ** attempt, abort.signal);
			}
		}
	}

	private getWebhookTriggersForNodeIds(
		workflow: Workflow,
		additionalData: IWorkflowExecuteAdditionalData,
		nodeIds: Set<INode['id']>,
	) {
		return this.webhookTriggerRegistrar
			.getWebhookTriggers(workflow, additionalData)
			.filter((webhookData) => nodeIds.has(workflow.getNode(webhookData.node)?.id ?? ''));
	}

	/**
	 * Registers the non-webhook triggers of the given node set one node at a time.
	 * Each `register` is a single-node `addTriggers` call, so core's existing
	 * rollback gives per-node atomicity: a node that fails to register is recorded
	 * as a failure and the remaining nodes are still attempted. Successful nodes
	 * are added to `outcome.activated`.
	 */
	private async registerNonWebhookTriggers(
		dbWorkflow: WorkflowEntity,
		workflow: Workflow,
		additionalData: IWorkflowExecuteAdditionalData,
		resolveWorkflowData: () => Promise<IWorkflowBase>,
		nodeIds: Set<INode['id']>,
		outcome: TriggerActivationOutcome,
		activationMode: WorkflowActivateMode,
		abort: TriggerOperationAbort,
		retriedNodeIds: ReadonlySet<INode['id']>,
	) {
		const triggerNodeIds = this.getNonWebhookTriggerNodeIdsForNodeIds(workflow, nodeIds);
		if (triggerNodeIds.length === 0) return;

		const registration = this.nonWebhookTriggerRegistrar.createRegistrationContext(dbWorkflow, {
			activationMode,
			executionMode: 'trigger',
			additionalData,
			resolveWorkflowData,
			onTriggerFailure: ({
				error,
				node,
				workflowData,
				mode,
				activation,
				isCurrentRegistration,
			}) => {
				void this.recoverFromRuntimeTriggerFailure({
					error,
					node,
					workflow,
					workflowData,
					mode,
					activation,
					isCurrentRegistration,
				});
			},
		});

		const results = await Promise.all(
			triggerNodeIds.map(async (nodeId): Promise<Result<INode['id'], TriggerActivationFailure>> => {
				try {
					// NOTE: to abort the actual trigger operation, we would need to pass the signal all the way
					// down to the node. This doesn't happen today, but could in the future.
					await raceAbort(
						retryTriggerActivation(
							async () =>
								await this.nonWebhookTriggerRegistrar.register(workflow, registration, nodeId),
							maxActivationAttempts(nodeId, retriedNodeIds),
							abort.signal,
						),
						abort,
					);

					return createResultOk(nodeId);
				} catch (error) {
					return createResultError({
						nodeId,
						nodeName: this.resolveNodeName(workflow, nodeId),
						error: ensureError(error),
					});
				}
			}),
		);

		for (const result of results) {
			if (result.ok) {
				outcome.activated.push(result.result);
			} else {
				outcome.failures.push(result.error);
			}
		}
	}

	private async registerAsyncTriggers(
		workflowId: WorkflowId,
		nodes: INode[],
		outcome: TriggerActivationOutcome,
		abort: TriggerOperationAbort,
	) {
		if (!this.asyncTriggerRegistrar || nodes.length === 0) return;

		try {
			abort.signal.throwIfAborted();
			await raceAbort(this.asyncTriggerRegistrar.register(workflowId, nodes), abort);
			outcome.activated.push(...nodes.map((node) => node.id));
		} catch (e) {
			const error = ensureError(e);
			outcome.failures.push(
				...nodes.map((node) => ({ nodeId: node.id, nodeName: node.name, error })),
			);
		}
	}

	private async deregisterAsyncTriggers(
		workflowId: WorkflowId,
		nodeIds: Array<INode['id']>,
		abort: TriggerOperationAbort,
	) {
		if (!this.asyncTriggerRegistrar || nodeIds.length === 0) return;

		try {
			await raceAbort(this.asyncTriggerRegistrar.deregister(workflowId, nodeIds), abort);
		} catch (error) {
			if (!this.shouldAbandonFailedTeardown(ensureError(error))) throw error;
			for (const nodeId of nodeIds) {
				this.logger.warn('Abandoned trigger whose deregistration can never succeed', {
					workflowId,
					nodeId,
					error: ensureError(error).message,
				});
			}
		}
	}

	/** Resolves a node's name from its id, falling back to the id when unknown. */
	private resolveNodeName(workflow: Workflow, nodeId: INode['id']): string {
		for (const node of Object.values(workflow.nodes)) {
			if (node.id === nodeId) return node.name;
		}
		return nodeId;
	}

	private async deregisterNonWebhookTriggers(
		workflowId: WorkflowId,
		workflow: Workflow,
		nodeIds: Set<INode['id']>,
		abort: TriggerOperationAbort,
	) {
		const triggerNodeIds = this.getNonWebhookTriggerNodeIdsForNodeIds(workflow, nodeIds);

		await Promise.all(
			triggerNodeIds.map(async (nodeId) => {
				try {
					await raceAbort(
						this.nonWebhookTriggerRegistrar.deregister(workflowId, nodeId, abort.onDetached),
						abort,
					);
				} catch (error) {
					if (!this.shouldAbandonFailedTeardown(ensureError(error))) throw error;
					this.logger.warn('Abandoned trigger whose deregistration can never succeed', {
						workflowId,
						nodeId,
						error: ensureError(error).message,
					});
				}
			}),
		);
	}

	/**
	 * A `UserError` from teardown (e.g. a delete hook whose credential was
	 * deleted) can never succeed on retry, so the trigger is abandoned instead
	 * of failing the deactivation — a retained registration would only make the
	 * publication outbox retry a teardown that is permanently broken. An abort
	 * rejects with the abort reason, never a `UserError`, so it is never
	 * abandoned. Transient remote failures (network errors, API rejections)
	 * are not `UserError`s and still fail for retry.
	 *
	 * The cause is checked too: a non-webhook trigger's close failure
	 * arrives wrapped in a `WorkflowDeactivationError` with the node's error as
	 * its `cause`.
	 */
	private shouldAbandonFailedTeardown(error: unknown): boolean {
		if (error instanceof UserError) return true;
		return error instanceof Error && error.cause instanceof UserError;
	}

	private getNonWebhookTriggerNodeIdsForNodeIds(workflow: Workflow, nodeIds: Set<INode['id']>) {
		return this.nonWebhookTriggerRegistrar
			.getTriggerNodeIds(workflow)
			.filter((nodeId) => nodeIds.has(nodeId));
	}

	private createWorkflowDataResolver(dbWorkflow: WorkflowEntity): () => Promise<IWorkflowBase> {
		return async () =>
			await this.triggerExecutionContextFactory.loadPublishedWorkflowData(dbWorkflow.id);
	}

	private throwRejectedPhaseError(results: Array<PromiseSettledResult<unknown>>): void {
		const rejected = results.find((result) => result.status === 'rejected');
		if (rejected) throw ensureError(rejected.reason);
	}

	/**
	 * Tears down a trigger node that failed at runtime and surfaces the failure.
	 * The reconciler starts it again once its teardown has settled. A teardown that fails or hangs leaves the node registered.
	 */
	private async recoverFromRuntimeTriggerFailure({
		error,
		node,
		workflow,
		workflowData,
		mode,
		activation,
		isCurrentRegistration,
	}: {
		error: Error;
		node: INode;
		workflow: Workflow;
		workflowData: IWorkflowDb;
		mode: WorkflowExecuteMode;
		activation: WorkflowActivateMode;
		isCurrentRegistration: () => boolean;
	}): Promise<void> {
		const workflowId = workflow.id;
		const recordActivationError = async () => {
			try {
				await this.activationErrorsService.register(workflowId, error.message);
			} catch (e) {
				this.logger.error(
					`Failed to record the activation error of trigger node "${node.name}" of workflow "${workflowData.name}" after a runtime failure`,
					{ workflowId, nodeId: node.id, nodeName: node.name, error: ensureError(e) },
				);
			}
		};
		// Stays true when the teardown throws, so a trigger left stuck is still surfaced.
		let isFailureCurrent = true;
		let isErrorRecorded = false;

		try {
			isFailureCurrent = await this.lifecycleLock.runExclusive({
				workflowId,
				fn: async () => {
					const isTornDown = await this.tearDownCurrentRegistration(
						workflow,
						node.id,
						isCurrentRegistration,
					);
					// Under the lock, so the publication that restarts the node clears this error after it is recorded.
					if (isTornDown) {
						isErrorRecorded = true;
						const recording = recordActivationError();
						// A stalled cache must not hold the lock; the write then ends after the lock is released.
						await withTimeout(
							recording,
							ACTIVATION_ERROR_LOCK_HOLD_MS,
							() => new OperationalError('Recording the activation error timed out'),
						).catch((e: unknown) =>
							this.logger.warn(
								'Released the workflow lock while the activation error is still being recorded',
								{ workflowId, nodeId: node.id, error: ensureError(e) },
							),
						);
					}
					return isTornDown;
				},
				// Runtime recovery has no abort context; it waits for the lock however long it takes.
				signal: new AbortController().signal,
			});
		} catch (e) {
			const recoveryError = ensureError(e);
			this.logger.error(
				`Failed to tear down trigger node "${node.name}" of workflow "${workflowData.name}" after a runtime failure`,
				{ workflowId, nodeId: node.id, nodeName: node.name, error: recoveryError },
			);
			this.errorReporter.error(recoveryError, {
				extra: { workflowId, nodeId: node.id, nodeName: node.name },
			});
		}

		if (isFailureCurrent) {
			const activationError = this.createRuntimeFailureError(node, error);
			this.errorReporter.warn(activationError, {
				extra: { workflowId, nodeId: node.id, nodeName: node.name, mode, activation },
				shouldBeLogged: true,
			});
			this.triggerExecutionContextFactory.executeErrorWorkflow(activationError, workflowData, mode);

			if (!isErrorRecorded) await recordActivationError();
		} else {
			this.logger.info(
				`Ignored a runtime error of trigger node "${node.name}" from a connection that is not the current one`,
				{ workflowId, nodeId: node.id, nodeName: node.name, error },
			);
		}
	}

	/** Whether a teardown of the failing registration started; one that outlives the lock hold is reported and left running. */
	private async tearDownCurrentRegistration(
		workflow: Workflow,
		nodeId: INode['id'],
		isCurrentRegistration: () => boolean,
	): Promise<boolean> {
		const shouldTearDown = isCurrentRegistration();

		if (shouldTearDown) {
			const teardown = this.deregisterAndSaveStaticData(workflow, nodeId);
			const pendingTeardown = new OperationalError(
				'Released the workflow lock while a runtime trigger teardown is still pending',
				{ level: 'error' },
			);
			const extra = { workflowId: workflow.id, nodeId };

			try {
				await withTimeout(teardown, this.runtimeTeardownLockHoldMs, () => pendingTeardown);
			} catch (error) {
				if (error !== pendingTeardown) throw error;
				this.errorReporter.error(pendingTeardown, { extra, shouldBeLogged: true });
				void teardown.catch((lateError: unknown) =>
					this.errorReporter.error(ensureError(lateError), { extra, shouldBeLogged: true }),
				);
			}
		}

		return shouldTearDown;
	}

	/** Settles only after the in-memory teardown a failed deregister left pending. */
	private async deregisterAndSaveStaticData(
		workflow: Workflow,
		nodeId: INode['id'],
	): Promise<void> {
		const detachedWork: Array<Promise<unknown>> = [];
		try {
			await this.nonWebhookTriggerRegistrar.deregister(workflow.id, nodeId, (work) =>
				detachedWork.push(work),
			);
			await this.workflowStaticDataService.saveStaticData(workflow);
		} finally {
			await Promise.allSettled(detachedWork);
		}
	}

	/**
	 * Half a lease for each recovery, below the 0.7-lease deadline of a publication queued on the same lock.
	 * Recoveries of several nodes of one workflow queue on the lock, so their holds add up.
	 */
	private get runtimeTeardownLockHoldMs(): number {
		return (this.workflowsConfig.publicationOutboxLeaseSeconds * Time.seconds.toMilliseconds) / 2;
	}

	private createRuntimeFailureError(node: INode, error: Error): WorkflowActivationError {
		return new WorkflowActivationError(`The trigger node "${node.name}" failed at runtime`, {
			cause: error,
			node,
			level: 'warning',
		});
	}
}
