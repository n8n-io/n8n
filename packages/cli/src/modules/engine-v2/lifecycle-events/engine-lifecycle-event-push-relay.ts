import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import type { LifecycleEvent, StepError } from '@n8n/engine';
import { fromStepInputs, fromV1ErrorDetails } from '@n8n/node-engine-compatibility';
import { stringify } from 'flatted';
import type {
	ExecutionSecurityContext,
	ExecutionStatus,
	INodeExecutionData,
	ITaskData,
	WorkflowExecuteMode,
} from 'n8n-workflow';

import { Push } from '@/push';
import { EngineV2PushRegistry } from '@/services/engine-v2-push-registry.service';
import type { EngineV2PushSession } from '@/services/engine-v2-push-session';
import { EngineV2StepRun } from '@/services/engine-v2-push-session';
import { getItemCountByConnectionType } from '@/utils/get-item-count-by-connection-type';

function requiresRedactionForSession(
	securityContext: ExecutionSecurityContext | undefined,
	mode: WorkflowExecuteMode,
): boolean {
	if (!securityContext || typeof securityContext !== 'object') return false;
	const candidate = securityContext as unknown as Record<string, unknown>;
	const rawFloor =
		candidate.redactionFloor !== undefined ? candidate.redactionFloor : candidate.redactionPolicy;
	if (!rawFloor || typeof rawFloor !== 'object') return true;
	const floor = rawFloor as Record<string, unknown>;
	if (typeof floor.production === 'boolean' && typeof floor.manual === 'boolean') {
		return mode === 'manual' ? floor.manual : floor.production || floor.manual;
	}
	if (floor.enforcedByLicense === true || floor.policy === 'all') {
		return true;
	}
	if (floor.policy === 'production') {
		return mode !== 'manual';
	}
	if (floor.policy === 'off' || floor.policy === 'none') {
		return false;
	}
	if (typeof floor.policyId === 'string') {
		const normalized = floor.policyId.trim().toLowerCase();
		return normalized !== 'off' && normalized !== 'none';
	}
	return true;
}

export interface StreamChunkRelayEvent {
	readonly executionId: string;
	readonly stepId: string;
	readonly nodeName: string;
	readonly chunk: string;
}

/** A lifecycle event scoped to one step. */
type StepUpdate = Extract<LifecycleEvent, { stepId: string }>;

type ExecutionStarted = Extract<LifecycleEvent, { type: 'execution:started' }>;

/**
 * How a step settled. A completed step may have no outputs: the channel
 * sender drops them from the event when the frame is over its size limit.
 */
type StepOutcome =
	| { status: 'success'; outputs: INodeExecutionData[][] | undefined }
	| { status: 'error'; error: StepError };

/** What a `nodeExecuteAfter` message reports: an outcome, or a wait with none yet. */
type StepReport = StepOutcome | { status: 'waiting' };

/**
 * Relays engine lifecycle events to the editor as push messages.
 *
 * Reuses the push messages v1 runs already send, so the frontend needs no
 * engine-specific code.
 */
@Service()
export class EngineLifecycleEventPushRelay {
	constructor(
		private readonly registry: EngineV2PushRegistry,
		private readonly push: Push,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('engine-v2');
	}

	relay(events: LifecycleEvent[]): void {
		for (const update of events) {
			const session = this.registry.get(update.executionId);
			// No session means nothing is watching this run — safe to drop.
			if (!session) continue;

			try {
				this.relayOne(update, session);
			} catch (error) {
				// Isolate failures so one bad event doesn't drop the rest of the batch.
				this.logger.error('Failed to relay engine lifecycle event to the editor', {
					executionId: update.executionId,
					type: update.type,
					error,
				});
			}
		}
	}

	relayStreamChunk(event: StreamChunkRelayEvent, emit: (chunk: string) => void): void {
		const session = this.registry.get(event.executionId);
		if (!session) return;

		if (this.shouldFailClosedWithoutPushHandlers(session)) {
			return;
		}

		emit(event.chunk);
	}

