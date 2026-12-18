import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import type { LifecycleEvent, StepError } from '@n8n/engine';
import {
	fromStepInputs,
	fromV1ErrorDetails,
	toV1SubNodeRuns,
	type SubNodeRun,
} from '@n8n/node-engine-compatibility';
import type { ExecutionStatus, INodeExecutionData, ISourceData, ITaskData } from 'n8n-workflow';

import type { ExecutionIdV2 } from '@/executions/execution-id';
import { Push } from '@/push';
import { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';
import { EngineV2PushRegistry } from '@/services/engine-v2-push-registry.service';
import type { EngineV2PushSession } from '@/services/engine-v2-push-session';
import { EngineV2StepRun } from '@/services/engine-v2-push-session';
import { getItemCountByConnectionType } from '@/utils/get-item-count-by-connection-type';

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
 *
 * The events of an agent run carry no tool input and say nothing of the chat
 * model calls and the memory calls, which the engine writes to the step
 * journal. For those events the relay reads the execution, and builds the
 * runs of the sub-nodes with the code of the read path.
 */
@Service()
export class EngineLifecycleEventPushRelay {
	constructor(
		private readonly registry: EngineV2PushRegistry,
		private readonly push: Push,
		private readonly dataPlane: EngineDataPlaneProxyService,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('engine-v2');
	}

	/**
	 * Resolves when every event is relayed. An event that needs no read, with
	 * no event before it that waits for a read, is relayed before this returns.
	 */
	async relay(events: LifecycleEvent[]): Promise<void> {
		const pending: Array<Promise<void>> = [];
		for (const update of events) {
			const session = this.registry.get(update.executionId);
			// No session means nothing is watching this run — safe to drop.
			if (!session) continue;

			const relayed = this.enqueue(update, session);
			if (relayed) pending.push(relayed);
		}
		await Promise.all(pending);
	}

	/** Relays the event now, or after the events of its execution that wait. */
	private enqueue(update: LifecycleEvent, session: EngineV2PushSession): Promise<void> | undefined {
		const readsRuns = this.readsSubNodeRuns(update, session);
		if (!readsRuns && !session.pending) {
			this.isolate(update, () => this.relayOne(update, session));
			return undefined;
		}

		const relayed = (session.pending ?? Promise.resolve()).then(async () => {
			try {
				if (readsRuns) await this.relaySubNodeRuns(update.executionId, session);
			} catch (error) {
				this.logger.error('Failed to read the agent runs of an engine v2 execution', {
					executionId: update.executionId,
					type: update.type,
					error,
				});
			}
			// The runs go first, so the editor shows the calls under the agent before the agent ends.
			this.isolate(update, () => this.relayOne(update, session));
		});
		session.pending = relayed;
		void relayed.finally(() => {
			if (session.pending === relayed) session.pending = undefined;
		});
		return relayed;
	}

	/** Isolates failures so one bad event doesn't drop the rest of the batch. */
	private isolate(update: LifecycleEvent, relay: () => void): void {
		try {
			relay();
		} catch (error) {
			this.logger.error('Failed to relay engine lifecycle event to the editor', {
				executionId: update.executionId,
				type: update.type,
				error,
			});
		}
	}

	/**
	 * Whether the event can change the runs of the sub-nodes:
	 * - a run that wrote to the step journal, such as the chat model calls of
	 *   an agent, ended or recorded a round,
	 * - an event of a spawned step, such as a tool call. Its input is in the
	 *   round, not in the event.
	 *
	 * A failure carries no `journaled` flag, so a step fails with a read only
	 * when it recorded a round.
	 */
	private readsSubNodeRuns(update: LifecycleEvent, session: EngineV2PushSession): boolean {
		if (!('stepId' in update)) return false;
		if (update.type === 'step:round-recorded') session.declaringSteps.add(update.stepId);
		if (update.spawnedBy) return true;
		if ('journaled' in update && update.journaled) return true;
		return update.type === 'step:failed' && session.declaringSteps.has(update.stepId);
	}

	/**
	 * Reports each run of a sub-node that the editor does not have yet: its
	 * start, and its outcome once it has one. A tool run goes in `steps`, so
	 * the events of the tool step do not report it again.
	 */
	private async relaySubNodeRuns(executionId: string, session: EngineV2PushSession): Promise<void> {
		const snapshot = await this.dataPlane.getExecution(executionId as ExecutionIdV2, {
			includeSteps: true,
		});
		if (!snapshot?.steps) return;

		const runs = toV1SubNodeRuns(snapshot.graph, snapshot.steps, snapshot.journal ?? []);
		for (const run of runs) this.relaySubNodeRun(executionId, run, session);
	}

	private relaySubNodeRun(executionId: string, run: SubNodeRun, session: EngineV2PushSession) {
		const { taskData } = run;
		const [known, key] = run.toolStep
			? [session.steps, run.toolStep.id]
			: [session.journalRuns, run.journalEntryId];
		if (key === undefined) return;

		let reported = known.get(key);
		if (!reported) {
			reported = new EngineV2StepRun(session.nextExecutionIndex++, taskData.startTime);
			known.set(key, reported);
			this.sendNodeExecuteBefore(executionId, run.nodeName, reported, session, taskData.source);
		}

		const { executionStatus } = taskData;
		if (reported.settled || (executionStatus !== 'success' && executionStatus !== 'error')) return;

		this.sendTaskData(executionId, run.nodeName, session, {
			...taskData,
			startTime: reported.startTime,
			executionIndex: reported.executionIndex,
		});
		reported.settled = true;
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
			case 'step:round-recorded':
				// The step waits for its spawned steps, but the editor shows it as
				// running until it settles, as in a v1 run.
				return;
			case 'execution:completed':
				return this.onExecutionFinished(update.executionId, update.workflowId, 'success', session);
			case 'execution:failed':
				return this.onExecutionFinished(update.executionId, update.workflowId, 'error', session);
			case 'execution:cancelled':
				return this.onExecutionFinished(update.executionId, update.workflowId, 'canceled', session);
			case 'execution:waiting':
				// The editor shows a wait on its node from `step:waiting`, and has no
				// message for a waiting execution.
				return;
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
						flattedRunData: start.flattedRunData,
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
		// No input lineage to report for a graph step. See CAT-4265.
		source: Array<ISourceData | null> = [],
	): void {
		this.push.send(
			{
				type: 'nodeExecuteBefore',
				data: {
					executionId,
					nodeName,
					sequenceNumber: session.sequenceNumber++,
					data: { startTime: run.startTime, executionIndex: run.executionIndex, source },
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

		this.sendTaskData(executionId, nodeName, session, taskData);
	}

	/** Sends the outcome of a run, then its data, if it has data. */
	private sendTaskData(
		executionId: string,
		nodeName: string,
		session: EngineV2PushSession,
		taskData: ITaskData,
	): void {
		const { data } = taskData;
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

		// TODO(CAT-2878 follow-up): redact this before sending; needs a resolved
		// user, which isn't available here yet.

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