	/**
	 * Fails closed whenever the session's sealed `securityContext` requires
	 * redaction for the effective mode — including `manual` runs when
	 * `redactionFloor.manual === true`, `enforcedByLicense: true`, `policy: 'all'`,
	 * or a non-off Track 4 `policyId` is active.
	 */
	shouldFailClosedWithoutPushHandlers(
		session: EngineV2PushSession,
		mode?: WorkflowExecuteMode,
	): boolean {
		const effectiveMode = mode ?? session.start?.mode ?? session.mode ?? 'trigger';
		return requiresRedactionForSession(session.securityContext, effectiveMode);
	}

	private relayOne(update: LifecycleEvent, session: EngineV2PushSession): void {
		switch (update.type) {
			case 'execution:started':
				return this.onExecutionStarted(update, session);
			case 'step:started':
				return this.onStepStarted(update, session);
			case 'step:completed':
				return this.onStepSettled(update, session, {
					status: 'success',
					outputs: update.outputs && fromStepInputs(update.outputs),
				});
			case 'step:failed':
				return this.onStepSettled(update, session, { status: 'error', error: update.error });
			case 'step:waiting':
				return this.onStepWaiting(update, session);
			case 'execution:completed':
				return this.onExecutionFinished(update.executionId, update.workflowId, 'success', session);
			case 'execution:failed':
				return this.onExecutionFinished(update.executionId, update.workflowId, 'error', session);
			case 'execution:cancelled':
				return this.onExecutionFinished(update.executionId, update.workflowId, 'canceled', session);
		}
	}

	/**
	 * Announces the run, then reports the trigger's run, since the engine never
	 * announces it as a step.
	 *
	 * `executionStarted` is what a run the editor did not start over REST (a
	 * test webhook, an Instance AI run) initialises from. The editor replaces
	 * its staged run data with `flattedRunData`, so it holds all the run data
	 * the run reuses.
	 */
	private onExecutionStarted(update: ExecutionStarted, session: EngineV2PushSession): void {
		const { executionId, at } = update;
		const { start, trigger } = session;
		// Clear before use so a redelivery can't re-emit either message or hold
		// onto the (possibly large) run and pinned data.
		session.start = undefined;
		session.trigger = undefined;

		if (start) {
			const failClosed = this.shouldFailClosedWithoutPushHandlers(session, start.mode);
			this.push.send(
				{
					type: 'executionStarted',
					data: {
						executionId,
						mode: start.mode,
						source: start.source,
						startedAt: new Date(at),
						workflowId: update.workflowId,
						workflowName: start.workflowName,
						flattedRunData: failClosed ? stringify({}) : start.flattedRunData,
					},
				},
				session.pushRef,
				session.userId,
			);
		}

		// No trigger, no node to report outputs for.
		if (!trigger) return;

		// The trigger has no step id, so it isn't tracked in `steps`.
		const run = new EngineV2StepRun(session.nextExecutionIndex++, Date.parse(at));

		this.sendNodeExecuteBefore(executionId, trigger.nodeName, run, session);
		this.sendNodeExecuteAfter(executionId, trigger.nodeName, run, session, {
			executionTime: 0,
			report: { status: 'success', outputs: trigger.outputs },
		});
	}

	private onStepStarted(update: StepUpdate, session: EngineV2PushSession): void {
		const known = session.steps.get(update.stepId);
		if (known?.waiting && !known.settled) {
			// A resumed wait. Keep the first start time: the editor's logs drop a
			// start that matches an existing run, and would keep a newer one as a
			// stale "running" row.
			this.sendNodeExecuteBefore(update.executionId, update.nodeName, known, session);
			known.waiting = false;
			return;
		}
		if (known) return;

		const run = new EngineV2StepRun(session.nextExecutionIndex++, Date.parse(update.at));
		session.steps.set(update.stepId, run);

		this.sendNodeExecuteBefore(update.executionId, update.nodeName, run, session);
	}

	private onStepSettled(
		update: StepUpdate,
		session: EngineV2PushSession,
		outcome: StepOutcome,
	): void {
		const started = session.steps.get(update.stepId);
		if (started?.settled) return;

		const run = this.runFor(update, session);
		this.sendNodeExecuteAfter(update.executionId, update.nodeName, run, session, {
			executionTime: this.executionTimeOf(update, run),
			report: outcome,
		});

		run.settled = true;
	}

	/**
	 * Shows the node as waiting. The step's outcome comes later, with the same
	 * `executionIndex`, and the editor replaces the waiting run with it.
	 */
	private onStepWaiting(update: StepUpdate, session: EngineV2PushSession): void {
		const started = session.steps.get(update.stepId);
		if (started?.settled || started?.waiting) return;

		const run = this.runFor(update, session);
		this.sendNodeExecuteAfter(update.executionId, update.nodeName, run, session, {
			executionTime: this.executionTimeOf(update, run),
			report: { status: 'waiting' },
		});

		run.waiting = true;
	}

	/** The run `step:started` opened, or a new one so a lost start loses nothing else. */
	private runFor(update: StepUpdate, session: EngineV2PushSession): EngineV2StepRun {
		const run =
			session.steps.get(update.stepId) ??
			new EngineV2StepRun(session.nextExecutionIndex++, Date.parse(update.at));
		session.steps.set(update.stepId, run);
		return run;
	}

	private executionTimeOf(update: StepUpdate, run: EngineV2StepRun): number {
		// Same clock, same process — the difference is safe to trust.
		return Math.max(0, Date.parse(update.at) - run.startTime);
	}

	private onExecutionFinished(
		executionId: string,
		workflowId: string,
		status: ExecutionStatus,
		session: EngineV2PushSession,
	): void {
		this.push.send(
			{ type: 'executionFinished', data: { executionId, workflowId, status } },
			session.pushRef,
			session.userId,
		);

		// Releasing here makes a redelivered terminal event a no-op.
		this.registry.release(executionId);
	}

	private sendNodeExecuteBefore(
		executionId: string,
		nodeName: string,
		run: EngineV2StepRun,
		session: EngineV2PushSession,
	): void {
		this.push.send(
			{
				type: 'nodeExecuteBefore',
				data: {
					executionId,
					nodeName,
					sequenceNumber: session.sequenceNumber++,
					// No input lineage to report, so `source` is empty. See CAT-4265.
					data: { startTime: run.startTime, executionIndex: run.executionIndex, source: [] },
				},
			},
			session.pushRef,
			session.userId,
		);
	}

	private sendNodeExecuteAfter(
		executionId: string,
		nodeName: string,
		run: EngineV2StepRun,
		session: EngineV2PushSession,
		result: { executionTime: number; report: StepReport },
	): void {
		const { executionTime, report } = result;
		const outputs = report.status === 'success' ? report.outputs : undefined;
		// Every output slot is `main`: no other connection type exists here.
		const data = outputs ? { main: outputs } : undefined;

		const taskData: ITaskData = {
			startTime: run.startTime,
			executionIndex: run.executionIndex,
			// No input lineage to report, so `source` is empty. See CAT-4265.
			source: [],
			executionTime,
			executionStatus: report.status,
			data,
			...(report.status === 'error'
				? {
						error: fromV1ErrorDetails(
							report.error.name,
							report.error.message,
							report.error.details,
						),
					}
				: {}),
		};

		const itemCountByConnectionType = getItemCountByConnectionType(data);
		const { data: _withheld, ...trimmed } = taskData;

		this.push.send(
			{
				type: 'nodeExecuteAfter',
				data: {
					executionId,
					nodeName,
					sequenceNumber: session.sequenceNumber++,
					data: trimmed,
					itemCountByConnectionType,
				},
			},
			session.pushRef,
			session.userId,
		);

		// No data, no second message: the step failed, waits, or its outputs were withheld.
		if (!data) return;

		// Fail closed when the session's securityContext requires redaction for this mode
		// (including manual mode under `redactionFloor.manual === true` or `policy: 'all'`).
		if (this.shouldFailClosedWithoutPushHandlers(session)) return;

		// Binary avoids a copy: the editor hands it straight to a worker.
		const asBinary = true;
		this.push.send(
			{
				type: 'nodeExecuteAfterData',
				data: { executionId, nodeName, data: taskData, itemCountByConnectionType },
			},
			session.pushRef,
			session.userId,
			asBinary,
		);
	}
}
